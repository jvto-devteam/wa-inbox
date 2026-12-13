import { callLLM } from '@/lib/bot/llm'
import { enforceCustomerShortLinks } from '@/lib/bot/customer-short-links'

const MAX_SUGGESTIONS = 4

const SYSTEM =
  'Rewrite one customer-service reply into 3 alternative versions that clearly differ in WHICH points they cover, not only in wording. In this order: ' +
  '(1) SHORT: at most 45 words, only the direct answer, the total price and the link; no deposit and no list of inclusions. ' +
  '(2) ROUTE-FOCUSED: at most 60 words, starts by confirming the route, places, dates and nights, says what is included, and ends with the link; no price and no deposit. ' +
  '(3) PRICE-FOCUSED: at most 60 words, starts with the total price, the deposit and how to book (the link), and mentions the route in one short clause; include one friendly emoji. ' +
  'Every version must stay short and easy to read on WhatsApp: never longer than 60 words and never longer than the original reply. ' +
  'Every version, even the shortest, must open with a short greeting that uses the customer first name (copy it from the original reply when it has one) and must answer the customer\'s main question from their message (for example "is there a shared tour?") in one short sentence, using the original reply wording. ' +
  'Keep one friendly emoji in the greeting or at the end of at least two versions. ' +
  'Use only points that exist in the original reply; if a point is not in it, leave it out of every version. ' +
  'Keep short paragraphs separated by a blank line and keep *bold* on key facts; it must read like a person, not a chatbot. ' +
  'ALL output strings MUST be in English, even when the customer message is Indonesian or another language. Never output Indonesian or any non-English translation. ' +
  'Do not change facts, numbers, prices, times, promises, or URLs, and do not add new information. ' +
  'Keep it friendly and natural for WhatsApp; *bold*, _italic_, emoji, and normal hyphen lists are allowed; never use an em dash or en dash. ' +
  'Return only a JSON array containing exactly 3 English strings.'

const INDONESIAN_MARKERS = /\b(?:anda|hanya|menyediakan|jadi|tidak|ada|untuk|termasuk|tiket|masuk|dan|dengan|mohon|maaf|kalau|tetapi|belum|bisa|yang|dari|halaman|tamu|sendiri)\b/i

function stripCodeFence(raw: string): string {
  return raw.trim().replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/, '')
}

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length

/** Kemiripan kata (Jaccard) 0..1 antara dua teks. */
function similarity(a: string, b: string): number {
  const words = (t: string) => new Set(t.toLowerCase().match(/[a-z0-9]+/g) ?? [])
  const wa = words(a)
  const wb = words(b)
  const shared = [...wa].filter((w) => wb.has(w)).length
  const union = wa.size + wb.size - shared
  return union === 0 ? 1 : shared / union
}

/** Setiap angka dan tautan di varian sudah ada di balasan dasar (tidak ada fakta baru). */
function onlyKnownTokens(variant: string, base: string): boolean {
  const tokens = variant.match(/https?:\/\/\S+|\d[\d.,]*/g) ?? []
  return tokens.every((t) => base.includes(t.replace(/[.,]+$/, '')))
}

/** 1–3 pilihan balasan. Elemen pertama selalu balasan dasar; kegagalan model tidak pernah menggagalkan draft. */
export async function suggestionVariants(baseReply: string, inboundText: string): Promise<string[]> {
  let variants: unknown = []
  try {
    const raw = await callLLM(`Pesan pelanggan:\n${inboundText}\n\nBalasan asli:\n${baseReply}`, { system: SYSTEM })
    variants = JSON.parse(stripCodeFence(raw))
  } catch (error) {
    console.warn('suggestionVariants gagal', { error })
  }
  const extras = Array.isArray(variants)
    ? variants
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter((v) => Boolean(v) && !INDONESIAN_MARKERS.test(v))
    : []
  // Varian pertama harus benar-benar lebih pendek; semua varian tidak boleh membawa angka/tautan baru dan tidak boleh
  // nyaris sama dengan pilihan lain (isinya harus beda titik berat). Balasan pendek (<25 kata) tidak diperiksa.
  const baseWords = wordCount(baseReply)
  const skipChecks = baseWords < 25
  const kept: string[] = [baseReply]
  extras.forEach((variant, index) => {
    if (skipChecks) {
      kept.push(variant)
      return
    }
    if (index === 0 && wordCount(variant) > baseWords * 0.7) return
    if (wordCount(variant) > Math.min(60, baseWords)) return
    if (!onlyKnownTokens(variant, baseReply)) return
    if (kept.some((other) => similarity(variant, other) >= 0.8)) return
    kept.push(variant)
  })
  const seen = new Set<string>()
  const unique = kept
    .map(enforceCustomerShortLinks)
    .filter((v) => {
      const key = v.replace(/\s+/g, ' ').trim().toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  return unique.slice(0, MAX_SUGGESTIONS)
}
