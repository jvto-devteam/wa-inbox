// The verified path's entry points (spec §5.1, §5.9, §7), called by orchestrator.ts's decideAndRespond after the
// escalation checks and Mode 3, in place of the legacy Mode 1/2 path:
//   runVerifiedTurn  Settings.botBrain 'verified': ekosistem snapshot -> J5 -> pleasantry -> history -> engine.ts
//                    (full corpus, write, check, rewrite, fail closed) -> tripBrief + gaps -> a `faq` decision, or a
//                    handoff (J5, the writer's HANDOFF, or nothing provable left).
//   runShadowTurn    Settings.botBrain 'shadow': the same turn run after the legacy decision, without writing tripBrief or
//                    gaps, recorded as a SKIPPED `verified_shadow` BotDecisionRun next to the legacy reply.
// EkoUnavailableError is not caught here: the orchestrator answers that turn with the legacy path instead. Any other
// failure before the first side effect (the tripBrief write) is re-thrown as VerifiedTurnError, which the orchestrator
// treats the same way; a failure after it is an ordinary error.

import { prisma } from '@/lib/db'
import { recordBotDecisionRun } from '@/lib/bot-control/decision-recorder'
import { extractUrls } from '@/lib/bot/reply-verifier'
import { classifySalesNeed } from '@/lib/bot/sales-classifier'
import { fetchRecentHistory, recordOrQueueKnowledgeGap, type DecisionRunOptions, type KnowledgeGapReason, type PendingKnowledgeGap } from '@/lib/bot/orchestrator'
import type { BotDecision, SalesClassification, TraceStep, TripBrief } from '@/lib/bot/types'
import { EkoUnavailableError, loadEkoSnapshot } from '@/lib/ekosistem/client'
import { todayJakarta } from '@/lib/ekosistem/dates'
import type { EkoSnapshot } from '@/lib/ekosistem/types'
import { pleasantryReply, toReplyVerification, type VerifiedOutcome } from './compose'
import { runEngine, type EngineResult } from './engine'
import { isPleasantryOnly } from './intent'
import { loadVerifiedKnowledgeDocs } from './knowledge-search'

type Trace = { push(label: string, detail: string): void; steps: TraceStep[] }

export type VerifiedTurnContext = {
  conversationId: string
  inboundText: string
  tripBrief: TripBrief
  model?: string
  trace: Trace
  options: DecisionRunOptions
  /** The guest's own booking as lines (booking-facts.ts): a booked guest is answered by the same writer and checker. */
  bookingFacts?: string
}

// --- Helpers --------------------------------------------------------------------------------------------------------

/** Same server-side jsonb merge as orchestrator.ts's persistTripBrief: a concurrent turn's fields are never lost. */
async function mergeTripBrief(conversationId: string, patch: Partial<TripBrief>): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "Conversation"
    SET "tripBrief" =
          CASE WHEN jsonb_typeof("tripBrief") = 'object' THEN "tripBrief" ELSE '{}'::jsonb END
          || ${JSON.stringify(patch)}::jsonb
    WHERE id = ${conversationId}
  `
}

// --- runVerifiedTurn ------------------------------------------------------------------------------------------------

/** A failure of the verified turn before anything was written: the orchestrator answers this turn with the legacy path. */
export class VerifiedTurnError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'VerifiedTurnError'
  }
}

type Prepared =
  | { kind: 'decision'; decision: BotDecision }
  | { kind: 'engine'; result: EngineResult; snapshot: EkoSnapshot; job: SalesClassification['job'] }

/** Everything up to the reply, with no side effect: snapshot, J5, pleasantry, history, engine. */
async function prepareTurn(ctx: VerifiedTurnContext): Promise<Prepared> {
  const { conversationId, inboundText, tripBrief, trace, options } = ctx
  const historyBefore = options.draft?.historyBefore
  const earlierBotReplyOf = () =>
    prisma.message.findFirst({
      where: { conversationId, direction: 'OUTBOUND', sentBy: 'BOT', ...(historyBefore ? { createdAt: { lt: historyBefore } } : {}) },
      select: { id: true },
    })

  const snapshot = await loadEkoSnapshot()
  const today = todayJakarta()

  // J5: same classifier, same handoff as the legacy path; decided before the intent model calls (M10).
  const classification = classifySalesNeed({ message: inboundText, tripBrief })
  if (classification.job === 'J5') {
    trace.push('Perlu penanganan manusia', 'Klasifikasi J5 (eskalasi manusia/komplain) -- diserahkan ke agen.')
    return {
      kind: 'decision',
      decision: {
        mode: 'handoff',
        reason: 'Permintaan memerlukan penanganan manusia (eskalasi manusia/komplain)',
        steps: trace.steps,
        job: classification.job,
        brain: 'verified',
      },
    }
  }

  // "Hi", "Thanks!": a fixed connector, no model call, no no-data reply and no gap (I7).
  if (isPleasantryOnly(inboundText)) {
    const reply = pleasantryReply({
      isFirstBotReply: (await earlierBotReplyOf()) === null,
      hasRecommendation: (tripBrief.lastRecommendedSlugs?.length ?? 0) > 0,
      prohibitedWording: snapshot.prohibitedWording,
    })
    trace.push('Basa-basi', 'Pesan hanya salam, terima kasih atau ok: balasan tetap tanpa fakta, tanpa catatan celah.')
    trace.push('Jawaban siap dikirim', reply)
    const outcome: VerifiedOutcome = { reply, findings: [], attempts: 1, action: 'passed', noData: false }
    return {
      kind: 'decision',
      decision: {
        mode: 'faq',
        draft: reply,
        sourceTopic: 'general',
        steps: trace.steps,
        verification: toReplyVerification(outcome),
        topic: 'general',
        job: classification.job,
        brain: 'verified',
      },
    }
  }

  const [history, docs] = await Promise.all([fetchRecentHistory(conversationId, inboundText, historyBefore), loadVerifiedKnowledgeDocs(snapshot)])
  const result = await runEngine({ inboundText, history: history ?? [], snapshot, docs, today, bookingFacts: ctx.bookingFacts })
  const problems = result.problems.map((p) => `- ${p.problem}: ${p.quote}`).join('\n')
  trace.push('Pemeriksa', problems || 'Tidak ada temuan.')
  return { kind: 'engine', result, snapshot, job: classification.job }
}

export async function runVerifiedTurn(ctx: VerifiedTurnContext): Promise<BotDecision> {
  const { conversationId, inboundText, trace, options } = ctx

  let prepared: Prepared
  try {
    prepared = await prepareTurn(ctx)
  } catch (error) {
    if (error instanceof EkoUnavailableError) throw error
    throw new VerifiedTurnError(error instanceof Error ? error.message : String(error), { cause: error })
  }
  if (prepared.kind === 'decision') return prepared.decision
  const { result, snapshot, job } = prepared
  const gap = (reason: KnowledgeGapReason) => recordOrQueueKnowledgeGap(conversationId, 'general', reason, inboundText, options.draft?.knowledgeGaps)

  if (result.kind === 'handoff') {
    gap(result.why === 'writer' ? 'verified_booked_ops' : 'verified_minimal_reply')
    const reason =
      result.why === 'writer'
        ? 'Perlu data booking/pembayaran tamu atau tindakan staf'
        : 'Tidak ada kalimat jawaban yang terbukti dari data'
    trace.push('Diserahkan ke staf', reason)
    return { mode: 'handoff', reason, steps: trace.steps, job, brain: 'verified' }
  }

  // Memory for the next turn: the tours the reply linked. Nothing is written for a draft.
  const linked = new Set(extractUrls(result.reply).map((u) => u.replace(/\/$/, '')))
  const slugs = snapshot.packages.filter((p) => p.url && linked.has(p.url)).map((p) => p.slug)
  if (!options.draft && slugs.length > 0) await mergeTripBrief(conversationId, { lastRecommendedSlugs: slugs })

  if (result.removed.length > 0) gap('verified_claim_removed')

  trace.push('Jawaban siap dikirim', result.reply)
  return {
    mode: 'faq',
    draft: result.reply,
    sourceTopic: 'general',
    steps: trace.steps,
    verification: {
      status: result.problems.length > 0 ? 'PASSED_AFTER_RETRY' : 'PASSED',
      attempts: result.attempts,
      fabricatedPrices: [],
      unverifiedPrices: [],
      wrongPaxTierPrices: [],
      unknownUrls: [],
      misdirectedUrls: [],
      unsupportedClaims: result.problems.map((p) => `${p.problem}: ${p.quote}`),
      guaranteeViolations: [],
    },
    topic: 'general',
    job,
    brain: 'verified',
  }
}

// --- runShadowTurn --------------------------------------------------------------------------------------------------

/**
 * Runs the verified turn next to a legacy reply that has already been decided, and only records it. Uses its own trace
 * (never the legacy decision's), runs in draft mode so neither tripBrief nor KnowledgeGapLog is written (history is cut
 * at the moment this starts, before the legacy reply is stored), and never throws.
 */
export async function runShadowTurn(ctx: VerifiedTurnContext & { legacyReply: string }): Promise<void> {
  const startedAt = new Date()
  try {
    const steps: TraceStep[] = []
    const trace: Trace = { push: (label, detail) => void steps.push({ label, detail }), steps }
    const gaps: PendingKnowledgeGap[] = []
    let decision: BotDecision | null = null
    let failure: string | null = null
    try {
      decision = await runVerifiedTurn({
        conversationId: ctx.conversationId,
        inboundText: ctx.inboundText,
        tripBrief: ctx.tripBrief,
        model: ctx.model,
        trace,
        options: { draft: { historyBefore: ctx.options.draft?.historyBefore ?? startedAt, knowledgeGaps: gaps } },
      })
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }

    const verifiedText =
      decision === null
        ? `(jalur verified gagal: ${failure})`
        : decision.mode === 'faq'
          ? decision.draft
          : decision.mode === 'handoff'
            ? `(diserahkan ke agen: ${decision.reason})`
            : decision.reply
    const gapText = gaps.length > 0 ? `\n\nTemuan: ${gaps.map((g) => g.reason).join(', ')}` : ''
    trace.push('Perbandingan', `Legacy:\n${ctx.legacyReply}\n\nVerified:\n${verifiedText}${gapText}`)

    await recordBotDecisionRun({
      conversationId: ctx.conversationId,
      inboundText: ctx.inboundText,
      decision: { ...decision, mode: 'verified_shadow', brain: 'verified', steps },
      startedAt,
      finishedAt: new Date(),
      skipped: true,
    })
  } catch (error) {
    console.error('runShadowTurn failed', { conversationId: ctx.conversationId, error })
  }
}
