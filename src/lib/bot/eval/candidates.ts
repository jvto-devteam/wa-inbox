import { prisma } from '@/lib/db'
import type { VerifiedEvalCase } from './verified-cases'

/**
 * New eval questions from production (spec 2026-12-09 §8.3), without the owner checking each one: a turn the verified
 * path had to rewrite, cut or reduce to a minimal reply, or that hit a `verified_*` knowledge gap, becomes a case.
 *
 * The key is the FactSheet the turn was composed from (the "Fakta" step of its stored trace), so what a correct
 * answer says is whatever the data said at that moment. `nums` are the per-person amounts of its price rows
 * (the tier list is not one: a tier price is only valid with its own group size); a FactSheet without a price
 * row yields no `nums`, and the case is graded by the rubric only. These cases are reported apart from the 34
 * fixed ones (run-eval.ts) and never move the 75/84 threshold.
 */

/** Newest first; the eval costs a model call per case and per round. */
const MAX_CANDIDATES = 20
const DAY_MS = 24 * 60 * 60 * 1000
const FACT_STEP = 'Fakta'
const MAX_KEY_FACTS_CHARS = 3000

type RunRow = { id: string; conversationId: string; inboundText: string; trace: unknown }

/** The `[F:...]` lines of the "Fakta" step of a stored decision trace; none when the trace is not in that shape. */
function factLines(trace: unknown): string[] {
  if (typeof trace !== 'object' || trace === null || !('steps' in trace) || !Array.isArray(trace.steps)) return []
  for (const step of trace.steps as unknown[]) {
    if (typeof step !== 'object' || step === null) continue
    const { label, detail } = step as { label?: unknown; detail?: unknown }
    if (label === FACT_STEP && typeof detail === 'string') return detail.split('\n').filter((l) => l.startsWith('[F:'))
  }
  return []
}

/** "Price for 3 people: IDR 3,800,000 per person, ..." -> "3800000" -- for every price row ("[F:<id>-price]"). */
function pricePerPerson(lines: string[]): string[] {
  const out: string[] = []
  for (const line of lines) {
    if (!/^\[F:[^\]]*-price\]/.test(line)) continue
    const m = /IDR ([\d,]+) per person/.exec(line)
    if (m) out.push(m[1].replace(/,/g, ''))
  }
  return [...new Set(out)]
}

function caseFor(id: string, inboundText: string, finding: string, trace: unknown): VerifiedEvalCase {
  const facts = factLines(trace)
  const factText = facts.join('\n').slice(0, MAX_KEY_FACTS_CHARS)
  const key = [
    `Production turn (${finding}). A correct reply answers the customer only from these facts, in English, short, admits briefly what it has no data for without saying a team will check, and never states a price, date status, inclusion or rule that is not here.`,
    factText ? `FactSheet at that moment:\n${factText}` : 'No FactSheet was stored for this turn.',
  ].join('\n')
  return { id, turns: [inboundText], key, nums: pricePerPerson(facts), forbidNums: [] }
}

export async function collectCandidateCases(opts: { sinceDays: number }): Promise<VerifiedEvalCase[]> {
  const since = new Date(Date.now() - opts.sinceDays * DAY_MS)

  const [gaps, retried] = await Promise.all([
    prisma.knowledgeGapLog.findMany({
      where: { reason: { startsWith: 'verified_' }, createdAt: { gte: since }, conversation: { isTest: false } },
      orderBy: { createdAt: 'desc' },
      take: MAX_CANDIDATES,
      select: { id: true, conversationId: true, runId: true, reason: true, messageText: true },
    }),
    // The turns the checker had to rewrite, cut or reduce to a minimal reply all finish as PASSED_AFTER_RETRY.
    prisma.botDecisionRun.findMany({
      where: { flowKey: 'verified', startedAt: { gte: since }, verification: { path: ['status'], equals: 'PASSED_AFTER_RETRY' } },
      orderBy: { startedAt: 'desc' },
      take: MAX_CANDIDATES,
      select: { id: true, conversationId: true, inboundText: true, trace: true },
    }),
  ])

  const gapRunIds = [...new Set(gaps.flatMap((g) => (g.runId ? [g.runId] : [])))]
  const gapRuns: RunRow[] = gapRunIds.length
    ? await prisma.botDecisionRun.findMany({
        where: { id: { in: gapRunIds } },
        select: { id: true, conversationId: true, inboundText: true, trace: true },
      })
    : []

  // BotDecisionRun.conversationId is not a relation, so test conversations are filtered by a lookup.
  const conversationIds = [...new Set([...retried, ...gapRuns].map((r) => r.conversationId))]
  const testIds = new Set(
    conversationIds.length
      ? (await prisma.conversation.findMany({ where: { id: { in: conversationIds }, isTest: true }, select: { id: true } })).map((c) => c.id)
      : []
  )
  const runById = new Map(gapRuns.map((r) => [r.id, r]))

  const seen = new Set<string>()
  const cases: VerifiedEvalCase[] = []
  const add = (conversationId: string, id: string, inboundText: string, finding: string, trace: unknown) => {
    const dedupe = `${conversationId}\n${inboundText}`
    if (testIds.has(conversationId) || seen.has(dedupe) || cases.length >= MAX_CANDIDATES) return
    seen.add(dedupe)
    cases.push(caseFor(id, inboundText, finding, trace))
  }

  for (const r of retried) add(r.conversationId, `cand-${r.id}`, r.inboundText, 'rewritten, cut or minimal reply', r.trace)
  for (const g of gaps) {
    const run = g.runId ? runById.get(g.runId) : undefined
    add(g.conversationId, `cand-${g.id}`, g.messageText, g.reason, run?.trace)
  }
  return cases
}
