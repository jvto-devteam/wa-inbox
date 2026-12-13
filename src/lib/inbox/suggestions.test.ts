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
  it('baseReply selalu pertama, lalu variasi dari model', async () => {
    vi.mocked(callLLM).mockResolvedValue('```json\n["B","C"]\n```')
    expect(await suggestionVariants('A', 'halo')).toEqual(['A', 'B', 'C'])
  })
  it('model rusak atau melempar: tinggal baseReply', async () => {
    vi.mocked(callLLM).mockResolvedValue('bukan json')
    expect(await suggestionVariants('A', 'halo')).toEqual(['A'])
    vi.mocked(callLLM).mockRejectedValue(new Error('mati'))
    expect(await suggestionVariants('A', 'halo')).toEqual(['A'])
  })
  it('maksimal 4, tanpa kosong dan duplikat', async () => {
    vi.mocked(callLLM).mockResolvedValue('["A","","  ",7,"B","C","D","E"]')
    expect(await suggestionVariants('A', 'halo')).toEqual(['A', 'B', 'C', 'D'])
  })
  it('prompt memuat balasan dasar dan larangan mengubah fakta', async () => {
    vi.mocked(callLLM).mockResolvedValue('[]')
    await suggestionVariants('Harga Rp 1.500.000', 'berapa?')
    expect(vi.mocked(callLLM).mock.calls[0][0]).toContain('Harga Rp 1.500.000')
    expect(vi.mocked(callLLM).mock.calls[0][1]?.system).toContain('Do not change facts, numbers, prices, times')
    expect(vi.mocked(callLLM).mock.calls[0][1]?.system).toContain('ALL output strings MUST be in English')
  })

  it('varian pendek yang tidak lebih pendek atau menambah angka baru dibuang; salinan beda spasi dianggap duplikat', async () => {
    const base = 'Hi Zoe, this tour is *IDR 6,300,000* for 1 guest with a private vehicle, driver guide, hotel with breakfast, all entrance fees and the private jeep at Bromo, and you can book on our website now https://jvto.me/x today.'
    vi.mocked(callLLM).mockResolvedValue(JSON.stringify([base.replace(/ /g, '  '), 'Warm hello Zoe 😊 this tour is IDR 6,300,000 for 1 guest, and booking is easy on our website.']))
    expect(await suggestionVariants(base, 'price?')).toEqual([base, 'Warm hello Zoe 😊 this tour is IDR 6,300,000 for 1 guest, and booking is easy on our website.'])
    vi.mocked(callLLM).mockResolvedValue(JSON.stringify(['Only IDR 9,999,999 https://jvto.me/x', 'Warm hello 😊']))
    expect(await suggestionVariants(base, 'price?')).toEqual([base, 'Warm hello 😊'])
  })
  it('varian yang nyaris sama isinya dengan pilihan lain dibuang, yang beda titik berat dipertahankan', async () => {
    const base = 'Hi Zoe, this tour is *IDR 6,300,000* for 1 guest, deposit IDR 1,260,000, with a private vehicle, driver guide, hotel with breakfast, all entrance fees and the private jeep at Bromo, book at https://jvto.me/x today.'
    const short = 'Hi Zoe! *IDR 6,300,000* for 1 guest: https://jvto.me/x'
    const nearCopy = 'Hi Zoe! *IDR 6,300,000* for 1 guest : https://jvto.me/x'
    const route = 'Hi Zoe! You get a private vehicle, driver guide, hotel with breakfast, all entrance fees and the jeep at Bromo.'
    const price = 'Hi Zoe 😊 IDR 6,300,000 total, deposit IDR 1,260,000, book at https://jvto.me/x'
    vi.mocked(callLLM).mockResolvedValue(JSON.stringify([short, nearCopy, route, price]))
    expect(await suggestionVariants(base, 'q')).toEqual([base, short, route, price])
  })
  it('varian yang lebih dari 60 kata atau lebih panjang dari balasan dasar dibuang', async () => {
    const base = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ')
    const long = Array.from({ length: 70 }, (_, i) => `word${i}`).join(' ')
    const ok = 'word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 word11 word12 word13 word14 word15 word16 word17 word18 word19 word20 word21 word22 word23 word24 word25 word26 word27 word28 word29 word30'
    vi.mocked(callLLM).mockResolvedValue(JSON.stringify([ok, long]))
    expect(await suggestionVariants(base, 'q')).toEqual([base, ok])
  })
  it('prompt meminta tiga varian dengan titik berat berbeda', async () => {
    vi.mocked(callLLM).mockResolvedValue('[]')
    await suggestionVariants('A', 'halo')
    const system = vi.mocked(callLLM).mock.calls[0][1]?.system ?? ''
    expect(system).toContain('SHORT')
    expect(system).toContain('ROUTE-FOCUSED')
    expect(system).toContain('PRICE-FOCUSED')
    expect(system).toContain('exactly 3 English strings')
    expect(system).toContain('must open with a short greeting')
    expect(system).toContain('main question')
  })
  it('varian pendek yang benar-benar pendek dipertahankan', async () => {
    const base = 'Hi Zoe, this tour is *IDR 6,300,000* for 1 guest with a private vehicle, driver guide, hotel with breakfast, all entrance fees and the private jeep at Bromo, and you can book on our website now https://jvto.me/x today.'
    const short = 'Hi Zoe! *IDR 6,300,000* for 1 guest, all private: https://jvto.me/x'
    vi.mocked(callLLM).mockResolvedValue(JSON.stringify([short, 'Warm hello 😊']))
    expect(await suggestionVariants(base, 'price?')).toEqual([base, short, 'Warm hello 😊'])
  })
  it('membuang variasi Indonesia agar tidak pernah ditampilkan ke agen', async () => {
    vi.mocked(callLLM).mockResolvedValue('["JVTO hanya menyediakan private tour untuk Anda.","This is a private tour for you."]')
    expect(await suggestionVariants('JVTO only runs private tours.', 'ada group tour?')).toEqual([
      'JVTO only runs private tours.',
      'This is a private tour for you.',
    ])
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
