/**
 * Uji ulang draf Suggest pada pesan asli, satu perintah, tanpa menulis apa pun:
 *   npx tsx scripts/probe-drafts.ts [--n 12] [--days 14] [--ids path/ke/ids.txt]
 * Memanggil mesin balasan dalam mode draf (tidak menyimpan draf, pesan, atau catatan celah), merakit usulan, memilih gambar,
 * lalu memeriksa aturan yang sama untuk SEMUA pesan. Keluar dengan kode 1 bila ada pelanggaran yang lolos penjaga.
 * `--ids` = berkas teks berisi satu id pesan masuk per baris (kumpulan uji privat di luar repo).
 * Teks tamu hanya ditampilkan terpotong di terminal; jangan menempelkan keluaran ini ke tempat umum.
 */
import { readFileSync } from 'node:fs'
import { prisma } from '@/lib/db'
import { decideAndRespond } from '@/lib/bot/orchestrator'
import { replyFromDecision } from '@/lib/bot-control/simulator'
import { suggestionVariants } from '@/lib/inbox/suggestion-variants'
import { chooseInfographicForDraft } from '@/lib/bot/infographics/draft'
import { findViolations, guardReply } from '@/lib/bot/draft-guard'

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const words = (t: string) => t.split(/\s+/).filter(Boolean).length
const INDONESIAN = /\b(?:anda|tidak|untuk|dengan|yang|bisa|mohon|terima kasih)\b/i

type Row = { id: string; conversationId: string; content: string | null; createdAt: Date }

async function pickMessages(): Promise<Row[]> {
  const select = { id: true, conversationId: true, content: true, createdAt: true }
  const idsPath = arg('ids', '')
  if (idsPath) {
    const ids = readFileSync(idsPath, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
    return prisma.message.findMany({ where: { id: { in: ids }, direction: 'INBOUND' }, select })
  }
  const since = new Date(Date.now() - Number(arg('days', '14')) * 864e5)
  const rows = await prisma.message.findMany({
    where: { direction: 'INBOUND', type: 'text', createdAt: { gte: since }, conversation: { isTest: false } },
    orderBy: { createdAt: 'desc' },
    take: 600,
    select,
  })
  const seen = new Set<string>()
  const picks: Row[] = []
  for (const m of rows) {
    if (seen.has(m.conversationId) || !m.content || m.content.length < 15 || m.content.length > 900) continue
    // Pesan Indonesia tidak masuk balasan otomatis (ditangani manusia): tidak diuji.
    if (INDONESIAN.test(m.content)) continue
    seen.add(m.conversationId)
    picks.push(m)
    if (picks.length >= Number(arg('n', '12'))) break
  }
  return picks
}

async function main() {
  const rows = await pickMessages()
  let failed = 0
  let caught = 0
  for (const [i, m] of rows.entries()) {
    const inbound = m.content ?? ''
    const problems: string[] = []
    let note = ''
    try {
      const decision = await decideAndRespond(m.conversationId, inbound, undefined, { draft: { historyBefore: m.createdAt, knowledgeGaps: [] } })
      const raw = replyFromDecision(decision)
      if (!raw || decision.mode === 'handoff') {
        note = `${decision.mode} (tanpa balasan)`
      } else {
        const guarded = guardReply(raw, inbound)
        caught += guarded.removed.length
        // Setelah penjaga, tidak boleh ada pelanggaran. Pengecualian: seluruh kalimat isi kena, teks asli dipertahankan.
        if (!guarded.keptOriginal) for (const v of findViolations(guarded.text, inbound)) problems.push(`${v.kind}: ${v.sentence.slice(0, 80)}`)
        if (guarded.keptOriginal) problems.push('semua kalimat isi melanggar (teks asli dipertahankan, staf perlu menulis ulang)')
        if (/[—–]/.test(guarded.text)) problems.push('ada em/en dash')
        if (INDONESIAN.test(guarded.text)) problems.push('ada kata Indonesia di balasan')
        if (words(guarded.text) > 120) problems.push(`terlalu panjang (${words(guarded.text)} kata, batas probe 120)`)
        const variants = await suggestionVariants(guarded.text, inbound)
        if (new Set(variants.map((v) => v.replace(/\s+/g, ' ').toLowerCase())).size !== variants.length) problems.push('usulan kembar')
        for (const v of variants.slice(1)) {
          if (words(v) >= words(guarded.text)) problems.push('usulan tidak lebih pendek dari balasan lengkap')
          const bare = v.replace(/https?:\/\/\S+/g, '').trim()
          if (words(bare) < 8) problems.push(`usulan terlalu tipis: "${bare.slice(0, 40)}"`)
          if (findViolations(v, inbound).length > 0) problems.push('usulan melanggar aturan')
        }
        const img = await chooseInfographicForDraft(m.conversationId, inbound)
        note = `${decision.mode}, ${words(guarded.text)} kata, ${variants.length} usulan, gambar ${img?.id ?? '-'}, dibuang penjaga ${guarded.removed.length}`
      }
    } catch (error) {
      problems.push(`error: ${(error as Error).message}`)
    }
    if (problems.length > 0) failed++
    console.log(`${problems.length === 0 ? 'LULUS ' : 'GAGAL '} #${i + 1} ${note}`)
    if (problems.length > 0) {
      console.log(`       tamu: ${inbound.replace(/\s+/g, ' ').slice(0, 120)}`)
      for (const p of problems) console.log(`       - ${p}`)
    }
  }
  console.log(`\nRingkas: ${rows.length - failed}/${rows.length} lulus; ${caught} kalimat ditangkap penjaga (tidak sampai ke staf).`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(2)
})
