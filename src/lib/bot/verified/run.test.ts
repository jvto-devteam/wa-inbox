import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { loadEkoSnapshot, EkoUnavailableError } from '@/lib/ekosistem/client'
import type { EkoPackage, EkoSnapshot, KnowledgeDoc } from '@/lib/ekosistem/types'
import { loadPublishedManagedKnowledge } from '@/lib/bot/managed-knowledge'
import { recordBotDecisionRun } from '@/lib/bot-control/decision-recorder'
import { classifySalesNeed } from '@/lib/bot/sales-classifier'
import { fetchRecentHistory, recordOrQueueKnowledgeGap, type PendingKnowledgeGap } from '@/lib/bot/orchestrator'
import type { TraceStep } from '@/lib/bot/types'
import { composeVerified, type VerifiedOutcome } from './compose'
import { buildFactSheet, renderFactSheet, type FactSheet } from './fact-sheet'
import { buildTurnIntent, type TurnIntent } from './intent'
import { loadVerifiedKnowledgeDocs } from './knowledge-search'
import { __resetKnowledgeIndexCacheForTests, runShadowTurn, runVerifiedTurn, VerifiedTurnError } from './run'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/ekosistem/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ekosistem/client')>()),
  loadEkoSnapshot: vi.fn(),
}))
vi.mock('@/lib/bot/managed-knowledge', () => ({ loadPublishedManagedKnowledge: vi.fn() }))
vi.mock('@/lib/bot-control/decision-recorder', () => ({ recordBotDecisionRun: vi.fn() }))
vi.mock('@/lib/bot/sales-classifier', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/bot/sales-classifier')>()),
  classifySalesNeed: vi.fn(),
}))
vi.mock('@/lib/bot/orchestrator', () => ({ fetchRecentHistory: vi.fn(), recordOrQueueKnowledgeGap: vi.fn() }))
vi.mock('./compose', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./compose')>()),
  composeVerified: vi.fn(),
}))
vi.mock('./fact-sheet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./fact-sheet')>()),
  buildFactSheet: vi.fn(),
  renderFactSheet: vi.fn(),
  legacyShortlinks: vi.fn(() => ['https://jvto.me/x']),
}))
vi.mock('./intent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./intent')>()),
  buildTurnIntent: vi.fn(),
}))
vi.mock('./knowledge-search', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./knowledge-search')>()),
  loadVerifiedKnowledgeDocs: vi.fn(),
}))

const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

const SNAPSHOT = { loadedAt: 1000, prohibitedWording: [] as string[] } as EkoSnapshot

const INTENT: TurnIntent = {
  questions: ['How cold is Bromo?'],
  origin: 'Bali',
  unsupportedOrigin: null,
  finish: null,
  days: 3,
  destinations: ['bromo'],
  excludedDestinations: [],
  onlyListedDestinations: false,
  outOfScope: [],
  packageMentions: [],
  followUpSlugs: [],
  pax: 2,
  dates: [],
  dateRole: 'unknown',
  addOnMentions: [],
  topics: ['general', 'price'],
  shopping: true,
}

function factSheet(overrides: Partial<FactSheet> = {}): FactSheet {
  return {
    todayIso: '2026-12-10',
    listMode: true,
    websiteUrl: 'https://javavolcano-touroperator.com',
    recommended: [],
    ijenClimbCheck: null,
    addOns: [],
    dates: [],
    policies: [],
    notOffered: [],
    unsupportedOrigin: null,
    allowedAmounts: [],
    exactOnlyAmounts: [],
    allowedUrls: [],
    packageNames: [],
    otherTierPrices: [],
    vehicleRules: [],
    prohibitedWording: [],
    policyRules: {} as FactSheet['policyRules'],
    inclusionRows: [],
    ...overrides,
  }
}

function recommended(slug: string): FactSheet['recommended'][number] {
  return { pkg: { slug } as EkoPackage } as FactSheet['recommended'][number]
}

const DOCS: KnowledgeDoc[] = [{ id: 'k-bromo-cold', source: 'eko_feed', title: 'How cold is Bromo', text: 'Bromo is cold at sunrise, around 5 degrees.', priority: 1 }]

function outcome(overrides: Partial<VerifiedOutcome> = {}): VerifiedOutcome {
  return { reply: 'It is around 5°C at sunrise.', findings: [], attempts: 1, action: 'passed', noData: false, ...overrides }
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
  __resetKnowledgeIndexCacheForTests()
  vi.mocked(loadEkoSnapshot).mockResolvedValue(SNAPSHOT)
  vi.mocked(loadPublishedManagedKnowledge).mockResolvedValue({ entries: [], available: true, loadedAt: 5 })
  vi.mocked(loadVerifiedKnowledgeDocs).mockResolvedValue(DOCS)
  vi.mocked(buildTurnIntent).mockResolvedValue(INTENT)
  vi.mocked(classifySalesNeed).mockReturnValue({ job: 'J1', missingInfo: [], needsLiveData: false })
  vi.mocked(buildFactSheet).mockReturnValue(factSheet())
  vi.mocked(renderFactSheet).mockReturnValue('[F:P1-price] rendered fact sheet')
  vi.mocked(composeVerified).mockResolvedValue(outcome())
  vi.mocked(fetchRecentHistory).mockResolvedValue([])
  mockPrisma.message.findFirst.mockResolvedValue(null)
  mockPrisma.$executeRaw.mockResolvedValue(1)
  vi.mocked(recordBotDecisionRun).mockResolvedValue('run_1')
})

describe('runVerifiedTurn', () => {
  it('returns a faq decision marked brain verified, with the primary intent topic and the verification', async () => {
    const decision = await runVerifiedTurn(ctx())
    expect(decision).toMatchObject({
      mode: 'faq',
      draft: 'It is around 5°C at sunrise.',
      sourceTopic: 'general',
      topic: 'general',
      job: 'J1',
      brain: 'verified',
      verification: { status: 'PASSED', attempts: 1 },
    })
  })

  it("falls back to 'general' as the topic when the classifier found none", async () => {
    vi.mocked(buildTurnIntent).mockResolvedValue({ ...INTENT, topics: [] })
    expect(await runVerifiedTurn(ctx())).toMatchObject({ sourceTopic: 'general' })
  })

  it('feeds the steps in order: snapshot, intent, knowledge, fact sheet, compose', async () => {
    const trip = { origin: 'Surabaya' }
    await runVerifiedTurn(ctx({ tripBrief: trip }))

    expect(buildTurnIntent).toHaveBeenCalledWith({ inboundText: 'How cold is Bromo?', tripBrief: trip, snapshot: SNAPSHOT, today: expect.any(String), model: 'm', history: [] })
    const [intentArg, snapArg, extras, today] = vi.mocked(buildFactSheet).mock.calls[0]
    expect(intentArg).toBe(INTENT)
    expect(snapArg).toBe(SNAPSHOT)
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(extras.extraUrls).toEqual(['https://jvto.me/x'])
    expect(extras.inboundText).toBe('How cold is Bromo?')
    expect(extras.knowledge).toEqual([expect.objectContaining({ id: 'k-bromo-cold', ref: 'K:1' })])
    expect(composeVerified).toHaveBeenCalledWith(
      expect.objectContaining({ inboundText: 'How cold is Bromo?', intent: INTENT, knowledge: extras.knowledge, isFirstBotReply: true, model: 'm' })
    )
  })

  it('rebuilds the knowledge index only when the snapshot or the managed knowledge changed', async () => {
    await runVerifiedTurn(ctx())
    await runVerifiedTurn(ctx())
    expect(loadVerifiedKnowledgeDocs).toHaveBeenCalledTimes(1)

    vi.mocked(loadPublishedManagedKnowledge).mockResolvedValue({ entries: [], available: true, loadedAt: 6 })
    await runVerifiedTurn(ctx())
    expect(loadVerifiedKnowledgeDocs).toHaveBeenCalledTimes(2)

    vi.mocked(loadEkoSnapshot).mockResolvedValue({ loadedAt: 2000 } as EkoSnapshot)
    await runVerifiedTurn(ctx())
    expect(loadVerifiedKnowledgeDocs).toHaveBeenCalledTimes(3)
  })

  it('lets EkoUnavailableError through to the orchestrator (which falls back to legacy)', async () => {
    vi.mocked(loadEkoSnapshot).mockRejectedValue(new EkoUnavailableError('down'))
    await expect(runVerifiedTurn(ctx())).rejects.toBeInstanceOf(EkoUnavailableError)
    expect(composeVerified).not.toHaveBeenCalled()
  })

  it('J5 hands off exactly like the legacy path and composes nothing', async () => {
    vi.mocked(classifySalesNeed).mockReturnValue({ job: 'J5', missingInfo: [], needsLiveData: false })
    const decision = await runVerifiedTurn(ctx())
    expect(decision).toMatchObject({ mode: 'handoff', reason: 'Permintaan memerlukan penanganan manusia (eskalasi manusia/komplain)', brain: 'verified', job: 'J5' })
    // M10: J5 is decided before the two intent model calls, so a handoff does not wait for them.
    expect(buildTurnIntent).not.toHaveBeenCalled()
    expect(buildFactSheet).not.toHaveBeenCalled()
    expect(composeVerified).not.toHaveBeenCalled()
    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled()
  })

  it('isFirstBotReply is true only when no earlier OUTBOUND message was sent by the BOT', async () => {
    await runVerifiedTurn(ctx())
    expect(mockPrisma.message.findFirst).toHaveBeenCalledWith({
      where: { conversationId: 'conv_1', direction: 'OUTBOUND', sentBy: 'BOT' },
      select: { id: true },
    })
    expect(vi.mocked(composeVerified).mock.calls[0][0].isFirstBotReply).toBe(true)

    mockPrisma.message.findFirst.mockResolvedValue({ id: 'm1' } as never)
    await runVerifiedTurn(ctx())
    expect(vi.mocked(composeVerified).mock.calls[1][0].isFirstBotReply).toBe(false)
  })

  it('writes the intent patch and lastRecommendedSlugs to tripBrief after the turn', async () => {
    vi.mocked(buildFactSheet).mockReturnValue(factSheet({ recommended: [recommended('tours/a'), recommended('tours/b')] }))
    await runVerifiedTurn(ctx())

    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1)
    const [, patchJson, id] = mockPrisma.$executeRaw.mock.calls[0]
    expect(id).toBe('conv_1')
    expect(JSON.parse(patchJson as string)).toEqual({ origin: 'Bali', dayCount: 3, pax: 2, requestedTokens: ['bromo'], lastRecommendedSlugs: ['tours/a', 'tours/b'] })
  })

  it('never overwrites lastRecommendedSlugs with an empty list', async () => {
    await runVerifiedTurn(ctx())
    const [, patchJson] = mockPrisma.$executeRaw.mock.calls[0]
    expect(JSON.parse(patchJson as string)).not.toHaveProperty('lastRecommendedSlugs')
  })

  it('records the trace steps Intent, Fakta (the rendered fact sheet), Pemeriksa and Jawaban siap dikirim', async () => {
    const trace = tracer()
    const fs = factSheet()
    vi.mocked(buildFactSheet).mockReturnValue(fs)
    await runVerifiedTurn(ctx({ trace }))

    expect(trace.steps.map((s) => s.label)).toEqual(expect.arrayContaining(['Intent', 'Fakta', 'Pemeriksa', 'Jawaban siap dikirim']))
    expect(renderFactSheet).toHaveBeenCalledWith(fs)
    expect(trace.steps.find((s) => s.label === 'Fakta')?.detail).toBe('[F:P1-price] rendered fact sheet')
  })

  it('records verified_not_offered when the fact sheet has something asked but not offered', async () => {
    vi.mocked(buildFactSheet).mockReturnValue(factSheet({ notOffered: [{ requested: 'lombok', unmet: ['lombok'], nearestSlugs: [] }] }))
    await runVerifiedTurn(ctx())
    expect(recordOrQueueKnowledgeGap).toHaveBeenCalledWith('conv_1', 'general', 'verified_not_offered', 'How cold is Bromo?', undefined)
  })

  it('records verified_claim_removed for a stripped reply and verified_minimal_reply for a minimal one', async () => {
    vi.mocked(composeVerified).mockResolvedValue(outcome({ action: 'stripped', attempts: 2 }))
    await runVerifiedTurn(ctx())
    expect(gapReasons()).toEqual(['verified_claim_removed'])

    vi.mocked(recordOrQueueKnowledgeGap).mockClear()
    vi.mocked(composeVerified).mockResolvedValue(outcome({ action: 'minimal' }))
    await runVerifiedTurn(ctx())
    expect(gapReasons()).toEqual(['verified_minimal_reply'])
  })

  it('records verified_no_data with the question text when a question had no data', async () => {
    vi.mocked(composeVerified).mockResolvedValue(outcome({ noData: true }))
    await runVerifiedTurn(ctx({ inboundText: 'Is there a train to Bromo?' }))
    expect(recordOrQueueKnowledgeGap).toHaveBeenCalledWith('conv_1', 'general', 'verified_no_data', 'Is there a train to Bromo?', undefined)
  })

  it('records no gap for a reply that passed with data', async () => {
    await runVerifiedTurn(ctx())
    expect(recordOrQueueKnowledgeGap).not.toHaveBeenCalled()
  })

  it('draft mode: history and first-reply check cut at historyBefore, no tripBrief write, gaps queued on the draft', async () => {
    const historyBefore = new Date('2026-12-01T00:00:00Z')
    const knowledgeGaps: PendingKnowledgeGap[] = []
    vi.mocked(composeVerified).mockResolvedValue(outcome({ action: 'stripped' }))
    vi.mocked(buildFactSheet).mockReturnValue(factSheet({ recommended: [recommended('tours/a')] }))

    await runVerifiedTurn(ctx({ options: { draft: { historyBefore, knowledgeGaps } } }))

    expect(fetchRecentHistory).toHaveBeenCalledWith('conv_1', 'How cold is Bromo?', historyBefore)
    expect(mockPrisma.message.findFirst).toHaveBeenCalledWith({
      where: { conversationId: 'conv_1', direction: 'OUTBOUND', sentBy: 'BOT', createdAt: { lt: historyBefore } },
      select: { id: true },
    })
    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled()
    expect(recordOrQueueKnowledgeGap).toHaveBeenCalledWith('conv_1', 'general', 'verified_claim_removed', 'How cold is Bromo?', knowledgeGaps)
  })
})

describe('runVerifiedTurn: pleasantries (I7)', () => {
  it('"Thanks!" gets a fixed connector, no model call, no no-data gap and no tripBrief write', async () => {
    mockPrisma.message.findFirst.mockResolvedValue({ id: 'earlier' } as never)
    const trace = tracer()
    const decision = await runVerifiedTurn(ctx({ inboundText: 'Thanks!', trace }))
    expect(decision).toMatchObject({ mode: 'faq', draft: 'Happy to help with your trip.', brain: 'verified', verification: { status: 'PASSED' } })
    expect(buildTurnIntent).not.toHaveBeenCalled()
    expect(composeVerified).not.toHaveBeenCalled()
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
    expect(composeVerified).toHaveBeenCalledTimes(1)
  })
})

describe('runVerifiedTurn: failures before the first side effect (M1)', () => {
  it('a crash in the intent, the fact sheet or the history read is a VerifiedTurnError, and nothing was written', async () => {
    const crashes: Array<() => void> = [
      () => vi.mocked(buildTurnIntent).mockRejectedValueOnce(new Error('date parser crashed')),
      () => vi.mocked(buildFactSheet).mockImplementationOnce(() => { throw new Error('fact sheet crashed') }),
      () => vi.mocked(fetchRecentHistory).mockRejectedValueOnce(new Error('db hiccup')),
    ]
    for (const crash of crashes) {
      crash()
      const error = await runVerifiedTurn(ctx()).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(VerifiedTurnError)
    }
    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled()
    expect(recordOrQueueKnowledgeGap).not.toHaveBeenCalled()
  })

  it('EkoUnavailableError stays itself, and a failure after the tripBrief write is not a VerifiedTurnError', async () => {
    vi.mocked(loadEkoSnapshot).mockRejectedValueOnce(new EkoUnavailableError('down'))
    await expect(runVerifiedTurn(ctx())).rejects.toBeInstanceOf(EkoUnavailableError)
    mockPrisma.$executeRaw.mockRejectedValueOnce(new Error('write failed'))
    const error = await runVerifiedTurn(ctx()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(VerifiedTurnError)
  })
})

describe('runShadowTurn', () => {
  it('records a SKIPPED verified_shadow run with a Perbandingan step, and writes neither tripBrief nor gaps', async () => {
    vi.mocked(composeVerified).mockResolvedValue(outcome({ action: 'stripped', reply: 'Verified says 5°C.' }))
    vi.mocked(buildFactSheet).mockReturnValue(factSheet({ recommended: [recommended('tours/a')] }))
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

describe('real-question test 2026-12-10: history (T1) and booked guests (D3)', () => {
  it('T1: the recent history is fetched once and given to the intent as well as to compose', async () => {
    const history = [{ role: 'user' as const, content: 'We start from Surabaya, 3 people.' }]
    vi.mocked(fetchRecentHistory).mockResolvedValue(history)
    await runVerifiedTurn(ctx())
    expect(fetchRecentHistory).toHaveBeenCalledTimes(1)
    expect(vi.mocked(buildTurnIntent).mock.calls[0][0].history).toBe(history)
    expect(vi.mocked(composeVerified).mock.calls[0][0].history).toBe(history)
  })

  it('D3: an operational message of a booked guest is handed to staff, with the verified_booked_ops gap and no reply', async () => {
    const trace = tracer()
    const decision = await runVerifiedTurn(ctx({ inboundText: 'Hi, good morning. Is the driver on the way?', trace }))
    expect(decision).toMatchObject({ mode: 'handoff', brain: 'verified', job: 'J1' })
    expect(decision.mode === 'handoff' ? decision.reason : '').toMatch(/sudah booking/i)
    expect(gapReasons()).toEqual(['verified_booked_ops'])
    expect(buildTurnIntent).not.toHaveBeenCalled()
    expect(composeVerified).not.toHaveBeenCalled()
    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled()
    expect(trace.steps.map((s) => s.label)).toContain('Tamu sudah booking')
  })

  it('D3: a booking stated earlier in the conversation makes a driver question operational', async () => {
    vi.mocked(fetchRecentHistory).mockResolvedValue([{ role: 'user', content: 'Hello, about our booking for 5 people next week.' }])
    const decision = await runVerifiedTurn(ctx({ inboundText: 'What time will the driver come?' }))
    expect(decision.mode).toBe('handoff')
  })

  it('D3: the same question before booking is answered by the bot', async () => {
    const decision = await runVerifiedTurn(ctx({ inboundText: 'Can the driver pick us up from the airport?' }))
    expect(decision.mode).toBe('faq')
    expect(gapReasons()).not.toContain('verified_booked_ops')
  })

  it('D3: in draft mode the gap is queued on the draft, not written', async () => {
    const knowledgeGaps: PendingKnowledgeGap[] = []
    await runVerifiedTurn(ctx({ inboundText: 'We paid the deposit yesterday.', options: { draft: { historyBefore: new Date(), knowledgeGaps } } }))
    expect(recordOrQueueKnowledgeGap).toHaveBeenCalledWith('conv_1', 'general', 'verified_booked_ops', 'We paid the deposit yesterday.', knowledgeGaps)
  })
})
