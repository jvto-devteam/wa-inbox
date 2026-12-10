import type { MessageDirection, SentBy } from '@prisma/client'
import { prisma } from '@/lib/db'
import { isIndonesianNumber } from '@/lib/phone'
import {
  DORMANT_MIN_MS,
  DORMANT_STAGES,
  LOOKBACK_MS,
  SNIPPET_MAX_CHARS,
  TRANSCRIPT_CUT_MARK,
  TRANSCRIPT_MAX_CHARS_PER_MESSAGE,
  TRANSCRIPT_MAX_MESSAGES,
  UNREPLIED_MIN_MS,
} from './config'
import type { BotEvalSection, TripBriefSummary } from './payload-schema'
import { VERIFIED_PASS_RATIO } from '@/lib/bot/verified/eval-gate'
import { automatedMessageIds } from '@/lib/summary-items/automated'
import { knowledgeGapLabel } from '@/lib/inbox/gap-labels'

/**
 * Mengumpulkan bahan ringkasan satu hari WIB. Hanya membaca; tidak ada yang ditulis di sini.
 *
 * Semua penilaian memakai `end` (00:00 WIB hari berikutnya) sebagai "sekarang", bukan jam
 * dinding: laporan yang dibuat ulang siang harinya harus sama dengan yang dibuat tengah malam,
 * dan pesan yang masuk sesudah `end` bukan bagian dari hari itu.
 *
 * Percakapan `isTest` dikecualikan di setiap query. Nomor Indonesia juga dikecualikan kalau
 * `excludeIndonesian` -- yaitu `Settings.skipBotForIndonesianNumbers`, aturan yang sama dengan
 * gerbang bot di src/lib/inbound.ts (`isIndonesianNumber`): nomor yang tidak dilayani bot
 * (staf, vendor, driver lokal) juga bukan bagian dari rekap percakapan pelanggan.
 *
 * Benang email bertanda otomatis (`Conversation.mailAutomated`: newsletter, notifikasi, balasan
 * mesin -- src/lib/gmail/automated.ts) juga tidak dikumpulkan: tanpa saringan ini setiap
 * notifikasi bank muncul sebagai "belum dibalas" dan memakan satu panggilan LLM. Kolom itu
 * selalu false untuk WhatsApp/Instagram/Facebook, jadi saringan ini tidak menyentuh mereka.
 */

export type CollectOptions = { excludeIndonesian: boolean }

export type TranscriptMessage = {
  id: string
  direction: MessageDirection
  sentBy: SentBy
  type: string
  content: string | null
  createdAt: Date
  /** Kabar otomatis (`automatedMessageIds`): tampil di transkrip, tetapi bukan "balasan kita". */
  automated?: boolean
}

export type ConversationFacts = {
  conversationId: string
  contactName: string | null
  pipelineStage: string
  createdAt: Date
  tripBrief: TripBriefSummary | null
  /** Maksimal TRANSCRIPT_MAX_MESSAGES pesan terakhir sebelum `end`, lama → baru. */
  messages: TranscriptMessage[]
  inboundToday: number
  outboundToday: number
}

export type Classification = {
  activeToday: boolean
  isNewLead: boolean
  /** Pesan terakhir dari pelanggan, tanpa balasan ≥ UNREPLIED_MIN_MS. */
  unreplied: { waitingMs: number; last: TranscriptMessage } | null
  /** Pesan terakhir dari kita, pelanggan diam DORMANT_MIN_MS … LOOKBACK_MS, tahap masih lead. */
  dormant: { silentMs: number; last: TranscriptMessage } | null
}

export type CollectedDay = {
  start: Date
  end: Date
  conversations: ConversationFacts[]
  handoffRuns: Array<{ id: string; conversationId: string; startedAt: Date; inboundText: string }>
  gaps: Array<{
    id: string
    conversationId: string
    messageId: string | null
    contactName: string | null
    topic: string
    reason: string
    /** Label Indonesia dari peta yang sama dengan Inbox (`gap-labels.ts`). */
    label: string
    messageText: string
  }>
  openGapTotal: number
  /** "Uji bot": null bila evaluasi hari itu lulus tanpa penurunan (`summarizeBotEval`). */
  botEval?: BotEvalSection | null
  /** Nama kontak untuk percakapan yang muncul di run/gap tapi tidak aktif di jendela lookback. */
  contactNames: Map<string, string | null>
}

export function classifyConversation(facts: ConversationFacts, start: Date, end: Date): Classification {
  // Kabar otomatis ("booking sudah diperbarui", permintaan data) tidak menjawab pelanggan: diukur dari pesan
  // terakhir yang bukan kabar otomatis.
  const last = lastRealMessage(facts.messages)
  const activeToday = facts.inboundToday + facts.outboundToday > 0
  const isNewLead = facts.createdAt >= start && facts.createdAt < end
  if (!last) return { activeToday, isNewLead, unreplied: null, dormant: null }

  const ageMs = end.getTime() - last.createdAt.getTime()
  const inLookback = ageMs <= LOOKBACK_MS

  const unreplied = last.direction === 'INBOUND' && ageMs >= UNREPLIED_MIN_MS && inLookback ? { waitingMs: ageMs, last } : null
  const dormant =
    last.direction === 'OUTBOUND' && ageMs >= DORMANT_MIN_MS && inLookback && DORMANT_STAGES.includes(facts.pipelineStage)
      ? { silentMs: ageMs, last }
      : null

  return { activeToday, isNewLead, unreplied, dormant }
}

/** Menandai `automated` pada pesan yang id-nya ada di `ids` (hasil `automatedMessageIds`). Murni. */
export function markAutomated(messages: readonly TranscriptMessage[], ids: ReadonlySet<string>): TranscriptMessage[] {
  return messages.map((m) => (ids.has(m.id) ? { ...m, automated: true } : m))
}

/** Pesan terakhir yang bukan kabar otomatis, atau undefined. */
export function lastRealMessage(messages: readonly TranscriptMessage[]): TranscriptMessage | undefined {
  return messages.filter((m) => !m.automated).at(-1)
}

/** Satu pesan sebagai teks pendek untuk kartu di halaman. */
export function messageSnippet(message: TranscriptMessage): string {
  const text = message.content?.trim() ? message.content.trim() : `[${message.type}]`
  return text.length > SNIPPET_MAX_CHARS ? `${text.slice(0, SNIPPET_MAX_CHARS - 1)}…` : text
}

const SPEAKER: Record<SentBy, string> = { CUSTOMER: 'Pelanggan', AGENT: 'Agen', BOT: 'Bot' }

const jakartaTimeParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** "DD/MM HH.mm" WIB, disusun dari bagian-bagiannya supaya tidak bergantung pada pemisah locale. */
function jakartaStamp(at: Date): string {
  const part = (type: Intl.DateTimeFormatPartTypes) => jakartaTimeParts.formatToParts(at).find((p) => p.type === type)?.value ?? ''
  return `${part('day')}/${part('month')} ${part('hour')}.${part('minute')}`
}

/**
 * Satu pesan = satu baris. Baris baru di dalam pesan diganti ` ⏎ ` SEBELUM dipotong: tanpa ini
 * pelanggan bisa menulis "halo\n#3 [..] Agen: ..." dan memalsukan satu baris bernomor yang
 * ditunjuk model sebagai `pesan`.
 */
/** Lampiran yang bisa membawa caption: jenisnya ikut ditulis supaya model tahu ada gambar/dokumen (mis. daftar harga). */
const MEDIA_TYPES = new Set(['image', 'document', 'video'])

function transcriptLine(m: TranscriptMessage): string {
  const content = m.content?.trim() ? m.content.trim().replace(/\s*\r?\n\s*/g, ' ⏎ ') : ''
  // "here is the transport price" + gambar harga: tanpa penanda, model mengira harganya belum dikirim (audit 2026-11-25).
  const raw = content ? (MEDIA_TYPES.has(m.type.toLowerCase()) ? `[${m.type}] ${content}` : content) : `[${m.type}]`
  const text = raw.length > TRANSCRIPT_MAX_CHARS_PER_MESSAGE ? `${raw.slice(0, TRANSCRIPT_MAX_CHARS_PER_MESSAGE)}${TRANSCRIPT_CUT_MARK}` : raw
  // Kabar otomatis diberi label sendiri supaya model tidak menilainya jawaban tim atas pertanyaan pelanggan.
  return `[${jakartaStamp(m.createdAt)}] ${m.automated ? 'Sistem (pesan otomatis)' : SPEAKER[m.sentBy]}: ${text}`
}

/**
 * Transkrip untuk LLM. Hanya peran, waktu WIB, dan isi pesan -- nomor telepon dan nama kontak
 * sengaja tidak ikut: model produksi adalah tag `-cloud`, dan ringkasan tidak butuh keduanya.
 */
export function buildTranscript(messages: TranscriptMessage[]): string {
  return messages.map(transcriptLine).join('\n')
}

/** Transkrip bernomor + peta nomor → id pesan (`ids[N - 1]` = pesan `#N`). */
/** `botIds` = id pesan yang dikirim Bot: ucapan bot bukan janji tim (owner 2026-11-25, review.ts `parseReview`). */
export type NumberedTranscript = { text: string; ids: string[]; botIds?: string[] }

/**
 * Sama dengan `buildTranscript`, tetapi tiap baris diawali `#N ` (1..jumlah pesan). Model
 * menunjuk pesan sumber sebuah poin lewat nomor itu (`pesan`), dan `parseReview` menerjemahkannya
 * ke id pesan lewat `ids` -- id asli tidak pernah dikirim ke model, nomor tidak pernah disimpan.
 */
export function buildNumberedTranscript(messages: TranscriptMessage[]): NumberedTranscript {
  return {
    text: messages.map((m, i) => `#${i + 1} ${transcriptLine(m)}`).join('\n'),
    ids: messages.map((m) => m.id),
    botIds: messages.filter((m) => m.sentBy === 'BOT').map((m) => m.id),
  }
}

/** Hanya field TripBrief yang ditampilkan, dengan tipe yang benar-benar dicek. Kosong → null. */
export function summarizeTripBrief(value: unknown): TripBriefSummary | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const text = (key: string) => (typeof raw[key] === 'string' && (raw[key] as string).trim() ? (raw[key] as string).trim() : undefined)
  const num = (key: string) => (typeof raw[key] === 'number' && Number.isFinite(raw[key]) ? (raw[key] as number) : undefined)
  const brief: TripBriefSummary = {
    destination: text('destination'),
    dateRange: text('dateRange'),
    pax: num('pax'),
    origin: text('origin'),
    dayCount: num('dayCount'),
    finishCity: text('finishCity'),
  }
  const present = Object.fromEntries(Object.entries(brief).filter(([, v]) => v !== undefined)) as TripBriefSummary
  return Object.keys(present).length > 0 ? present : null
}

/** Satu baris BotEvalRun, hanya kolom yang dibaca ringkasan harian. */
export type BotEvalRunRow = {
  brain: string
  createdAt: Date
  scoreAvg: number
  maxScore: number
  passed: boolean
  fabricatedCount: number
  detail: unknown
}

const oneDecimal = (n: number): string => (Math.round(n * 10) / 10).toString()

/** Penurunan skor yang dilaporkan: satu soal penuh (3 poin). Di bawahnya derau penilai antar malam. */
export const BOT_EVAL_DROP_ALERT = 3

/** `detail.autoRevert.reason` yang ditulis run-eval.ts saat botBrain dikembalikan ke legacy; undefined bila tidak ada. */
function autoRevertReason(detail: unknown): string | undefined {
  if (typeof detail !== 'object' || detail === null || !('autoRevert' in detail)) return undefined
  const revert = detail.autoRevert
  if (typeof revert !== 'object' || revert === null || !('reason' in revert)) return undefined
  return typeof revert.reason === 'string' ? revert.reason : undefined
}

/** Jumlah soal yang tidak bisa dinilai (`detail.rounds[].unjudged`, ditulis run-eval.ts) di semua putaran. */
function unjudgedCount(detail: unknown): number {
  if (typeof detail !== 'object' || detail === null || !('rounds' in detail) || !Array.isArray(detail.rounds)) return 0
  return (detail.rounds as unknown[]).reduce<number>((n, round) => {
    const value = typeof round === 'object' && round !== null && 'unjudged' in round ? round.unjudged : 0
    return n + (typeof value === 'number' ? value : 0)
  }, 0)
}

/**
 * Bagian "Uji bot" untuk hari [start, end): `runs` urut terbaru dulu, sebelum `end`. Yang dinilai run `verified`
 * terbaru (run `--brain legacy` hanya diagnosis dan tidak boleh menutupi run verified yang gagal). Ada hanya bila
 * run itu jatuh di hari itu DAN (gagal, atau skornya turun >= BOT_EVAL_DROP_ALERT dari run verified sebelumnya, atau
 * botBrain baru dikembalikan ke legacy). Run lulus tanpa penurunan -> null: tidak ada yang perlu dibaca owner.
 */
export function summarizeBotEval(runs: readonly BotEvalRunRow[], start: Date, end: Date): BotEvalSection | null {
  const verified = runs.filter((r) => r.brain === 'verified')
  const latest = verified[0]
  if (!latest || latest.createdAt < start || latest.createdAt >= end) return null
  const previous = verified[1]
  const revert = autoRevertReason(latest.detail)
  const dropped = previous !== undefined && previous.scoreAvg - latest.scoreAvg >= BOT_EVAL_DROP_ALERT

  if (latest.passed && !dropped && !revert) return null

  const reasons: string[] = []
  if (!latest.passed) {
    const percent = latest.maxScore > 0 ? (latest.scoreAvg / latest.maxScore) * 100 : 0
    reasons.push(
      `Evaluasi tidak lulus: skor rata-rata ${oneDecimal(latest.scoreAvg)} dari ${latest.maxScore} (${oneDecimal(percent)}%), ambang ${oneDecimal(VERIFIED_PASS_RATIO * 100)}%.`
    )
  }
  if (latest.fabricatedCount > 0) reasons.push(`${latest.fabricatedCount} klaim salah angka/tanggal/inklusi pada evaluasi ini.`)
  const unjudged = unjudgedCount(latest.detail)
  if (unjudged > 0) reasons.push(`${unjudged} soal tidak bisa dinilai (penilai atau jalur bot gagal), jadi evaluasi tidak boleh dianggap lulus.`)
  if (dropped) reasons.push(`Skor turun dari ${oneDecimal(previous.scoreAvg)} ke ${oneDecimal(latest.scoreAvg)}.`)
  if (revert) reasons.push(`botBrain dikembalikan ke legacy: ${revert}`)

  return {
    brain: latest.brain,
    at: latest.createdAt.toISOString(),
    scoreAvg: latest.scoreAvg,
    maxScore: latest.maxScore,
    previousScoreAvg: previous?.scoreAvg ?? null,
    passed: latest.passed,
    fabricatedCount: latest.fabricatedCount,
    revertedToLegacy: revert !== undefined,
    reasons,
  }
}

export async function collectDay(start: Date, end: Date, options: CollectOptions): Promise<CollectedDay> {
  const included = (phone: string | null) => !(options.excludeIndonesian && isIndonesianNumber(phone))
  const lookbackStart = new Date(end.getTime() - LOOKBACK_MS)
  const inDay = { gte: start, lt: end }

  const conversations = (
    await prisma.conversation.findMany({
      where: { isTest: false, mailAutomated: false, messages: { some: { createdAt: { gte: lookbackStart, lt: end } } } },
      select: { id: true, createdAt: true, pipelineStage: true, tripBrief: true, contact: { select: { name: true, phone: true } } },
    })
  ).filter((c) => included(c.contact.phone))
  const ids = conversations.map((c) => c.id)

  const todayCounts = ids.length
    ? await prisma.message.groupBy({
        by: ['conversationId', 'direction'],
        where: { conversationId: { in: ids }, createdAt: inDay },
        _count: { _all: true },
      })
    : []
  const countFor = (conversationId: string, direction: MessageDirection) =>
    todayCounts.find((row) => row.conversationId === conversationId && row.direction === direction)?._count._all ?? 0

  // Satu kueri id (tanpa memuat botTrace) untuk semua percakapan: kabar otomatis ditandai `automated`.
  const automated = await automatedMessageIds(ids, lookbackStart)
  const facts: ConversationFacts[] = []
  for (const conversation of conversations) {
    const latest = await prisma.message.findMany({
      where: { conversationId: conversation.id, createdAt: { lt: end } },
      orderBy: { createdAt: 'desc' },
      take: TRANSCRIPT_MAX_MESSAGES,
      select: { id: true, direction: true, sentBy: true, type: true, content: true, createdAt: true },
    })
    const messages = markAutomated([...latest].reverse(), automated)
    facts.push({
      conversationId: conversation.id,
      contactName: conversation.contact.name,
      pipelineStage: conversation.pipelineStage,
      createdAt: conversation.createdAt,
      tripBrief: summarizeTripBrief(conversation.tripBrief),
      messages,
      inboundToday: countFor(conversation.id, 'INBOUND'),
      outboundToday: countFor(conversation.id, 'OUTBOUND'),
    })
  }

  const [runs, allGaps, openGaps, evalRuns] = await Promise.all([
    prisma.botDecisionRun.findMany({
      where: { status: 'HANDOFF', startedAt: inDay },
      orderBy: { startedAt: 'asc' },
      select: { id: true, conversationId: true, startedAt: true, inboundText: true },
    }),
    prisma.knowledgeGapLog.findMany({
      where: { createdAt: inDay, conversation: { isTest: false } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        conversationId: true,
        messageId: true,
        topic: true,
        reason: true,
        messageText: true,
        conversation: { select: { contact: { select: { name: true, phone: true } } } },
      },
    }),
    // Diambil barisnya, bukan `count`, supaya saringan nomor Indonesia memakai fungsi yang sama.
    prisma.knowledgeGapLog.findMany({
      where: { resolvedAt: null, conversation: { isTest: false } },
      select: { conversation: { select: { contact: { select: { phone: true } } } } },
    }),
    // Run evaluasi terbaru sampai akhir hari: yang pertama dinilai, yang berikutnya jadi pembanding.
    prisma.botEvalRun.findMany({
      where: { createdAt: { lt: end } },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { brain: true, createdAt: true, scoreAvg: true, maxScore: true, passed: true, fabricatedCount: true, detail: true },
    }),
  ])

  // BotDecisionRun.conversationId bukan relasi, jadi `isTest` disaring lewat lookup terpisah.
  const runConversations = runs.length
    ? await prisma.conversation.findMany({
        where: { id: { in: [...new Set(runs.map((r) => r.conversationId))] } },
        select: { id: true, isTest: true, contact: { select: { name: true, phone: true } } },
      })
    : []
  const realRunIds = new Set(runConversations.filter((c) => !c.isTest && included(c.contact.phone)).map((c) => c.id))
  const gaps = allGaps.filter((g) => included(g.conversation.contact.phone))
  const openGapTotal = openGaps.filter((g) => included(g.conversation.contact.phone)).length

  const contactNames = new Map<string, string | null>()
  for (const c of runConversations) contactNames.set(c.id, c.contact.name)
  for (const c of conversations) contactNames.set(c.id, c.contact.name)

  return {
    start,
    end,
    conversations: facts,
    handoffRuns: runs.filter((r) => realRunIds.has(r.conversationId)),
    gaps: gaps.map((g) => ({
      id: g.id,
      conversationId: g.conversationId,
      messageId: g.messageId,
      contactName: g.conversation.contact.name,
      topic: g.topic,
      reason: g.reason,
      label: knowledgeGapLabel(g.reason),
      messageText: g.messageText,
    })),
    openGapTotal,
    botEval: summarizeBotEval(evalRuns, start, end),
    contactNames,
  }
}
