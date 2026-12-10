// FactSheet of the verified bot (spec §5.4): every number, date and package fact a reply may state, computed by code
// from the ekosistem snapshot and the TurnIntent, each with an ID the model must cite as {F:<id>}. No model call.
// Nothing here is invented: prices come from Quote, dates from dateFacts, policies from the snapshot's own text.

import { readCatalogFile } from '@/lib/bot/catalog'
import { extractRupiahAmounts } from '@/lib/bot/reply-verifier'
import {
  alternativeIjenDates,
  alternativeStartDates,
  dateFacts,
  ijenClimbDate,
  type DateFact,
} from '@/lib/ekosistem/dates'
import { isRec, strOrNull } from '@/lib/ekosistem/parse'
import {
  baliDropoffAddOn,
  quote,
  vehicleLabelForPax,
  type AddOnLine,
  type Quote,
} from '@/lib/ekosistem/pricing'
import type {
  BookingRules,
  CreditRules,
  DepositRules,
  EkoPackage,
  EkoSnapshot,
  KnowledgeDoc,
  VehicleRule,
} from '@/lib/ekosistem/types'
import { contractLabel, inclusionStatus, type InclusionStatus } from './inclusions'
import type { TurnIntent } from './intent'
import { amountsAndUrlsIn } from './knowledge-search'

const REFERENCE_PAX = 2 // the most common tier; used when the customer gave no group size ("for 2 people")

// Score weights (spec §5.4 item 1): start/finish city > destinations asked for > duration.
const SCORE_ORIGIN = 6
const SCORE_FINISH = 6
const SCORE_DESTINATION = 2
const SCORE_DESTINATION_MAX = 6
const SCORE_DAYS_EXACT = 2
const SCORE_DAYS_NEAR = 1
const SCORE_FOLLOW_UP = 8

export type Candidate = { pkg: EkoPackage; score: number; reasons: string[] }

export type FactSheet = {
  todayIso: string
  /** The message is about choosing or buying a tour (D2): package prices and the package list only then. */
  listMode: boolean
  /** The organization's official website, for the no-data pointer (D1). */
  websiteUrl: string
  recommended: Array<{
    id: string
    pkg: EkoPackage
    quote: Quote
    referencePax: number
    paxIsAssumed: boolean
    vehicle: string
    luggage: string
    url: string | null
    ijenDate: DateFact | null
    alternativeStartDates: string[]
    standardNotes: string[]
  }>
  ijenClimbCheck: { fact: DateFact; alternatives: string[] } | null
  addOns: AddOnLine[]
  dates: DateFact[]
  policies: Array<{ id: string; text: string }>
  notOffered: Array<{ requested: string; unmet: string[]; nearestSlugs: string[] }>
  unsupportedOrigin: string | null
  allowedAmounts: number[]
  exactOnlyAmounts: number[]
  allowedUrls: string[]
  packageNames: string[]
  otherTierPrices: Array<{ amount: number; paxMin: number; paxMax: number | null }>
  vehicleRules: VehicleRule[]
  prohibitedWording: string[]
  policyRules: { deposit: DepositRules; credit: CreditRules; booking: BookingRules }
  inclusionRows: Array<{ id: string; slug: string; label: string; status: InclusionStatus; text: string }>
}

// --- Ranking ------------------------------------------------------------------------------------------------

const lower = (s: string): string => s.toLowerCase()
const sameCity = (a: string, b: string): boolean => lower(a) === lower(b)
const titleCase = (s: string): string => s.replace(/\b\w/g, (c) => c.toUpperCase())
const routeHas = (pkg: EkoPackage, destination: string): boolean => pkg.route.some((stop) => lower(stop).includes(destination))
const daysText = (n: number): string => `${n} day${n === 1 ? '' : 's'}`
const peopleText = (n: number): string => (n === 1 ? '1 person' : `${n} people`)

// A generic "waterfall" becomes both waterfalls in the intent; a package that has either one meets it.
const WATERFALL_PAIR = ['madakaripura', 'tumpak sewu']

/** Requested destinations as "any of" groups: one group per destination, the waterfall pair as a single group. */
function destinationGroups(destinations: string[]): string[][] {
  const pair = WATERFALL_PAIR.every((d) => destinations.includes(d))
  const single = (pair ? destinations.filter((d) => !WATERFALL_PAIR.includes(d)) : destinations).map((d) => [d])
  return pair ? [...single, WATERFALL_PAIR] : single
}

function hasExcluded(pkg: EkoPackage, intent: TurnIntent): boolean {
  return intent.excludedDestinations.some((d) => routeHas(pkg, d))
}

/** The stated start/finish city or an excluded destination rules the package out. */
function contradicts(pkg: EkoPackage, intent: TurnIntent): boolean {
  return (
    (intent.origin !== null && !sameCity(pkg.originCity, intent.origin)) ||
    (intent.finish !== null && !sameCity(pkg.endCity, intent.finish)) ||
    hasExcluded(pkg, intent)
  )
}

/** The constraints of the request this package does not meet, in plain words. Empty = it meets all of them. */
function unmetConstraints(pkg: EkoPackage, intent: TurnIntent): string[] {
  const unmet: string[] = []
  if (intent.origin && !sameCity(pkg.originCity, intent.origin)) unmet.push(`start in ${intent.origin}`)
  if (intent.finish && !sameCity(pkg.endCity, intent.finish)) unmet.push(`finish in ${intent.finish}`)
  if (intent.days !== null && pkg.days !== intent.days) unmet.push(daysText(intent.days))
  for (const group of destinationGroups(intent.destinations)) {
    if (!group.some((d) => routeHas(pkg, d))) unmet.push(group.map(titleCase).join(' or '))
  }
  if (intent.onlyListedDestinations && intent.destinations.length > 0) {
    if (pkg.route.some((stop) => !intent.destinations.some((d) => lower(stop).includes(d)))) {
      unmet.push(`only ${intent.destinations.map(titleCase).join(' + ')}`)
    }
  }
  for (const d of intent.excludedDestinations) if (routeHas(pkg, d)) unmet.push(`without ${titleCase(d)}`)
  return unmet
}

function scorePackage(pkg: EkoPackage, intent: TurnIntent): { score: number; reasons: string[] } {
  let score = 0
  const reasons: string[] = []
  if (intent.origin && sameCity(pkg.originCity, intent.origin)) {
    score += SCORE_ORIGIN
    reasons.push('origin')
  }
  if (intent.finish && sameCity(pkg.endCity, intent.finish)) {
    score += SCORE_FINISH
    reasons.push('finish')
  }
  const met = destinationGroups(intent.destinations).filter((g) => g.some((d) => routeHas(pkg, d))).length
  if (met > 0) {
    score += Math.min(met * SCORE_DESTINATION, SCORE_DESTINATION_MAX)
    reasons.push('destinations')
  }
  if (intent.days !== null) {
    const gap = Math.abs(pkg.days - intent.days)
    if (gap === 0) {
      score += SCORE_DAYS_EXACT
      reasons.push('days')
    } else if (gap === 1) {
      score += SCORE_DAYS_NEAR
      reasons.push('days_near')
    }
  }
  if (intent.followUpSlugs.includes(pkg.slug)) {
    score += SCORE_FOLLOW_UP
    reasons.push('follow_up')
  }
  return { score, reasons }
}

const slugLeaf = (slug: string): string => slug.split('/').pop() ?? slug

/**
 * Packages the customer named. A package named in both its Bali and its Surabaya variant keeps the variant that matches
 * the stated start city, then the finish city; when that still leaves both, both stay.
 */
function namedPackages(intent: TurnIntent, snapshot: EkoSnapshot): EkoPackage[] {
  const mentioned = intent.packageMentions.flatMap((slug) => snapshot.packages.find((p) => p.slug === slug) ?? [])
  return mentioned.filter((pkg) => {
    let variants = mentioned.filter((p) => slugLeaf(p.slug) === slugLeaf(pkg.slug))
    if (intent.origin) variants = narrow(variants, (p) => sameCity(p.originCity, intent.origin ?? ''))
    if (intent.finish) variants = narrow(variants, (p) => sameCity(p.endCity, intent.finish ?? ''))
    return variants.includes(pkg)
  })
}

const narrow = <T>(list: T[], keep: (item: T) => boolean): T[] => {
  const kept = list.filter(keep)
  return kept.length > 0 ? kept : list
}

// The score caps the destination points, so a package that meets every requested destination can tie with one that meets
// fewer of them: on equal score the package with fewer unmet constraints goes first, then the catalog order.
const byScoreThenCatalog =
  (intent: TurnIntent) =>
  (a: Candidate, b: Candidate): number =>
    b.score - a.score ||
    unmetConstraints(a.pkg, intent).length - unmetConstraints(b.pkg, intent).length ||
    a.pkg.catalogOrder - b.pkg.catalogOrder

/**
 * Candidates best first. A package named by the customer is always first (outside the score); a package whose start/finish
 * contradicts the request, or that has an excluded destination, is dropped; ties go by fewer unmet constraints, then the catalog order.
 */
export function rankCandidates(intent: TurnIntent, snapshot: EkoSnapshot): Candidate[] {
  const named = namedPackages(intent, snapshot)
  const namedSlugs = new Set(named.map((p) => p.slug))
  const rest = snapshot.packages.filter((p) => !namedSlugs.has(p.slug))
  const pool = [rest.filter((p) => !contradicts(p, intent)), rest.filter((p) => !hasExcluded(p, intent)), rest].find((l) => l.length > 0) ?? []
  const candidate = (pkg: EkoPackage, extra: string[]): Candidate => {
    const { score, reasons } = scorePackage(pkg, intent)
    return { pkg, score, reasons: [...extra, ...reasons] }
  }
  return [
    ...named.map((p) => candidate(p, ['named'])).sort(byScoreThenCatalog(intent)),
    ...pool.map((p) => candidate(p, [])).sort(byScoreThenCatalog(intent)),
  ]
}

/**
 * How many packages to recommend, decided by code (spec §5.6): a named package (1, or 2 when its Bali and Surabaya
 * variants both stay), the follow-up packages that still lead the ranking, or exactly 1 when start + finish + (days or
 * destinations) are given and a single package meets all of it; otherwise up to 3.
 */
export function recommendationCount(ranked: Candidate[], intent: TurnIntent): 1 | 2 | 3 {
  const clamp = (n: number): 1 | 2 | 3 => (n >= 3 ? 3 : n === 2 ? 2 : 1)
  const named = ranked.filter((c) => c.reasons.includes('named')).length
  if (named > 0) return clamp(named)
  const leadingFollowUps = ranked.findIndex((c) => !c.reasons.includes('follow_up'))
  const followUps = leadingFollowUps < 0 ? ranked.length : leadingFollowUps
  if (followUps > 0) return clamp(followUps)
  // Not a tour choice (D2): one context package for inclusion, vehicle and pick-up facts, never a list.
  if (!intent.shopping) return 1
  const top = ranked[0]
  const specific = intent.origin !== null && intent.finish !== null && (intent.days !== null || intent.destinations.length > 0)
  // The runner-up may tie on score (the destination points are capped) but still miss part of the request.
  const unique = ranked.length === 1 || (ranked.length > 1 && (top.score > ranked[1].score || unmetConstraints(ranked[1].pkg, intent).length > 0))
  if (top && specific && unique && unmetConstraints(top.pkg, intent).length === 0) return 1
  return clamp(ranked.length)
}

// --- Not offered ------------------------------------------------------------------------------------------------

function describeRequest(intent: TurnIntent): string {
  const names = intent.destinations.map(titleCase).join(' + ')
  const what = names ? `${names}${intent.onlyListedDestinations ? '-only' : ''}` : 'trip'
  const duration = intent.days !== null ? `${intent.days}-day ` : ''
  const from = intent.origin ? ` from ${intent.origin}` : ''
  const finish = intent.finish ? `${from ? ', ' : ' '}finishing in ${intent.finish}` : ''
  return `${duration}${what}${from}${finish}`
}

const hasConstraint = (intent: TurnIntent): boolean =>
  intent.origin !== null || intent.finish !== null || intent.days !== null || intent.destinations.length > 0

function notOfferedFor(intent: TurnIntent, snapshot: EkoSnapshot, ranked: Candidate[], nearest: string[]): FactSheet['notOffered'] {
  const out: FactSheet['notOffered'] = intent.outOfScope.map((name) => ({
    requested: titleCase(name),
    unmet: [`${titleCase(name)} is not part of any JVTO tour`],
    nearestSlugs: nearest,
  }))
  const named = ranked.some((c) => c.reasons.includes('named'))
  if (intent.shopping && !named && hasConstraint(intent) && !snapshot.packages.some((p) => unmetConstraints(p, intent).length === 0)) {
    out.push({ requested: describeRequest(intent), unmet: ranked[0] ? unmetConstraints(ranked[0].pkg, intent) : [], nearestSlugs: nearest })
  }
  return out
}

// --- Policies ---------------------------------------------------------------------------------------------------

const PRICE_TOPICS = new Set(['price', 'payment', 'booking'])
const PRICE_WORDS = /\b(?:price|prices|cost|how much|deposit|pay|payment|book|booking)\b/i
// A message about an existing or channel booking (Klook, confirmation, reservation) needs the booking-channel policy too.
const BOOKING_WORDS = /\b(?:book\w*|reserv\w*|confirm\w*|klook)\b/i
const CANCEL_WORDS = /\b(?:cancel|cancellation|refund|credit)\b/i

function depositText(snapshot: EkoSnapshot): string {
  const doc = snapshot.knowledge.find((d) => d.id === 'eko_rule:deposit')
  if (doc) return doc.text
  const { depositPercent, fullPaymentWithinDays, balanceDeadlines, cashAtOfficeCondition } = snapshot.deposit
  const balance = balanceDeadlines.map((b) => `Balance by ${b.methods.join(' or ')}: at least ${b.daysBeforeDay1} days before Day 1.`)
  return [`Standard deposit is ${depositPercent}% of total booking value.`, `If Day 1 is within ${fullPaymentWithinDays} days, JVTO may require up to 100% full payment at booking.`, ...balance, `Cash at the office: ${cashAtOfficeCondition}`].join(' ')
}

function policiesFor(intent: TurnIntent, snapshot: EkoSnapshot, inboundText: string): FactSheet['policies'] {
  const asked = intent.questions.length > 0 ? intent.questions.join(' ') : inboundText
  const out: FactSheet['policies'] = []
  if (intent.topics.some((t) => PRICE_TOPICS.has(t)) || PRICE_WORDS.test(asked) || BOOKING_WORDS.test(asked)) {
    out.push({ id: 'POL-deposit', text: depositText(snapshot) }, { id: 'POL-booking', text: snapshot.bookingChannelText })
  }
  if (intent.topics.includes('cancellation') || CANCEL_WORDS.test(asked)) out.push({ id: 'POL-credit', text: snapshot.creditPolicyText })
  return out
}

// --- Per-package facts ------------------------------------------------------------------------------------------

function luggageFor(vehicle: string, snapshot: EkoSnapshot): string {
  return snapshot.luggageByVehicle
    .filter((l) => lower(vehicle).includes(lower(l.vehicle)))
    .map((l) => `${l.vehicle}: ${l.capacity}`)
    .join('; ')
}

function standardNotesFor(pkg: EkoPackage, snapshot: EkoSnapshot): string[] {
  const notes: string[] = []
  if (pkg.pickupPlace || pkg.pickupStartTime) {
    notes.push(`Standard pick-up: ${[pkg.pickupPlace, pkg.pickupStartTime && `at ${pkg.pickupStartTime}`].filter(Boolean).join(' ')}.`)
  }
  const endsInBali = pkg.dropoffCities.some((c) => lower(c) === 'bali')
  if (endsInBali && snapshot.baliTransport.some((t) => t.packageSlugs.includes(pkg.slug))) {
    notes.push('Drop-off to a specific hotel or area in Bali is a paid add-on (priced per area and vehicle size, one way, charged once). Pick-up never needs an add-on.')
  }
  return notes
}

/** Bali drop-off add-ons the customer's area mentions give on this package; a pick-up never gets one. */
function addOnLinesFor(pkg: EkoPackage, intent: TurnIntent, snapshot: EkoSnapshot, pax: number): AddOnLine[] {
  const lines: AddOnLine[] = []
  for (const mention of intent.addOnMentions) {
    if (mention.direction === 'pickup') continue
    const line = baliDropoffAddOn(snapshot, pkg, mention.area, pax)
    if (line && !lines.some((l) => l.id === line.id)) lines.push(line)
  }
  return lines
}

const firstIso = (intent: TurnIntent): string | null => intent.dates.find((d) => d.iso !== null)?.iso ?? null

export function buildFactSheet(
  intent: TurnIntent,
  snapshot: EkoSnapshot,
  extras: { extraUrls: string[]; knowledge: Array<KnowledgeDoc & { ref: string }>; inboundText?: string },
  today: string,
): FactSheet {
  const ranked = rankCandidates(intent, snapshot)
  const chosen = ranked.slice(0, recommendationCount(ranked, intent))

  const paxGiven = intent.pax !== null && Number.isInteger(intent.pax) && intent.pax >= 1
  const referencePax = paxGiven && intent.pax !== null ? intent.pax : REFERENCE_PAX

  // A date with no stated role is the tour start; only an explicit climb date is checked as an Ijen climb day.
  const climbRole = intent.dateRole === 'ijen_climb'
  const dateIso = firstIso(intent)
  const startIso = climbRole ? null : dateIso
  const climbDate = climbRole ? intent.dates.find((d) => d.iso !== null) : undefined
  const climbFact = climbDate ? dateFacts([climbDate], snapshot, today)[0] : null
  const ijenClimbCheck: FactSheet['ijenClimbCheck'] =
    climbFact && climbFact.iso
      ? { fact: climbFact, alternatives: climbFact.ijenClosedIfClimbDay ? alternativeIjenDates(climbFact.iso, snapshot, today) : [] }
      : null

  const allAddOns: AddOnLine[] = []
  const recommended: FactSheet['recommended'] = chosen.map(({ pkg }, i) => {
    const lines = addOnLinesFor(pkg, intent, snapshot, referencePax)
    for (const line of lines) if (!allAddOns.some((l) => l.id === line.id)) allAddOns.push(line)
    const climbIso = startIso ? ijenClimbDate(pkg, startIso) : null
    const ijenDate = climbIso ? dateFacts([{ raw: climbIso, iso: climbIso }], snapshot, today)[0] : null
    const vehicle = vehicleLabelForPax(referencePax, snapshot.vehicleRules)
    return {
      id: `P${i + 1}`,
      pkg,
      // Drop-off is one way and charged once: only the first area is added to the total; other areas keep their own price line.
      quote: quote(snapshot, pkg.slug, referencePax, { today, dayOneIso: startIso ?? undefined, addOns: lines.slice(0, 1) }),
      referencePax,
      paxIsAssumed: !paxGiven,
      vehicle,
      luggage: luggageFor(vehicle, snapshot),
      url: pkg.url,
      ijenDate,
      alternativeStartDates: ijenDate?.ijenClosedIfClimbDay && startIso ? alternativeStartDates(pkg, startIso, snapshot, today) : [],
      standardNotes: standardNotesFor(pkg, snapshot),
    }
  })

  const inclusionRows: FactSheet['inclusionRows'] = []
  for (const rec of recommended) {
    let n = 0
    const row = (label: string, status: InclusionStatus, text: string) => {
      inclusionRows.push({ id: `${rec.id}-inc-${++n}`, slug: rec.pkg.slug, label, status, text })
    }
    for (const text of [...rec.pkg.inclusions, ...rec.pkg.exclusions]) {
      const label = contractLabel(text)
      row(label, inclusionStatus(rec.pkg, label, snapshot.addOns), text)
    }
    for (const line of rec.quote.addOns) {
      row(line.name, 'addon', `${line.name}: paid add-on, IDR ${line.unitPrice.toLocaleString('en-US')} (${line.note}).`)
    }
  }

  const knowledgeFacts = amountsAndUrlsIn(extras.knowledge)
  const allowed = new Set<number>()
  const addAmount = (n: number | null) => {
    if (n !== null) allowed.add(n)
  }
  // Not a tour choice (D2): no package price may be stated, so none is allowed.
  for (const rec of intent.shopping ? recommended : []) {
    for (const tier of rec.pkg.tiers) addAmount(tier.pricePerPerson)
    const q = rec.quote
    addAmount(q.pricePerPerson)
    addAmount(q.packageSubtotal)
    addAmount(q.total)
    addAmount(q.deposit.amount)
    addAmount(q.groupBenefit?.discount ?? null)
  }
  for (const line of allAddOns) {
    addAmount(line.unitPrice)
    addAmount(line.subtotal)
  }

  const exactOnly = new Set<number>(knowledgeFacts.amounts)
  for (const row of inclusionRows) {
    if (row.status !== 'addon') for (const a of extractRupiahAmounts(row.text)) exactOnly.add(a)
  }

  const otherTiers = new Map<string, FactSheet['otherTierPrices'][number]>()
  for (const rec of intent.shopping ? recommended : []) {
    for (const t of rec.pkg.tiers) {
      if (t === rec.quote.tier) continue
      otherTiers.set(`${t.pricePerPerson}:${t.paxMin}:${t.paxMax}`, { amount: t.pricePerPerson, paxMin: t.paxMin, paxMax: t.paxMax })
    }
  }

  const urls = [...snapshot.packages.flatMap((p) => p.url ?? []), snapshot.websiteUrl, ...extras.extraUrls, ...knowledgeFacts.urls]
  const nearest = recommended.map((r) => r.pkg.slug)

  return {
    todayIso: today,
    listMode: intent.shopping,
    websiteUrl: snapshot.websiteUrl,
    recommended,
    ijenClimbCheck,
    addOns: allAddOns,
    dates: dateFacts(intent.dates, snapshot, today),
    policies: policiesFor(intent, snapshot, extras.inboundText ?? ''),
    notOffered: notOfferedFor(intent, snapshot, ranked, nearest),
    unsupportedOrigin: intent.unsupportedOrigin,
    allowedAmounts: [...allowed],
    exactOnlyAmounts: [...exactOnly],
    allowedUrls: [...new Set(urls)],
    packageNames: [...new Set(recommended.map((r) => r.pkg.name))],
    otherTierPrices: [...otherTiers.values()],
    vehicleRules: snapshot.vehicleRules,
    prohibitedWording: snapshot.prohibitedWording,
    policyRules: { deposit: snapshot.deposit, credit: snapshot.creditRules, booking: snapshot.bookingRules },
    inclusionRows,
  }
}

// --- Rendering --------------------------------------------------------------------------------------------------

const idr = (n: number): string => `IDR ${n.toLocaleString('en-US')}`
// Data tokens such as "bank_wire" or "moderate_to_strenuous" are never shown to the model as raw identifiers.
const humanize = (text: string): string =>
  text.replace(/\bbank_wire\b/g, 'bank transfer').replace(/\b[a-z]+(?:_[a-z]+)+\b/g, (token) => token.replace(/_/g, ' '))
const oneLine = (text: string): string => humanize(text.replace(/\s*\n\s*/g, ' ').trim())
const weekdayOf = (iso: string): string => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
const dateText = (iso: string): string => `${iso} (${weekdayOf(iso)})`

function tierText(t: { paxMin: number; paxMax: number | null }): string {
  if (t.paxMax === null) return `${t.paxMin}+ people`
  return t.paxMin === t.paxMax ? peopleText(t.paxMin) : `${t.paxMin}-${t.paxMax} people`
}

function recordedClosures(fact: DateFact): string[] {
  return fact.closures.map((c) => (c.scope === 'jvto' ? 'JVTO departure closure' : `authority closure${c.area ? ` (${c.area})` : ''}`))
}

function closureText(fact: DateFact): string {
  const parts = recordedClosures(fact)
  if (fact.isFirstFriday) parts.unshift('Rijik monthly Ijen closure (first Friday of the month)')
  return parts.join('; ')
}

function priceLine(rec: FactSheet['recommended'][number]): string {
  const q = rec.quote
  const group = peopleText(rec.referencePax)
  if (q.noTierForPax || q.pricePerPerson === null || q.packageSubtotal === null || q.total === null) {
    return `No price tier exists for ${group} on this package, so do not state a price for that group size; give the tiers that do exist.`
  }
  const parts = [
    `Price for ${group}: ${idr(q.pricePerPerson)} per person${rec.paxIsAssumed ? ' (the customer gave no group size: always write "for 2 people" next to this price)' : ''}`,
    `package subtotal ${idr(q.packageSubtotal)}`,
  ]
  if (q.groupBenefit) parts.push(`group benefit: ${q.groupBenefit.focSeats} free seat(s), discount ${idr(q.groupBenefit.discount)}`)
  for (const a of q.addOns) parts.push(`add-on ${a.name} ${idr(a.subtotal)} (${a.note})`)
  parts.push(`total ${idr(q.total)}`)
  if (q.deposit.amount !== null) parts.push(`deposit ${q.deposit.percent}% = ${idr(q.deposit.amount)}`)
  if (q.deposit.fullPaymentMayBeRequired) parts.push('Day 1 is within 14 days, so up to 100% full payment may be required at booking')
  return `${parts.join('; ')}.`
}

function ijenLine(rec: FactSheet['recommended'][number], startIso: string | null): string | null {
  const fact = rec.ijenDate
  if (!fact || !fact.iso || !startIso) return null
  const head = `With a tour start on ${dateText(startIso)}, ${rec.pkg.name} climbs Ijen on ${dateText(fact.iso)} (day ${rec.pkg.ijenDayNumber ?? '?'}).`
  if (!fact.ijenClosedIfClimbDay) return `${head} No Ijen closure is recorded for that climb day.`
  const alternatives = rec.alternativeStartDates.length > 0 ? `Nearest tour start dates whose Ijen climb day is open: ${rec.alternativeStartDates.map(dateText).join(', ')}.` : 'No alternative tour start date within 7 days has an open Ijen climb day.'
  return `${head} That day is CLOSED for Ijen (${closureText(fact)}). ${alternatives}`
}

export function renderFactSheet(fs: FactSheet): string {
  const lines: string[] = []
  const add = (id: string, text: string) => lines.push(`[F:${id}] ${oneLine(text)}`)
  const startIso = fs.ijenClimbCheck ? null : (fs.dates.find((d) => d.iso !== null)?.iso ?? null)

  add('TODAY', `Today in Asia/Jakarta is ${dateText(fs.todayIso)}.`)

  for (const rec of fs.recommended) {
    const p = rec.pkg
    add(rec.id, `${p.name}: starts in ${p.originCity}, ends in ${p.endCity}; ${daysText(p.days)} / ${p.nights} night${p.nights === 1 ? '' : 's'}; route ${p.route.join(', ')}; official link ${rec.url ?? 'none'}.`)
    if (fs.listMode) {
      add(`${rec.id}-price`, priceLine(rec))
      add(`${rec.id}-tiers`, `All price tiers per person: ${p.tiers.map((t) => `${tierText(t)} ${idr(t.pricePerPerson)}`).join(', ')}. A tier price is only valid with its own group size.`)
    }
    add(`${rec.id}-vehicle`, `For ${peopleText(rec.referencePax)}: ${rec.vehicle || 'vehicle not listed'}.${rec.luggage ? ` Luggage capacity: ${rec.luggage}.` : ''}`)
    if (p.hotels.length > 0) add(`${rec.id}-hotels`, `Hotels: ${p.hotels.map((h) => `night ${h.night} ${h.name} (${h.area})`).join('; ')}.`)
    if (p.physicalDifficulty) add(`${rec.id}-difficulty`, `Physical difficulty: ${p.physicalDifficulty}.`)
    rec.standardNotes.forEach((note, i) => add(`${rec.id}-note-${i + 1}`, note))
    const ijen = ijenLine(rec, startIso)
    if (ijen) add(`${rec.id}-ijen`, ijen)
  }

  for (const row of fs.inclusionRows) add(row.id, `${row.status}: ${row.text}`)

  fs.addOns.forEach((a, i) => {
    const applies = fs.recommended.filter((r) => r.quote.addOns.some((l) => l.id === a.id)).map((r) => r.id)
    add(`A${i + 1}`, `Add-on ${a.name}: ${idr(a.unitPrice)} x ${a.qty} = ${idr(a.subtotal)} (${a.note})${applies.length > 0 ? `; included in the total of ${applies.join(', ')}` : ''}.`)
  })

  fs.dates.forEach((d, i) => {
    const id = `D${i + 1}`
    if (!d.iso) return add(id, `The date "${d.raw}" is ambiguous or not a real date; do not guess it.`)
    const isClimb = fs.ijenClimbCheck?.fact.iso === d.iso
    // With a climb date in the message, another date's role is not known: it gets a neutral label.
    const head = `${isClimb ? 'Ijen climb date' : fs.ijenClimbCheck ? 'Date' : 'Tour start'} ${dateText(d.iso)}.`
    if (isClimb) {
      const status = d.ijenClosedIfClimbDay ? `CLOSED for Ijen (${closureText(d)})` : 'no Ijen closure is recorded'
      const alternatives = d.ijenClosedIfClimbDay ? ` Nearest open climb dates: ${fs.ijenClimbCheck?.alternatives.map(dateText).join(', ') || 'none within 7 days'}.` : ''
      return add(id, `${head} ${status}.${alternatives}`)
    }
    const closures = recordedClosures(d)
    add(
      id,
      [
        head,
        d.isPast ? 'This date has already passed.' : d.leadTimeOk === false ? 'It is less than 24 hours away, which is too late to book.' : null,
        d.within14Days ? 'It is within 14 days: up to 100% full payment may be required.' : null,
        closures.length > 0
          ? `Closures recorded on this date: ${closures.join('; ')}.`
          : 'No closure is recorded for this date.',
      ]
        .filter(Boolean)
        .join(' '),
    )
  })

  for (const p of fs.policies) add(p.id, p.text)

  fs.notOffered.forEach((n, i) => {
    const names = n.nearestSlugs.flatMap((s) => fs.recommended.find((r) => r.pkg.slug === s) ?? []).map((r) => `${r.id} ${r.pkg.name}`)
    add(`NOT-OFFERED-${i + 1}`, `Not offered: ${n.requested}. Unmet: ${n.unmet.join('; ')}. Nearest real packages: ${names.join('; ') || 'none'}.`)
  })

  if (fs.unsupportedOrigin) {
    const served = [...new Set(fs.recommended.flatMap((r) => r.pkg.pickupCities))]
    add('UNSUPPORTED-ORIGIN', `JVTO does not start tours from ${fs.unsupportedOrigin}. Pick-ups in the packages above: ${served.join(', ') || 'none'}.`)
  }

  add('RULE-vehicles', `Vehicle by group size: ${fs.vehicleRules.map((v) => `${v.minPax}${v.maxPax === null ? '+' : v.maxPax === v.minPax ? '' : `-${v.maxPax}`} guests ${v.vehicle}`).join('; ')}.`)
  if (fs.prohibitedWording.length > 0) add('RULE-wording', `Never use these phrases: ${fs.prohibitedWording.join('; ')}.`)
  return lines.join('\n')
}

/** Every ID rendered by renderFactSheet (what a {F:<id>} mark may point at). */
export function factIds(fs: FactSheet): Set<string> {
  return new Set([...renderFactSheet(fs).matchAll(/^\[F:([^\]]+)\]/gm)].map((m) => m[1]))
}

// --- Known short links ---------------------------------------------------------------------------------------------

/** jvto.me links the customer link registry marks as existing, so a link customers already know is never "foreign". */
export function legacyShortlinks(): string[] {
  const registry = readCatalogFile('customer-link-registry.json')
  const links = isRec(registry) && Array.isArray(registry.links) ? registry.links : []
  return links.flatMap((l) => (isRec(l) && l.status === 'existing' ? (strOrNull(l.url) ?? []) : []))
}
