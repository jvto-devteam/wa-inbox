import type { ReplyVerification } from '@/lib/bot/reply-verifier'

export type TripBrief = {
  destination?: string
  dateRange?: string
  pax?: number
  notes?: string
  // The last real topic (module-resolver.ts's `ResolverTopic` -- all 14, not a narrowed
  // subset) the bot actually answered -- captured for visibility into what a customer was
  // last asking about, mirroring how `destination` already persists across messages. Not
  // currently read back to influence a later decision -- that's a deliberate, separate
  // follow-up, not wired in yet.
  lastTopic?: string
  // The customer's stated starting city ("Bali" | "Surabaya", from package-match.ts's
  // parseTripPreferences) -- persists the same way `destination` does, so "3 day trip from
  // Surabaya" once stated doesn't need repeating on a later message about the same trip.
  origin?: string
  // The customer's stated trip length and/or finish city (package-match.ts's
  // parseTripPreferences) -- persist the same way `origin` does. Reported 2026-08-05: a
  // customer who established "3D2N, Surabaya to Bali" across several turns (dates, then "back
  // in Bali the 16th right?") got ALL 5 Surabaya-origin packages listed back at them on a later
  // message, because dayCount/finishCity were previously read fresh from only the CURRENT
  // message every time, unlike origin -- a duration or finish city stated earlier in the same
  // conversation was silently forgotten the moment the customer's next message didn't restate
  // it. Same "this message wins, else the persisted one carries the conversation" precedence
  // origin already uses.
  dayCount?: number
  finishCity?: string
  // Which destinations (package-match.ts's `mentionedDestinationTokens`) the customer has
  // named, e.g. ['ijen', 'bromo', 'madakaripura'] -- persists the same "this message wins,
  // else the persisted one carries the conversation" way origin/dayCount/finishCity already do.
  // Reported live 2026-08-07: a customer named 3 destinations, then replied to the funnel's
  // follow-up question ("how many days?") with "we're flexible, whatever works" -- a message
  // that names no destination at all. requestedTokens used to be read fresh from ONLY the
  // current message every time (no merge, unlike origin/dayCount/finishCity/pax), so the
  // "must cover all 3 named destinations" constraint silently vanished on that reply, and the
  // package list got padded with irrelevant single/partial-destination packages the customer
  // never asked about. Same bug class already fixed once for origin/dayCount/finishCity/pax,
  // just never applied to this field since it was introduced later.
  requestedTokens?: string[]
  // Slugs of the packages the bot recommended in its last reply (verified path), so a follow-up like "how much for 4?"
  // is about those packages without the customer naming them again.
  lastRecommendedSlugs?: string[]
  // True once orchestrator.ts has asked a customer for their start/finish/day-count at least
  // once (see orchestrator.ts's TripPreferences clarify branch) -- kept for trace/observability.
  // Reported 2026-08-06: does NOT gate whether the funnel asks again (see
  // `declinedTripPreferences` below for what actually does) -- start/finish/day-count remain
  // mandatory before a package recommendation, so the funnel re-asks on every later
  // recommendation-topic message until the fields are known or the customer explicitly declines.
  askedTripPreferences?: boolean
  // True once the customer has explicitly said they don't know/don't care about their
  // start/finish/day-count (package-match.ts... see orchestrator.ts's `isUnknownPreferenceSignal`)
  // -- the ONLY thing that lets a package recommendation proceed despite missing fields.
  // Permanent for the rest of the conversation, same persistence pattern as
  // `askedTripPreferences`: a customer who says this once shouldn't have to repeat it.
  declinedTripPreferences?: boolean
  // True for exactly the ONE message that immediately follows the ask above, then explicitly
  // cleared back to false -- unlike `askedTripPreferences` (permanent for the rest of the
  // conversation), this is deliberately one-shot. Reported 2026-08-05: the customer's short,
  // funnel-completing reply to the bullet question ("Finish in Surabaya please") classifies as
  // its own unrelated topic ('route_endpoint', not 'price'), so without this flag the
  // multi-option "present ALL options" logic never re-engaged for that reply, and a genuinely
  // still-ambiguous case (2 real packages tied on all 3 criteria) silently got answered with
  // just one. Kept separate from `askedTripPreferences` so this signal doesn't linger and wrongly
  // apply to an unrelated later message in the same conversation.
  awaitingTripPreferencesAnswer?: boolean
  // Original customer question saved when the bot has to ask a trip-detail form before it can
  // recommend/price a package. The follow-up answer ("Pickup: ...") is only the missing form
  // data; this text keeps the actual business questions (price, inclusions, car rental, Blue
  // Fire, group/private) in scope for the next turn. Null means the pending question has been
  // consumed/cleared; optional means conversations written before this field existed.
  pendingTripQuestion?: string | null
}

export type RouteGateResult =
  | { status: 'clear' }
  | { status: 'needs_review'; reason: string }
  | { status: 'handoff'; reason: string }

export type SalesClassification = {
  job: 'J1' | 'J2' | 'J3' | 'J4' | 'J5'
  missingInfo: string[]
  needsLiveData: boolean
}

// One step of the bot's reasoning, in the order it actually happened -- what it checked,
// what it found, why it moved to the next step. Shown to an agent via BotTracePopover
// (clicking the 🧠 icon on a bot reply), so a decision is auditable beyond just the final
// mode/reason. Optional on every BotDecision variant so a botTrace row stored before this
// existed still renders (falls back to the old terse summary).
export type TraceStep = { label: string; detail: string }

/**
 * The price/URL verdict for this turn, when the reply went through verification.
 *
 * Optional on every variant: the branches that never call the LLM (a static destination
 * question, a technical-hiccup fallback) have nothing to verify, and claiming a verification
 * they never ran would be worse than an empty column. See ReplyVerification in reply-verifier.
 */
//
// `topic`/`job` (Task 15, R74): the two classification axes `decideAndRespond` already computes
// every Mode 1/2 turn (classifySalesNeed's job, the topic classifier's topic), captured onto
// the decision it returns so BotDecisionRun can store them as queryable columns instead of
// burying them in `trace` Json. Attached in exactly ONE place in decideAndRespond (see that
// function's own header). Deliberately on THREE variants only -- `handoff`, `faq`, `clarify` --
// NOT `booking_context`: Mode 3 (booking_context) always returns before classifySalesNeed or
// either topic-classifier call site ever runs (see decideAndRespond's own Mode 3 branch, which
// short-circuits the whole classification section below it), so a booking_context decision
// can never actually carry either value. Leaving the fields off that variant states this as a
// type-level invariant instead of merely a runtime fact nothing enforces. `faq` keeps its own
// `sourceTopic` unchanged; decision-recorder.ts's `topicForDecision` falls back to it when
// `topic` is absent, so an older-shaped decision still gets a topic column.
// `knowledge` (Task 17, R54): what was actually sent to the model as grounding on this turn,
// and what the topic gate turned away that would otherwise have gone in. Filled at the two
// knowledge-assembly sites in orchestrator.ts (the no-destination branch and the destination/
// catalog branch) into the SAME turn-scoped variable `topic`/`job` already use, and attached at
// the SAME single point after `runDecision()` returns -- see decideAndRespond's own header.
// Task 11 (Ruling R95): UNLIKE `topic`/`job`, `knowledge` IS also on `booking_context` --
// Mode 3 never classifies a topic or job (it short-circuits before either, so R74's reasoning
// for leaving those two off still holds), but it DOES assemble real knowledge now
// (`allManagedFacts()`, filled via `runBookingContextMode`'s own `knowledgeSink` parameter,
// the same idiom the no-destination branch uses), so leaving `knowledge` off this variant would
// misstate a fact this task made true.
export type DecisionKnowledge = {
  /** Catalog fact lines as sent to the model, captured before managed knowledge was folded in. */
  catalogLines: string[]
  /**
   * Managed knowledge lines as sent, each paired with its source ("Title (vN)"). `sourceId`/
   * `sourceKey`/`version` name the published revision; absent on rows stored before they existed.
   */
  managedLines: Array<{ line: string; source: string; sourceId?: string; sourceKey?: string; version?: number }>
  /**
   * Entries the topic gate turned away THAT WOULD HAVE gone in on word overlap alone -- see
   * `ManagedFacts.rejected` in runtime-integration.ts for the exact definition and what it
   * deliberately excludes: entries with no shared word at all, and entries the R41 retry
   * readmitted OR would have readmitted had `MAX_MANAGED_ITEMS_PER_TURN`'s own ceiling not cut
   * them first -- that ceiling's casualties are counted in `ManagedFacts.truncated`, not here
   * (Ruling R54: a plafon cut is not a gate rejection).
   */
  rejected: Array<{ sourceKey: string; itemQuestion: string; reason: string }>
  /**
   * Mirrors `ManagedFacts.rejectedOmitted` (Ruling R83) -- how many more entries the topic gate
   * rejected on this turn beyond the `MAX_REJECTED_RECORDED` (20) actually kept in `rejected`
   * above. 0 (or absent) means `rejected` is the complete list.
   *
   * Optional, same reason and same convention as `lineSources` on `ManagedFacts` above: an
   * absent key here reads identically to `0` everywhere this is consumed (BotTracePopover.tsx's
   * `+N lainnya`), which is what lets every pre-R83 test fixture that builds a `knowledge`
   * object literal (BotTracePopover.test.tsx, orchestrator.test.ts) keep passing unmodified --
   * only the two ManagedFacts EMPTY-shape `toEqual` assertions in runtime-integration.test.ts
   * needed updating, because those check the OTHER (required, `EMPTY`-defaulted) field on
   * `ManagedFacts`, not this one.
   */
  rejectedOmitted?: number
  /** Mirrors `ManagedFacts.gateBypassed` for this turn -- see its own header. */
  gateBypassed: boolean
  /**
   * Task 22 (Ruling R101): every topic BESIDES the primary one that `classifyAllTopics`
   * (multi-topic-classifier.ts) found in the same message -- e.g. a customer asking about
   * booking, payment, cancellation AND Blue Fire in one message gets one primary `topic`
   * (unchanged, still the only value in the `topic` column/`sourceTopic`/`TripBrief.lastTopic`)
   * plus this list of what else was asked, so catalog/managed facts and disclosures for those
   * other topics can be folded into the same reply (orchestrator.ts's
   * `mergeKnowledgeAcrossTopics`) instead of being silently dropped by the topic gate.
   *
   * Optional and omitted (not an empty array) when nothing extra was asked, same convention as
   * `rejectedOmitted` above -- an absent key reads identically to "nothing to add" everywhere
   * this is consumed, so no pre-Task-22 fixture that builds a `knowledge` object literal needs
   * to change.
   */
  alsoTopics?: string[]
  /**
   * Which knowledge lines each paragraph of the FINAL reply matches (reply-attribution.ts). A
   * system match on shared figures, URLs or words -- not the model's own citation. Absent on
   * replies stored before it existed; `[]` when nothing matched.
   */
  attributions?: ReplyAttribution[]
}

/** One knowledge/catalog line paired with a reply paragraph by `attributeReply`. */
export type AttributedLine = {
  /**
   * `policy` (2026-09-14): kalimat kebijakan yang dikonfirmasi operator dan dikirim sebagai
   * disclosure (policy-statements.ts). Dihitung "bersumber" untuk penanda gap, tapi BUKAN fakta --
   * pemakai yang menanyakan "apakah jawaban ini bersandar pada knowledge" harus mengecualikannya.
   */
  kind: 'managed' | 'catalog' | 'policy'
  line: string
  sourceId?: string
  title?: string
  version?: number
}

export type ReplyAttribution = { paragraph: number; lines: AttributedLine[] }

export type BotDecision =
  | { mode: 'handoff'; reason: string; steps?: TraceStep[]; verification?: ReplyVerification; topic?: string; job?: string; knowledge?: DecisionKnowledge; brain?: 'verified' }
  | { mode: 'faq'; draft: string; sourceTopic: string; steps?: TraceStep[]; verification?: ReplyVerification; topic?: string; job?: string; knowledge?: DecisionKnowledge; brain?: 'verified' }
  | { mode: 'booking_context'; reply: string; steps?: TraceStep[]; verification?: ReplyVerification; knowledge?: DecisionKnowledge }
  | { mode: 'clarify'; reply: string; steps?: TraceStep[]; verification?: ReplyVerification; topic?: string; job?: string; knowledge?: DecisionKnowledge }

export type CatalogPackage = {
  packageKey: string
  // Every canonical destination this package visits, lowercase, e.g.
  // ['bromo', 'ijen'] or ['tumpak sewu', 'bromo', 'ijen'].
  //
  // This replaced a single `destination: string`. The real synced release
  // (catalog/package-profiles.json + module-compatibility.json) has NO
  // single-destination package: all 16 are multi-destination overland tours
  // covering 2-6 of the 5 canonical destinations. Collapsing that to one string
  // would mean a customer asking about "ijen" silently fails to match a package
  // whose single chosen destination happens to be "bromo" -- for 13 of the 16
  // packages. Matching (route-gate.ts, package-match.ts) is therefore
  // token-wise: a package matches if ANY of its tokens matches.
  destinationTokens: string[]
  title: string
  priceIdr: number | null
  inclusions: string[]
  policyNotes: string[]
  // module_applicability's `category: "staging"` modules (module-compatibility.json), joined
  // the exact same way `policyNotes` already is -- which hotel/staging area is used before
  // this package's activities, medical-check timing, ferry pre-booking notes. Added
  // 2026-08-05: 6 real, approved, customer_visible modules with this data existed and were
  // completely unreachable (catalog.ts's join only looked at `category: "policy"`) -- the
  // same class of bug as knowledge.ts's Ijen gas-mask gap, just one level up (package-scoped
  // data, not general-knowledge data).
  stagingNotes: string[]
  links: Record<string, string>
  // package-profiles.json's own `origin` ("Bali" | "Surabaya") and `day_count` --
  // present in the synced data but unused until package-match.ts's duration/origin-aware
  // pickPackage (see that file's header). Title-cased origin, verbatim from the source.
  origin: string | null
  dayCount: number | null
  // endpoint-chains.json's `standard_dropoff_options`, normalized to lowercase single-word
  // city tokens ("bali", "surabaya", "malang", "ketapang") -- which cities this specific
  // package can actually END in. NOT the same as `origin`: a Bali-origin package's real
  // dropoff options are all Surabaya/Malang-area (it does NOT finish in Bali), while some
  // Surabaya-origin packages explicitly can finish in Bali. Added 2026-08-05 after "can we
  // finish the trip in Bali?" got answered from a Bali-ORIGIN package (matching "bali" as a
  // starting-city keyword) instead of checking which packages can actually END there.
  finishCities: string[]
  // standard-price-tiers.json's own `pax_tiers[]` verbatim (min_pax/max_pax/idr_per_person),
  // sorted ascending by min_pax -- the REAL per-group-size price ladder `priceIdr` collapses
  // into a single "starting from" number. Added 2026-08-05: cross-checked against a real
  // operator-exported pricing sheet (175/176 price points matched exactly, confirming this
  // data is accurate), which surfaced that the bot was quoting the CHEAPEST (11+ pax) tier to
  // every customer regardless of their actual group size -- e.g. a solo traveler asking about
  // a package whose real 1-pax price is far higher than its 11+-pax price got the 11+-pax
  // number stated as if it were their price. `null` `maxPax` means "this tier and up" (the
  // top/largest-group tier). A package with no price entry at all gets `[]`, mirroring
  // `priceIdr: null`'s existing "cannot quote" fail-safe.
  priceTiers: Array<{ minPax: number; maxPax: number | null; priceIdr: number }>
  // accommodation-rules.json / vehicle-and-luggage-rules.json /
  // guide-support-rules.json, joined on package_key the same way policyNotes
  // and stagingNotes already are. All three files shipped with the release and
  // NOTHING in src/ ever opened them -- so "which hotel do we stay at?" was
  // deferred to the package page by a disclosure in knowledge.ts even though
  // the real names sit right here, and "what vehicle?" was answered from a
  // generic per-pax module instead of this package's own class.
  // `luggageRule` is null for every package in the current release (see
  // catalog/gap-report.json) -- carried as null rather than omitted, so the
  // absence is a fact the prompt can state honestly instead of guessing.
  overnights: string[]
  roomingAssumption: string | null
  vehicleCategory: string | null
  luggageRule: string | null
  crewRoles: string | null
  languageNote: string | null
}

export type Catalog = {
  packages: CatalogPackage[]
  syncedAt: string | null
}
