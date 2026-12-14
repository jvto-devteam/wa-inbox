/**
 * Memilih SATU infografik yang pantas melengkapi balasan teks, atau tidak satu pun.
 *
 * Murni dan deterministik: tanpa jaringan, tanpa AI, tanpa tulis DB. Prinsipnya "ragu = tanpa
 * gambar" — gambar yang salah konteks lebih buruk daripada tanpa gambar, sedangkan balasan teks
 * tetap menjawab pertanyaan tamu apa pun hasil pemilihan ini.
 *
 * Urutan: (1) gerbang pesan, (2) saring saluran + status + syarat booking, (3) cocokkan pemicu,
 * (4) aturan kendaraan menurut jumlah tamu, (5) tepat satu kandidat, selain itu tanpa gambar.
 */
import { isPleasantryOnly } from '@/lib/bot/verified/intent'
import type { InfographicEntry } from './library'

export type InfographicBooking = {
  orderChannel?: string | null
  totalPax?: number | null
  hotels?: string[]
} | null

export type InfographicOutcome = { pick: InfographicEntry | null; reason: string; candidates: string[] }

/** Komplain, tawar harga, dan kabar pembayaran bukan pertanyaan informasi: jangan dilampiri gambar. */
const NOT_AN_INFO_QUESTION: Array<[string, RegExp]> = [
  ['komplain', /\b(complain|complaint|scam|fraud|terrible|awful|unacceptable|angry|disappointed|not happy|kecewa|komplain|penipuan|tipu)\b/i],
  ['tawar harga', /\b(discount|cheaper|lower (the )?price|best price|negotiat\w*|diskon|murah(in)?|nego)\b/i],
  ['kabar pembayaran', /\b(already paid|i('| ha)?ve paid|just paid|sent (the |my )?(payment|money|deposit)|payment (proof|receipt)|transfer(red)? (done|proof)|sudah (bayar|transfer)|bukti (bayar|transfer))\b/i],
]

/** Jumlah tamu -> gambar kendaraan (aturan_kendaraan di manifest). Di luar rentang jelas = ringkasan. */
function vehicleIdForPax(pax: number): string | null {
  if (pax >= 1 && pax <= 3) return 'vehicle-mpv-semua'
  if (pax >= 4 && pax <= 9) return 'vehicle-hiace-semua'
  if (pax >= 12 && pax <= 18) return 'vehicle-hiace-semua'
  return null
}

const test = (pattern: string, text: string): boolean => {
  try {
    return new RegExp(pattern, 'i').test(text)
  } catch {
    return false
  }
}

function allowedChannels(booking: InfographicBooking): string[] {
  // Tanpa booking = calon tamu JVTO (keputusan owner 2026-12-12).
  if (!booking) return ['JVTO', 'SEMUA']
  const channel = (booking?.orderChannel ?? '').toUpperCase()
  if (channel === 'KLOOK') return ['KLOOK', 'SEMUA']
  if (channel === 'JVTO') return ['JVTO', 'SEMUA']
  return ['SEMUA'] // sudah ada booking tetapi saluran tak dikenal: hanya gambar yang aman untuk semua
}

const none = (reason: string, candidates: string[] = []): InfographicOutcome => ({ pick: null, reason, candidates })

export function selectInfographic(text: string, booking: InfographicBooking, entries: InfographicEntry[]): InfographicOutcome {
  const message = text.trim()
  if (message.length < 6) return none('pesan terlalu pendek')
  if (isPleasantryOnly(message)) return none('sapaan/terima kasih')
  // Pesan dengan dua pertanyaan atau lebih: satu gambar hanya membahas satu poin, jadi tidak ada gambar.
  if ((message.match(/\?/g) ?? []).length >= 2) return none('lebih dari satu pertanyaan')
  for (const [label, pattern] of NOT_AN_INFO_QUESTION) if (pattern.test(message)) return none(`bukan pertanyaan informasi: ${label}`)

  const channels = allowedChannels(booking)
  const hotelsInBooking = (booking?.hotels ?? []).map((h) => h.toLowerCase())
  const usable = entries.filter((e) => e.status === 'siap' && channels.includes(e.saluran))

  // Hotel: ada kata lokasi di pesan? Bila tidak ada, hotel boleh dipakai hanya jika tidak ambigu (lihat bawah).
  const mentionsAnyHotelPlace = usable.some((e) => (e.pemicu.kata_lokasi ?? []).some((w) => test(`\\b${w}\\b`, message)))

  const matched = usable.filter((e) => {
    const t = e.pemicu
    if (t.kendaraan_pilih) return false
    if (t.hanya_tanpa_booking && booking) return false
    if (!t.wajib.every((p) => test(p, message))) return false
    if (t.salah_satu.length > 0 && !t.salah_satu.some((p) => test(p, message))) return false
    if (t.tolak.some((p) => test(p, message))) return false
    if (t.kunci_hotel) {
      if (!hotelsInBooking.some((h) => h.includes(t.kunci_hotel as string))) return false
      const placeInText = (t.kata_lokasi ?? []).some((w) => test(`\\b${w}\\b`, message))
      if (mentionsAnyHotelPlace && !placeInText) return false
    }
    return true
  })
  if (matched.length === 0) return none('tidak ada gambar yang cocok')

  // Lebih dari satu gambar cocok = pesan memuat beberapa maksud: tanpa gambar, teks yang menjawab.
  const candidates = matched.map((e) => e.id)
  if (matched.length > 1) return none('maksud ambigu: lebih dari satu gambar cocok', candidates)
  const top = matched[0]

  // Ringkasan kendaraan -> satu kendaraan yang sesuai jumlah tamu (bila booking tahu).
  if (top.pemicu.kendaraan && booking?.totalPax) {
    const id = vehicleIdForPax(booking.totalPax)
    const specific = id ? usable.find((e) => e.id === id) : undefined
    if (specific) return { pick: specific, reason: `kendaraan menurut ${booking.totalPax} tamu`, candidates }
  }
  return { pick: top, reason: 'cocok jelas', candidates }
}
