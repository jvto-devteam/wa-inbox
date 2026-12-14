import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { unlink } from 'fs/promises'
import path from 'path'
import { prisma } from '@/lib/db'
import { sendMessage } from './send'
import { sendMetaText, sendMetaMedia } from '@/lib/meta/messages'
import { uploadMetaMediaFromUrl } from '@/lib/meta/media-upload'
import { sendCoexistText, sendCoexistMedia } from '@/lib/coexist/client'
import { resolveChannelForCapability } from '@/lib/channel-router'
import { enqueueOutboundJob } from '@/lib/outbound/queue'
import { processOutboundJob } from '@/lib/outbound/worker'
import { broadcast } from '@/lib/realtime'
import { sendMessengerText } from '@/lib/meta/messenger-send'
import { sendEmailMessage } from '@/lib/gmail/send'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/meta/messages', () => ({ sendMetaText: vi.fn(), sendMetaMedia: vi.fn() }))
vi.mock('@/lib/meta/media-upload', () => ({ uploadMetaMediaFromUrl: vi.fn() }))
vi.mock('@/lib/meta/messenger-send', () => ({ sendMessengerText: vi.fn() }))
vi.mock('@/lib/gmail/send', () => ({ sendEmailMessage: vi.fn() }))
vi.mock('@/lib/channel-router', () => ({ resolveChannelForCapability: vi.fn() }))
// The real broadcast() is a harmless no-op against an empty in-memory listener set, which is
// why no test here bothered to mock it before -- but Temuan I-4a (fix round 1) needs to assert
// it WAS called for the new phone-null guard, so it needs to be a spy, not the real thing.
vi.mock('@/lib/realtime', () => ({ broadcast: vi.fn() }))

/** sendMessage now asks the policy per capability; these tests only care about the channel. */
function routeTo(channel: 'OFFICIAL' | 'UNOFFICIAL', disabled = false) {
  vi.mocked(resolveChannelForCapability).mockResolvedValue({ channel, disabled, clampedFrom: null })
}
vi.mock('@/lib/coexist/client', () => ({ sendCoexistText: vi.fn(), sendCoexistMedia: vi.fn() }))
// Phase 6: Unofficial sends now go through the outbound queue. The queue and worker have their
// own suites (src/lib/outbound/*.test.ts); mocked here so these tests stay about what
// sendMessage itself decides -- which channel, what row, what payload -- exactly as the Meta
// and wa-coexist clients have always been mocked.
vi.mock('@/lib/outbound/queue', () => ({ enqueueOutboundJob: vi.fn() }))
vi.mock('@/lib/outbound/worker', () => ({ processOutboundJob: vi.fn() }))
vi.mock('fs/promises', () => {
  const unlink = vi.fn()
  return { unlink, default: { unlink } }
})
const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

beforeEach(() => {
  mockReset(mockPrisma)
  // resolveChannel/sendMetaText/sendCoexistText are plain vi.fn() module mocks, not reset by
  // mockReset(mockPrisma) above -- without this, a mockResolvedValue('UNOFFICIAL') set by one
  // test (or a stale call history) leaks into every test that runs after it in this file.
  vi.mocked(resolveChannelForCapability).mockReset()
  routeTo('OFFICIAL')
  vi.mocked(sendMetaText).mockReset()
  vi.mocked(sendMetaMedia).mockReset()
  vi.mocked(uploadMetaMediaFromUrl).mockReset()
  vi.mocked(sendCoexistText).mockReset()
  vi.mocked(sendCoexistMedia).mockReset()
  vi.mocked(unlink).mockReset().mockResolvedValue(undefined)
  vi.mocked(enqueueOutboundJob).mockReset().mockResolvedValue({ jobId: 'job_1', blocked: false, warnings: [] })
  vi.mocked(processOutboundJob).mockReset().mockResolvedValue('sent')
  vi.mocked(broadcast).mockReset()
  vi.mocked(sendMessengerText).mockReset()
  mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
    id: 'conv_1', contactId: 'contact_1', contact: { phone: '6281234567890' },
  } as never)
  mockPrisma.waNumber.findFirstOrThrow.mockResolvedValue({
    phoneNumberId: 'pnid', accessToken: 'tok',
  } as never)
})

describe('sendMessage', () => {
  it('sends via Official Graph API by default and records a SENT message', async () => {
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT1' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_1', deliveryStatus: 'SENT' } as never)

    const result = await sendMessage({ conversationId: 'conv_1', text: 'Halo!', sentBy: 'AGENT', agentId: 'acc_1' })

    expect(result.deliveryStatus).toBe('SENT')
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ channel: 'OFFICIAL', direction: 'OUTBOUND', sentBy: 'AGENT', externalId: 'wamid.OUT1' }),
    }))
  })

  it('raises Conversation.lastMessageAt to the new message, forward only, so the inbox list re-sorts without waiting for an echo', async () => {
    const createdAt = new Date('2026-12-14T04:11:42.006Z')
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT2' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_t', deliveryStatus: 'SENT', createdAt } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Halo!', sentBy: 'AGENT', agentId: 'acc_1' })

    expect(mockPrisma.conversation.updateMany).toHaveBeenCalledWith({
      where: { id: 'conv_1', lastMessageAt: { lt: createdAt } },
      data: { lastMessageAt: createdAt },
    })
  })

  it('still broadcasts the message when raising lastMessageAt fails', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT3' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_u', deliveryStatus: 'SENT', createdAt: new Date() } as never)
    mockPrisma.conversation.updateMany.mockRejectedValueOnce(new Error('db down'))

    await sendMessage({ conversationId: 'conv_1', text: 'Halo!', sentBy: 'AGENT', agentId: 'acc_1' })

    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'message.created', conversationId: 'conv_1' }))
    consoleErrorSpy.mockRestore()
  })

  it('records a FAILED message when the send throws, without throwing itself, and logs the error', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const sendError = new Error('rate limited')
    vi.mocked(sendMetaText).mockRejectedValue(sendError)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_2', deliveryStatus: 'FAILED' } as never)

    const result = await sendMessage({ conversationId: 'conv_1', text: 'Halo!', sentBy: 'BOT' })

    expect(result.deliveryStatus).toBe('FAILED')
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deliveryStatus: 'FAILED' }),
    }))
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('sendMessage'),
      expect.objectContaining({ conversationId: 'conv_1', error: sendError })
    )

    consoleErrorSpy.mockRestore()
  })

  it('queues an Unofficial send instead of firing at wa-coexist inline', async () => {
    // Phase 6 behaviour change: the message row is stored FIRST, as PENDING, so a provider
    // outage can no longer destroy it. The provider call itself moved to the worker.
    routeTo('UNOFFICIAL')
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_3', deliveryStatus: 'PENDING' } as never)

    const result = await sendMessage({ conversationId: 'conv_1', text: 'Halo!', sentBy: 'AGENT' })

    expect(result.deliveryStatus).toBe('PENDING')
    expect(sendCoexistText).not.toHaveBeenCalled()
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ channel: 'UNOFFICIAL', deliveryStatus: 'PENDING' }),
    }))
    expect(enqueueOutboundJob).toHaveBeenCalledWith(expect.objectContaining({
      messageId: 'msg_3',
      channel: 'UNOFFICIAL',
      provider: 'COEXIST',
      contactId: 'contact_1',
      payload: expect.objectContaining({ to: '6281234567890', text: 'Halo!' }),
    }))
  })

  it('passes an explicit purpose to the queue (booking system notices use SYSTEM, not BOT_REPLY), default undefined', async () => {
    routeTo('UNOFFICIAL')
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_3c', deliveryStatus: 'PENDING' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Noted', sentBy: 'BOT', purpose: 'SYSTEM' })
    expect(enqueueOutboundJob).toHaveBeenLastCalledWith(expect.objectContaining({ sentBy: 'BOT', purpose: 'SYSTEM' }))

    await sendMessage({ conversationId: 'conv_1', text: 'Halo', sentBy: 'BOT' })
    expect(vi.mocked(enqueueOutboundJob).mock.calls.at(-1)?.[0].purpose).toBeUndefined()
  })

  it('fires the first attempt immediately, so a healthy queued send is no slower than before', async () => {
    routeTo('UNOFFICIAL')
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_3b', deliveryStatus: 'PENDING' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Halo!', sentBy: 'AGENT' })

    expect(processOutboundJob).toHaveBeenCalledWith('job_1')
  })

  it('marks the message FAILED when the safety guard blocks the send', async () => {
    // Left PENDING it would be a message that silently never arrives; the reason lives on the
    // cancelled job row and the bubble shows FAILED with a retry button.
    routeTo('UNOFFICIAL')
    vi.mocked(enqueueOutboundJob).mockResolvedValue({
      jobId: 'job_blocked', blocked: true, blockingReason: 'Kontak opt-out', warnings: [],
    })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_blocked', deliveryStatus: 'PENDING' } as never)
    mockPrisma.message.update.mockResolvedValue({ id: 'msg_blocked', deliveryStatus: 'FAILED' } as never)

    const result = await sendMessage({ conversationId: 'conv_1', text: 'Promo!', sentBy: 'AGENT' })

    expect(result.deliveryStatus).toBe('FAILED')
    expect(processOutboundJob).not.toHaveBeenCalled()
  })

  it('passes the quoted parent\'s wamid as Meta context on an Official reply', async () => {
    mockPrisma.message.findUnique.mockResolvedValue({ id: 'msg_parent', externalId: 'wamid.PARENT' } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT2' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_4', deliveryStatus: 'SENT' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Baik, siap!', sentBy: 'AGENT', replyToId: 'msg_parent' })

    expect(mockPrisma.message.findUnique).toHaveBeenCalledWith({ where: { id: 'msg_parent' } })
    expect(sendMetaText).toHaveBeenCalledWith(
      expect.objectContaining({ phoneNumberId: 'pnid' }),
      '6281234567890',
      'Baik, siap!',
      'wamid.PARENT'
    )
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ replyToId: 'msg_parent' }),
      include: { replyTo: true },
    }))
  })

  it('stores replyToId locally but never puts a reply context in the queued payload', async () => {
    // wa-coexist's send API has no context/reply parameter, so the quote is a local-only
    // concept. The queued payload must not carry one either, or a worker would try to use it.
    routeTo('UNOFFICIAL')
    mockPrisma.message.findUnique.mockResolvedValue({ id: 'msg_parent', externalId: 'wamid.PARENT' } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_5', deliveryStatus: 'PENDING' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Oke', sentBy: 'AGENT', replyToId: 'msg_parent' })

    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ replyToId: 'msg_parent' }),
    }))
    const payload = vi.mocked(enqueueOutboundJob).mock.calls[0][0].payload
    expect(payload).toEqual({ to: '6281234567890', text: 'Oke', media: undefined })
  })

  it('sends with no context when the quoted parent has no externalId (e.g. a log-only handoff row)', async () => {
    mockPrisma.message.findUnique.mockResolvedValue({ id: 'msg_parent', externalId: null } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT3' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_6', deliveryStatus: 'SENT' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Halo', sentBy: 'AGENT', replyToId: 'msg_parent' })

    expect(sendMetaText).toHaveBeenCalledWith(expect.anything(), '6281234567890', 'Halo', undefined)
  })

  it('Mode uji tanpa WA (dryRun, owner 2026-10-21): a real whitelisted conversation records the message but never dispatches or queues it', async () => {
    routeTo('UNOFFICIAL')
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_dry', isTest: false, dryRun: true, contactId: 'contact_1', contact: { phone: '6282143403501' },
    } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_dry', deliveryStatus: 'SENT' } as never)

    const result = await sendMessage({ conversationId: 'conv_dry', text: 'Noted', sentBy: 'BOT', purpose: 'SYSTEM' })

    expect(result.deliveryStatus).toBe('SENT')
    expect(enqueueOutboundJob).not.toHaveBeenCalled()
    expect(sendMetaText).not.toHaveBeenCalled()
    expect(sendCoexistText).not.toHaveBeenCalled()
    expect(mockPrisma.waNumber.findFirstOrThrow).not.toHaveBeenCalled()
  })

  it('skips the real dispatch entirely for the sandbox (isTest) conversation and still records the message as SENT', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_test', isTest: true, contact: { phone: '__bot_test__' },
    } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_test', deliveryStatus: 'SENT' } as never)

    const result = await sendMessage({ conversationId: 'conv_test', text: 'Anda tertarik jalan-jalan ke mana?', sentBy: 'BOT' })

    expect(result.deliveryStatus).toBe('SENT')
    expect(sendMetaText).not.toHaveBeenCalled()
    expect(sendCoexistText).not.toHaveBeenCalled()
    expect(mockPrisma.waNumber.findFirstOrThrow).not.toHaveBeenCalled()
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ externalId: undefined, deliveryStatus: 'SENT', sentBy: 'BOT' }),
    }))
  })
})

/**
 * Fix round 1 (Ruling R79): `Message.botTrace` is the popover's primary data source and was
 * persisted RAW -- unlike `BotDecisionRun.trace`/`knowledgeRefs` (decision-recorder.ts), which
 * already go through `sanitizeTrace` before the write. Task 17 made every botTrace carry full
 * managed-knowledge fact lines (operator-authored free text), widening a gap that already
 * existed. These pin that sendMessage itself -- not inbound.ts -- is the one place that closes
 * it, at all three of this module's writes.
 */
describe('sendMessage — botTrace disanitasi sebelum ditulis (Ruling R79)', () => {
  it('mengganti string berbentuk secret di dalam botTrace dengan [REDACTED] sebelum menulis (jalur langsung)', async () => {
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_1', deliveryStatus: 'SENT' } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT1' })
    const botTrace = {
      mode: 'faq',
      draft: 'x',
      sourceTopic: 'payment',
      knowledge: {
        catalogLines: [],
        managedLines: [{ line: 'Hubungi kami di Bearer abcdefgh12345678', source: 'FAQ (v1)' }],
        rejected: [],
        gateBypassed: false,
      },
    }

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'BOT', botTrace })

    const written = mockPrisma.message.create.mock.calls[0][0].data.botTrace as {
      knowledge: { managedLines: Array<{ line: string }> }
    }
    expect(written.knowledge.managedLines[0].line).not.toContain('abcdefgh12345678')
    expect(written.knowledge.managedLines[0].line).toContain('[REDACTED]')
  })

  it('menulis botTrace sebuah keputusan biasa apa adanya, tanpa perubahan', async () => {
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_2', deliveryStatus: 'SENT' } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT2' })
    const botTrace = { mode: 'faq', draft: 'Info paket ATV.', sourceTopic: 'inclusions' }

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'BOT', botTrace })

    expect(mockPrisma.message.create.mock.calls[0][0].data.botTrace).toEqual(botTrace)
  })

  it('mensanitasi botTrace pada penulisan pesan yang diblokir kebijakan kemampuan channel', async () => {
    routeTo('OFFICIAL', true)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_blocked' } as never)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const botTrace = { mode: 'faq', draft: 'Bearer abcdefgh12345678' }

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'BOT', botTrace })

    const written = mockPrisma.message.create.mock.calls[0][0].data.botTrace as { draft: string }
    expect(written.draft).toContain('[REDACTED]')
    expect(written.draft).not.toContain('abcdefgh12345678')
    warn.mockRestore()
  })

  it('mensanitasi botTrace pada penulisan pesan yang dikirim lewat antrean (Unofficial)', async () => {
    routeTo('UNOFFICIAL')
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_3', deliveryStatus: 'PENDING' } as never)
    const botTrace = { mode: 'faq', draft: 'Bearer abcdefgh12345678' }

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'BOT', botTrace })

    const written = mockPrisma.message.create.mock.calls[0][0].data.botTrace as { draft: string }
    expect(written.draft).toContain('[REDACTED]')
    expect(written.draft).not.toContain('abcdefgh12345678')
  })

  it('tidak menulis botTrace sama sekali saat tidak ada yang dilewatkan (undefined)', async () => {
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_4', deliveryStatus: 'SENT' } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT4' })

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT' })

    expect(mockPrisma.message.create.mock.calls[0][0].data.botTrace).toBeUndefined()
  })
})

describe('sendMessage — media attachments', () => {
  const media = { url: 'https://wa-inbox.example.com/uploads/x.jpg', type: 'image' as const, mimeType: 'image/jpeg', fileName: 'x.jpg' }

  it('uploads to Meta and sends via sendMetaMedia on the Official channel, storing the returned media id', async () => {
    vi.mocked(uploadMetaMediaFromUrl).mockResolvedValue({ id: 'meta_media_1', mimeType: 'image/jpeg' })
    vi.mocked(sendMetaMedia).mockResolvedValue({ externalId: 'wamid.M1' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_m1', deliveryStatus: 'SENT' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Lihat ini', sentBy: 'AGENT', media })

    expect(uploadMetaMediaFromUrl).toHaveBeenCalledWith(expect.objectContaining({ phoneNumberId: 'pnid' }), media.url)
    expect(sendMetaMedia).toHaveBeenCalledWith(
      expect.objectContaining({ phoneNumberId: 'pnid' }),
      '6281234567890',
      'image',
      'meta_media_1',
      'Lihat ini',
      undefined
    )
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ type: 'image', mediaId: 'meta_media_1', mediaUrl: null, mimeType: 'image/jpeg', fileName: 'x.jpg' }),
    }))
  })

  it('deletes the local upload after a successful Official send, since Meta now holds a durable copy', async () => {
    vi.mocked(uploadMetaMediaFromUrl).mockResolvedValue({ id: 'meta_media_1', mimeType: 'image/jpeg' })
    vi.mocked(sendMetaMedia).mockResolvedValue({ externalId: 'wamid.M1' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_m1', deliveryStatus: 'SENT' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Lihat ini', sentBy: 'AGENT', media })

    expect(unlink).toHaveBeenCalledWith(expect.stringContaining(path.join('public', 'uploads', 'x.jpg')))
  })

  it('still deletes the local upload even when the follow-up sendMetaMedia call itself fails (Meta already has the media)', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(uploadMetaMediaFromUrl).mockResolvedValue({ id: 'meta_media_1', mimeType: 'image/jpeg' })
    vi.mocked(sendMetaMedia).mockRejectedValue(new Error('rate limited'))
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_m1b', deliveryStatus: 'FAILED' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Lihat ini', sentBy: 'AGENT', media })

    expect(unlink).toHaveBeenCalled()
    consoleErrorSpy.mockRestore()
  })

  it('does not fail the send when deleting the local upload itself throws', async () => {
    vi.mocked(uploadMetaMediaFromUrl).mockResolvedValue({ id: 'meta_media_1', mimeType: 'image/jpeg' })
    vi.mocked(sendMetaMedia).mockResolvedValue({ externalId: 'wamid.M1' })
    vi.mocked(unlink).mockRejectedValue(new Error('ENOENT'))
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_m1c', deliveryStatus: 'SENT' } as never)
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const result = await sendMessage({ conversationId: 'conv_1', text: 'Lihat ini', sentBy: 'AGENT', media })

    expect(result.deliveryStatus).toBe('SENT')
    consoleWarnSpy.mockRestore()
  })

  it('queues an Unofficial media send with the raw upload URL, and never deletes the local upload', async () => {
    routeTo('UNOFFICIAL')
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_m2', deliveryStatus: 'PENDING' } as never)

    await sendMessage({ conversationId: 'conv_1', text: '', sentBy: 'AGENT', media })

    expect(uploadMetaMediaFromUrl).not.toHaveBeenCalled()
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ type: 'image', mediaUrl: media.url }),
    }))
    expect(vi.mocked(enqueueOutboundJob).mock.calls[0][0].payload.media).toEqual(media)
    // No Meta media id exists to fall back on, so the local upload is the ONLY surviving copy
    // of this file -- deleting it would make the media unrenderable forever after. It matters
    // even more now: a retry ten minutes later still has to be able to fetch that URL.
    expect(unlink).not.toHaveBeenCalled()
  })

  it('keeps Message.type as audio and passes the audio type through to the queue', async () => {
    // The audio -> document mapping wa-coexist needs now happens in the worker's dispatch (see
    // outbound/worker.test.ts); the payload must carry the TRUE type so the worker can decide.
    routeTo('UNOFFICIAL')
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_m3', deliveryStatus: 'PENDING' } as never)

    await sendMessage({
      conversationId: 'conv_1', text: '', sentBy: 'AGENT',
      media: { url: 'https://wa-inbox.example.com/uploads/x.ogg', type: 'audio', mimeType: 'audio/ogg', fileName: 'x.ogg' },
    })

    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'audio' }) }))
    expect(vi.mocked(enqueueOutboundJob).mock.calls[0][0].payload.media?.type).toBe('audio')
  })

  it('records a FAILED message when the Meta media upload itself throws', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(uploadMetaMediaFromUrl).mockRejectedValue(new Error('download failed'))
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_m4', deliveryStatus: 'FAILED' } as never)

    const result = await sendMessage({ conversationId: 'conv_1', text: '', sentBy: 'AGENT', media })

    expect(result.deliveryStatus).toBe('FAILED')
    expect(sendMetaMedia).not.toHaveBeenCalled()
    consoleErrorSpy.mockRestore()
  })
})

/**
 * Regression cover for the audit finding "aturan kemampuan channel tidak punya caller".
 *
 * Before this, nine dropdowns on the Channel Policy page could be edited, reviewed, approved,
 * published, snapshotted and rolled back without changing a single byte of send behaviour.
 * These pin the two things that make them real: the capability is DERIVED from the payload (so
 * no caller can forget to declare it), and DISABLED actually stops the dispatch.
 */
describe('sendMessage — kebijakan kemampuan channel (regresi Temuan 2)', () => {
  it('menanyakan kemampuan yang tepat sesuai isi pesan', async () => {
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_1' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT' })
    expect(vi.mocked(resolveChannelForCapability).mock.calls[0][0]).toBe('send_text')

    for (const [type, expected] of [
      ['image', 'send_media'],
      ['video', 'send_media'],
      ['audio', 'send_audio'],
      ['document', 'send_document'],
    ] as const) {
      vi.mocked(resolveChannelForCapability).mockClear()
      await sendMessage({
        conversationId: 'conv_1',
        text: '',
        sentBy: 'AGENT',
        media: { url: 'https://x/f', type, mimeType: 'application/octet-stream' },
      })
      expect(vi.mocked(resolveChannelForCapability).mock.calls[0][0], type).toBe(expected)
    }
  })

  it('meneruskan channel eksplisit apa adanya, jadi pilihan agent tetap menang', async () => {
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_1' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT', channel: 'OFFICIAL' })

    expect(vi.mocked(resolveChannelForCapability).mock.calls[0][1]).toBe('OFFICIAL')
  })

  it('tidak mengirim apa pun saat kemampuan dimatikan kebijakan, dan mencatatnya FAILED', async () => {
    routeTo('OFFICIAL', true)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_blocked', deliveryStatus: 'FAILED' } as never)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT' })

    // The whole point: no provider call on any path.
    expect(sendMetaText).not.toHaveBeenCalled()
    expect(sendCoexistText).not.toHaveBeenCalled()
    expect(enqueueOutboundJob).not.toHaveBeenCalled()
    // Visible to the agent rather than silently dropped.
    expect(mockPrisma.message.create.mock.calls[0][0].data).toMatchObject({ deliveryStatus: 'FAILED' })
    warn.mockRestore()
  })

  it('tetap tidak mengirim saat dimatikan meski agent memilih channel sendiri', async () => {
    routeTo('UNOFFICIAL', true)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_blocked' } as never)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT', channel: 'UNOFFICIAL' })

    expect(sendCoexistText).not.toHaveBeenCalled()
    expect(enqueueOutboundJob).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})

// Temuan I-4a, fix round 1: gerbang baru Task 9 (`!conversation.contact.phone` -> blocked
// FAILED message) yang belum punya test sama sekali di review pertama. `sendMessage` hanya
// pernah membawa WhatsApp (Meta Official / coexist Unofficial) -- keduanya butuh nomor asli, dan
// Contact.phone jadi nullable sejak Task 9 (kontak lahir dari IG/FB/email). Pola persis meniru
// describe block "kebijakan kemampuan channel" di atas: pastikan TIDAK SATU PUN provider
// dipanggil, dan Message FAILED + broadcast tetap terjadi (bukan crash/silent drop).
describe('sendMessage — percakapan WhatsApp tanpa nomor (BSUID, owner 2026-11-27)', () => {
  const noPhoneConv = {
    id: 'conv_1', contactId: 'contact_1', isTest: false, dryRun: false, contact: { phone: null },
    channelIdentity: { platform: 'WHATSAPP', externalId: 'MY.1', bsuid: 'MY.1' },
  }

  it('teks: dipaksa Official dan dikirim ke BSUID; Unofficial/antrean tidak tersentuh', async () => {
    routeTo('OFFICIAL')
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue(noPhoneConv as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_b1', deliveryStatus: 'SENT' } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.B1' })

    const result = await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT' })

    expect(resolveChannelForCapability).toHaveBeenCalledWith('send_text', 'OFFICIAL')
    expect(sendMetaText).toHaveBeenCalledWith({ phoneNumberId: 'pnid', accessToken: 'tok' }, { bsuid: 'MY.1' }, 'halo', undefined)
    expect(sendCoexistText).not.toHaveBeenCalled()
    expect(enqueueOutboundJob).not.toHaveBeenCalled()
    expect(result.deliveryStatus).toBe('SENT')
    expect(mockPrisma.message.create.mock.calls[0][0].data).toMatchObject({ channel: 'OFFICIAL', externalId: 'wamid.B1', deliveryStatus: 'SENT' })
  })

  it('pemanggil memilih UNOFFICIAL: tetap Official (dicatat), karena Unofficial butuh nomor', async () => {
    routeTo('OFFICIAL')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue(noPhoneConv as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_b2', deliveryStatus: 'SENT' } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.B2' })

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT', channel: 'UNOFFICIAL' })

    expect(resolveChannelForCapability).toHaveBeenCalledWith('send_text', 'OFFICIAL')
    expect(sendMetaText).toHaveBeenCalledTimes(1)
    expect(enqueueOutboundJob).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('lampiran: diunggah ke Meta lalu dikirim ke BSUID', async () => {
    routeTo('OFFICIAL')
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue(noPhoneConv as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_b3', deliveryStatus: 'SENT' } as never)
    vi.mocked(uploadMetaMediaFromUrl).mockResolvedValue({ id: 'media1' } as never)
    vi.mocked(sendMetaMedia).mockResolvedValue({ externalId: 'wamid.B3' })

    await sendMessage({ conversationId: 'conv_1', text: 'cap', sentBy: 'AGENT', media: { url: 'https://x/y.jpg', type: 'image', mimeType: 'image/jpeg' } })

    expect(sendMetaMedia).toHaveBeenCalledWith({ phoneNumberId: 'pnid', accessToken: 'tok' }, { bsuid: 'MY.1' }, 'image', 'media1', 'cap', undefined)
    expect(resolveChannelForCapability).toHaveBeenCalledWith('send_media', 'OFFICIAL')
  })

  it('kontak ber-nomor tidak berubah: pilihan channel pemanggil dihormati dan nomor dipakai', async () => {
    routeTo('OFFICIAL')
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({ ...noPhoneConv, contact: { phone: '6281234567890' } } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_b4', deliveryStatus: 'SENT' } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.B4' })

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT', channel: 'OFFICIAL' })

    expect(resolveChannelForCapability).toHaveBeenCalledWith('send_text', 'OFFICIAL')
    expect(sendMetaText).toHaveBeenCalledWith(expect.anything(), '6281234567890', 'halo', undefined)
  })

  it('tanpa nomor DAN tanpa bsuid tetap dicatat FAILED tanpa menyentuh provider', async () => {
    routeTo('OFFICIAL')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({ ...noPhoneConv, channelIdentity: { platform: 'WHATSAPP', externalId: 'x', bsuid: null } } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_b5', deliveryStatus: 'FAILED' } as never)
    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT' })
    expect(sendMetaText).not.toHaveBeenCalled()
    expect(mockPrisma.message.create.mock.calls[0][0].data).toMatchObject({ deliveryStatus: 'FAILED' })
  })
})

describe('sendMessage — kontak tanpa nomor telepon (Temuan I-4a, fix round 1)', () => {
  it('mencatat Message FAILED dan broadcast, tanpa memanggil satu pun provider, saat contact.phone null', async () => {
    routeTo('OFFICIAL')
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_1', contactId: 'contact_1', isTest: false, contact: { phone: null },
    } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_blocked', deliveryStatus: 'FAILED' } as never)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT' })

    // Yang paling penting: tidak satu pun jalur pengiriman WhatsApp tersentuh, Official maupun
    // Unofficial (langsung ataupun lewat sendViaQueue/enqueueOutboundJob).
    expect(sendMetaText).not.toHaveBeenCalled()
    expect(sendMetaMedia).not.toHaveBeenCalled()
    expect(sendCoexistText).not.toHaveBeenCalled()
    expect(sendCoexistMedia).not.toHaveBeenCalled()
    expect(enqueueOutboundJob).not.toHaveBeenCalled()
    expect(uploadMetaMediaFromUrl).not.toHaveBeenCalled()

    // Dicatat sebagai FAILED (bubble + tombol retry di UI), bukan dilempar sebagai exception.
    expect(mockPrisma.message.create.mock.calls[0][0].data).toMatchObject({
      conversationId: 'conv_1',
      deliveryStatus: 'FAILED',
    })
    expect(broadcast).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'message.created', conversationId: 'conv_1' }),
    )
    expect(result).toEqual({ id: 'msg_blocked', deliveryStatus: 'FAILED' })
    error.mockRestore()
  })

  it('gerbang ini berjalan SEBELUM cabang Unofficial (sendViaQueue tidak pernah dipanggil)', async () => {
    // routing.disabled tetap false di sini -- ini membuktikan gerbang phone-null berdiri
    // sendiri, bukan kebetulan lolos lewat gerbang kemampuan channel yang sudah ada.
    routeTo('UNOFFICIAL')
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_1', contactId: 'contact_1', isTest: false, contact: { phone: null },
    } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_blocked', deliveryStatus: 'FAILED' } as never)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await sendMessage({ conversationId: 'conv_1', text: 'halo', sentBy: 'AGENT' })

    expect(enqueueOutboundJob).not.toHaveBeenCalled()
    expect(sendCoexistText).not.toHaveBeenCalled()
    error.mockRestore()
  })
})

// Task 5: cabang platform Facebook Messenger. Berdiri DI ATAS seluruh mesin khusus WhatsApp
// (capability matrix, gerbang contact.phone, waNumber) -- kontak Facebook tidak punya nomor
// telepon sama sekali, identitasnya PSID di ChannelIdentity. MessageChannel { OFFICIAL,
// UNOFFICIAL } tetap dua jalur DI DALAM WhatsApp; kirim Messenger memakai 'OFFICIAL' sebagai
// nilai channel karena ia juga real Graph API call, bukan nilai enum ketiga.
describe('sendMessage — platform Facebook Messenger (Task 5)', () => {
  it('mengirim lewat Graph API Messenger, bukan mesin WhatsApp, dan mencatat SENT dengan externalId Graph', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_fb', channelIdentity: { externalId: 'psid_abc' },
    } as never)
    vi.mocked(sendMessengerText).mockResolvedValue({ externalId: 'm_out_1' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_fb', deliveryStatus: 'SENT' } as never)

    const result = await sendMessage({ conversationId: 'conv_fb', text: 'Halo!', sentBy: 'AGENT', platform: 'FACEBOOK' })

    expect(sendMessengerText).toHaveBeenCalledWith('psid_abc', 'Halo!', 'FACEBOOK')
    expect(sendMetaText).not.toHaveBeenCalled()
    expect(sendCoexistText).not.toHaveBeenCalled()
    expect(resolveChannelForCapability).not.toHaveBeenCalled()
    expect(mockPrisma.waNumber.findFirstOrThrow).not.toHaveBeenCalled()
    expect(result.deliveryStatus).toBe('SENT')
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ channel: 'OFFICIAL', externalId: 'm_out_1', deliveryStatus: 'SENT', sentBy: 'AGENT' }),
    }))
  })

  it('mencatat FAILED saat sendMessengerText melempar (mis. di luar jendela 24 jam), tanpa melempar sendMessage sendiri', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_fb', channelIdentity: { externalId: 'psid_abc' },
    } as never)
    vi.mocked(sendMessengerText).mockRejectedValue(new Error('Facebook menolak: sudah lewat 24 jam sejak pesan terakhir pelanggan'))
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_fb2', deliveryStatus: 'FAILED' } as never)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await sendMessage({ conversationId: 'conv_fb', text: 'Halo!', sentBy: 'BOT', platform: 'FACEBOOK' })

    expect(result.deliveryStatus).toBe('FAILED')
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deliveryStatus: 'FAILED' }),
    }))
    errorSpy.mockRestore()
  })

  it('mencatat FAILED tanpa memanggil sendMessengerText saat percakapan tidak punya ChannelIdentity (PSID)', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({ id: 'conv_fb', channelIdentity: null } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_fb3', deliveryStatus: 'FAILED' } as never)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await sendMessage({ conversationId: 'conv_fb', text: 'Halo!', sentBy: 'AGENT', platform: 'FACEBOOK' })

    expect(sendMessengerText).not.toHaveBeenCalled()
    expect(result.deliveryStatus).toBe('FAILED')
    errorSpy.mockRestore()
  })

  // Penjaga regresi: jalur WhatsApp default (tanpa platform, atau platform: 'WHATSAPP')
  // tidak boleh ikut tersentuh sama sekali oleh cabang baru ini.
  it('tidak menyentuh sendMessengerText sama sekali saat platform tidak diberikan (default WhatsApp)', async () => {
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT_X' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_wa', deliveryStatus: 'SENT' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Halo!', sentBy: 'AGENT' })

    expect(sendMessengerText).not.toHaveBeenCalled()
    expect(sendMetaText).toHaveBeenCalled()
  })
})

// Review round 1, Temuan 1: `platform` sebagai parameter yang harus diingat pemanggil gagal
// ke arah paling membingungkan (default WhatsApp) ketika tidak diisi -- percakapan Facebook
// yang SUDAH ada di Inbox (Task 3+4) tidak pernah bisa dibalas karena setiap panggilan nyata
// (POST /api/send) tidak pernah mengoper `platform`. Perbaikan: platform DITURUNKAN dari
// `conversation.channelIdentity.platform`, bukan diminta dari pemanggil.
describe('sendMessage — platform diturunkan dari conversation, bukan parameter (Temuan 1, fix round 1)', () => {
  it('mengirim lewat Messenger saat channelIdentity.platform Facebook, TANPA pemanggil mengoper platform apa pun', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_fb', channelIdentity: { platform: 'FACEBOOK', externalId: 'psid_derived' },
    } as never)
    vi.mocked(sendMessengerText).mockResolvedValue({ externalId: 'm_out_derived' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_fb_derived', deliveryStatus: 'SENT' } as never)

    // TIDAK ADA `platform` di sini -- inilah persis yang dikirim POST /api/send hari ini.
    const result = await sendMessage({ conversationId: 'conv_fb', text: 'Halo dari agen', sentBy: 'AGENT' })

    expect(sendMessengerText).toHaveBeenCalledWith('psid_derived', 'Halo dari agen', 'FACEBOOK')
    expect(sendMetaText).not.toHaveBeenCalled()
    expect(sendCoexistText).not.toHaveBeenCalled()
    expect(resolveChannelForCapability).not.toHaveBeenCalled()
    expect(result.deliveryStatus).toBe('SENT')
  })

  it('tetap lewat jalur WhatsApp saat channelIdentity.platform WhatsApp, tanpa platform diberikan', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_1', contactId: 'contact_1', contact: { phone: '6281234567890' },
      channelIdentity: { platform: 'WHATSAPP', externalId: '6281234567890' },
    } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT_Y' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_wa_y', deliveryStatus: 'SENT' } as never)

    await sendMessage({ conversationId: 'conv_1', text: 'Halo!', sentBy: 'AGENT' })

    expect(sendMessengerText).not.toHaveBeenCalled()
    expect(sendMetaText).toHaveBeenCalled()
  })

  it('memperlakukan channelIdentity null sebagai WhatsApp (baris pra-backfill, perilaku lama)', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_1', contactId: 'contact_1', contact: { phone: '6281234567890' }, channelIdentity: null,
    } as never)
    vi.mocked(sendMetaText).mockResolvedValue({ externalId: 'wamid.OUT_Z' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_wa_z', deliveryStatus: 'SENT' } as never)

    const result = await sendMessage({ conversationId: 'conv_1', text: 'Halo!', sentBy: 'AGENT' })

    expect(sendMessengerText).not.toHaveBeenCalled()
    expect(sendMetaText).toHaveBeenCalled()
    expect(result.deliveryStatus).toBe('SENT')
  })

  it('override eksplisit params.platform tetap menang atas channelIdentity (jalur test/masa depan)', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_fb', channelIdentity: { platform: 'FACEBOOK', externalId: 'psid_x' },
    } as never)
    vi.mocked(sendMessengerText).mockResolvedValue({ externalId: 'm_out_override' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_override', deliveryStatus: 'SENT' } as never)

    await sendMessage({ conversationId: 'conv_fb', text: 'Halo!', sentBy: 'AGENT', platform: 'FACEBOOK' })

    expect(sendMessengerText).toHaveBeenCalledWith('psid_x', 'Halo!', 'FACEBOOK')
  })
})

// Review round 1, Temuan 2: lampiran di jalur Facebook harus gagal TERLIHAT (Message FAILED +
// broadcast), bukan diam-diam mengirim teksnya saja dan kehilangan lampirannya tanpa jejak.
describe('sendMessage — lampiran di jalur Facebook gagal terlihat, bukan hilang diam-diam (Temuan 2, fix round 1)', () => {
  it('mencatat FAILED + broadcast dan TIDAK memanggil sendMessengerText sama sekali saat media disertakan', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_fb', channelIdentity: { platform: 'FACEBOOK', externalId: 'psid_abc' },
    } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_fb_media', deliveryStatus: 'FAILED' } as never)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await sendMessage({
      conversationId: 'conv_fb',
      text: 'Lihat ini',
      sentBy: 'AGENT',
      platform: 'FACEBOOK',
      media: { url: 'https://wa-inbox.example.com/uploads/x.jpg', type: 'image', mimeType: 'image/jpeg' },
    })

    expect(sendMessengerText).not.toHaveBeenCalled()
    expect(result.deliveryStatus).toBe('FAILED')
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        deliveryStatus: 'FAILED',
        // String PENUH, bukan stringContaining -- pesan ini pernah berubah diam-diam dari
        // "balas lewat Messenger" jadi "balas lewat aplikasi Facebook" (regresi, kembali
        // di fix round 2 Temuan 2) tanpa satu pun tes yang merah. Messenger adalah nama
        // APLIKASI yang membawa DM Facebook -- lihat komentar namaAplikasi di send.ts.
        content: 'Kirim lampiran ke Facebook belum didukung -- kirim teks, atau balas lewat Messenger',
      }),
    }))
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'message.created', conversationId: 'conv_fb' }))
    errorSpy.mockRestore()
  })
})

// Task 3 (omnichannel Instagram): percakapan Instagram memakai jalur Messenger yang sama
// dengan Facebook (adapter, endpoint, dan token yang sama -- akun Instagram Professional
// tertaut ke Page yang sama), dibedakan hanya oleh `platform` yang diteruskan ke bawah.
describe('percakapan Instagram', () => {
  it('merutekan ke jalur Messenger dengan platform INSTAGRAM', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_ig', contact: { phone: null },
      channelIdentity: { platform: 'INSTAGRAM', externalId: 'igsid_777' },
    } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_1' } as never)
    vi.mocked(sendMessengerText).mockResolvedValue({ externalId: 'm_ig_1' })

    await sendMessage({ conversationId: 'conv_ig', text: 'Halo!', sentBy: 'AGENT' })

    expect(sendMessengerText).toHaveBeenCalledWith('igsid_777', 'Halo!', 'INSTAGRAM')
  })

  // Kontak Instagram tidak pernah punya nomor telepon. Kalau cabang platform tidak ada,
  // pengiriman jatuh ke gerbang `!contact.phone` jalur WhatsApp dan SELALU gagal -- dengan
  // pesan yang menyesatkan pula.
  it('tidak pernah jatuh ke gerbang nomor telepon WhatsApp', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_ig', contact: { phone: null },
      channelIdentity: { platform: 'INSTAGRAM', externalId: 'igsid_777' },
    } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_1' } as never)
    vi.mocked(sendMessengerText).mockResolvedValue({ externalId: 'm_ig_1' })

    const hasil = await sendMessage({ conversationId: 'conv_ig', text: 'Halo!', sentBy: 'AGENT' })

    expect(hasil).toBeTruthy()
    expect(sendMessengerText).toHaveBeenCalled()
  })

  // Kelas bug yang sama yang attachmentPlaceholder tutup di sisi masuk: gagal TERLIHAT,
  // bukan diam-diam mengirim teksnya saja dan kehilangan lampirannya tanpa jejak.
  it('menolak lampiran secara terlihat, tanpa memanggil provider sama sekali', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_ig', contact: { phone: null },
      channelIdentity: { platform: 'INSTAGRAM', externalId: 'igsid_777' },
    } as never)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_gagal', deliveryStatus: 'FAILED' } as never)

    await sendMessage({
      conversationId: 'conv_ig', text: '', sentBy: 'AGENT',
      media: { type: 'image', url: 'https://x/y.jpg', mimeType: 'image/jpeg' },
    })

    expect(sendMessengerText).not.toHaveBeenCalled()
    const data = mockPrisma.message.create.mock.calls[0][0].data as { deliveryStatus?: string; content?: string }
    expect(data.deliveryStatus).toBe('FAILED')
    // String PENUH, sepadan dengan padanan Facebook-nya di atas.
    expect(data.content).toBe('Kirim lampiran ke Instagram belum didukung -- kirim teks, atau balas lewat Instagram')
    // "Terlihat" di repo ini berarti DUA hal: baris Message FAILED (dicek di atas) DAN
    // broadcast ke Inbox -- padanan Facebook-nya menegaskan keduanya, tes ini sebelumnya
    // hanya menegaskan separuh klaim namanya sendiri.
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'message.created', conversationId: 'conv_ig' }))
  })
})

// Task 8 (fase email): percakapan EMAIL punya jalurnya sendiri (src/lib/gmail/send.ts), dicek
// SEBELUM gerbang contact.phone WhatsApp -- kontak email tidak pernah punya nomor telepon.
describe('percakapan EMAIL', () => {
  it('percakapan EMAIL dirutekan ke sendEmailMessage, tidak menyentuh jalur WhatsApp', async () => {
    mockPrisma.conversation.findUniqueOrThrow.mockResolvedValue({
      id: 'conv_mail', isTest: false, contact: { phone: null }, channelIdentity: { platform: 'EMAIL', externalId: 'sinta@example.com' },
    } as never)
    vi.mocked(sendEmailMessage).mockResolvedValue({ id: 'msg_mail' } as never)

    const result = await sendMessage({ conversationId: 'conv_mail', text: 'Halo', sentBy: 'AGENT' })

    expect(result).toEqual({ id: 'msg_mail' })
    expect(sendEmailMessage).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conv_mail', text: 'Halo' }), undefined)
    expect(mockPrisma.waNumber.findFirstOrThrow).not.toHaveBeenCalled()
  })
})
