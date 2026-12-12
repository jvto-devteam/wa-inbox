/**
 * Sambungan pemilih infografik ke draft mode Suggest.
 *
 * Pilihan disimpan di dalam `MessageDraft.decision` (JSON) pada kunci `infographic`, tanpa migrasi.
 * Mati bawaan: hanya aktif bila env INFOGRAPHICS_ENABLED=1. Tidak ada fungsi di sini yang mengirim
 * apa pun ke tamu; pengiriman terjadi di `sendDraft`, dan hanya setelah staf menekan kirim.
 */
import { prisma } from '@/lib/db'
import { infographicUrl, loadInfographics, type InfographicEntry } from './library'
import { selectInfographic, type InfographicBooking } from './select'

export type StoredInfographic = { id: string; reason: string; dismissed?: boolean }

/** Bentuk untuk UI kartu draft. */
export type DraftInfographic = { id: string; judul: string; url: string; reason: string; dismissed: boolean }

export function infographicsEnabled(): boolean {
  return process.env.INFOGRAPHICS_ENABLED === '1'
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function readStoredInfographic(decision: unknown): StoredInfographic | null {
  if (!isRecord(decision) || !isRecord(decision.infographic)) return null
  const { id, reason, dismissed } = decision.infographic
  if (typeof id !== 'string' || typeof reason !== 'string') return null
  return { id, reason, dismissed: dismissed === true }
}

/** Tanpa data booking sama sekali = calon tamu (null). Selain itu saluran/pax/hotel dibaca dari booking. */
export function bookingForInfographics(conversation: { orderChannel: string | null; bookingData: unknown }): InfographicBooking {
  const data = isRecord(conversation.bookingData) ? conversation.bookingData : null
  if (!data && !conversation.orderChannel) return null
  const channel = conversation.orderChannel ?? (typeof data?.orderChannel === 'string' ? data.orderChannel : null)
  const pax = typeof data?.total_pax === 'number' ? data.total_pax : null
  const hotels = Array.isArray(data?.hotels)
    ? data.hotels.flatMap((h) => (isRecord(h) && typeof h.hotel === 'string' ? [h.hotel] : []))
    : []
  return { orderChannel: channel, totalPax: pax, hotels }
}

/** Gambar yang sudah pernah benar-benar terkirim di percakapan ini tidak dikirim lagi. */
async function sentInfographicIds(conversationId: string): Promise<Set<string>> {
  const drafts = await prisma.messageDraft.findMany({ where: { conversationId, sentAt: { not: null } }, select: { decision: true } })
  const ids = new Set<string>()
  for (const { decision } of drafts) {
    const stored = readStoredInfographic(decision)
    if (stored && !stored.dismissed) ids.add(stored.id)
  }
  return ids
}

/** Pilihan untuk satu pesan tamu, atau null. Tidak pernah melempar: gagal = tanpa gambar. */
export async function chooseInfographicForDraft(conversationId: string, inboundText: string): Promise<StoredInfographic | null> {
  if (!infographicsEnabled()) return null
  try {
    const conversation = await prisma.conversation.findUnique({ where: { id: conversationId }, select: { orderChannel: true, bookingData: true } })
    if (!conversation) return null
    const outcome = selectInfographic(inboundText, bookingForInfographics(conversation), loadInfographics())
    if (!outcome.pick) return null
    if ((await sentInfographicIds(conversationId)).has(outcome.pick.id)) return null
    return { id: outcome.pick.id, reason: outcome.reason }
  } catch (error) {
    console.error('chooseInfographicForDraft gagal (draft tetap tanpa gambar)', { conversationId, error })
    return null
  }
}

export function findInfographic(id: string): InfographicEntry | null {
  return loadInfographics().find((e) => e.id === id && e.status === 'siap') ?? null
}

export function draftInfographicView(stored: StoredInfographic | null): DraftInfographic | null {
  if (!stored) return null
  const entry = findInfographic(stored.id)
  if (!entry) return null
  return { id: entry.id, judul: entry.judul, url: infographicUrl(entry), reason: stored.reason, dismissed: stored.dismissed === true }
}
