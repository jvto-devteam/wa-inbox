import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { collectCandidateCases } from './candidates'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

const FAKTA = [
  '[F:TODAY] Today in Asia/Jakarta is Thursday, 10 December 2026.',
  '[F:P1] 3 Day Bromo & Ijen from Bali: starts in Bali, ends in Bali; official link https://example.test/p1.',
  '[F:P1-price] Price for 3 people: IDR 3,800,000 per person, package subtotal IDR 11,400,000, total IDR 11,400,000, deposit 20% = IDR 2,280,000.',
  '[F:P1-tiers] All price tiers per person: 1 person IDR 7,500,000, 3 people IDR 3,800,000.',
].join('\n')

const traceWith = (detail: string) => ({ mode: 'faq', draft: 'x', steps: [{ label: 'Intent', detail: 'i' }, { label: 'Fakta', detail }] })

beforeEach(() => {
  mockReset(mockPrisma)
  mockPrisma.knowledgeGapLog.findMany.mockResolvedValue([])
  mockPrisma.botDecisionRun.findMany.mockResolvedValue([])
  mockPrisma.conversation.findMany.mockResolvedValue([])
})

describe('collectCandidateCases', () => {
  it('reads verified_* gaps of real conversations and verified runs that were rewritten, within the window', async () => {
    await collectCandidateCases({ sinceDays: 7 })
    const gapWhere = (mockPrisma.knowledgeGapLog.findMany.mock.calls[0][0] as { where: Record<string, unknown> }).where
    expect(gapWhere).toMatchObject({ reason: { startsWith: 'verified_' }, conversation: { isTest: false } })
    expect(gapWhere.createdAt).toMatchObject({ gte: expect.any(Date) })
    const runWhere = (mockPrisma.botDecisionRun.findMany.mock.calls[0][0] as { where: Record<string, unknown> }).where
    expect(runWhere).toMatchObject({ flowKey: 'verified', verification: { path: ['status'], equals: 'PASSED_AFTER_RETRY' } })
  })

  it('builds the key from the FactSheet rows of the turn trace and the amounts from its price rows only', async () => {
    mockPrisma.botDecisionRun.findMany.mockResolvedValue([
      { id: 'r1', conversationId: 'c1', inboundText: 'Price for 3 of us, 14-16 Jan?', trace: traceWith(FAKTA), verification: { status: 'PASSED_AFTER_RETRY' } },
    ] as never)
    const cases = await collectCandidateCases({ sinceDays: 7 })
    expect(cases).toHaveLength(1)
    expect(cases[0].turns).toEqual(['Price for 3 of us, 14-16 Jan?'])
    expect(cases[0].key).toContain('[F:P1-price] Price for 3 people')
    // The per-person price of a price row; the tier list (all tiers, valid only with their own group size) is not a source of amounts.
    expect(cases[0].nums).toEqual(['3800000'])
    expect(cases[0].forbidNums).toEqual([])
  })

  it('a turn whose FactSheet has no price is graded by the rubric only (no nums)', async () => {
    mockPrisma.knowledgeGapLog.findMany.mockResolvedValue([
      { id: 'g1', conversationId: 'c1', runId: 'r9', reason: 'verified_no_data', topic: 'logistics', messageText: 'Is there an ATM near the homestay?' },
    ] as never)
    mockPrisma.botDecisionRun.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'r9', conversationId: 'c1', inboundText: 'Is there an ATM near the homestay?', trace: traceWith('[F:TODAY] Today in Asia/Jakarta is Thursday, 10 December 2026.'), verification: null }] as never)
    const cases = await collectCandidateCases({ sinceDays: 7 })
    expect(cases).toHaveLength(1)
    expect(cases[0].nums).toEqual([])
    expect(cases[0].turns).toEqual(['Is there an ATM near the homestay?'])
    expect(cases[0].key).toContain('verified_no_data')
  })

  it('a gap without a stored run still becomes a case, keyed by the finding alone', async () => {
    mockPrisma.knowledgeGapLog.findMany.mockResolvedValue([
      { id: 'g2', conversationId: 'c2', runId: null, reason: 'verified_claim_removed', topic: 'price', messageText: 'how much?' },
    ] as never)
    const cases = await collectCandidateCases({ sinceDays: 7 })
    expect(cases).toHaveLength(1)
    expect(cases[0].nums).toEqual([])
    expect(cases[0].key).toContain('verified_claim_removed')
  })

  it('counts one turn once even when it is both a rewritten run and a gap, and drops test conversations', async () => {
    const run = { id: 'r1', conversationId: 'c1', inboundText: 'same question', trace: traceWith(FAKTA), verification: { status: 'PASSED_AFTER_RETRY' } }
    mockPrisma.botDecisionRun.findMany.mockResolvedValueOnce([run, { ...run, id: 'r2', conversationId: 'c-test' }] as never).mockResolvedValueOnce([run] as never)
    mockPrisma.knowledgeGapLog.findMany.mockResolvedValue([
      { id: 'g1', conversationId: 'c1', runId: 'r1', reason: 'verified_claim_removed', topic: 'price', messageText: 'same question' },
    ] as never)
    mockPrisma.conversation.findMany.mockResolvedValue([{ id: 'c-test' }] as never)
    const cases = await collectCandidateCases({ sinceDays: 7 })
    expect(cases).toHaveLength(1)
  })
})
