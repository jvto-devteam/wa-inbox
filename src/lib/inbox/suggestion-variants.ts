import { enforceCustomerShortLinks } from '@/lib/bot/customer-short-links'

const MAX_SUGGESTIONS = 4
/** Di bawah ini balasan sudah ringkas: tidak ada yang perlu dipecah. */
const MIN_WORDS_TO_SPLIT = 25

const GREETING = /^(?:hi|hello|hey)\b[^!.\n]*!(?:\s*\p{Extended_Pictographic}️?)?\s*/iu
const LINK = /https?:\/\//i
const PRICE = /\b(?:IDR|Rp\.?|USD)\s?\d|\$\s?\d|\bdeposit\b/i
const DEPOSIT_PAREN = /\s*\([^)]*\bdeposit\b[^)]*\)/gi
const INCLUDED = /\b(?:included?|includes|including|covering|covers)\b/i
const ROUTE = /\b(?:pick-?up|drop-?off|sunrise|nights?|itinerary|route|hotels?|accommodation|days?|january|february|march|april|june|july|august|september|october|november|december)\b/i

type Kind = 'link' | 'price' | 'included' | 'route' | 'answer'
type Piece = { kind: Kind; text: string; para: number }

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

function kindOf(sentence: string): Kind {
  if (LINK.test(sentence)) return 'link'
  if (PRICE.test(sentence)) return 'price'
  if (INCLUDED.test(sentence)) return 'included'
  if (ROUTE.test(sentence)) return 'route'
  return 'answer'
}

/** Memecah balasan terverifikasi menjadi kalimat utuh (tidak ada kata yang diubah) beserta jenisnya. */
function splitReply(reply: string): { greeting: string; pieces: Piece[] } {
  const body = reply.trim()
  const greeting = body.match(GREETING)?.[0].trim() ?? ''
  const rest = body.slice(greeting.length).trim()
  const pieces: Piece[] = rest
    .split(/\n\s*\n/)
    .flatMap((paragraph, para) =>
      paragraph
        .split(/\n+/)
        .flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z*_0-9])/))
        .map((t) => t.trim())
        .filter(Boolean)
        .map((text) => ({ kind: kindOf(text), text, para }))
    )
  // Aturan penulis: kalimat pertama setelah sapaan adalah jawaban langsung. Ia ikut di setiap varian,
  // apa pun kata di dalamnya (rute, tanggal, harga), supaya tidak ada usulan yang kehilangan jawabannya.
  const first = pieces.find((p) => p.kind !== 'link')
  // Hanya bila singkat (<= 30 kata) atau tak ada kalimat jawaban lain: kalimat pertama yang panjang berisi rincian rute
  // dan memang harus bisa dilepas dari varian ringkas.
  if (first && (wordCount(first.text) <= 30 || !pieces.some((p) => p !== first && p.kind === 'answer'))) first.kind = 'answer'
  return { greeting, pieces }
}

/** Varian yang hanya sapaan + satu kalimat + tautan terlalu tipis untuk jadi pilihan. */
function hasEnoughContent(text: string): boolean {
  const body = text.replace(GREETING, '').replace(/https?:\/\/\S+/g, '')
  const sentences = body.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0)
  return sentences.length >= 2 || wordCount(body) >= 20
}

/** Susun varian dengan urutan dan paragraf asli; hanya kalimat berjenis `kinds` yang ikut, sapaan di depan. */
function assemble(greeting: string, pieces: Piece[], kinds: Kind[], opts: { stripDeposit?: boolean } = {}): string | null {
  const paragraphs = new Map<number, string[]>()
  for (const piece of pieces) {
    if (!kinds.includes(piece.kind)) continue
    const text = opts.stripDeposit && piece.kind === 'price' ? piece.text.replace(DEPOSIT_PAREN, '') : piece.text
    // Kalau deposit masih tersisa di kalimat yang harus bebas deposit, kalimat itu dilewati utuh.
    if (opts.stripDeposit && /\bdeposit\b/i.test(text)) continue
    paragraphs.set(piece.para, [...(paragraphs.get(piece.para) ?? []), text])
  }
  const blocks = [...paragraphs.entries()].sort(([x], [y]) => x - y).map(([, sentences]) => sentences.join(' '))
  if (greeting) blocks[0] = blocks[0] ? `${greeting} ${blocks[0]}` : greeting
  const out = blocks.join('\n\n').trim()
  return out || null
}

/**
 * 1–4 pilihan balasan, disusun dari kalimat balasan terverifikasi itu sendiri (tanpa model, tanpa fakta baru):
 * lengkap, ringkas (tanpa deposit dan rincian), fokus rute (tanpa harga), fokus harga (dengan deposit).
 * Setiap varian memuat sapaan dan jawaban utama; varian yang tidak lebih pendek atau nyaris sama dibuang.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- tanda tangan dipertahankan untuk pemanggil lama
export async function suggestionVariants(baseReply: string, _inboundText?: string): Promise<string[]> {
  const base = baseReply.trim()
  const kept: string[] = [base]
  const baseWords = wordCount(base)
  if (baseWords >= MIN_WORDS_TO_SPLIT) {
    const { greeting, pieces } = splitReply(base)
    const candidates: Array<{ text: string | null; maxRatio: number }> = [
      { text: assemble(greeting, pieces, ['answer', 'price', 'link'], { stripDeposit: true }), maxRatio: 0.7 },
      { text: assemble(greeting, pieces, ['answer', 'route', 'included', 'link']), maxRatio: 0.9 },
      { text: assemble(greeting, pieces, ['answer', 'price', 'link']), maxRatio: 0.9 },
    ]
    for (const { text, maxRatio } of candidates) {
      if (!text) continue
      if (wordCount(text) > baseWords * maxRatio) continue
      if (!hasEnoughContent(text)) continue
      if (kept.some((other) => similarity(text, other) >= 0.97)) continue
      kept.push(text)
    }
  }
  return [...new Set(kept.map(enforceCustomerShortLinks))].slice(0, MAX_SUGGESTIONS)
}
