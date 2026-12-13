/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import { Prisma, type PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { decideAndRespond } from '@/lib/bot/orchestrator'
import { callLLM } from '@/lib/bot/llm'
import { recordBotDecisionRun, attachMessageToDecisionRun } from '@/lib/bot-control/decision-recorder'
import { sendMessage } from '@/lib/send'
import { recordUnsourcedReplyGap } from '@/lib/inbox/gap-log'
import { generateDraft, editDraft, reviseDraftWithPrompt, sendDraft, dismissDraftInfographic } from './message-draft'
import type { BotDecision } from '@/lib/bot/types'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/bot/orchestrator', () => ({ decideAndRespond: vi.fn() }))
vi.mock('@/lib/bot/llm', () => ({ callLLM: vi.fn() }))
vi.mock('@/lib/bot-control/decision-recorder', () => ({
  recordBotDecisionRun: vi.fn(),
  attachMessageToDecisionRun: vi.fn(),
}))
vi.mock('@/lib/send', () => ({ sendMessage: vi.fn() }))
vi.mock('@/lib/inbox/gap-log', () => ({ recordUnsourcedReplyGap: vi.fn() }))

const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

const CONVERSATION_ID = 'conv_1'
const MESSAGE_ID = 'msg_source'
const ACCOUNT_ID = 'acc_1'

const sourceMessage = {
  id: MESSAGE_ID,
  conversationId: CONVERSATION_ID,
  direction: 'INBOUND' as const,
  type: 'text',
  content: 'Berapa harga paket Ijen 2D1N?',
  createdAt: new Date('2026-09-14T08:00:00.000Z'),
}

const faqDecision: BotDecision = {
  mode: 'faq',
  draft: 'Paket Ijen 2D1N mulai dari Rp1.200.000 per orang.',
  sourceTopic: 'price',
}

function draftRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'draft_1',
    conversationId: CONVERSATION_ID,
    sourceMessageId: MESSAGE_ID,
    suggestions: [] as string[],
    generatedText: 'Paket Ijen 2D1N mulai dari Rp1.200.000 per orang.',
    text: 'Paket Ijen 2D1N mulai dari Rp1.200.000 per orang.',
    decision: faqDecision,
    pendingKnowledgeGaps: [],
    decisionRunId: 'run_1',
    generatedById: ACCOUNT_ID,
    generatedAt: new Date('2026-09-14T08:00:05.000Z'),
    editedById: null,
    editedAt: null,
    sentById: null,
    sentAt: null,
    sentMessageId: null,
    createdAt: new Date('2026-09-14T08:00:05.000Z'),
    updatedAt: new Date('2026-09-14T08:00:05.000Z'),
    ...overrides,
  }
}

beforeEach(() => {
  mockReset(mockPrisma)
  vi.clearAllMocks()
  mockPrisma.message.findUnique.mockResolvedValue(sourceMessage as never)
  mockPrisma.account.findMany.mockResolvedValue([{ id: ACCOUNT_ID, name: 'Agen Satu' }] as never)
  mockPrisma.settings.findUnique.mockResolvedValue({ ollamaModel: 'gemma4:31b-cloud' } as never)
  vi.mocked(decideAndRespond).mockResolvedValue(faqDecision)
  vi.mocked(callLLM).mockResolvedValue('Versi revisi dari model.')
  vi.mocked(recordBotDecisionRun).mockResolvedValue('run_1')
})

describe('generateDraft', () => {
  it('memanggil decideAndRespond dengan opsi draft yang benar', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
    mockPrisma.messageDraft.create.mockResolvedValue(draftRow() as never)

    await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(decideAndRespond).toHaveBeenCalledWith(CONVERSATION_ID, sourceMessage.content, undefined, {
      draft: { historyBefore: sourceMessage.createdAt, knowledgeGaps: [] },
    })
  })

  it('mencatat run dengan simulated: true', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
    mockPrisma.messageDraft.create.mockResolvedValue(draftRow() as never)

    await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(recordBotDecisionRun).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: CONVERSATION_ID,
        inboundText: sourceMessage.content,
        decision: faqDecision,
        simulated: true,
      })
    )
  })

  it('tidak pernah memanggil sendMessage maupun knowledgeGapLog.create', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
    mockPrisma.messageDraft.create.mockResolvedValue(draftRow() as never)

    await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(sendMessage).not.toHaveBeenCalled()
    expect(mockPrisma.knowledgeGapLog.create).not.toHaveBeenCalled()
  })

  it('generate ulang pada draft yang sudah terkirim -> 409, engine tidak dipanggil', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ sentAt: new Date(), sentById: ACCOUNT_ID }) as never)

    await expect(generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 409,
      message: 'Draft sudah terkirim dan terkunci',
    })
    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('pesan bukan teks/bukan inbound -> 400', async () => {
    mockPrisma.message.findUnique.mockResolvedValue({ ...sourceMessage, direction: 'OUTBOUND' } as never)

    await expect(generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 400,
      message: 'Draft hanya bisa dibuat untuk pesan teks dari pelanggan',
    })
    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('pesan gambar berkaption (type image, content terisi) -> 400, bukan diperlakukan sebagai teks', async () => {
    mockPrisma.message.findUnique.mockResolvedValue({ ...sourceMessage, type: 'image', content: 'Ini paketnya kan?' } as never)

    await expect(generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 400,
      message: 'Draft hanya bisa dibuat untuk pesan teks dari pelanggan',
    })
    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('pesan kosong -> 400', async () => {
    mockPrisma.message.findUnique.mockResolvedValue({ ...sourceMessage, content: '   ' } as never)

    await expect(generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 400,
    })
  })

  it('pesan dari percakapan lain -> 404', async () => {
    mockPrisma.message.findUnique.mockResolvedValue({ ...sourceMessage, conversationId: 'conv_lain' } as never)

    await expect(generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 404,
      message: 'Pesan tidak ditemukan di percakapan ini',
    })
  })

  it('pesan tidak ada -> 404', async () => {
    mockPrisma.message.findUnique.mockResolvedValue(null)

    await expect(generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 404,
    })
  })

  it('meregenerasi draft yang belum terkirim: mengosongkan editedAt dan menyamakan text dengan generatedText', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(
      draftRow({ text: 'Teks yang sudah diedit operator', editedAt: new Date(), editedById: ACCOUNT_ID }) as never
    )
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 1 } as never)
    mockPrisma.messageDraft.findUniqueOrThrow.mockResolvedValue(draftRow() as never)

    await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(mockPrisma.messageDraft.updateMany).toHaveBeenCalledWith({
      where: { sourceMessageId: MESSAGE_ID, sentAt: null },
      data: expect.objectContaining({
        text: faqDecision.mode === 'faq' ? faqDecision.draft : null,
        generatedText: faqDecision.mode === 'faq' ? faqDecision.draft : null,
        editedAt: null,
        editedById: null,
      }),
    })
  })
})

// Pemicu otomatis Inbox (`&draft=1`) memakai `ifAbsent`: draft yang belum terkirim -- termasuk
// yang sudah diedit operator -- tidak boleh tertimpa.
describe('generateDraft — usulan', () => {
  it('menyimpan 3 usulan, dan generatedById null untuk pembuatan otomatis', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
    mockPrisma.messageDraft.create.mockResolvedValue(draftRow({ suggestions: ['A', 'B', 'C'] }) as never)

    const view = await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: null })

    const data = mockPrisma.messageDraft.create.mock.calls[0][0].data
    expect(data.suggestions).toEqual([data.generatedText])
    expect(data.generatedById).toBeNull()
    expect(view.suggestions).toEqual(['A', 'B', 'C'])
  })

  it('handoff: tanpa usulan', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
    mockPrisma.messageDraft.create.mockResolvedValue(draftRow() as never)
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'minta orang' })

    await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(mockPrisma.messageDraft.create.mock.calls[0][0].data.suggestions).toEqual([])
    expect(callLLM).not.toHaveBeenCalled()
  })
})

describe('generateDraft — penjaga teks', () => {
  it('membuang kalimat janji dan jam yang tidak ditanya, mencatatnya di decision.guard', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
    mockPrisma.messageDraft.create.mockResolvedValue(draftRow() as never)
    vi.mocked(decideAndRespond).mockResolvedValue({
      mode: 'faq',
      draft: 'Paket Ijen 2D1N mulai dari Rp1.200.000 per orang.\nPickup jam 12:00 di Surabaya.\nLet me check with our team and get back to you.',
      sourceTopic: 'price',
    })

    await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    const data = mockPrisma.messageDraft.create.mock.calls[0][0].data
    expect(data.generatedText).toBe('Paket Ijen 2D1N mulai dari Rp1.200.000 per orang.')
    expect((data.decision as { guard: { removed: unknown[] } }).guard.removed).toHaveLength(2)
  })
})

describe('generateDraft — ifAbsent', () => {
  const input = { conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID, ifAbsent: true }

  it('draft belum terkirim sudah ada: dikembalikan apa adanya, model tidak dipanggil, tidak ada tulisan', async () => {
    const edited = draftRow({ text: 'Teks yang sudah diedit operator', editedAt: new Date(), editedById: ACCOUNT_ID })
    mockPrisma.messageDraft.findUnique.mockResolvedValue(edited as never)

    const view = await generateDraft(input)

    expect(view.text).toBe('Teks yang sudah diedit operator')
    expect(decideAndRespond).not.toHaveBeenCalled()
    expect(recordBotDecisionRun).not.toHaveBeenCalled()
    expect(mockPrisma.messageDraft.updateMany).not.toHaveBeenCalled()
    expect(mockPrisma.messageDraft.create).not.toHaveBeenCalled()
  })

  it('belum ada draft: dibuat lewat create, tanpa updateMany', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)
    mockPrisma.messageDraft.create.mockResolvedValue(draftRow() as never)

    await generateDraft(input)

    expect(decideAndRespond).toHaveBeenCalledTimes(1)
    expect(mockPrisma.messageDraft.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.messageDraft.updateMany).not.toHaveBeenCalled()
  })

  it('draft muncul selama model berpikir (P2002): baris pemenang dikembalikan, tidak ditimpa', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)
    mockPrisma.messageDraft.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' })
    )
    mockPrisma.messageDraft.findUniqueOrThrow.mockResolvedValue(draftRow({ text: 'Draft tab lain' }) as never)

    const view = await generateDraft(input)

    expect(view.text).toBe('Draft tab lain')
    expect(mockPrisma.messageDraft.updateMany).not.toHaveBeenCalled()
  })

  it('draft sudah terkirim tetap 409', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ sentAt: new Date(), sentById: ACCOUNT_ID }) as never)
    await expect(generateDraft(input)).rejects.toMatchObject({ status: 409 })
  })
})

describe('editDraft', () => {
  it('mengisi editedAt/editedById saat text berbeda dari generatedText', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow() as never)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 1 } as never)
    mockPrisma.messageDraft.findUniqueOrThrow.mockResolvedValue(
      draftRow({ text: 'Versi baru dari agen', editedAt: new Date(), editedById: ACCOUNT_ID }) as never
    )

    await editDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID, text: 'Versi baru dari agen' })

    expect(mockPrisma.messageDraft.updateMany).toHaveBeenCalledWith({
      where: { id: 'draft_1', sentAt: null },
      data: { text: 'Versi baru dari agen', editedAt: expect.any(Date), editedById: ACCOUNT_ID },
    })
  })

  it('mengosongkan editedAt/editedById saat text sama dengan generatedText', async () => {
    const original = draftRow()
    mockPrisma.messageDraft.findUnique.mockResolvedValue(original as never)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 1 } as never)
    mockPrisma.messageDraft.findUniqueOrThrow.mockResolvedValue(original as never)

    await editDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID, text: original.generatedText! })

    expect(mockPrisma.messageDraft.updateMany).toHaveBeenCalledWith({
      where: { id: 'draft_1', sentAt: null },
      data: { text: original.generatedText, editedAt: null, editedById: null },
    })
  })

  it('belum ada draft -> 404', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)

    await expect(
      editDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID, text: 'apa saja' })
    ).rejects.toMatchObject({ status: 404, message: 'Draft belum dibuat' })
  })

  it('draft sudah terkirim -> 409', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ sentAt: new Date() }) as never)

    await expect(
      editDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID, text: 'apa saja' })
    ).rejects.toMatchObject({ status: 409, message: 'Draft sudah terkirim dan terkunci' })
    expect(mockPrisma.messageDraft.updateMany).not.toHaveBeenCalled()
  })
})

describe('reviseDraftWithPrompt', () => {
  it('meminta LLM merevisi draft dengan riwayat percakapan, pesan sumber, dan draft saat ini', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ text: 'Jawaban awal.' }) as never)
    mockPrisma.message.findMany.mockResolvedValue([
      { ...sourceMessage, id: 'msg_prev', content: 'Do you pick up in Surabaya?', createdAt: new Date('2026-09-14T07:58:00.000Z') },
      sourceMessage,
    ] as never)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 1 } as never)
    mockPrisma.messageDraft.findUniqueOrThrow.mockResolvedValue(
      draftRow({ text: 'Versi revisi dari model.', editedAt: new Date(), editedById: ACCOUNT_ID }) as never
    )

    await reviseDraftWithPrompt({
      conversationId: CONVERSATION_ID,
      messageId: MESSAGE_ID,
      accountId: ACCOUNT_ID,
      prompt: 'Buat lebih singkat dan sebutkan pickup Surabaya.',
    })

    expect(callLLM).toHaveBeenCalledWith('Buat lebih singkat dan sebutkan pickup Surabaya.', {
      model: 'gemma4:31b-cloud',
      system: expect.stringContaining('Konteks percakapan'),
    })
    const system = vi.mocked(callLLM).mock.calls[0]?.[1]?.system ?? ''
    expect(system).toContain('Pelanggan: Do you pick up in Surabaya?')
    expect(system).toContain(`Pesan pelanggan yang sedang dijawab:\n${sourceMessage.content}`)
    expect(system).toContain('Draft saat ini:\nJawaban awal.')
    expect(mockPrisma.messageDraft.updateMany).toHaveBeenCalledWith({
      where: { id: 'draft_1', sentAt: null },
      data: { text: 'Versi revisi dari model.', editedAt: expect.any(Date), editedById: ACCOUNT_ID },
    })
  })

  it('prompt kosong -> 400 dan tidak memanggil LLM', async () => {
    await expect(
      reviseDraftWithPrompt({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID, prompt: '   ' })
    ).rejects.toMatchObject({ status: 400, message: 'Prompt revisi tidak boleh kosong' })
    expect(callLLM).not.toHaveBeenCalled()
  })

  it('output LLM kosong -> 400 dan draft tidak diubah', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow() as never)
    mockPrisma.message.findMany.mockResolvedValue([sourceMessage] as never)
    vi.mocked(callLLM).mockResolvedValue('   ')

    await expect(
      reviseDraftWithPrompt({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID, prompt: 'singkatkan' })
    ).rejects.toMatchObject({ status: 400, message: 'Model tidak menghasilkan revisi draft' })
    expect(mockPrisma.messageDraft.updateMany).not.toHaveBeenCalled()
  })

  it('draft sudah terkirim -> 409 dan tidak memanggil LLM', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ sentAt: new Date() }) as never)

    await expect(
      reviseDraftWithPrompt({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID, prompt: 'singkatkan' })
    ).rejects.toMatchObject({ status: 409, message: 'Draft sudah terkirim dan terkunci' })
    expect(callLLM).not.toHaveBeenCalled()
  })
})

describe('sendDraft', () => {
  const sentMessageRow = {
    id: 'msg_sent',
    conversationId: CONVERSATION_ID,
    direction: 'OUTBOUND',
    type: 'text',
    content: 'Paket Ijen 2D1N mulai dari Rp1.200.000 per orang.',
    mediaUrl: null,
    mimeType: null,
    fileName: null,
    channel: 'UNOFFICIAL',
    sentBy: 'AGENT',
    deliveryStatus: 'SENT',
    createdAt: new Date('2026-09-14T08:05:00.000Z'),
    botTrace: faqDecision,
    topicLabels: null,
    templatePayload: null,
    replyTo: null,
  }

  beforeEach(() => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow() as never)
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 1 } as never)
    // `sendMessage` sudah mengembalikan baris LENGKAP (dengan `replyTo`) -- sendDraft membangun
    // responsnya langsung dari nilai ini, tanpa membaca ulang lewat Prisma.
    vi.mocked(sendMessage).mockResolvedValue(sentMessageRow as never)
  })

  it('memanggil sendMessage dengan sentBy AGENT, replyToId pesan sumber, dan botTrace = decision', async () => {
    await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(sendMessage).toHaveBeenCalledWith({
      conversationId: CONVERSATION_ID,
      text: draftRow().text,
      sentBy: 'AGENT',
      agentId: ACCOUNT_ID,
      replyToId: MESSAGE_ID,
      botTrace: faqDecision,
    })
  })

  it('menautkan run keputusan ke pesan yang baru terkirim', async () => {
    await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(attachMessageToDecisionRun).toHaveBeenCalledWith('run_1', 'msg_sent')
  })

  it('mengklaim draft sebelum mengirim (sentAt/sentById) lewat updateMany dengan penjaga sentAt: null DAN updatedAt yang dibaca', async () => {
    const row = draftRow()
    mockPrisma.messageDraft.findUnique.mockResolvedValue(row as never)

    await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    // `updatedAt: row.updatedAt` di where-clause -- bukan cuma `sentAt: null` -- supaya sebuah
    // generate/edit yang menyelip di antara pembacaan draft dan klaim ini (mengubah `text`,
    // yang membuat Prisma membumbui `updatedAt` baru) membuat klaim gagal alih-alih diam-diam
    // mengirim teks lama sementara baris di DB sudah menunjukkan teks baru.
    expect(mockPrisma.messageDraft.updateMany).toHaveBeenCalledWith({
      where: { id: 'draft_1', sentAt: null, updatedAt: row.updatedAt },
      data: { sentAt: expect.any(Date), sentById: ACCOUNT_ID },
    })
  })

  it('menulis setiap pendingKnowledgeGaps ke knowledgeGapLog dan memanggil recordUnsourcedReplyGap dengan id pesan terkirim', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(
      draftRow({
        pendingKnowledgeGaps: [{ topic: 'vehicle', reason: 'no_facts_resolved', messageText: 'Berapa harga paket Ijen 2D1N?' }],
      }) as never
    )
    mockPrisma.knowledgeGapLog.create.mockResolvedValue({ id: 'gap_1' } as never)

    await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(mockPrisma.knowledgeGapLog.create).toHaveBeenCalledWith({
      data: {
        conversationId: CONVERSATION_ID,
        topic: 'vehicle',
        reason: 'no_facts_resolved',
        messageText: 'Berapa harga paket Ijen 2D1N?',
      },
    })
    expect(recordUnsourcedReplyGap).toHaveBeenCalledWith({
      decision: faqDecision,
      conversationId: CONVERSATION_ID,
      messageId: 'msg_sent',
      runId: 'run_1',
      inboundText: sourceMessage.content,
    })
  })

  it('Task 11: gap jalur verified (verified_claim_removed) ikut tertulis saat draf dikirim', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(
      draftRow({
        pendingKnowledgeGaps: [{ topic: 'price', reason: 'verified_claim_removed', messageText: 'How much is Ijen?' }],
      }) as never
    )
    mockPrisma.knowledgeGapLog.create.mockResolvedValue({ id: 'gap_1' } as never)

    await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(mockPrisma.knowledgeGapLog.create).toHaveBeenCalledWith({
      data: { conversationId: CONVERSATION_ID, topic: 'price', reason: 'verified_claim_removed', messageText: 'How much is Ijen?' },
    })
  })

  it('satu baris pendingKnowledgeGaps yang gagal ditulis tidak menggagalkan pengiriman', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(
      draftRow({
        pendingKnowledgeGaps: [{ topic: 'vehicle', reason: 'no_facts_resolved', messageText: 'x' }],
      }) as never
    )
    mockPrisma.knowledgeGapLog.create.mockRejectedValue(new Error('db down'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).resolves.toBeDefined()
  })

  it('update sentMessageId gagal -> sendDraft tetap resolve dengan pesan terkirim, pending gap dan recordUnsourcedReplyGap tetap terpanggil', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(
      draftRow({
        pendingKnowledgeGaps: [{ topic: 'vehicle', reason: 'no_facts_resolved', messageText: 'Berapa harga paket Ijen 2D1N?' }],
      }) as never
    )
    mockPrisma.messageDraft.update.mockRejectedValueOnce(new Error('db down'))
    mockPrisma.knowledgeGapLog.create.mockResolvedValue({ id: 'gap_1' } as never)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    // Pesan tetap dilaporkan terkirim -- sendMessage sudah kembali, itu satu-satunya syarat.
    expect(result.message.id).toBe('msg_sent')
    expect(mockPrisma.knowledgeGapLog.create).toHaveBeenCalled()
    expect(recordUnsourcedReplyGap).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'msg_sent' }))
  })

  it('attachMessageToDecisionRun gagal -> sendDraft tetap resolve', async () => {
    vi.mocked(attachMessageToDecisionRun).mockRejectedValueOnce(new Error('db down'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })

    expect(result.message.id).toBe('msg_sent')
  })

  it('draft belum ada -> 404', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(null)

    await expect(sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 404,
      message: 'Draft belum dibuat',
    })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('draft kosong setelah trim -> 400', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ text: '   ' }) as never)

    await expect(sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 400,
      message: 'Draft kosong, tulis jawabannya dulu',
    })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('klaim gagal (updateMany count 0) tapi baris masih belum terkirim -> 409 "berubah", bukan "terkunci" (pembacaan basi antara read dan klaim)', async () => {
    // `findUnique` awal (di `loadDraftOrThrow`) melihat draft belum terkirim, tapi antara
    // pembacaan itu dan klaim `updateMany` sebuah generate/edit lain sempat lewat -- ditandai
    // di sini oleh `updateMany` gagal (count 0) padahal baris yang dibaca ulang TETAP
    // `sentAt: null`. Ini BUKAN kasus "sudah terkirim", jadi pesannya harus beda.
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
    mockPrisma.messageDraft.findUnique.mockResolvedValueOnce(draftRow() as never).mockResolvedValueOnce(draftRow() as never)

    await expect(sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 409,
      message: 'Draft baru saja berubah, muat ulang lalu kirim lagi',
    })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('klaim gagal (updateMany count 0) dan baris ternyata sudah terkirim -> tetap 409 "terkunci"', async () => {
    mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
    mockPrisma.messageDraft.findUnique
      .mockResolvedValueOnce(draftRow() as never)
      .mockResolvedValueOnce(draftRow({ sentAt: new Date(), sentById: ACCOUNT_ID }) as never)

    await expect(sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 409,
      message: 'Draft sudah terkirim dan terkunci',
    })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('draft yang sudah sentAt (dibaca ulang) -> 409 tanpa mengklaim', async () => {
    mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ sentAt: new Date(), sentById: ACCOUNT_ID }) as never)

    await expect(sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toMatchObject({
      status: 409,
    })
    expect(mockPrisma.messageDraft.updateMany).not.toHaveBeenCalled()
  })

  it('sendMessage melempar -> klaim dikembalikan (sentAt/sentById null) dan error dilempar ulang', async () => {
    vi.mocked(sendMessage).mockRejectedValue(new Error('provider down'))

    await expect(sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toThrow('provider down')

    expect(mockPrisma.messageDraft.update).toHaveBeenCalledWith({
      where: { id: 'draft_1' },
      data: { sentAt: null, sentById: null },
    })
    expect(recordUnsourcedReplyGap).not.toHaveBeenCalled()
  })

  it('sendMessage melempar DAN rollback klaim ikut melempar -> error ASLI (sendMessage) yang dilempar, bukan error rollback', async () => {
    vi.mocked(sendMessage).mockRejectedValue(new Error('provider down'))
    mockPrisma.messageDraft.update.mockRejectedValue(new Error('rollback db down'))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })).rejects.toThrow('provider down')

    expect(errorSpy).toHaveBeenCalled()
  })
})

describe('infografik pendamping', () => {
  const ijenMessage = { ...sourceMessage, content: 'How high is Ijen?' }
  const withImage = (extra: Record<string, unknown> = {}) => ({ ...faqDecision, infographic: { id: 'destination-ijen-jvto', reason: 'cocok jelas', ...extra } })

  describe('generateDraft', () => {
    beforeEach(() => {
      mockPrisma.message.findUnique.mockResolvedValue(ijenMessage as never)
      mockPrisma.messageDraft.findUnique.mockResolvedValue(null)
      mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
      mockPrisma.messageDraft.create.mockResolvedValue(draftRow() as never)
      mockPrisma.messageDraft.findMany.mockResolvedValue([] as never)
      mockPrisma.conversation.findUnique.mockResolvedValue({ orderChannel: 'JVTO', bookingData: null } as never)
    })
    const savedDecision = () => (mockPrisma.messageDraft.create.mock.calls[0][0].data as { decision: Record<string, unknown> }).decision

    it('saklar mati (bawaan): tidak ada kunci infographic', async () => {
      await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })
      expect(savedDecision().infographic).toBeUndefined()
    })

    it('saklar nyala: pilihan disimpan di decision', async () => {
      vi.stubEnv('INFOGRAPHICS_ENABLED', '1')
      try {
        await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })
        expect(savedDecision().infographic).toEqual({ id: 'destination-ijen-jvto', reason: 'cocok jelas' })
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('gambar yang sudah terkirim di percakapan ini tidak dipilih lagi', async () => {
      vi.stubEnv('INFOGRAPHICS_ENABLED', '1')
      mockPrisma.messageDraft.findMany.mockResolvedValue([{ decision: withImage() }] as never)
      try {
        await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })
        expect(savedDecision().infographic).toBeUndefined()
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('handoff dan pertanyaan balik tidak mendapat gambar', async () => {
      vi.stubEnv('INFOGRAPHICS_ENABLED', '1')
      try {
        vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'perlu staf' } as never)
        await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })
        expect(savedDecision().infographic).toBeUndefined()
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('pemilihan gagal (DB error) -> draft tetap jadi tanpa gambar', async () => {
      vi.stubEnv('INFOGRAPHICS_ENABLED', '1')
      vi.spyOn(console, 'error').mockImplementation(() => {})
      mockPrisma.conversation.findUnique.mockRejectedValue(new Error('db down'))
      try {
        await generateDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })
        expect(savedDecision().infographic).toBeUndefined()
      } finally {
        vi.unstubAllEnvs()
      }
    })
  })

  describe('sendDraft', () => {
    const sentRow = { id: 'msg_sent', conversationId: CONVERSATION_ID, direction: 'OUTBOUND', type: 'text', content: 'x', mediaUrl: null, mimeType: null, fileName: null, channel: 'UNOFFICIAL', sentBy: 'AGENT', deliveryStatus: 'SENT', createdAt: new Date('2026-09-14T08:05:00.000Z'), botTrace: null, topicLabels: null, templatePayload: null, replyTo: null }
    beforeEach(() => {
      mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 1 } as never)
      vi.mocked(sendMessage).mockResolvedValue(sentRow as never)
    })

    it('mengirim teks dulu, lalu gambar tanpa keterangan', async () => {
      mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ decision: withImage() }) as never)
      await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })
      expect(sendMessage).toHaveBeenCalledTimes(2)
      expect(vi.mocked(sendMessage).mock.calls[0][0]).toMatchObject({ text: draftRow().text, replyToId: MESSAGE_ID })
      const second = vi.mocked(sendMessage).mock.calls[1][0]
      expect(second).toMatchObject({ conversationId: CONVERSATION_ID, text: '', sentBy: 'AGENT', agentId: ACCOUNT_ID })
      expect(second.media).toMatchObject({ type: 'image', mimeType: 'image/jpeg', fileName: 'destination-ijen-jvto.jpg' })
      expect(second.media?.url).toMatch(/\/infografik\/destination-ijen-jvto\.jpg$/)
    })

    it('gambar yang dibuang staf tidak dikirim', async () => {
      mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ decision: withImage({ dismissed: true }) }) as never)
      await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })
      expect(sendMessage).toHaveBeenCalledTimes(1)
    })

    it('id gambar yang tak dikenal/tak siap tidak dikirim', async () => {
      mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ decision: { ...faqDecision, infographic: { id: 'tidak-ada', reason: 'x' } } }) as never)
      await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })
      expect(sendMessage).toHaveBeenCalledTimes(1)
    })

    it('pengiriman gambar gagal -> sendDraft tetap resolve (teks sudah terkirim)', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ decision: withImage() }) as never)
      vi.mocked(sendMessage).mockResolvedValueOnce(sentRow as never).mockRejectedValueOnce(new Error('meta down'))
      const result = await sendDraft({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, accountId: ACCOUNT_ID })
      expect(result.message.id).toBe('msg_sent')
    })
  })

  describe('dismissDraftInfographic', () => {
    it('menandai dismissed tanpa menyentuh teks', async () => {
      mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ decision: withImage() }) as never)
      mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 1 } as never)
      await dismissDraftInfographic({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID })
      const call = mockPrisma.messageDraft.updateMany.mock.calls[0][0]
      expect(call.where).toMatchObject({ sentAt: null })
      expect((call.data as { decision: { infographic: unknown } }).decision.infographic).toEqual({ id: 'destination-ijen-jvto', reason: 'cocok jelas', dismissed: true })
      expect(call.data).not.toHaveProperty('text')
    })

    it('draft yang sudah terkirim -> 409', async () => {
      mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ decision: withImage(), sentAt: new Date() }) as never)
      await expect(dismissDraftInfographic({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID })).rejects.toMatchObject({ status: 409 })
    })

    it('edit yang menyelip (updatedAt berubah) -> 409', async () => {
      mockPrisma.messageDraft.findUnique.mockResolvedValue(draftRow({ decision: withImage() }) as never)
      mockPrisma.messageDraft.updateMany.mockResolvedValue({ count: 0 } as never)
      await expect(dismissDraftInfographic({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID })).rejects.toMatchObject({ status: 409 })
    })
  })
})
