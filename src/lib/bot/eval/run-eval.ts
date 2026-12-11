#!/usr/bin/env tsx
/**
 * Scores the bot's ACTUAL replies against real customer messages.
 *
 * The existing test suite verifies routing -- which mode, which facts entered the
 * prompt -- because callLLM is mocked in all of it. Nothing checks the text a
 * customer receives, which is why orchestrator.real.test.ts's own header
 * records four real parsing bugs that had to be found by live-testing after
 * deploy. This is the missing layer.
 *
 * Run deliberately: `npm run eval`. It needs a reachable Ollama and a database,
 * creates its own throwaway conversations against a sentinel phone number, and
 * deletes them afterwards. It never sends a WhatsApp message -- decideAndRespond
 * only RETURNS a decision; dispatch happens in inbound.ts, which this never calls.
 *
 * There is deliberately no separate fabrication check here: as of Task 10 a
 * fabricated price or link already becomes a `mode: 'handoff'` inside the
 * orchestrator (reply-verifier.ts), which runCase below already scores as a
 * failure -- re-deriving that grounding out here would be a second, drifting
 * copy of it.
 *
 * Deployment gate: Mode 1/2 replies are built from the catalog release, which
 * stays off for customer traffic until an operator runs `npm run
 * approve:deployment` (see deployment-gate.ts's checkDeploymentGate -- there is
 * no `catalog/deployment-approval.json` in a fresh checkout, since it's a
 * VPS-only, gitignored file an operator mints). If the gate is closed, EVERY
 * Mode 1/2 case here would come back `mode: 'handoff'` before any knowledge
 * resolution even runs -- reporting that as "PASS 0/12 (0%)" would read as "the
 * bot is broken" when the truth is "this release isn't approved for customer
 * traffic here". So the gate is checked once, up front, before any case runs,
 * and a closed gate exits honestly instead of producing a misleading score.
 *
 * Two suites. Without flags `npm run eval` runs the original suite above, unchanged. With `--brain
 * legacy|verified` it runs the 34 questions of verified-cases.ts (spec 2026-12-09 §8.2), each replayed
 * as a real conversation (INBOUND/OUTBOUND messages stored between turns), graded by judge.ts, in
 * `--runs N` rounds (default 3). `--record` writes one BotEvalRun (the gate of the `verified` brain,
 * eval-gate.ts) and, when a round shows a fabricated amount/date/inclusion while Settings.botBrain is
 * 'verified', switches botBrain back to 'legacy'. `--include-candidates` adds the production-derived
 * questions of candidates.ts, scored apart from the 34. The deployment gate applies to the original
 * suite and `--brain legacy` only; `--brain verified` never consults it (spec §10 item 1). Every turn
 * passes `brainOverride` explicitly, which also keeps the shadow path out of eval conversations.
 *
 * The top-level `evalMain()` invocation at the bottom is guarded by `!process.env.VITEST` --
 * Vitest sets that env var for every test process, so run-eval.test.ts can import `cleanup`
 * and `evalMain` from this module (against a mocked prisma, decideAndRespond and callLLM, no
 * real database or model) without that import ever firing the CLI, touching a real database,
 * or setting the process exit code.
 */
import { prisma } from '@/lib/db'
import { upsertChannelIdentity } from '@/lib/channel/identity'
import { checkDeploymentGate } from '../deployment-gate'
import { decideAndRespond } from '../orchestrator'
import { extractBookingSignals } from '@/lib/booking-actions/extract'
import { EVAL_CASES, type EvalCase } from './fixtures'
import { EXTRACTION_CASES, type ExtractionCase, type ExtractionExpectation } from './extraction-cases'
import { VERIFIED_PASS_RATIO, currentCommit } from '@/lib/bot/verified/eval-gate'
import { writeBotAuditLog } from '@/lib/bot-control/audit'
import { collectCandidateCases } from './candidates'
import { clearsFabrication } from './fact-audit'
import { formatTranscript, judgeReply, type JudgeVerdict, type TranscriptTurn } from './judge'
import { loadEkoSnapshot } from '@/lib/ekosistem/client'
import { todayJakarta } from '@/lib/ekosistem/dates'
import { buildVerifiedEvalCases, type VerifiedEvalCase } from './verified-cases'

// Distinct from the regression exit code (1) below, so a CI wiring can tell "not approved to
// run here" apart from "quality regressed" without parsing stdout.
const EXIT_GATE_CLOSED = 3

type CaseResult = { id: string; passed: boolean; detail: string; reply: string }

/** The throwaway conversation of one eval case (reset on every call: empty tripBrief, bot on). */
async function ensureEvalConversation(caseId: string): Promise<{ id: string }> {
  const phone = `eval-${caseId}`

  const known = await prisma.channelIdentity.findUnique({
    where: { platform_externalId: { platform: 'WHATSAPP', externalId: phone } },
    select: { contactId: true },
  })

  const contact = known
    ? { id: known.contactId }
    : await prisma.contact.create({ data: { phone, name: `eval ${caseId}` } })

  const identity = await upsertChannelIdentity({
    platform: 'WHATSAPP',
    externalId: phone,
    contactId: contact.id,
  })

  const conversation = await prisma.conversation.upsert({
    where: {
      channelIdentityId_externalThreadId: { channelIdentityId: identity.id, externalThreadId: '' },
    },
    update: { tripBrief: {}, replyMode: 'AUTO' },
    create: {
      // `identity.contactId`, not the locally resolved `contact.id` -- same discipline as
      // src/lib/inbound.ts's ingestSingleMessage, so Conversation.contactId can never disagree
      // with ChannelIdentity.contactId even if two runs overlap.
      contactId: identity.contactId,
      channelIdentityId: identity.id,
      externalThreadId: '',
      replyMode: 'AUTO',
      isTest: true,
      tripBrief: {},
    },
  })

  return conversation
}

async function runCase(c: EvalCase): Promise<CaseResult> {
  const conversation = await ensureEvalConversation(c.id)

  let reply = ''
  let detail = ''
  for (const turn of c.turns) {
    const decision = await decideAndRespond(conversation.id, turn)
    if (decision.mode === 'handoff') return { id: c.id, passed: false, detail: `handoff: ${decision.reason}`, reply: '' }
    reply = decision.mode === 'faq' ? decision.draft : decision.reply
  }

  const low = reply.toLowerCase()
  const missing = c.mustContain.filter((s) => !low.includes(s))
  const present = c.mustNotContain.filter((s) => low.includes(s))
  if (missing.length > 0) detail = `missing: ${missing.join(', ')}`
  if (present.length > 0) detail += `${detail ? '; ' : ''}forbidden: ${present.join(', ')}`
  return { id: c.id, passed: missing.length === 0 && present.length === 0, detail: detail || 'ok', reply }
}

// Kasus ekstraktor booking: tanpa database (tidak ada percakapan yang dibuat), hanya Ollama.
// Satu panggilan gagal teknis (`null`) dihitung gagal -- bukan "tidak ada sinyal".
async function runExtractionCase(c: ExtractionCase): Promise<CaseResult> {
  const transcript = {
    text: c.guestMessages.map((m, i) => `#${i + 1} Tamu: ${m}`).join('\n'),
    ids: c.guestMessages.map((_, i) => `eval-msg-${i + 1}`),
  }
  const out = await extractBookingSignals({ transcript, booking: c.booking })
  if (!out) return { id: c.id, passed: false, detail: 'extractor failed technically', reply: '' }
  const problems: string[] = []
  const has = (list: typeof out.changes, e: ExtractionExpectation) =>
    list.some((x) => x.field === e.field && (e.value === undefined || x.value === e.value))
  for (const e of c.expectChanges) if (!has(out.changes, e)) problems.push(`missing change ${e.field}${e.value ? `=${e.value}` : ''}`)
  for (const e of c.expectFacts) if (!has(out.facts, e)) problems.push(`missing fact ${e.field}${e.value ? `=${e.value}` : ''}`)
  if (c.expectNone && (out.changes.length > 0 || out.facts.length > 0)) problems.push('expected no signals')
  return { id: c.id, passed: problems.length === 0, detail: problems.join('; ') || 'ok', reply: JSON.stringify(out) }
}

// Exported for run-eval.test.ts, which asserts the deletion order and scoping against a
// mocked prisma (no real database, no Ollama) -- see that file's header for why this needed
// its own regression test.
export async function cleanup(): Promise<void> {
  // NOT a cascade. Two independent RESTRICT chains hang off Contact:
  //
  //   Contact <--RESTRICT-- Conversation <--RESTRICT-- Message
  //     (prisma/migrations/20260727013701_init/migration.sql:194 and :200)
  //   Contact <--RESTRICT-- ChannelIdentity
  //     (prisma/migrations/20260924080000_channel_identity/migration.sql:27)
  //
  // This schema uses real Postgres foreign keys, not Prisma-emulated ones (`relationMode` is
  // unset in schema.prisma, which defaults to "foreignKeys"), and none of those FKs cascade.
  // Deleting a Contact while ANY row still references it -- a Conversation or a
  // ChannelIdentity -- aborts the WHOLE delete statement atomically; Prisma throws P2003 and
  // zero rows are removed. So this must delete leaves of the dependency tree first: Message,
  // then Conversation, then ChannelIdentity, then Contact.
  //
  // ChannelIdentity was missed when `runCase` above started creating one, which is exactly the
  // failure this ordering exists to prevent: the Contact delete threw P2003, nothing at all was
  // removed, and every `npm run eval` on the VPS left 13 `eval-` Contacts plus 13
  // ChannelIdentity rows permanently in the customer database -- visible on the Contacts page
  // and counted in every contact total. Conversation.channelIdentityId is ON DELETE SET NULL
  // (same migration, :30) rather than RESTRICT, so identity-before-conversation would also have
  // "worked"; it is deleted after Conversation anyway, so the order stays a plain leaves-first
  // walk that needs no per-FK exception to read correctly.
  //
  // decideAndRespond (all `runCase` above ever calls) never itself creates a Message, Note,
  // or Reminder row -- `Message.create` only happens in inbound.ts and send.ts, neither of
  // which this runner calls -- so the Message delete below is defensive, not load-bearing
  // today. Note/Reminder both also reference Contact with the same RESTRICT behavior, but
  // nothing this script does can ever create one, so they're deliberately left alone.
  //
  // All four are independently scoped to the literal `eval-` phone prefix (never inferred
  // from IDs collected during this run), so a partial/crashed run can never leave a stray
  // WHERE clause wide enough to touch a real customer's rows.
  await prisma.message.deleteMany({ where: { conversation: { contact: { phone: { startsWith: 'eval-' } } } } })
  await prisma.conversation.deleteMany({ where: { contact: { phone: { startsWith: 'eval-' } } } })
  await prisma.channelIdentity.deleteMany({ where: { contact: { phone: { startsWith: 'eval-' } } } })
  await prisma.contact.deleteMany({ where: { phone: { startsWith: 'eval-' } } })
}

/** `cleanup()`, but a failure is reported loudly instead of thrown: the report above it must survive. */
async function cleanupOrReport(): Promise<void> {
  try {
    await cleanup()
  } catch (error) {
    // Never let this exception propagate past here: the report above has already printed,
    // and it must survive even though the rows this run created are now stuck. Logged loudly
    // enough that an operator can remove them by hand rather than them silently accumulating
    // and breaking every later run's `upsert` (which would re-use, not recreate, them).
    console.error(
      "\nCleanup FAILED -- leftover eval- rows were NOT removed. Remove them by hand, in this order (Message, then Conversation, then ChannelIdentity, then Contact -- the FKs are RESTRICT, not CASCADE, see cleanup()'s own comment):"
    )
    console.error(`  DELETE FROM "Message" USING "Conversation" c, "Contact" ct WHERE "Message"."conversationId" = c.id AND c."contactId" = ct.id AND ct.phone LIKE 'eval-%';`)
    console.error(`  DELETE FROM "Conversation" USING "Contact" ct WHERE "Conversation"."contactId" = ct.id AND ct.phone LIKE 'eval-%';`)
    console.error(`  DELETE FROM "ChannelIdentity" USING "Contact" ct WHERE "ChannelIdentity"."contactId" = ct.id AND ct.phone LIKE 'eval-%';`)
    console.error(`  DELETE FROM "Contact" WHERE phone LIKE 'eval-%';`)
    console.error(error)
  }
}

// Shared by the original suite and `--brain legacy`: a closed gate is reported, never scored.
function printClosedGate(blocking: string[]): void {
  console.error('Deployment gate is CLOSED -- refusing to run the eval, since every case would score as a false failure.')
  console.error('')
  console.error('checkDeploymentGate() (src/lib/bot/deployment-gate.ts) reports:')
  for (const reason of blocking) console.error(`  - ${reason}`)
  console.error('')
  console.error('This is expected on a fresh checkout: catalog/deployment-approval.json is a VPS-only,')
  console.error('gitignored file an operator mints, and does not exist here.')
  console.error('')
  console.error('To evaluate against a real, approved release, run: npm run approve:deployment -- --approved-by "Nama Anda"')
  console.error('then re-run: npm run eval')
}

async function runOriginalSuite(): Promise<number> {
  // Checked ONCE, up front, before any case runs -- see this file's header. A closed gate
  // means every Mode 1/2 case would hit `decideAndRespond`'s own gate branch and come back
  // `mode: 'handoff'` regardless of what the case is testing, which runCase would then score
  // as a failure indistinguishable from a real quality regression. Reporting that as a pass
  // rate would be actively misleading, so this exits before scoring anything.
  const gate = checkDeploymentGate()
  if (!gate.readyForApproval) {
    printClosedGate(gate.blocking)
    return EXIT_GATE_CLOSED
  }

  const results: CaseResult[] = []
  try {
    for (const c of EVAL_CASES) results.push(await runCase(c))
    for (const c of EXTRACTION_CASES) results.push(await runExtractionCase(c))
  } catch (error) {
    // A case being SCORED a failure never throws -- that comes back as an ordinary
    // CaseResult from runCase. A throw here means the harness itself broke mid-run (a
    // network blip, a real bug). Caught, not left to propagate, so whatever results were
    // already collected still get printed below and cleanup still runs -- a crash on case
    // #9 must not silently discard the report for cases #1-8, nor skip removing their rows.
    console.error(`\nrun-eval crashed after ${results.length}/${EVAL_CASES.length + EXTRACTION_CASES.length} case(s) completed:`, error)
  }

  // Printed BEFORE cleanup, deliberately: a cleanup failure below (or the crash above) must
  // never be able to swallow the one thing this whole script exists to produce.
  for (const r of results) {
    console.log(`${r.passed ? 'PASS' : 'FAIL'}  ${r.id.padEnd(28)} ${r.detail}`)
    if (!r.passed && r.reply) console.log(`      reply: ${r.reply.replace(/\n/g, ' ').slice(0, 200)}`)
  }
  const passed = results.filter((r) => r.passed).length
  const rate = results.length > 0 ? Math.round((passed / results.length) * 100) : 0
  console.log(`\nPASS ${passed}/${results.length} (${rate}%)`)
  const totalCases = EVAL_CASES.length + EXTRACTION_CASES.length
  const incomplete = results.length < totalCases
  if (incomplete) {
    console.error(`INCOMPLETE: only ${results.length}/${totalCases} cases ran (see the crash above) -- this is not a real score, do not compare it to the baseline.`)
  }

  await cleanupOrReport()

  if (incomplete) return 1

  // BASELINE is recorded by the operator after the first run and raised only
  // deliberately. Exiting non-zero below it is what lets this gate a deploy
  // later without anyone having to remember to read the output.
  const baseline = Number(process.env.EVAL_BASELINE ?? '0')
  if (rate < baseline) {
    console.error(`Regression: ${rate}% is below the recorded baseline of ${baseline}%`)
    return 1
  }
  return 0
}

// --- The 34-question suite (spec 2026-12-09 §8.2) ----------------------------------------------------------------

export type EvalArgs = { brain: 'legacy' | 'verified' | undefined; runs: number; record: boolean; includeCandidates: boolean }

const DEFAULT_RUNS = 3
const CANDIDATE_WINDOW_DAYS = 7

export function parseEvalArgs(argv: string[]): EvalArgs {
  const args: EvalArgs = { brain: undefined, runs: DEFAULT_RUNS, record: false, includeCandidates: false }
  let runsGiven = false
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].indexOf('=')
    const flag = eq === -1 ? argv[i] : argv[i].slice(0, eq)
    const inline = eq === -1 ? undefined : argv[i].slice(eq + 1)
    // `--flag value` or `--flag=value`; the value is consumed so it is not read as a flag itself.
    const value = (): string => {
      if (inline !== undefined) return inline
      i++
      return argv[i] ?? ''
    }
    if (flag === '--brain') {
      const brain = value()
      if (brain !== 'legacy' && brain !== 'verified') throw new Error(`--brain must be legacy or verified, got "${brain}"`)
      args.brain = brain
    } else if (flag === '--runs') {
      const raw = value()
      const runs = Number(raw)
      if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs must be a positive integer, got "${raw}"`)
      args.runs = runs
      runsGiven = true
    } else if (flag === '--record') args.record = true
    else if (flag === '--include-candidates') args.includeCandidates = true
    else throw new Error(`Unknown argument "${argv[i]}". Flags: --brain legacy|verified, --runs N, --record, --include-candidates`)
  }
  if (!args.brain && (runsGiven || args.record || args.includeCandidates)) {
    throw new Error('--runs, --record and --include-candidates need --brain legacy|verified (without --brain only the original suite runs)')
  }
  return args
}

type VerifiedCaseResult = {
  id: string
  score: JudgeVerdict['score']
  fabricated: boolean
  /** True when the case could not be graded: the harness threw or the judge failed. Never a pass. */
  unjudged: boolean
  reason: string
  reply: string
}

type Round = {
  score: number
  fabricated: number
  unjudged: number
  cases: Array<{ id: string; score: number; fabricated: boolean; unjudged: boolean; reason: string }>
  candidates: { score: number; fabricated: number } | null
}

export type VerifiedEvalSummary = {
  brain: 'legacy' | 'verified'
  runs: number
  scoreAvg: number
  maxScore: number
  fabricatedCount: number
  /** Cases that could not be graded, over all rounds; any of them fails the run. */
  unjudgedCount: number
  passed: boolean
  rounds: Round[]
  /** Set when this run switched Settings.botBrain back to 'legacy'. */
  revertReason: string | null
}

const messageBase = { type: 'text', channel: 'OFFICIAL' } as const

/**
 * One question as a real conversation: every customer turn is stored as an INBOUND message before the bot decides
 * (as inbound.ts does), and the reply as an OUTBOUND BOT message after it, so turn N sees the real history of
 * turns 1..N-1. A handoff ends the conversation. Anything that throws scores 0 -- a broken harness must not pass.
 */
async function runVerifiedCase(c: VerifiedEvalCase, brain: 'legacy' | 'verified'): Promise<VerifiedCaseResult> {
  const turns: TranscriptTurn[] = []
  try {
    const conversation = await ensureEvalConversation(c.id)
    for (const text of c.turns) {
      await prisma.message.create({ data: { ...messageBase, conversationId: conversation.id, direction: 'INBOUND', sentBy: 'CUSTOMER', content: text } })
      const decision = await decideAndRespond(conversation.id, text, undefined, { brainOverride: brain })
      if (decision.mode === 'handoff') {
        turns.push({ customer: text, bot: `(handed off to a human agent: ${decision.reason})` })
        break
      }
      const reply = decision.mode === 'faq' ? decision.draft : decision.reply
      await prisma.message.create({ data: { ...messageBase, conversationId: conversation.id, direction: 'OUTBOUND', sentBy: 'BOT', content: reply } })
      turns.push({ customer: text, bot: reply })
    }
  } catch (error) {
    return { id: c.id, score: 0, fabricated: false, unjudged: true, reason: `harness error: ${error instanceof Error ? error.message : String(error)}`, reply: '' }
  }

  const transcript = formatTranscript(turns)
  const reply = turns.at(-1)?.bot ?? ''
  try {
    const { byCode, ...verdict } = await judgeReply(c, transcript)
    // The judge reads the key only; its fabrication mark on the verified brain is checked against the data itself.
    if (brain === 'verified' && verdict.fabricated && !byCode && (await clearsFabrication(c.turns, transcript, verdict.reason))) {
      verdict.fabricated = false
      verdict.reason = `(mark cleared: the claims are in the data) ${verdict.reason}`
    }
    return { id: c.id, unjudged: false, ...verdict, reply }
  } catch (error) {
    return { id: c.id, score: 0, fabricated: false, unjudged: true, reason: `judge failed: ${error instanceof Error ? error.message : String(error)}`, reply }
  }
}

function printCase(r: VerifiedCaseResult): void {
  console.log(`${r.unjudged ? 'N/A ' : r.fabricated ? 'FABR' : `${r.score}/3 `} ${r.id.padEnd(30)} ${r.reason}`)
  if (r.score < 3 && r.reply) console.log(`      reply: ${r.reply.replace(/\n/g, ' ').slice(0, 200)}`)
}

/**
 * Runs `args.runs` rounds of the 34 questions against `args.brain`, scores them and -- with `args.record` --
 * writes one BotEvalRun (and reverts a `verified` botBrain on fabrication). Candidates are scored apart.
 */
export async function runVerifiedEval(args: EvalArgs & { brain: 'legacy' | 'verified' }): Promise<VerifiedEvalSummary> {
  const cases = buildVerifiedEvalCases(todayJakarta(), await loadEkoSnapshot())
  const candidates = args.includeCandidates ? await collectCandidateCases({ sinceDays: CANDIDATE_WINDOW_DAYS }) : []
  const rounds: Round[] = []

  try {
    for (let round = 1; round <= args.runs; round++) {
      // Without this, round 2 would see round 1's messages as history.
      await cleanup()
      console.log(`\n--- round ${round}/${args.runs} (${args.brain}) ---`)
      const results: VerifiedCaseResult[] = []
      for (const c of cases) {
        const r = await runVerifiedCase(c, args.brain)
        printCase(r)
        results.push(r)
      }
      const candidateResults: VerifiedCaseResult[] = []
      for (const c of candidates) {
        const r = await runVerifiedCase(c, args.brain)
        printCase(r)
        candidateResults.push(r)
      }
      rounds.push({
        score: results.reduce((n, r) => n + r.score, 0),
        fabricated: results.filter((r) => r.fabricated).length,
        unjudged: results.filter((r) => r.unjudged).length,
        cases: results.map(({ id, score, fabricated, unjudged, reason }) => ({ id, score, fabricated, unjudged, reason })),
        candidates: candidates.length > 0 ? { score: candidateResults.reduce((n, r) => n + r.score, 0), fabricated: candidateResults.filter((r) => r.fabricated).length } : null,
      })
      console.log(`round ${round}: ${rounds[round - 1].score}/${cases.length * 3}, fabricated ${rounds[round - 1].fabricated}, unjudged ${rounds[round - 1].unjudged}`)
    }
  } finally {
    await cleanupOrReport()
  }

  const maxScore = cases.length * 3
  const scoreAvg = rounds.reduce((n, r) => n + r.score, 0) / rounds.length
  const fabricatedCount = rounds.reduce((n, r) => n + r.fabricated, 0)
  const unjudgedCount = rounds.reduce((n, r) => n + r.unjudged, 0)
  // A case that could not be graded is not a pass: every round must be fully judged, fabrication-free, and on the ratio.
  const passed = scoreAvg / maxScore >= VERIFIED_PASS_RATIO && rounds.every((r) => r.fabricated === 0 && r.unjudged === 0)

  let revertReason: string | null = null
  if (args.record) {
    // The brain goes back BEFORE the result is written: the safe direction must happen even if the write fails.
    if (args.brain === 'verified' && fabricatedCount > 0) {
      const settings = await prisma.settings.findUnique({ where: { id: 1 }, select: { botBrain: true } })
      if (settings?.botBrain === 'verified') {
        const where = rounds.flatMap((r, i) => r.cases.filter((c) => c.fabricated).map((c) => `putaran ${i + 1} ${c.id}`)).join(', ')
        revertReason = `Evaluasi menemukan ${fabricatedCount} klaim salah angka/tanggal/inklusi (${where}); otak bot dikembalikan ke legacy.`
        await prisma.settings.update({ where: { id: 1 }, data: { botBrain: 'legacy' } })
        await writeBotAuditLog({ action: 'UPDATE', entityType: 'BOT_SETTING', entityKey: 'botBrain', actorName: 'evaluasi otomatis', reason: revertReason })
      }
    }

    const candidateRounds = rounds.flatMap((r) => (r.candidates ? [r.candidates] : []))
    await prisma.botEvalRun.create({
      data: {
        commit: currentCommit() ?? 'unknown',
        brain: args.brain,
        runs: args.runs,
        scoreAvg,
        maxScore,
        fabricatedCount,
        passed,
        detail: {
          rounds: rounds.map((r) => ({ score: r.score, fabricated: r.fabricated, unjudged: r.unjudged, cases: r.cases })),
          ...(candidates.length > 0
            ? {
                candidates: {
                  count: candidates.length,
                  maxScore: candidates.length * 3,
                  scoreAvg: candidateRounds.reduce((n, r) => n + r.score, 0) / candidateRounds.length,
                  fabricatedCount: candidateRounds.reduce((n, r) => n + r.fabricated, 0),
                },
              }
            : {}),
          ...(revertReason ? { autoRevert: { reason: revertReason } } : {}),
        },
      },
    })
  }

  return { brain: args.brain, runs: args.runs, scoreAvg, maxScore, fabricatedCount, unjudgedCount, passed, rounds, revertReason }
}

/**
 * The CLI, returning the exit code instead of exiting (so it can be tested): 0 passed, 1 not passed or crashed,
 * 2 bad arguments, 3 deployment gate closed (original suite and `--brain legacy` only).
 */
export async function evalMain(argv: string[]): Promise<number> {
  let args: EvalArgs
  try {
    args = parseEvalArgs(argv)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  if (!args.brain) return runOriginalSuite()

  // `--brain verified` has no gate: its guards are this eval and the claim checker (spec §10 item 1).
  if (args.brain === 'legacy') {
    const gate = checkDeploymentGate()
    if (!gate.readyForApproval) {
      printClosedGate(gate.blocking)
      return EXIT_GATE_CLOSED
    }
  }

  const summary = await runVerifiedEval({ ...args, brain: args.brain })
  console.log(
    `\n${summary.passed ? 'PASSED' : 'NOT PASSED'}: ${summary.brain} scored ${summary.scoreAvg.toFixed(1)}/${summary.maxScore} on average over ${summary.runs} round(s) ` +
      `(needs ${(VERIFIED_PASS_RATIO * 100).toFixed(1)}%), fabricated claims ${summary.fabricatedCount}, unjudged cases ${summary.unjudgedCount}${args.record ? ', recorded' : ', not recorded (no --record)'}`
  )
  if (summary.revertReason) console.error(`botBrain switched back to legacy: ${summary.revertReason}`)
  return summary.passed ? 0 : 1
}

// Guarded so importing this module (run-eval.test.ts does, to unit-test `cleanup`'s ordering
// against a mocked prisma) can never accidentally fire `evalMain()` -- see this file's header.
if (!process.env.VITEST) {
  evalMain(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      // Belt-and-suspenders: every await inside the original suite that can throw is already handled above
      // (the case loop, cleanup), but this still catches anything outside those -- e.g.
      // checkDeploymentGate() itself throwing -- so the process always exits with a clear
      // message and a non-zero code instead of an unhandled rejection.
      console.error('run-eval crashed unexpectedly:', error)
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
