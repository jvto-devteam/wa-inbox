import { callLLM } from '@/lib/bot/llm'
import { enforceCustomerShortLinks } from '@/lib/bot/customer-short-links'

const MAX_SUGGESTIONS = 3

const SYSTEM =
  'Kamu menulis ulang satu balasan customer service menjadi 2 versi lain: satu lebih singkat, satu lebih hangat. ' +
  'Aturan: jangan mengubah fakta, angka, harga, jam, atau janji; jangan menambah informasi baru; pakai bahasa yang sama dengan balasan asli. ' +
  'Tetap ramah dan natural untuk WhatsApp; boleh memakai *bold*, _italic_, emoji, dan list dengan tanda minus biasa; jangan memakai em dash atau en dash. ' +
  'Balas hanya JSON array berisi 2 string.'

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
    ? variants.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean)
    : []
  return [...new Set([baseReply, ...extras].map(enforceCustomerShortLinks))].slice(0, MAX_SUGGESTIONS)
}
