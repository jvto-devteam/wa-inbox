import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { GET } from './route'

// `vi.mock` factories are hoisted above regular imports and `let`/`const`
// declarations, so the mock instance must be constructed inline inside the
// factory (referencing only the already-imported `mockDeep` and the erased
// `PrismaClient` type) rather than via an outer variable — otherwise the
// factory throws "Cannot access ... before initialization".
vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))

const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

beforeEach(() => {
  mockReset(mockPrisma)
  // Every unfiltered GET calls ensureTestConversation() first (see route.ts), which looks up
  // the sandbox contact by its channel identity, creates it if unknown, then upserts the
  // conversation -- give it harmless defaults so tests that don't care about that behavior
  // don't have to configure it themselves.
  mockPrisma.channelIdentity.findUnique.mockResolvedValue(null)
  mockPrisma.contact.create.mockResolvedValue({ id: 'contact_test' } as never)
  mockPrisma.channelIdentity.upsert.mockResolvedValue({ id: 'identity_test', contactId: 'contact_test' } as never)
  mockPrisma.conversation.upsert.mockResolvedValue({ id: 'conv_test' } as never)
  mockPrisma.bookingAction.findMany.mockResolvedValue([] as never)
})

describe('GET /api/conversations', () => {
  it('returns conversations ordered by lastMessageAt desc, with contact + last message + labels', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([{
      id: 'conv_1',
      replyMode: 'AUTO',
      status: 'OPEN',
      pipelineStage: 'nego',
      lastMessageAt: new Date('2026-07-25T10:00:00Z'),
      contact: { name: 'Bruno Figarola', phone: '6281234567890' },
      messages: [{ content: 'Halo!', sentBy: 'CUSTOMER', createdAt: new Date() }],
      labels: [{ label: { id: 'lbl_1', name: 'Confirmed Booking', color: '#3C6B42' } }],
    }] as never)

    const res = await GET(new Request('http://localhost/api/conversations'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body[0]).toEqual(expect.objectContaining({
      id: 'conv_1',
      contactName: 'Bruno Figarola',
      contactPhone: '6281234567890',
      lastMessage: 'Halo!',
      lastMessageSentBy: 'CUSTOMER',
      replyMode: 'AUTO',
      pipelineStage: 'nego',
      labels: [{ id: 'lbl_1', name: 'Confirmed Booking', color: '#3C6B42' }],
    }))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 50, skip: 0 }))
  })

  it('memuat halaman berikutnya berdasarkan offset', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)

    await GET(new Request('http://localhost/api/conversations?offset=50'))

    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 50, skip: 50 }))
  })

  it('membatasi isi pesan terakhir menjadi cuplikan pendek untuk list', async () => {
    const longMessage = 'x'.repeat(500)
    mockPrisma.conversation.findMany.mockResolvedValue([{
      id: 'conv_long', replyMode: 'MANUAL', status: 'OPEN', pipelineStage: 'new',
      lastMessageAt: new Date('2026-07-25T10:00:00Z'),
      contact: { name: 'Tamu', phone: '6281' }, messages: [{ content: longMessage, sentBy: 'CUSTOMER' }], labels: [],
    }] as never)

    const res = await GET(new Request('http://localhost/api/conversations'))
    const body = await res.json()

    expect(body[0].lastMessage).toBe('x'.repeat(240))
  })

  it('surfaces the messaging platform derived from channelIdentity, alongside orderChannel', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([{
      id: 'conv_1',
      replyMode: 'AUTO',
      status: 'OPEN',
      pipelineStage: 'nego',
      lastMessageAt: new Date('2026-07-25T10:00:00Z'),
      contact: { name: 'Bruno Figarola', phone: '6281234567890' },
      messages: [],
      labels: [],
      channelIdentity: { platform: 'FACEBOOK' },
      orderChannel: 'KLOOK',
    }] as never)

    const res = await GET(new Request('http://localhost/api/conversations'))
    const body = await res.json()

    // Two different facts about the same row -- platform (messaging channel) and orderChannel
    // (booking origin) -- must both survive, neither one overwriting the other.
    expect(body[0].platform).toBe('FACEBOOK')
    expect(body[0].orderChannel).toBe('KLOOK')
  })

  it('surfaces platform as null when the conversation has no channelIdentity', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([{
      id: 'conv_1',
      replyMode: 'AUTO',
      status: 'OPEN',
      pipelineStage: 'new',
      lastMessageAt: new Date('2026-07-25T10:00:00Z'),
      contact: { name: 'Zayar', phone: '6281234567890' },
      messages: [],
      labels: [],
      channelIdentity: null,
    }] as never)

    const res = await GET(new Request('http://localhost/api/conversations'))
    const body = await res.json()

    expect(body[0].platform).toBeNull()
  })

  it('selects only platform from channelIdentity, not the whole row', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({ channelIdentity: { select: { platform: true } } }),
    }))
  })

  it('surfaces the booking guest name derived from bookingData, next to the contact name', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([{
      id: 'conv_1',
      replyMode: 'AUTO',
      status: 'OPEN',
      pipelineStage: 'nego',
      lastMessageAt: new Date('2026-07-25T10:00:00Z'),
      contact: { name: 'Zayar', phone: '6281234567890' },
      bookingData: { id: 'JVTO-3754', guest: 'Muhammad Zayar' },
      messages: [],
      labels: [],
    }] as never)

    const res = await GET(new Request('http://localhost/api/conversations'))
    const body = await res.json()

    expect(body[0].bookingGuestName).toBe('Muhammad Zayar')
  })

  it('surfaces bookingGuestName as null when there is no booking on file', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([{
      id: 'conv_1',
      replyMode: 'AUTO',
      status: 'OPEN',
      pipelineStage: 'new',
      lastMessageAt: new Date('2026-07-25T10:00:00Z'),
      contact: { name: 'Zayar', phone: '6281234567890' },
      bookingData: null,
      messages: [],
      labels: [],
    }] as never)

    const res = await GET(new Request('http://localhost/api/conversations'))
    const body = await res.json()

    expect(body[0].bookingGuestName).toBeNull()
  })

  it('surfaces the last message sender as null when a conversation has no messages yet', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([{
      id: 'conv_2',
      replyMode: 'AUTO',
      status: 'OPEN',
      lastMessageAt: new Date('2026-07-25T10:00:00Z'),
      contact: { name: null, phone: '6281234567891' },
      messages: [],
      labels: [],
    }] as never)

    const res = await GET(new Request('http://localhost/api/conversations'))
    const body = await res.json()

    expect(body[0]).toEqual(expect.objectContaining({ lastMessage: null, lastMessageSentBy: null }))
  })

  it('filters by a search query matching contact name or message content', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations?q=ijen'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.arrayContaining([
          expect.objectContaining({ contact: expect.objectContaining({ name: { contains: 'ijen', mode: 'insensitive' } }) }),
          expect.objectContaining({ messages: expect.objectContaining({ some: { content: { contains: 'ijen', mode: 'insensitive' } } }) }),
        ]),
      }),
    }))
  })

  it('filters by orderChannel, matching conversations whose booking came from that platform', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations?orderChannel=JVTO'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orderChannel: 'JVTO' },
    }))
  })

  it('filters group FOLLOWUP by open FOLLOW_UP summary item', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([])
    await GET(new Request('http://localhost/api/conversations?group=FOLLOWUP'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { summaryItem: { is: { kind: 'FOLLOW_UP', state: 'OPEN' } } },
    }))
  })

  it.each(['JVTO', 'KLOOK'] as const)('filters group %s by booking orderChannel', async (group) => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request(`http://localhost/api/conversations?group=${group}`))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orderChannel: group },
    }))
  })

  it.each([['CREW', 'Crew'], ['VENDOR', 'Vendor']] as const)('filters group %s by label name', async (group, label) => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request(`http://localhost/api/conversations?group=${group}`))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { labels: { some: { label: { name: { equals: label, mode: 'insensitive' } } } } },
    }))
  })

  it('filters OTHER to conversations outside JVTO/KLOOK and without Crew/Vendor labels', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations?group=OTHER'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        AND: [
          { OR: [{ orderChannel: null }, { orderChannel: { notIn: ['JVTO', 'KLOOK'] } }] },
          { labels: { none: { label: { name: { in: ['Crew', 'Vendor'], mode: 'insensitive' } } } } },
        ],
      },
    }))
  })

  it('rejects an unknown fixed inbox group', async () => {
    const res = await GET(new Request('http://localhost/api/conversations?group=WHATSAPP'))
    expect(res.status).toBe(400)
    expect(mockPrisma.conversation.findMany).not.toHaveBeenCalled()
  })

  it('combines a search query and an orderChannel filter rather than one overriding the other', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations?q=ijen&orderChannel=JVTO'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.any(Array),
        orderChannel: 'JVTO',
      }),
    }))
  })

  it('filters by platform, matching conversations whose channel identity is on that platform', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations?platform=FACEBOOK'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { channelIdentity: { platform: 'FACEBOOK' } },
    }))
  })

  it('filter WhatsApp juga menyertakan percakapan lama tanpa channel identity', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations?platform=WHATSAPP'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        AND: [{ OR: [{ channelIdentity: { platform: 'WHATSAPP' } }, { channelIdentityId: null }] }],
      },
    }))
  })

  // "Semua" (the All tab) must send no `platform` param at all -- confirming here that the
  // unfiltered request applies no channelIdentity filter, not merely one that happens to
  // match everything. channelIdentityId is nullable, so a relation filter here would behave
  // like an inner join and silently drop any conversation with no channel identity.
  it('applies no channelIdentity filter at all when platform is omitted ("Semua")', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: undefined })
    )
  })

  it('rejects an unrecognized platform value instead of passing it through to Prisma', async () => {
    const res = await GET(new Request('http://localhost/api/conversations?platform=BOGUS'))
    expect(res.status).toBe(400)
    expect(mockPrisma.conversation.findMany).not.toHaveBeenCalled()
  })

  it('filters by labelId, matching conversations that have that label attached', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations?labelId=lbl_1'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { labels: { some: { labelId: 'lbl_1' } } },
    }))
  })

  it('treats a whitespace-only q as no search, returning the unfiltered list', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations?q=%20%20'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: undefined,
    }))
  })

  it('includes each conversation\'s unread inbound message count, counted since its own lastReadAt', async () => {
    const lastReadAt = new Date('2026-07-26T00:00:00Z')
    mockPrisma.conversation.findMany.mockResolvedValue([
      { id: 'conv_1', replyMode: 'AUTO', status: 'OPEN', lastMessageAt: new Date(), lastReadAt, contact: { name: 'A', phone: '1' }, messages: [], labels: [] },
      { id: 'conv_2', replyMode: 'AUTO', status: 'OPEN', lastMessageAt: new Date(), lastReadAt: null, contact: { name: 'B', phone: '2' }, messages: [], labels: [] },
    ] as never)
    mockPrisma.message.count.mockResolvedValueOnce(2).mockResolvedValueOnce(0)

    const res = await GET(new Request('http://localhost/api/conversations'))
    const body = await res.json()

    expect(body[0].unreadCount).toBe(2)
    expect(body[1].unreadCount).toBe(0)
    expect(mockPrisma.message.count).toHaveBeenNthCalledWith(1, {
      where: { conversationId: 'conv_1', direction: 'INBOUND', createdAt: { gt: lastReadAt } },
    })
    // A conversation never opened before (lastReadAt: null) must count every inbound message,
    // not silently report zero -- `gt: null` in Prisma would match nothing.
    expect(mockPrisma.message.count).toHaveBeenNthCalledWith(2, {
      where: { conversationId: 'conv_2', direction: 'INBOUND', createdAt: { gt: expect.any(Date) } },
    })
  })

  it('orders pinned conversations first, ahead of lastMessageAt', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)
    await GET(new Request('http://localhost/api/conversations'))
    expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: [{ isPinned: 'desc' }, { lastMessageAt: 'desc' }] })
    )
  })

  it('surfaces isPinned and isTest on each conversation', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([{
      id: 'conv_test', replyMode: 'AUTO', status: 'OPEN', lastMessageAt: new Date(), isPinned: true, isTest: true,
      contact: { name: '🧪 Tes Bot (Internal)', phone: '__bot_test__' }, messages: [], labels: [],
    }] as never)

    const res = await GET(new Request('http://localhost/api/conversations'))
    const body = await res.json()

    expect(body[0]).toEqual(expect.objectContaining({ isPinned: true, isTest: true }))
  })

  it('ensures the sandbox test conversation exists on an unfiltered load, but not on a search', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([] as never)

    await GET(new Request('http://localhost/api/conversations'))
    expect(mockPrisma.channelIdentity.findUnique).toHaveBeenCalledTimes(1)

    await GET(new Request('http://localhost/api/conversations?q=ijen'))
    expect(mockPrisma.channelIdentity.findUnique).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/conversations openChangeRequests', () => {
  const conv = (id: string, bookingData: unknown) => ({
    id, replyMode: 'AUTO', status: 'OPEN', pipelineStage: 'nego', lastMessageAt: new Date('2026-07-25T10:00:00Z'),
    contact: { name: 'A', phone: '1' }, messages: [], labels: [], bookingData,
  })

  it('label stays while TASK open, counted in one query, scoped to current booking', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([
      conv('c1', { booking_id: 77 }), conv('c2', null), conv('c3', { booking_id: 5 }),
    ] as never)
    mockPrisma.bookingAction.findMany.mockResolvedValue([
      { conversationId: 'c1', bookingId: '77' },
      { conversationId: 'c1', bookingId: null },
      { conversationId: 'c1', bookingId: '12' },
      { conversationId: 'c2', bookingId: '12' },
      { conversationId: 'c3', bookingId: '5' },
    ] as never)
    const body = await (await GET(new Request('http://localhost/api/conversations'))).json()
    expect(body.map((c: { openChangeRequests: number }) => c.openChangeRequests)).toEqual([2, 0, 1])
    expect(mockPrisma.bookingAction.findMany).toHaveBeenCalledTimes(1)
    expect(mockPrisma.bookingAction.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { conversationId: { in: ['c1', 'c2', 'c3'] }, state: 'OPEN', type: { in: ['CHANGE', 'TASK'] } },
    }))
  })

  it('label gone after done, and no expiry after 30 days', async () => {
    mockPrisma.conversation.findMany.mockResolvedValue([conv('c1', { booking_id: 77 })] as never)
    // Tidak ada filter umur: kueri hanya menyaring state OPEN, jadi aksi 30+ hari tetap terhitung.
    mockPrisma.bookingAction.findMany.mockResolvedValue([{ conversationId: 'c1', bookingId: '77', createdAt: new Date('2026-01-01') }] as never)
    let body = await (await GET(new Request('http://localhost/api/conversations'))).json()
    expect(body[0].openChangeRequests).toBe(1)
    const where = mockPrisma.bookingAction.findMany.mock.calls[0][0]?.where as Record<string, unknown>
    expect(where).not.toHaveProperty('createdAt')
    mockPrisma.bookingAction.findMany.mockResolvedValue([] as never)
    body = await (await GET(new Request('http://localhost/api/conversations'))).json()
    expect(body[0].openChangeRequests).toBe(0)
  })
})
