import { callLLM } from '@/lib/bot/llm'
import { enforceCustomerShortLinks } from '@/lib/bot/customer-short-links'

const MAX_SUGGESTIONS = 3

const SYSTEM =
  'Rewrite one customer-service reply into 2 alternative versions: one shorter and one warmer. ' +
  'ALL output strings MUST be in English, even when the customer message is Indonesian or another language. Never output Indonesian or any non-English translation. ' +
  'Do not change facts, numbers, prices, times, promises, or URLs, and do not add new information. ' +
  'Keep it friendly and natural for WhatsApp; *bold*, _italic_, emoji, and normal hyphen lists are allowed; never use an em dash or en dash. ' +
  'Return only a JSON array containing exactly 2 English strings.'

const INDONESIAN_MARKERS = /\b(?:anda|hanya|menyediakan|jadi|tidak|ada|untuk|termasuk|tiket|masuk|dan|dengan|mohon|maaf|kalau|tetapi|belum|bisa|yang|dari|halaman|tamu|sendiri)\b/i

function stripCodeFence(raw: string): string {
  return raw.trim().replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/, '')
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
  return [...new Set([baseReply, ...extras].map(enforceCustomerShortLinks))].slice(0, MAX_SUGGESTIONS)
}
