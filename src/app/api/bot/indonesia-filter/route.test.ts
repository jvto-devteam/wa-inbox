import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { verifySessionToken } from '@/lib/auth/session'
import { writeBotAuditLog } from '@/lib/bot-control/audit'
import { POST } from './route'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/auth/session', () => ({ verifySessionToken: vi.fn() }))
vi.mock('@/lib/bot-control/audit', () => ({ writeBotAuditLog: vi.fn() }))

const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

function request(withCookie = true) {
  return new Request('http://localhost/api/bot/indonesia-filter', {
    method: 'POST',
    headers: withCookie ? { cookie: 'wa_inbox_session=tok' } : {},
  })
}

beforeEach(() => {
  mockReset(mockPrisma)
  vi.clearAllMocks()
  vi.mocked(verifySessionToken).mockResolvedValue({ accountId: 'acc_admin', role: 'ADMIN', tokenVersion: 0 })
  vi.mocked(writeBotAuditLog).mockResolvedValue('audit_1')
  mockPrisma.conversation.updateMany.mockResolvedValue({ count: 0 } as never)
  mockPrisma.account.findUnique.mockResolvedValue({ name: 'Admin Satu' } as never)
})

describe('POST /api/bot/indonesia-filter', () => {
  it('flips skipBotForIndonesianNumbers when called by an admin', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ skipBotForIndonesianNumbers: false, botAutoReplyAll: true } as never)
    mockPrisma.settings.update.mockResolvedValue({ skipBotForIndonesianNumbers: true } as never)
    const res = await POST(request())
    expect((await res.json()).skipBotForIndonesianNumbers).toBe(true)
  })

  it('bulk-deactivates every Indonesian-number conversation when turning the filter On, regardless of their current state', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ skipBotForIndonesianNumbers: false, botAutoReplyAll: true } as never)
    mockPrisma.settings.update.mockResolvedValue({ skipBotForIndonesianNumbers: true } as never)

    await POST(request())

    expect(mockPrisma.settings.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { skipBotForIndonesianNumbers: true } })
    expect(mockPrisma.conversation.updateMany).toHaveBeenCalledWith({
      where: { contact: { phone: { startsWith: '62' } } },
      data: { replyMode: 'MANUAL' },
    })
  })

  it('restores Indonesian-number conversations to the current overall bot mode when turning the filter Off', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ skipBotForIndonesianNumbers: true, botAutoReplyAll: true } as never)
    mockPrisma.settings.update.mockResolvedValue({ skipBotForIndonesianNumbers: false } as never)

    await POST(request())

    expect(mockPrisma.conversation.updateMany).toHaveBeenCalledWith({
      where: { contact: { phone: { startsWith: '62' } }, replyMode: 'MANUAL' },
      data: { replyMode: 'AUTO' }, // matches botAutoReplyAll, which was true
    })
  })

  it('restores Indonesian-number conversations to false (not true) when turning the filter Off while the overall bot mode is also off', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ skipBotForIndonesianNumbers: true, botAutoReplyAll: false } as never)
    mockPrisma.settings.update.mockResolvedValue({ skipBotForIndonesianNumbers: false } as never)

    await POST(request())

    expect(mockPrisma.conversation.updateMany).toHaveBeenCalledWith({
      where: { contact: { phone: { startsWith: '62' } } },
      data: { replyMode: 'MANUAL' },
    })
  })

  it('rejects when the caller is not an admin', async () => {
    vi.mocked(verifySessionToken).mockResolvedValue({ accountId: 'acc_agent', role: 'AGENT', tokenVersion: 0 })
    const res = await POST(request())
    expect(res.status).toBe(403)
    expect(mockPrisma.settings.update).not.toHaveBeenCalled()
    expect(mockPrisma.conversation.updateMany).not.toHaveBeenCalled()
  })

  it('rejects when there is no session cookie at all', async () => {
    const res = await POST(request(false))
    expect(res.status).toBe(403)
    expect(mockPrisma.settings.update).not.toHaveBeenCalled()
  })

  it('records who turned the Indonesia filter on', async () => {
    // Same lever, narrower blast radius: this quietly stops the bot answering an entire country
    // of numbers, and the switch position alone never says who flipped it.
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ skipBotForIndonesianNumbers: false, botAutoReplyAll: true } as never)
    mockPrisma.settings.update.mockResolvedValue({ skipBotForIndonesianNumbers: true } as never)

    await POST(request())

    expect(writeBotAuditLog).toHaveBeenCalledTimes(1)
    expect(writeBotAuditLog).toHaveBeenCalledWith({
      action: 'ENABLE',
      entityType: 'BOT_SETTING',
      entityKey: 'skipBotForIndonesianNumbers',
      actorId: 'acc_admin',
      actorName: 'Admin Satu',
    })
  })

  it('records turning it back off as DISABLE, and records nothing when the caller is refused', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ skipBotForIndonesianNumbers: true, botAutoReplyAll: true } as never)
    mockPrisma.settings.update.mockResolvedValue({ skipBotForIndonesianNumbers: false } as never)
    await POST(request())
    expect(writeBotAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'DISABLE' }))

    vi.clearAllMocks()
    vi.mocked(verifySessionToken).mockResolvedValue({ accountId: 'acc_agent', role: 'AGENT', tokenVersion: 0 })
    expect((await POST(request())).status).toBe(403)
    expect(writeBotAuditLog).not.toHaveBeenCalled()
  })
})
