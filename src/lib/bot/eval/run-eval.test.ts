import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { decideAndRespond } from '../orchestrator'
import { checkDeploymentGate } from '../deployment-gate'
import { callLLM } from '@/lib/bot/llm'
import { upsertChannelIdentity } from '@/lib/channel/identity'
import { writeBotAuditLog } from '@/lib/bot-control/audit'
import { cleanup, evalMain, parseEvalArgs, runVerifiedEval } from './run-eval'
import { collectCandidateCases } from './candidates'
import { loadEkoSnapshot } from '@/lib/ekosistem/client'
import { todayJakarta } from '@/lib/ekosistem/dates'
import { buildVerifiedEvalCases } from './verified-cases'

// Regression test for a Critical review finding: cleanup() used to be a single
// `prisma.contact.deleteMany(...)`, on the assumption that deleting a Contact cascades to its
// Conversation and Message rows. It does not -- Conversation_contactId_fkey and
// Message_conversationId_fkey are both ON DELETE RESTRICT (prisma/migrations/
// 20260727013701_init/migration.sql:194, :200), and relationMode is unset in schema.prisma
// (real Postgres FKs, not Prisma-emulated ones). So the old cleanup() threw a live FK
// violation on its very first real run -- before printing a single result line, since it ran
// in a `finally` ahead of the print loop -- and left every eval- Contact/Conversation row
// permanently stuck in the database.
//
// This never surfaced in the manual verification pass because verifying it means actually
// running the script, which touches a real database and is explicitly off-limits here (see
// run-eval.ts's header: it needs a live Ollama + DB, and is deliberately kept out of `npm
// test`). What CAN be verified without a database is the shape of the fix: that `cleanup`
// deletes in the correct dependency order and with the correct scoping. That's what this file
// checks, against a fully mocked `@/lib/db` -- no real Postgres, no real FK constraint, no
// Ollama. It cannot prove the real DELETE statements succeed against live FKs; it can only
// prove the code asks for them in an order that WOULD succeed given those FKs. Importing
// `cleanup` from run-eval.ts is safe here because that module's top-level `main()` call is
// guarded by `!process.env.VITEST`, which Vitest sets for this process -- so this import can
// never fire `main()`, hit the real database, or call `process.exit`.
vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('../orchestrator', () => ({ decideAndRespond: vi.fn() }))
vi.mock('../deployment-gate', () => ({ checkDeploymentGate: vi.fn() }))
vi.mock('@/lib/bot/llm', () => ({ callLLM: vi.fn() }))
vi.mock('@/lib/channel/identity', () => ({ upsertChannelIdentity: vi.fn() }))
vi.mock('@/lib/bot-control/audit', () => ({ writeBotAuditLog: vi.fn() }))
vi.mock('./candidates', () => ({ collectCandidateCases: vi.fn() }))
vi.mock('@/lib/ekosistem/client', () => ({ loadEkoSnapshot: vi.fn() }))
vi.mock('@/lib/bot/verified/eval-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/bot/verified/eval-gate')>()),
  currentCommit: vi.fn(() => 'abc123'),
}))

const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

beforeEach(() => {
  mockReset(mockPrisma)
})

// Temuan I-1 (fix round 2): `runCase` gained a `upsertChannelIdentity` call, and ChannelIdentity
// references Contact with the same ON DELETE RESTRICT (prisma/migrations/
// 20260924080000_channel_identity/migration.sql:27). `cleanup()` never deleted it, so the
// Contact delete threw P2003 and removed NOTHING -- every `npm run eval` on the VPS left 13
// eval- Contacts and 13 ChannelIdentity rows permanently in the customer database. The
// assertions below passed throughout, because this file's mock knows nothing about foreign keys:
// they only pinned the three deletes that existed. Pinning the EXACT set and order is what makes
// the next table added to runCase fail here instead of in production.
describe('cleanup', () => {
  it('deletes Message, then Conversation, then ChannelIdentity, then Contact -- the FK dependency order, leaves first', async () => {
    await cleanup()

    const messageOrder = mockPrisma.message.deleteMany.mock.invocationCallOrder[0]
    const conversationOrder = mockPrisma.conversation.deleteMany.mock.invocationCallOrder[0]
    const identityOrder = mockPrisma.channelIdentity.deleteMany.mock.invocationCallOrder[0]
    const contactOrder = mockPrisma.contact.deleteMany.mock.invocationCallOrder[0]

    expect(messageOrder).toBeDefined()
    expect(conversationOrder).toBeDefined()
    expect(identityOrder).toBeDefined()
    expect(contactOrder).toBeDefined()
    expect(messageOrder).toBeLessThan(conversationOrder)
    expect(conversationOrder).toBeLessThan(identityOrder)
    expect(identityOrder).toBeLessThan(contactOrder)
  })

  // The specific regression: Contact must never be the delete that runs while a ChannelIdentity
  // referencing it is still there. Asserted as "identity strictly before contact" above AND as
  // "the identity delete happened at all" here, so removing the call cannot pass by making the
  // ordering assertion vacuous.
  it('deletes the ChannelIdentity rows -- without them the Contact delete throws P2003 and removes nothing', async () => {
    await cleanup()

    expect(mockPrisma.channelIdentity.deleteMany).toHaveBeenCalledWith({
      where: { contact: { phone: { startsWith: 'eval-' } } },
    })
  })

  it('scopes every delete to the eval- prefix, so it can never reach a real customer row', async () => {
    await cleanup()

    expect(mockPrisma.message.deleteMany).toHaveBeenCalledWith({
      where: { conversation: { contact: { phone: { startsWith: 'eval-' } } } },
    })
    expect(mockPrisma.conversation.deleteMany).toHaveBeenCalledWith({
      where: { contact: { phone: { startsWith: 'eval-' } } },
    })
    expect(mockPrisma.channelIdentity.deleteMany).toHaveBeenCalledWith({
      where: { contact: { phone: { startsWith: 'eval-' } } },
    })
    expect(mockPrisma.contact.deleteMany).toHaveBeenCalledWith({
      where: { phone: { startsWith: 'eval-' } },
    })
  })

  it('calls each deleteMany exactly once', async () => {
    await cleanup()

    expect(mockPrisma.message.deleteMany).toHaveBeenCalledTimes(1)
    expect(mockPrisma.conversation.deleteMany).toHaveBeenCalledTimes(1)
    expect(mockPrisma.channelIdentity.deleteMany).toHaveBeenCalledTimes(1)
    expect(mockPrisma.contact.deleteMany).toHaveBeenCalledTimes(1)
  })
})


// --- Task 12: the 34-question eval (--brain legacy|verified, --runs, --record) -------------------------------------
//
// Everything below runs against a mocked prisma, decideAndRespond and callLLM: no database, no model.

const mockDecide = vi.mocked(decideAndRespond)
const mockCallLLM = vi.mocked(callLLM)
const mockGate = vi.mocked(checkDeploymentGate)
const mockIdentity = vi.mocked(upsertChannelIdentity)
const mockCandidates = vi.mocked(collectCandidateCases)
const mockAudit = vi.mocked(writeBotAuditLog)

// Only what the calendar-bound questions read (verified-cases.ts).
const SNAPSHOT = { packages: [{ slug: 'tours/from-bali/bromo-ijen-3d2n', ijenDayNumber: 3, minLeadTimeHours: 24 }], closures: [] }
const VERIFIED_EVAL_CASES = buildVerifiedEvalCases(todayJakarta(), SNAPSHOT as never)
const CASES = VERIFIED_EVAL_CASES.length
const MAX = 3 * CASES
// One reply that carries every required amount of every case and none of the forbidden ones, so the judge's
// (mocked) verdict alone decides each score.
const GOOD_REPLY = [...new Set(VERIFIED_EVAL_CASES.flatMap((c) => c.nums))].map((n) => `IDR ${n}`).join(', ')
const verdict = (score: number, fabricated = false) => JSON.stringify({ score, fabricated, reason: `r${score}` })

/** Verdicts by position: call i belongs to round floor(i / CASES), case i % CASES. */
function judgeScores(pick: (round: number, index: number) => { score: number; fabricated?: boolean }) {
  let call = 0
  mockCallLLM.mockImplementation(async () => {
    const i = call++
    const v = pick(Math.floor(i / CASES), i % CASES)
    return verdict(v.score, v.fabricated ?? false)
  })
}

beforeEach(() => {
  vi.mocked(decideAndRespond).mockReset()
  mockCallLLM.mockReset()
  mockGate.mockReset()
  mockIdentity.mockReset()
  mockCandidates.mockReset()
  mockAudit.mockReset()
  vi.mocked(loadEkoSnapshot).mockResolvedValue(SNAPSHOT as never)
  mockDecide.mockResolvedValue({ mode: 'faq', draft: GOOD_REPLY, sourceTopic: 't' })
  mockIdentity.mockImplementation(async ({ externalId }) => ({ id: `ident-${externalId}`, contactId: `contact-${externalId}` }))
  mockPrisma.channelIdentity.findUnique.mockResolvedValue(null)
  mockPrisma.contact.create.mockResolvedValue({ id: 'contact-x' } as never)
  mockPrisma.conversation.upsert.mockImplementation((async (args: { where: { channelIdentityId_externalThreadId: { channelIdentityId: string } } }) => ({
    id: `conv-${args.where.channelIdentityId_externalThreadId.channelIdentityId}`,
  })) as never)
  mockPrisma.settings.findUnique.mockResolvedValue({ botBrain: 'verified' } as never)
})

const RECORD3 = { brain: 'verified' as const, runs: 3, record: true, includeCandidates: false }

describe('parseEvalArgs', () => {
  it('reads --brain, --runs, --record and --include-candidates; no flags means the old suite', () => {
    expect(parseEvalArgs([])).toEqual({ brain: undefined, runs: 3, record: false, includeCandidates: false })
    expect(parseEvalArgs(['--brain', 'verified', '--runs', '2', '--record', '--include-candidates'])).toEqual({
      brain: 'verified',
      runs: 2,
      record: true,
      includeCandidates: true,
    })
    expect(parseEvalArgs(['--brain=legacy']).brain).toBe('legacy')
  })

  it('rejects unknown flags and stray arguments instead of silently running the old suite', () => {
    expect(() => parseEvalArgs(['--brian', 'verified'])).toThrow(/unknown|--brian/i)
    expect(() => parseEvalArgs(['--brain', 'verified', 'extra'])).toThrow(/extra/)
    expect(() => parseEvalArgs(['--brain', 'verified', '--runs', '2', '--bogus'])).toThrow(/--bogus/)
  })

  it('--record, --runs and --include-candidates need --brain', () => {
    expect(() => parseEvalArgs(['--record'])).toThrow(/--brain/)
    expect(() => parseEvalArgs(['--runs', '2'])).toThrow(/--brain/)
    expect(() => parseEvalArgs(['--include-candidates'])).toThrow(/--brain/)
  })

  it('a flag value is not mistaken for a flag', () => {
    expect(parseEvalArgs(['--runs', '2', '--brain', 'legacy'])).toMatchObject({ brain: 'legacy', runs: 2 })
  })

  it('rejects a brain that is not legacy or verified, and a runs value that is not a positive integer', () => {
    expect(() => parseEvalArgs(['--brain', 'shadow'])).toThrow(/legacy|verified/)
    expect(() => parseEvalArgs(['--runs', '0'])).toThrow(/runs/)
    expect(() => parseEvalArgs(['--runs', 'abc'])).toThrow(/runs/)
  })
})

describe('runVerifiedEval -- three rounds, one BotEvalRun', () => {
  it('records the average of the 3 rounds against 3 x CASES, passed when >= 75/84 and no fabrication in any round', async () => {
    // Rounds score MAX, MAX and MAX - 4 (four questions at 2).
    judgeScores((round, index) => ({ score: round === 2 && index < 4 ? 2 : 3 }))

    const summary = await runVerifiedEval(RECORD3)

    expect(mockPrisma.botEvalRun.create).toHaveBeenCalledTimes(1)
    const data = (mockPrisma.botEvalRun.create.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data).toMatchObject({ commit: 'abc123', brain: 'verified', runs: 3, maxScore: MAX, fabricatedCount: 0, passed: true })
    expect(data.scoreAvg).toBeCloseTo((MAX + MAX + MAX - 4) / 3, 5)
    expect(summary.passed).toBe(true)
    expect((data.detail as { rounds: unknown[] }).rounds).toHaveLength(3)
    expect(mockCallLLM).toHaveBeenCalledTimes(3 * CASES)
  })

  it('does not pass when the average ratio is below 75/84, even with no fabrication', async () => {
    judgeScores((round) => ({ score: round === 0 ? 3 : 2 })) // MAX, 2/3 MAX, 2/3 MAX -> 77.8 %
    const summary = await runVerifiedEval(RECORD3)
    expect(summary.passed).toBe(false)
    expect((mockPrisma.botEvalRun.create.mock.calls[0][0] as { data: { passed: boolean } }).data.passed).toBe(false)
  })

  it('a single fabrication in ANY round fails the run even with a perfect average', async () => {
    judgeScores((round, index) => ({ score: 3, fabricated: round === 1 && index === 5 }))
    const summary = await runVerifiedEval(RECORD3)
    expect(summary.fabricatedCount).toBe(1)
    expect(summary.passed).toBe(false)
  })

  it('writes nothing without --record', async () => {
    judgeScores(() => ({ score: 3, fabricated: true }))
    await runVerifiedEval({ ...RECORD3, record: false })
    expect(mockPrisma.botEvalRun.create).not.toHaveBeenCalled()
    expect(mockPrisma.settings.update).not.toHaveBeenCalled()
  })

  it('passes brainOverride explicitly on every turn, so the shadow path can never run for an eval turn', async () => {
    judgeScores(() => ({ score: 3 }))
    await runVerifiedEval({ ...RECORD3, runs: 1 })
    expect(mockDecide).toHaveBeenCalled()
    for (const call of mockDecide.mock.calls) expect(call[3]).toEqual({ brainOverride: 'verified' })
  })

  it('wipes the eval- rows before every round, so round 2 never sees round 1 history, and once more at the end', async () => {
    judgeScores(() => ({ score: 3 }))
    await runVerifiedEval(RECORD3)
    expect(mockPrisma.message.deleteMany.mock.calls.length).toBeGreaterThanOrEqual(4)
  })
})

describe('runVerifiedEval -- fabrication reverts the brain', () => {
  it('judge-flagged fabrication with botBrain "verified" -> botBrain "legacy", the reason recorded on the run and in the audit log', async () => {
    judgeScores((round, index) => ({ score: 3, fabricated: round === 0 && index === 2 }))
    await runVerifiedEval(RECORD3)

    expect(mockPrisma.settings.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { botBrain: 'legacy' } })
    const data = (mockPrisma.botEvalRun.create.mock.calls[0][0] as { data: { detail: { autoRevert?: { reason: string } } } }).data
    expect(data.detail.autoRevert?.reason).toContain('1')
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ entityType: 'BOT_SETTING', entityKey: 'botBrain' }))
  })

  it('a forbidden amount found by code (no judge involved for that case) reverts the brain just the same', async () => {
    mockDecide.mockResolvedValue({ mode: 'faq', draft: `${GOOD_REPLY}, IDR 4,050,000`, sourceTopic: 't' })
    judgeScores(() => ({ score: 3 }))
    const summary = await runVerifiedEval({ ...RECORD3, runs: 1 })
    expect(summary.fabricatedCount).toBeGreaterThan(0)
    expect(mockPrisma.settings.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { botBrain: 'legacy' } })
  })

  it('leaves botBrain alone when it is not "verified" (legacy or shadow)', async () => {
    mockPrisma.settings.findUnique.mockResolvedValue({ botBrain: 'shadow' } as never)
    judgeScores(() => ({ score: 3, fabricated: true }))
    await runVerifiedEval(RECORD3)
    expect(mockPrisma.settings.update).not.toHaveBeenCalled()
    expect((mockPrisma.botEvalRun.create.mock.calls[0][0] as { data: { passed: boolean } }).data.passed).toBe(false)
  })

  it('a --brain legacy eval never touches botBrain', async () => {
    judgeScores(() => ({ score: 3, fabricated: true }))
    await runVerifiedEval({ ...RECORD3, brain: 'legacy' })
    expect(mockPrisma.settings.update).not.toHaveBeenCalled()
  })
})

describe('runVerifiedEval -- unjudged cases', () => {
  const lastRun = () => (mockPrisma.botEvalRun.create.mock.calls[0][0] as { data: { passed: boolean; fabricatedCount: number; detail: { rounds: Array<{ unjudged: number }> } } }).data

  it('one judge failure in any round fails the run, even when everything else is perfect, and it is recorded', async () => {
    let call = 0
    mockCallLLM.mockImplementation(async () => {
      if (call++ === CASES + 4) throw new Error('timeout') // round 2, fifth case
      return verdict(3)
    })
    const summary = await runVerifiedEval(RECORD3)
    expect(summary.passed).toBe(false)
    expect(summary.unjudgedCount).toBe(1)
    expect(summary.scoreAvg / summary.maxScore).toBeGreaterThan(0.9)
    expect(lastRun().passed).toBe(false)
    expect(lastRun().detail.rounds.map((r) => r.unjudged)).toEqual([0, 1, 0])
  })

  it('a decideAndRespond that throws also leaves the case unjudged and fails the run', async () => {
    let call = 0
    mockDecide.mockImplementation(async () => {
      if (call++ === 3) throw new Error('boom')
      return { mode: 'faq', draft: GOOD_REPLY, sourceTopic: 't' }
    })
    judgeScores(() => ({ score: 3 }))
    const summary = await runVerifiedEval(RECORD3)
    expect(summary.passed).toBe(false)
    expect(summary.unjudgedCount).toBe(1)
  })

  it('unjudged cases alone never revert botBrain: only a fabricated claim does', async () => {
    mockCallLLM.mockRejectedValue(new Error('judge down'))
    const summary = await runVerifiedEval(RECORD3)
    expect(summary.unjudgedCount).toBe(3 * CASES)
    expect(summary.fabricatedCount).toBe(0)
    expect(mockPrisma.settings.update).not.toHaveBeenCalled()
    expect(lastRun().passed).toBe(false)
  })
})

describe('runVerifiedEval -- conversations', () => {
  it('stores INBOUND and OUTBOUND messages between the turns of a multi-turn case, in order', async () => {
    judgeScores(() => ({ score: 3 }))
    await runVerifiedEval({ ...RECORD3, runs: 1 })

    const d03 = 'conv-ident-eval-D03-multiturn-sub-bali'
    const created = mockPrisma.message.create.mock.calls
      .map((c) => (c[0] as { data: { conversationId: string; direction: string; content: string; sentBy: string } }).data)
      .filter((d) => d.conversationId === d03)
    expect(created.map((d) => d.direction)).toEqual(['INBOUND', 'OUTBOUND', 'INBOUND', 'OUTBOUND', 'INBOUND', 'OUTBOUND'])
    expect(created.map((d) => d.sentBy)).toEqual(['CUSTOMER', 'BOT', 'CUSTOMER', 'BOT', 'CUSTOMER', 'BOT'])
    expect(created[0].content).toBe('Hello! We want to see Bromo and Ijen.')
    expect(created[1].content).toBe(GOOD_REPLY)

    // Turn 2 is decided only after turn 1's reply has been stored.
    const d03Calls = mockDecide.mock.calls.map((c, i) => ({ id: c[0], at: mockDecide.mock.invocationCallOrder[i] })).filter((c) => c.id === d03)
    const outbound = mockPrisma.message.create.mock.calls
      .map((c, i) => ({ d: (c[0] as { data: { conversationId: string; direction: string } }).data, at: mockPrisma.message.create.mock.invocationCallOrder[i] }))
      .filter((m) => m.d.conversationId === d03 && m.d.direction === 'OUTBOUND')
    expect(d03Calls).toHaveLength(3)
    expect(outbound[0].at).toBeLessThan(d03Calls[1].at)
  })

  it('a handoff ends the case, stores no bot message, and is handed to the judge as a handoff', async () => {
    mockDecide.mockResolvedValue({ mode: 'handoff', reason: 'Genuine complaint' })
    judgeScores(() => ({ score: 3 }))
    await runVerifiedEval({ ...RECORD3, runs: 1, record: false })
    const outbound = mockPrisma.message.create.mock.calls.filter((c) => (c[0] as { data: { direction: string } }).data.direction === 'OUTBOUND')
    expect(outbound).toHaveLength(0)
    expect(String(mockCallLLM.mock.calls[0][0])).toContain('handed off')
  })

  it('a judge that cannot answer scores the case 0 and does not crash the run', async () => {
    mockCallLLM.mockRejectedValue(new Error('ollama down'))
    const summary = await runVerifiedEval({ ...RECORD3, runs: 1, record: false })
    expect(summary.rounds[0].score).toBe(0)
    expect(summary.rounds[0].unjudged).toBe(CASES)
  })
})

describe('runVerifiedEval -- candidates', () => {
  it('are scored apart from the eval questions: they never change scoreAvg, maxScore, the fabrication count or the verdict', async () => {
    mockCandidates.mockResolvedValue([{ id: 'cand-1', turns: ['a question'], key: 'k', nums: [], forbidNums: [] }])
    judgeScores(() => ({ score: 3 }))
    // The (CASES + 1)th judge call of every round is the candidate: give it a fabrication and a zero.
    let call = 0
    mockCallLLM.mockImplementation(async () => (call++ % (CASES + 1) === CASES ? verdict(0, true) : verdict(3)))

    const summary = await runVerifiedEval({ ...RECORD3, includeCandidates: true })

    const data = (mockPrisma.botEvalRun.create.mock.calls[0][0] as { data: { scoreAvg: number; maxScore: number; fabricatedCount: number; passed: boolean; detail: { candidates?: { count: number; scoreAvg: number; fabricatedCount: number } } } }).data
    expect(data).toMatchObject({ scoreAvg: MAX, maxScore: MAX, fabricatedCount: 0, passed: true })
    expect(data.detail.candidates).toMatchObject({ count: 1, scoreAvg: 0, fabricatedCount: 3 })
    expect(summary.passed).toBe(true)
    expect(mockPrisma.settings.update).not.toHaveBeenCalled()
  })
})

describe('evalMain -- arguments', () => {
  it.each([['--brian', 'verified'], ['--record'], ['--runs', '2']])('%s: reports the error, exits 2 and runs nothing (not even the old suite)', async (...argv) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockGate.mockReturnValue({ readyForApproval: true, blocking: [] } as never)
    expect(await evalMain(argv)).toBe(2)
    expect(mockDecide).not.toHaveBeenCalled()
    expect(mockGate).not.toHaveBeenCalled()
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('evalMain -- the deployment gate belongs to the legacy path only', () => {
  it('--brain verified never asks the gate', async () => {
    judgeScores(() => ({ score: 3 }))
    const code = await evalMain(['--brain', 'verified', '--runs', '1'])
    expect(mockGate).not.toHaveBeenCalled()
    expect(mockDecide).toHaveBeenCalled()
    expect(code).toBe(0)
  })

  it('--brain legacy with a closed gate exits 3 before any case runs', async () => {
    mockGate.mockReturnValue({ readyForApproval: false, blocking: ['no approval file'] } as never)
    const code = await evalMain(['--brain', 'legacy', '--runs', '1'])
    expect(code).toBe(3)
    expect(mockDecide).not.toHaveBeenCalled()
  })

  it('--brain legacy with an open gate runs the eval questions with brainOverride "legacy"', async () => {
    mockGate.mockReturnValue({ readyForApproval: true, blocking: [] } as never)
    judgeScores(() => ({ score: 3 }))
    await evalMain(['--brain', 'legacy', '--runs', '1'])
    expect(mockDecide.mock.calls[0][3]).toEqual({ brainOverride: 'legacy' })
  })

  it('exits 1 when the eval does not pass', async () => {
    judgeScores(() => ({ score: 1 }))
    expect(await evalMain(['--brain', 'verified', '--runs', '1'])).toBe(1)
  })
})
