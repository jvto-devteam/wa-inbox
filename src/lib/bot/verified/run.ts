// The verified path's entry points (spec §5.1, §5.9, §7), called by orchestrator.ts's decideAndRespond after the
// escalation checks and Mode 3, in place of the legacy Mode 1/2 path:
//   runVerifiedTurn  Settings.botBrain 'verified': ekosistem snapshot -> J5 -> pleasantry -> history -> booked guest's
//                    operational message (D3) -> TurnIntent -> knowledge -> FactSheet -> compose + check -> tripBrief +
//                    gaps -> a `faq` decision (handoff only for J5 and D3).
//   runShadowTurn    Settings.botBrain 'shadow': the same turn run after the legacy decision, without writing tripBrief or
//                    gaps, recorded as a SKIPPED `verified_shadow` BotDecisionRun next to the legacy reply.
// EkoUnavailableError is not caught here: the orchestrator answers that turn with the legacy path instead. Any other
// failure before the first side effect (the tripBrief write) is re-thrown as VerifiedTurnError, which the orchestrator
// treats the same way; a failure after it is an ordinary error.

import { prisma } from '@/lib/db'
import { recordBotDecisionRun } from '@/lib/bot-control/decision-recorder'
import { loadPublishedManagedKnowledge } from '@/lib/bot/managed-knowledge'
import { classifySalesNeed } from '@/lib/bot/sales-classifier'
import { fetchRecentHistory, recordOrQueueKnowledgeGap, type DecisionRunOptions, type KnowledgeGapReason, type PendingKnowledgeGap } from '@/lib/bot/orchestrator'
import type { BotDecision, SalesClassification, TraceStep, TripBrief } from '@/lib/bot/types'
import { EkoUnavailableError, loadEkoSnapshot } from '@/lib/ekosistem/client'
import { todayJakarta } from '@/lib/ekosistem/dates'
import type { EkoSnapshot } from '@/lib/ekosistem/types'
import { bookedOpsFamily } from './booked-ops'
import { composeVerified, pleasantryReply, toReplyVerification, type VerifiedOutcome } from './compose'
import { buildFactSheet, legacyShortlinks, renderFactSheet, type FactSheet } from './fact-sheet'
import { buildTurnIntent, isPleasantryOnly, tripBriefPatchFromIntent, type TurnIntent } from './intent'
import { buildKnowledgeIndex, loadVerifiedKnowledgeDocs, numberKnowledge, searchKnowledge, type KnowledgeIndex } from './knowledge-search'

type Trace = { push(label: string, detail: string): void; steps: TraceStep[] }

export type VerifiedTurnContext = {
  conversationId: string
  inboundText: string
  tripBrief: TripBrief
  model?: string
  trace: Trace
  options: DecisionRunOptions
}

// --- Knowledge index cache ------------------------------------------------------------------------------------------

// Rebuilt only when its inputs change: the ekosistem snapshot (loadedAt) or the operator's published knowledge (loadedAt
// of the managed-knowledge cache). Both loaders cache on their own, so the key costs nothing on a warm turn.
let indexCache: { key: string; index: KnowledgeIndex } | null = null

export function __resetKnowledgeIndexCacheForTests(): void {
  indexCache = null
}

async function knowledgeIndexFor(snapshot: EkoSnapshot): Promise<KnowledgeIndex> {
  const managed = await loadPublishedManagedKnowledge()
  const key = `${snapshot.loadedAt}:${managed.loadedAt}`
  if (indexCache?.key === key) return indexCache.index
  const index = buildKnowledgeIndex(await loadVerifiedKnowledgeDocs(snapshot))
  indexCache = { key, index }
  return index
}

// --- Helpers --------------------------------------------------------------------------------------------------------

function intentSummary(intent: TurnIntent): string {
  return JSON.stringify({
    questions: intent.questions,
    origin: intent.origin,
    unsupportedOrigin: intent.unsupportedOrigin,
    finish: intent.finish,
    days: intent.days,
    pax: intent.pax,
    destinations: intent.destinations,
    excludedDestinations: intent.excludedDestinations,
    outOfScope: intent.outOfScope,
    packageMentions: intent.packageMentions,
    followUpSlugs: intent.followUpSlugs,
    dates: intent.dates.map((d) => d.iso ?? d.raw),
    dateRole: intent.dateRole,
    addOns: intent.addOnMentions,
    topics: intent.topics,
    shopping: intent.shopping,
  })
}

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
  | { kind: 'composed'; intent: TurnIntent; fs: FactSheet; outcome: VerifiedOutcome; job: SalesClassification['job'] }

/** Everything up to the reply, with no side effect: snapshot, J5, pleasantry, intent, knowledge, fact sheet, compose. */
async function prepareTurn(ctx: VerifiedTurnContext): Promise<Prepared> {
  const { conversationId, inboundText, tripBrief, model, trace, options } = ctx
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

  // The recent conversation: trip facts the customer gave earlier (T1), a booking they already have (D3), and compose.
  const [history, earlierBotReply] = await Promise.all([fetchRecentHistory(conversationId, inboundText, historyBefore), earlierBotReplyOf()])

  // D3: an operational message about a booking that already exists goes to staff, before any model call.
  const opsFamily = bookedOpsFamily(inboundText, history ?? [])
  if (opsFamily !== null) {
    trace.push('Tamu sudah booking', `Pesan operasional untuk booking yang sudah ada (${opsFamily}) -- diserahkan ke staf.`)
    recordOrQueueKnowledgeGap(conversationId, 'general', 'verified_booked_ops', inboundText, options.draft?.knowledgeGaps)
    return {
      kind: 'decision',
      decision: {
        mode: 'handoff',
        reason: 'Pesan operasional dari tamu yang sudah booking (driver, jemput, pembayaran, barang, kaus, foto)',
        steps: trace.steps,
        job: classification.job,
        brain: 'verified',
      },
    }
  }

  const intent = await buildTurnIntent({ inboundText, tripBrief, snapshot, today, model, history: history ?? [] })
  trace.push('Intent', intentSummary(intent))

  const knowledge = numberKnowledge(searchKnowledge(await knowledgeIndexFor(snapshot), intent.questions.join(' ') || inboundText))
  const fs = buildFactSheet(intent, snapshot, { extraUrls: legacyShortlinks(), knowledge, inboundText }, today)
  trace.push('Fakta', renderFactSheet(fs))
  trace.push('Pengetahuan', knowledge.length > 0 ? knowledge.map((k) => `[${k.ref}] ${k.title}`).join('\n') : 'Tidak ada potongan pengetahuan yang cocok.')

  // isFirstBotReply: no earlier bot reply in this conversation (in draft mode: none before the drafted message).
  const outcome = await composeVerified({ inboundText, history, intent, fs, knowledge, isFirstBotReply: earlierBotReply === null, model })
  const findings = outcome.findings.map((f) => `${f.kind}: ${f.detail}`)
  trace.push(
    'Pemeriksa',
    `Tindakan: ${outcome.action}, percobaan ${outcome.attempts}. Temuan: ${findings.length > 0 ? findings.join('; ') : 'tidak ada'}.${outcome.noData ? ' Ada pertanyaan tanpa data.' : ''}`,
  )
  return { kind: 'composed', intent, fs, outcome, job: classification.job }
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
  const { intent, fs, outcome, job } = prepared

  // Memory for the next turn. Nothing is written for a draft; an empty recommendation never erases the last one.
  if (!options.draft) {
    const slugs = fs.recommended.map((r) => r.pkg.slug)
    const patch: Partial<TripBrief> = { ...tripBriefPatchFromIntent(intent), ...(slugs.length > 0 ? { lastRecommendedSlugs: slugs } : {}) }
    if (Object.keys(patch).length > 0) await mergeTripBrief(conversationId, patch)
  }

  const topic = intent.topics[0] ?? 'general'
  const gaps: KnowledgeGapReason[] = []
  if (fs.notOffered.length > 0) gaps.push('verified_not_offered')
  if (outcome.action === 'stripped') gaps.push('verified_claim_removed')
  if (outcome.action === 'minimal') gaps.push('verified_minimal_reply')
  if (outcome.noData) gaps.push('verified_no_data')
  for (const reason of gaps) recordOrQueueKnowledgeGap(conversationId, topic, reason, inboundText, options.draft?.knowledgeGaps)

  trace.push('Jawaban siap dikirim', outcome.reply)
  return {
    mode: 'faq',
    draft: outcome.reply,
    sourceTopic: topic,
    steps: trace.steps,
    verification: toReplyVerification(outcome),
    topic,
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
