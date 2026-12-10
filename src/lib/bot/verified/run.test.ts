import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { loadEkoSnapshot, EkoUnavailableError } from '@/lib/ekosistem/client'
import type { EkoSnapshot } from '@/lib/ekosistem/types'
import { recordBotDecisionRun } from '@/lib/bot-control/decision-recorder'
import { classifySalesNeed } from '@/lib/bot/sales-classifier'
import { fetchRecentHistory, recordOrQueueKnowledgeGap, type PendingKnowledgeGap } from '@/lib/bot/orchestrator'
import type { TraceStep } from '@/lib/bot/types'
import { runEngine, type EngineResult } from './engine'
import { loadVerifiedKnowledgeDocs } from './knowledge-search'
import { runShadowTurn, runVerifiedTurn, VerifiedTurnError } from './run'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/ekosistem/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ekosistem/client')>()),
  loadEkoSnapshot: vi.fn(),
}))
vi.mock('@/lib/bot-control/decision-recorder', () => ({ recordBotDecisionRun: vi.fn() }))
vi.mock('@/lib/bot/sales-classifier', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/bot/sales-classifier')>()),
  classifySalesNeed: vi.fn(),
}))
vi.mock('@/lib/bot/orchestrator', () => ({ fetchRecentHistory: vi.fn(), recordOrQueueKnowledgeGap: vi.fn() }))
vi.mock('./engine', () => ({ runEngine: vi.fn() }))
vi.mock('./knowledge-search', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./knowledge-search')>()),
  loadVerifiedKnowledgeDocs: vi.fn(),
}))

const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

const URL = 'https://javavolcano-touroperator.com/tours/a'
const SNAPSHOT = { loadedAt: 1000, prohibitedWording: [] as string[], packages: [{ slug: 'tours/a', url: URL }] } as unknown as EkoSnapshot

function reply(overrides: Partial<Extract<EngineResult, { kind: 'reply' }>> = {}): EngineResult {
  return { kind: 'reply', reply: 'It is around 5°C at sunrise.', problems: [], removed: [], attempts: 1, ...overrides }
}

function tracer() {
  const steps: TraceStep[] = []
  return { push: (label: string, detail: string) => void steps.push({ label, detail }), steps }
}

function ctx(overrides: Partial<Parameters<typeof runVerifiedTurn>[0]> = {}): Parameters<typeof runVerifiedTurn>[0] {
  return { conversationId: 'conv_1', inboundText: 'How cold is Bromo?', tripBrief: {}, model: 'm', trace: tracer(), options: {}, ...overrides }
}

function gapReasons(): string[] {
  return vi.mocked(recordOrQueueKnowledgeGap).mock.calls.map((c) => c[2])
}

beforeEach(() => {
  mockReset(mockPrisma)
  vi.clearAllMocks()
  vi.mocked(loadEkoSnapshot).mockResolvedValue(SNAPSHOT)
  vi.mocked(loadVerifiedKnowledgeDocs).mockResolvedValue([])
  vi.mocked(classifySalesNeed).mockReturnValue({ job: 'J1', missingInfo: [], needsLiveData: false })
  vi.mocked(runEngine).mockResolvedValue(reply())
  vi.mocked(fetchRecentHistory).mockResolvedValue([])
  mockPrisma.message.findFirst.mockResolvedValue(null)
  mockPrisma.$executeRaw.mockResolvedValue(1)
  vi.mocked(recordBotDecisionRun).mockResolvedValue('run_1')
})

describe('runVerifiedTurn', () => {
  it('returns the engine reply as a faq decision marked brain verified', async () => {
    expect(await runVerifiedTurn(ctx())).toMatchObject({
      mode: 'faq',
      draft: 'It is around 5°C at sunrise.',
      job: 'J1',
      brain: 'verified',
      verification: { status: 'PASSED', attempts: 1 },
    })
    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled()
    expect(recordOrQueueKnowledgeGap).not.toHaveBeenCalled()
  })

  it('J5 hands off without calling the engine', async () => {
    vi.mocked(classifySalesNeed).mockReturnValue({ job: 'J5', missingInfo: [], needsLiveData: false })
    expect(await runVerifiedTurn(ctx())).toMatchObject({ mode: 'handoff', job: 'J5', brain: 'verified' })
    expect(runEngine).not.toHaveBeenCalled()
  })

  it('gives the engine the recent history', async () => {
    const history = [{ role: 'user' as const, content: 'We start from Surabaya.' }]
    vi.mocked(fetchRecentHistory).mockResolvedValue(history)
    await runVerifiedTurn(ctx())
    expect(vi.mocked(runEngine).mock.calls[0][0]).toMatchObject({ inboundText: 'How cold is Bromo?', history, snapshot: SNAPSHOT })
  })

  it('hands off when the writer says HANDOFF or nothing is provable, with a gap', async () => {
    vi.mocked(runEngine).mockResolvedValue({ kind: 'handoff', why: 'writer', problems: [] })
    expect(await runVerifiedTurn(ctx())).toMatchObject({ mode: 'handoff', brain: 'verified' })
    vi.mocked(runEngine).mockResolvedValue({ kind: 'handoff', why: 'no_proof', problems: [] })
    expect(await runVerifiedTurn(ctx())).toMatchObject({ mode: 'handoff' })
    expect(gapReasons()).toEqual(['verified_booked_ops', 'verified_minimal_reply'])
  })

  it('remembers linked tours and records a removed sentence; draft mode writes neither', async () => {
    vi.mocked(runEngine).mockResolvedValue(reply({ reply: `See ${URL}`, removed: [{ quote: 'x', problem: 'y' }], attempts: 2 }))
    await runVerifiedTurn(ctx())
    const [, patchJson, id] = mockPrisma.$executeRaw.mock.calls[0]
    expect([id, JSON.parse(patchJson as string)]).toEqual(['conv_1', { lastRecommendedSlugs: ['tours/a'] }])
    expect(gapReasons()).toEqual(['verified_claim_removed'])

    mockPrisma.$executeRaw.mockClear()
    const knowledgeGaps: PendingKnowledgeGap[] = []
    await runVerifiedTurn(ctx({ options: { draft: { historyBefore: new Date(), knowledgeGaps } } }))
    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled()
    expect(vi.mocked(recordOrQueueKnowledgeGap).mock.calls.at(-1)?.[4]).toBe(knowledgeGaps)
  })
})

describe('runVerifiedTurn: pleasantries (I7)', () => {
  it('"Thanks!" gets a fixed connector, no model call, no no-data gap and no tripBrief write', async () => {
    mockPrisma.message.findFirst.mockResolvedValue({ id: 'earlier' } as never)
    const trace = tracer()
    const decision = await runVerifiedTurn(ctx({ inboundText: 'Thanks!', trace }))
    expect(decision).toMatchObject({ mode: 'faq', draft: 'Happy to help with your trip.', brain: 'verified', verification: { status: 'PASSED' } })
    expect(runEngine).not.toHaveBeenCalled()
    expect(recordOrQueueKnowledgeGap).not.toHaveBeenCalled()
    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled()
    expect(trace.steps.at(-1)).toEqual({ label: 'Jawaban siap dikirim', detail: 'Happy to help with your trip.' })
  })

  it('"Hi" as the first message is greeted; after a recommendation the line refers back to the booking', async () => {
    expect(await runVerifiedTurn(ctx({ inboundText: 'Hi' }))).toMatchObject({ draft: 'Hi! Happy to help with your trip.' })
    mockPrisma.message.findFirst.mockResolvedValue({ id: 'earlier' } as never)
    const decision = await runVerifiedTurn(ctx({ inboundText: 'Ok great, thanks', tripBrief: { lastRecommendedSlugs: ['tours/from-bali/bromo-ijen-3d2n'] } }))
    expect(decision).toMatchObject({ draft: 'Happy to help with your booking.' })
  })

  it('a pleasantry with a question still goes the normal way', async () => {
    await runVerifiedTurn(ctx({ inboundText: 'Hi, how cold is Bromo?' }))
    expect(runEngine).toHaveBeenCalledTimes(1)
  })
})

describe('runVerifiedTurn: failures before the first side effect (M1)', () => {
  it('an engine or history crash is a VerifiedTurnError, and nothing was written', async () => {
    vi.mocked(runEngine).mockRejectedValueOnce(new Error('DeepSeek down'))
    await expect(runVerifiedTurn(ctx())).rejects.toBeInstanceOf(VerifiedTurnError)
    vi.mocked(fetchRecentHistory).mockRejectedValueOnce(new Error('db hiccup'))
    await expect(runVerifiedTurn(ctx())).rejects.toBeInstanceOf(VerifiedTurnError)
    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled()
  })

  it('EkoUnavailableError stays itself', async () => {
    vi.mocked(loadEkoSnapshot).mockRejectedValueOnce(new EkoUnavailableError('down'))
    await expect(runVerifiedTurn(ctx())).rejects.toBeInstanceOf(EkoUnavailableError)
  })
})

describe('runShadowTurn', () => {
  it('records a SKIPPED verified_shadow run with a Perbandingan step, and writes neither tripBrief nor gaps', async () => {
    vi.mocked(runEngine).mockResolvedValue(reply({ reply: 'Verified says 5°C.', removed: [{ quote: 'x', problem: 'y' }] }))
    // The real recordOrQueueKnowledgeGap pushes onto the queue it is given (draft mode).
    vi.mocked(recordOrQueueKnowledgeGap).mockImplementation((_id, topic, reason, messageText, queue) => void queue?.push({ topic, reason, messageText }))
    const legacyTrace = tracer()

    await runShadowTurn({ ...ctx({ trace: legacyTrace }), legacyReply: 'Legacy says cold.' })

    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled()
    expect(mockPrisma.knowledgeGapLog.create).not.toHaveBeenCalled()
    // Any gap the turn found was queued on a private list, never written.
    for (const call of vi.mocked(recordOrQueueKnowledgeGap).mock.calls) expect(Array.isArray(call[4])).toBe(true)
    // The legacy decision's trace is never appended to.
    expect(legacyTrace.steps).toEqual([])

    expect(recordBotDecisionRun).toHaveBeenCalledTimes(1)
    const params = vi.mocked(recordBotDecisionRun).mock.calls[0][0]
    expect(params).toMatchObject({ conversationId: 'conv_1', inboundText: 'How cold is Bromo?', skipped: true })
    expect(params.error).toBeUndefined()
    const decision = params.decision as { mode: string; draft: string; brain: string; steps: TraceStep[] }
    expect(decision).toMatchObject({ mode: 'verified_shadow', draft: 'Verified says 5°C.', brain: 'verified' })
    const comparison = decision.steps.find((s) => s.label === 'Perbandingan')
    expect(comparison?.detail).toContain('Legacy says cold.')
    expect(comparison?.detail).toContain('Verified says 5°C.')
    expect(comparison?.detail).toContain('verified_claim_removed')
  })

  it('cuts history at the moment the shadow turn started, so the legacy reply sent meanwhile is not in it', async () => {
    const before = Date.now()
    await runShadowTurn({ ...ctx(), legacyReply: 'x' })
    const cut = vi.mocked(fetchRecentHistory).mock.calls[0][2]
    expect(cut).toBeInstanceOf(Date)
    expect(cut?.getTime()).toBeGreaterThanOrEqual(before)
    expect(cut?.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('never throws: a failed verified turn is still recorded as a SKIPPED shadow run', async () => {
    vi.mocked(loadEkoSnapshot).mockRejectedValue(new EkoUnavailableError('down'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(runShadowTurn({ ...ctx(), legacyReply: 'Legacy.' })).resolves.toBeUndefined()
    const params = vi.mocked(recordBotDecisionRun).mock.calls[0][0]
    expect(params).toMatchObject({ skipped: true, decision: { mode: 'verified_shadow' } })
    expect((params.decision as { steps: TraceStep[] }).steps.find((s) => s.label === 'Perbandingan')?.detail).toContain('down')
    spy.mockRestore()
  })

  it('never throws even when recording itself rejects', async () => {
    vi.mocked(recordBotDecisionRun).mockRejectedValue(new Error('db down'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(runShadowTurn({ ...ctx(), legacyReply: 'Legacy.' })).resolves.toBeUndefined()
    spy.mockRestore()
  })
})
