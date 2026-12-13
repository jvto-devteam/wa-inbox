import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/bot/llm', () => ({ callLLM: vi.fn() }))
vi.mock('@/lib/inbox/message-draft', () => ({ generateDraft: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ broadcast: vi.fn() }))
vi.mock('@/lib/send', () => ({ sendMessage: vi.fn() }))

import { prisma } from '@/lib/db'
import { callLLM } from '@/lib/bot/llm'
import { generateDraft } from '@/lib/inbox/message-draft'
import { broadcast } from '@/lib/realtime'
import { sendMessage } from '@/lib/send'
import { generateSuggestionsForLatest } from './suggestions'
import { suggestionVariants } from './suggestion-variants'

const db = prisma as unknown as DeepMockProxy<PrismaClient>

beforeEach(() => {
  mockReset(db)
  vi.mocked(callLLM).mockReset()
  vi.mocked(generateDraft).mockReset()
  vi.mocked(broadcast).mockReset()
})

describe('suggestionVariants', () => {
  const ZOE =
    'Hi Zoë! 😊 Yes, that tour fits your plan: *3 Day Tumpak Sewu Waterfall & Bromo Explorer from Surabaya*, 9 to 11 January 2027, two nights, pickup in Surabaya on 9 January and drop-off in Surabaya on 11 January, with Tumpak Sewu and the Bromo sunrise.\n\n' +
    'All JVTO tours are private, so there are no shared group tours to join.\n\n' +
    'For 1 guest the price is *IDR 6,300,000 total* (deposit IDR 1,260,000). Included: private transport with driver-guide, hotel accommodation with breakfast, entrance fees and the Bromo 4WD jeep.\n\n' +
    'https://jvto.me/sub/tumpak-bromo-3d2n'

  it('balasan pendek tidak dipecah', async () => {
    expect(await suggestionVariants('Hi! Yes, it is private.', 'q')).toEqual(['Hi! Yes, it is private.'])
  })

  it('menyusun 4 usulan beda isi dari kalimat balasan itu sendiri', async () => {
    const [full, short, route, price] = await suggestionVariants(ZOE, 'q')
    expect(full).toBe(ZOE)
    // Setiap usulan menyapa dan menjawab pertanyaan utama (tur privat).
    for (const v of [short, route, price]) {
      expect(v).toMatch(/^Hi Zoë! 😊/)
      expect(v).toContain('no shared group tours')
      expect(v).toContain('https://jvto.me/sub/tumpak-bromo-3d2n')
    }
    // Ringkas: harga tanpa deposit dan tanpa daftar included.
    expect(short).toContain('IDR 6,300,000')
    expect(short).not.toMatch(/deposit|Included/i)
    // Fokus rute: rute dan included, tanpa harga/deposit.
    expect(route).toContain('pickup in Surabaya')
    expect(route).toContain('Included:')
    expect(route).not.toMatch(/IDR|deposit/i)
    // Fokus harga: harga dan deposit, tanpa rute.
    expect(price).toContain('IDR 6,300,000')
    expect(price).toContain('deposit IDR 1,260,000')
    expect(price).not.toMatch(/pickup/i)
  })

  it('tidak pernah menulis kata atau angka baru', async () => {
    const baseTokens = new Set(ZOE.toLowerCase().match(/[\p{L}\p{N}]+/gu))
    for (const v of await suggestionVariants(ZOE, 'q')) {
      for (const token of v.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) expect(baseTokens.has(token)).toBe(true)
    }
  })

  it('semua varian lebih pendek dari balasan lengkap dan tidak ada yang kembar', async () => {
    const variants = await suggestionVariants(ZOE, 'q')
    expect(variants.length).toBeGreaterThanOrEqual(3)
    expect(new Set(variants.map((v) => v.replace(/\s+/g, ' '))).size).toBe(variants.length)
    for (const v of variants.slice(1)) expect(v.split(/\s+/).length).toBeLessThan(ZOE.split(/\s+/).length)
  })

  it('kalimat jawaban pertama selalu ikut walau memuat kata rute; varian tipis dibuang', async () => {
    const reply =
      'Hi! *Yes, we can arrange a stop in Malang on Day 1* as long as it fits the route and timing.\nSince the tour is private, extra stops are flexible and the price stays the same for your group of two guests.\nYour booking details are here: https://jvto.me/b/abc'
    const variants = await suggestionVariants(reply, 'q')
    for (const v of variants) expect(v).toContain('Yes, we can arrange a stop in Malang')
    for (const v of variants) expect(v.replace(/https?:\/\/\S+/g, '').split(/\s+/).filter(Boolean).length).toBeGreaterThan(8)
    const thin = 'Hi Tom! Got it, the address is noted as your pickup point for the trip with us, thank you very much for sending it over today.\nPlease also send us your pickup time preference and we will confirm everything soon.\nhttps://jvto.me/b/xyz'
    for (const v of await suggestionVariants(thin, 'q')) expect(v).not.toBe('Hi Tom! https://jvto.me/b/xyz')
  })
  it('tanpa deposit di balasan: ringkas dan fokus harga tidak menjadi salinan', async () => {
    const noDeposit =
      'Hi Zoë! 😊 Yes, that tour fits your plan: *3 Day Tumpak Sewu Waterfall & Bromo Explorer*, 9 to 11 January 2027, two nights, pickup in Surabaya and drop-off in Surabaya, with Tumpak Sewu and the Bromo sunrise.\n\nAll JVTO tours are private, so there are no shared group tours.\n\nFor 1 guest the price is *IDR 6,300,000 total*. Included: private transport with driver-guide, hotel accommodation with breakfast and entrance fees.\n\nhttps://jvto.me/sub/tumpak-bromo-3d2n'
    const variants = await suggestionVariants(noDeposit, 'q')
    expect(new Set(variants).size).toBe(variants.length)
    expect(variants.length).toBeGreaterThanOrEqual(3)
  })
})

describe('generateSuggestionsForLatest', () => {
  beforeEach(() => db.message.findFirst.mockResolvedValue({ id: 'm1' } as never))

  it('membuat draft untuk pesan masuk terakhir lalu memberi tahu UI', async () => {
    vi.mocked(generateDraft).mockResolvedValue({ mode: 'faq' } as never)
    await generateSuggestionsForLatest('c1')
    expect(generateDraft).toHaveBeenCalledWith({ conversationId: 'c1', messageId: 'm1', accountId: null, ifAbsent: true })
    expect(broadcast).toHaveBeenCalledWith({ type: 'draft.ready', conversationId: 'c1', messageId: 'm1' })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('handoff: pindah ke MANUAL, alert seperti jalur bot, tanpa mengirim', async () => {
    vi.mocked(generateDraft).mockResolvedValue({ mode: 'handoff' } as never)
    db.conversation.update.mockResolvedValue({ contact: { name: 'Budi' } } as never)
    await generateSuggestionsForLatest('c1')
    expect(db.conversation.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { replyMode: 'MANUAL' }, select: { contact: { select: { name: true } } } })
    expect(broadcast).toHaveBeenCalledWith({ type: 'handoff.alert', conversationId: 'c1', contactName: 'Budi' })
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('tanpa pesan teks masuk: diam', async () => {
    db.message.findFirst.mockResolvedValue(null)
    await generateSuggestionsForLatest('c1')
    expect(generateDraft).not.toHaveBeenCalled()
  })
})
