// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/auth/get-session', () => ({ getSession: vi.fn() }))
vi.mock('@/lib/bot-control/audit', () => ({ writeBotAuditLog: vi.fn() }))

import { prisma } from '@/lib/db'
import { getSession } from '@/lib/auth/get-session'
import { writeBotAuditLog } from '@/lib/bot-control/audit'
import { PUT } from './route'

const db = prisma as unknown as DeepMockProxy<PrismaClient>
const call = (body: unknown) =>
  PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ id: 'c1' }) })

beforeEach(() => {
  mockReset(db)
  vi.mocked(writeBotAuditLog).mockReset()
  vi.mocked(getSession).mockResolvedValue({ accountId: 'a1' } as never)
  db.conversation.update.mockResolvedValue({ replyMode: 'SUGGEST' } as never)
  db.account.findUnique.mockResolvedValue({ name: 'Inant' } as never)
})

describe('PUT /api/conversations/[id]/reply-mode', () => {
  it('401 tanpa sesi', async () => {
    vi.mocked(getSession).mockResolvedValue(null)
    expect((await call({ mode: 'AUTO' })).status).toBe(401)
    expect(db.conversation.update).not.toHaveBeenCalled()
  })
  it('400 untuk mode tak dikenal', async () => {
    expect((await call({ mode: 'X' })).status).toBe(400)
    expect(db.conversation.update).not.toHaveBeenCalled()
  })
  it('menyimpan mode dan mencatat audit', async () => {
    const res = await call({ mode: 'SUGGEST' })
    expect(await res.json()).toEqual({ replyMode: 'SUGGEST' })
    expect(db.conversation.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { replyMode: 'SUGGEST' }, select: { replyMode: true } })
    expect(writeBotAuditLog).toHaveBeenCalledWith({
      action: 'UPDATE', entityType: 'CONVERSATION_REPLY_MODE', entityId: 'c1', entityKey: 'SUGGEST', actorId: 'a1', actorName: 'Inant',
    })
  })
})
