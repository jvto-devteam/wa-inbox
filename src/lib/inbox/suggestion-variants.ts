import { callLLM } from '@/lib/bot/llm'
import { enforceCustomerShortLinks } from '@/lib/bot/customer-short-links'

const MAX_SUGGESTIONS = 3

const SYSTEM =
  'Rewrite one customer-service reply into 2 alternative versions, in this order: (1) a SHORT version of at most 45 words that keeps the answer, the price and the link and drops the extras, and (2) a WARMER version of about the same length with one friendly emoji. ' +
  'Keep short paragraphs separated by a blank line and keep *bold* on key facts; it must read like a person, not a chatbot. ' +
  'ALL output strings MUST be in English, even when the customer message is Indonesian or another language. Never output Indonesian or any non-English translation. ' +
  'Do not change facts, numbers, prices, times, promises, or URLs, and do not add new information. ' +
  'Keep it friendly and natural for WhatsApp; *bold*, _italic_, emoji, and normal hyphen lists are allowed; never use an em dash or en dash. ' +
  'Return only a JSON array containing exactly 2 English strings.'

const INDONESIAN_MARKERS = /\b(?:anda|hanya|menyediakan|jadi|tidak|ada|untuk|termasuk|tiket|masuk|dan|dengan|mohon|maaf|kalau|tetapi|belum|bisa|yang|dari|halaman|tamu|sendiri)\b/i

function stripCodeFence(raw: string): string {
  return raw.trim().replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/, '')
}

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length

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
  // Varian pertama harus benar-benar lebih pendek dan tidak membawa angka/tautan baru; kalau tidak, dibuang
  // supaya picker tidak berisi dua salinan yang sama panjang. Balasan pendek (<25 kata) tidak diperiksa.
  const baseWords = wordCount(baseReply)
  const [short, ...rest] = extras
  const shortOk =
    short !== undefined && (baseWords < 25 || (wordCount(short) <= baseWords * 0.7 && onlyKnownTokens(short, baseReply)))
  const candidates = [baseReply, ...(short === undefined || shortOk ? [short] : []), ...rest].filter((v): v is string => v !== undefined)
  const seen = new Set<string>()
  const unique = candidates
    .map(enforceCustomerShortLinks)
    .filter((v) => {
      const key = v.replace(/\s+/g, ' ').trim().toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  return unique.slice(0, MAX_SUGGESTIONS)
}
