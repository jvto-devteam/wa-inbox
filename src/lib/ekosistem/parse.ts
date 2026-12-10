import { EkoUnavailableError } from './types'
import type {
  AddOn,
  BaliTransport,
  BookingRules,
  ClosureRange,
  CreditRules,
  DepositRules,
  EkoPackage,
  GroupDiscountRules,
  PriceTier,
  VehicleRule,
  VehicleSize,
} from './types'

// Narrow guards and per-file parsers. Every file is validated field by field (no casts); a file that
// does not have the shape the bot relies on throws EkoUnavailableError, so the caller falls back to the
// last good snapshot instead of serving half-understood prices or rules.

export type Rec = Record<string, unknown>

export const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

function fail(where: string, what: string): never {
  throw new EkoUnavailableError(`${where}: ${what}`)
}

export function rec(v: unknown, where: string): Rec {
  return isRec(v) ? v : fail(where, 'expected an object')
}

function arr(v: unknown, where: string): unknown[] {
  return Array.isArray(v) ? v : fail(where, 'expected an array')
}

function str(v: unknown, where: string): string {
  return typeof v === 'string' && v.trim() !== '' ? v : fail(where, 'expected a non-empty string')
}

function num(v: unknown, where: string): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fail(where, 'expected a number')
}

export const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null)
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export function recList(v: unknown, where: string): Rec[] {
  return arr(v, where).map((item, i) => rec(item, `${where}[${i}]`))
}

/** Absent or null counts as an empty list; any other non-array is an error. */
function optRecList(v: unknown, where: string): Rec[] {
  return v === undefined || v === null ? [] : recList(v, where)
}

function strList(v: unknown, where: string): string[] {
  return arr(v, where).map((item, i) => str(item, `${where}[${i}]`))
}

function optStrList(v: unknown, where: string): string[] {
  return v === undefined || v === null ? [] : strList(v, where)
}

const sentence = (s: string): string => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)
const humanize = (s: string): string => s.replace(/^dest:/, '').replace(/[_-]/g, ' ')
const dedupe = (items: string[]): string[] => [...new Set(items)]

function vehicleSizeOrNull(v: unknown): VehicleSize | null {
  return v === 'small' || v === 'medium' || v === 'big' ? v : null
}

// ---------------------------------------------------------------------------
// Catalog

export type IndexEntry = { id: number | null; slug: string; indexPosition: number }

export function parsePackageIndex(
  raw: unknown,
  where: string,
): { entries: IndexEntry[]; excluded: Array<{ id: number | null; slug: string | null }> } {
  const file = rec(raw, where)
  const entries = recList(file.packages, `${where}.packages`).map((p, i) => ({
    id: numOrNull(p.id),
    slug: str(p.slug, `${where}.packages[${i}].slug`),
    indexPosition: i,
  }))
  const excluded = optRecList(file.excludedFromMainPublicSnapshot, `${where}.excludedFromMainPublicSnapshot`).map((x) => ({
    id: numOrNull(x.id),
    slug: strOrNull(x.slug),
  }))
  return { entries, excluded }
}

export function parseWebsiteUrl(raw: unknown, where: string): string {
  return str(rec(raw, where).websiteUrl, `${where}.websiteUrl`).replace(/\/+$/, '')
}

/** public_url -> position in package-catalog-index.json (the catalog order the recommender breaks ties with). */
export function parsePublicUrls(raw: unknown, where: string): Map<string, number> {
  const urls = new Map<string, number>()
  for (const [i, entry] of recList(raw, where).entries()) {
    const url = strOrNull(entry.public_url)
    if (url && !urls.has(url)) urls.set(url, i)
  }
  return urls
}

export function parseIjenProductSlugs(raw: unknown, where: string): Set<string> {
  return new Set(recList(rec(raw, where).products, `${where}.products`).map((p, i) => str(p.slug, `${where}.products[${i}].slug`)))
}

// ---------------------------------------------------------------------------
// Product contract

export type ContractContext = {
  entry: IndexEntry
  websiteUrl: string
  publicUrls: Map<string, number>
  ijenSlugs: Set<string>
}

function parseTiers(offers: Rec, where: string): PriceTier[] {
  if (offers.currency !== undefined && offers.currency !== 'IDR') fail(where, 'prices are not in IDR')
  return recList(offers.tiers, `${where}.tiers`)
    .map((t, i) => ({
      sku: strOrNull(t.sku),
      paxMin: num(t.paxMin, `${where}.tiers[${i}].paxMin`),
      // paxMax 0 or null in the data means no upper bound.
      paxMax: typeof t.paxMax === 'number' && t.paxMax > 0 ? t.paxMax : null,
      pricePerPerson: num(t.pricePerPerson, `${where}.tiers[${i}].pricePerPerson`),
    }))
    .sort((a, b) => a.paxMin - b.paxMin)
}

function parseMeals(days: Rec[], where: string): { day: number; meals: string }[] {
  const result: { day: number; meals: string }[] = []
  for (const [i, d] of days.entries()) {
    const plan = isRec(d.mealsPlan) ? d.mealsPlan : {}
    const parts = Object.entries(plan).flatMap(([meal, how]) => (typeof how === 'string' ? [`${meal}: ${how}`] : []))
    const notes = strOrNull(d.mealsNotes)
    if (parts.length === 0 && !notes) continue
    result.push({ day: num(d.day, `${where}.itineraryDays[${i}].day`), meals: [parts.join(', '), notes].filter(Boolean).join(' - ') })
  }
  return result
}

function parseItinerary(days: Rec[], where: string): string[] {
  return days.map((d, i) => {
    const activities = optRecList(d.activities, `${where}.itineraryDays[${i}].activities`).map((a) =>
      [strOrNull(a.timeWindow), strOrNull(a.title) ?? strOrNull(a.name)].filter(Boolean).join(' '),
    )
    return `Day ${numOrNull(d.day) ?? i + 1} ${strOrNull(d.title) ?? ''}: ${activities.join('; ')}`
  })
}

function parseGear(c: Rec, where: string): string[] {
  const gear = isRec(c.gear) ? c.gear : {}
  const items = optRecList(c.gearItems, `${where}.gearItems`).flatMap((g) => {
    const item = strOrNull(g.item)
    return item ? [`${strOrNull(g.kind) ?? 'item'}: ${item}`] : []
  })
  return dedupe([
    ...optStrList(gear.provided, `${where}.gear.provided`).map((g) => `provided: ${g}`),
    ...optStrList(gear.recommended, `${where}.gear.recommended`).map((g) => `recommended: ${g}`),
    ...items,
  ])
}

function parseTravelerNotes(c: Rec, where: string): string[] {
  const notes = [...optStrList(c.travelerRequirements, `${where}.travelerRequirements`)]
  if (isRec(c.beforeYouGo)) {
    for (const d of optRecList(c.beforeYouGo.destinations, `${where}.beforeYouGo.destinations`)) {
      const gear = optStrList(d.requiredGear, `${where}.beforeYouGo.destinations.requiredGear`)
      const flags = optStrList(d.operationalFlags, `${where}.beforeYouGo.destinations.operationalFlags`).map(humanize)
      const parts = [
        strOrNull(d.fitness) ? `fitness ${humanize(String(d.fitness))}` : null,
        gear.length ? `bring ${gear.join(', ')}` : null,
        flags.length ? flags.join(', ') : null,
      ].filter(Boolean)
      if (typeof d.destination === 'string' && parts.length) notes.push(`${humanize(d.destination)}: ${parts.join('; ')}`)
    }
    const health = isRec(c.beforeYouGo.health) ? strOrNull(c.beforeYouGo.health.summary) : null
    if (health) notes.push(health)
  }
  // goodToKnow entries are pointers; the only one that carries its own text is the overall effort.
  for (const g of optRecList(c.goodToKnow, `${where}.goodToKnow`)) {
    if (g.kind === 'effort' && typeof g.value === 'string') notes.push(`overall effort: ${humanize(g.value)}`)
  }
  for (const a of optRecList(c.audienceFit, `${where}.audienceFit`)) {
    notes.push(...optStrList(a.preparationNeeded, `${where}.audienceFit.preparationNeeded`))
  }
  return dedupe(notes)
}

function parseJourneyResponsibility(c: Rec, where: string): string | null {
  if (!isRec(c.journeyResponsibility)) return null
  const j = c.journeyResponsibility
  const stages = optRecList(j.stages, `${where}.journeyResponsibility.stages`).flatMap((s) => {
    const stage = strOrNull(s.stage)
    const commitment = strOrNull(s.commitment)
    return stage && commitment ? [`${stage}: ${commitment}`] : []
  })
  const text = [strOrNull(j.summary), strOrNull(j.responsibleTeam), ...stages].filter(Boolean).join(' ')
  return text || null
}

/** Returns null when the package is not sellable here: every order channel off, or no price tiers. */
export function parseContract(raw: unknown, where: string, ctx: ContractContext): EkoPackage | null {
  const c = rec(raw, where)
  const slug = str(c.slug, `${where}.slug`)
  if (slug !== ctx.entry.slug) fail(where, `contract slug ${slug} does not match the index slug ${ctx.entry.slug}`)

  const channels = rec(rec(c.channel_availability, `${where}.channel_availability`).order_channel_enabled, `${where}.order_channel_enabled`)
  if (!Object.values(channels).some((enabled) => enabled === true)) return null

  const tiers = parseTiers(rec(c.offers, `${where}.offers`), `${where}.offers`)
  if (tiers.length === 0) return null

  const duration = rec(c.duration, `${where}.duration`)
  const coverage = rec(c.pickup_coverage, `${where}.pickup_coverage`)
  const days = optRecList(c.itineraryDays, `${where}.itineraryDays`)
  const firstActivity = optRecList(days[0]?.activities, `${where}.itineraryDays[0].activities`)[0]
  const pickup = isRec(c.pickup) ? c.pickup : {}
  const difficulty = isRec(c.difficulty) ? c.difficulty : {}
  const ijenDay = optRecList(difficulty.days, `${where}.difficulty.days`).find((d) =>
    optStrList(d.destinations, `${where}.difficulty.days.destinations`).includes('dest:ijen'),
  )
  const affected = isRec(c.closure_plan_b) ? optStrList(c.closure_plan_b.affected_destination_names, `${where}.closure_plan_b`) : []

  return {
    backofficeId: ctx.entry.id,
    slug,
    name: str(c.name, `${where}.name`),
    // Joined on public_url === '/' + slug; a package missing from the catalog index sorts after all listed ones.
    catalogOrder: ctx.publicUrls.get(`/${slug}`) ?? ctx.publicUrls.size + ctx.entry.indexPosition,
    url: ctx.publicUrls.has(`/${slug}`) ? `${ctx.websiteUrl}/${slug}` : null,
    originCity: str(c.originCity, `${where}.originCity`),
    endCity: str(c.endCity, `${where}.endCity`),
    days: num(duration.days, `${where}.duration.days`),
    nights: num(duration.nights, `${where}.duration.nights`),
    route: strList(c.route, `${where}.route`),
    tiers,
    inclusions: strList(c.inclusions, `${where}.inclusions`),
    exclusions: strList(c.exclusions, `${where}.exclusions`),
    hotels: recList(c.accommodationPlan, `${where}.accommodationPlan`).map((h, i) => ({
      night: num(h.night, `${where}.accommodationPlan[${i}].night`),
      name: str(h.name, `${where}.accommodationPlan[${i}].name`),
      area: strOrNull(h.area) ?? '',
    })),
    pickupCities: strList(coverage.supported_pickup_cities, `${where}.pickup_coverage.supported_pickup_cities`),
    dropoffCities: strList(coverage.supported_dropoff_cities, `${where}.pickup_coverage.supported_dropoff_cities`),
    pickupStartTime: strOrNull(pickup.startTime),
    pickupPlace: strOrNull(firstActivity?.fromLocation) ?? (isRec(pickup.origin) ? strOrNull(pickup.origin.name) : null),
    minLeadTimeHours: num(coverage.min_lead_time_hours, `${where}.pickup_coverage.min_lead_time_hours`),
    physicalDifficulty: strOrNull(c.physicalDifficulty),
    ijenDayNumber: ijenDay ? numOrNull(ijenDay.dayNumber) : null,
    needsIjenScreening: ctx.ijenSlugs.has(slug),
    healthSummary: isRec(c.health_requirements) ? strOrNull(c.health_requirements.requirement_summary) : null,
    closurePlanBNote: affected.length ? `Closures or safety calls affecting these stops trigger Plan B: ${affected.join(', ')}.` : null,
    journeyResponsibility: parseJourneyResponsibility(c, where),
    mealsByDay: parseMeals(days, where),
    itinerary: parseItinerary(days, where),
    gear: parseGear(c, where),
    travelerNotes: parseTravelerNotes(c, where),
    faqs: optRecList(c.faqs, `${where}.faqs`).flatMap((f) => {
      const question = strOrNull(f.question)
      const answer = strOrNull(f.answer)
      return question && answer ? [{ question, answer }] : []
    }),
  }
}

// ---------------------------------------------------------------------------
// Add-ons and transport

export function parseAddOns(raw: unknown, where: string): AddOn[] {
  return recList(rec(raw, where).addOns, `${where}.addOns`).map((a, i) => ({
    id: str(a.id, `${where}.addOns[${i}].id`),
    name: str(a.name, `${where}.addOns[${i}].name`),
    type: strOrNull(a.type),
    transportType: vehicleSizeOrNull(a.transportType),
    transportDestination: strOrNull(a.transportDestination),
    price: num(a.price, `${where}.addOns[${i}].price`),
    packageSlugs: optStrList(a.packageSlugs, `${where}.addOns[${i}].packageSlugs`),
  }))
}

export function parseBaliTransport(raw: unknown, where: string, addOns: AddOn[]): BaliTransport[] {
  const sizes: VehicleSize[] = ['small', 'medium', 'big']
  return recList(rec(raw, where).destinations, `${where}.destinations`).map((d, i) => {
    const at = `${where}.destinations[${i}]`
    const prices = rec(d.prices, `${at}.prices`)
    const ids = rec(d.addon_ids, `${at}.addon_ids`)
    const addOnIds = { small: '', medium: '', big: '' }
    const priceBySize = { small: 0, medium: 0, big: 0 }
    for (const size of sizes) {
      priceBySize[size] = num(prices[size], `${at}.prices.${size}`)
      addOnIds[size] = String(num(ids[size], `${at}.addon_ids.${size}`))
    }
    const wanted = new Set<string>(sizes.map((size) => addOnIds[size]))
    const packageSlugs = dedupe(addOns.filter((a) => wanted.has(a.id)).flatMap((a) => a.packageSlugs))
    return { destination: str(d.name, `${at}.name`), region: str(d.bali_region, `${at}.bali_region`), prices: priceBySize, addOnIds, packageSlugs }
  })
}

// ---------------------------------------------------------------------------
// Vehicles and luggage

function parseGroupSize(text: string, where: string): { minPax: number; maxPax: number | null } {
  const m = /^(\d+)\s*(?:-\s*(\d+))?\s*guests?(\s+and above)?$/i.exec(text.trim())
  if (!m) return fail(where, `cannot read the group size "${text}"`)
  const minPax = Number(m[1])
  if (m[3]) return { minPax, maxPax: null }
  return { minPax, maxPax: m[2] ? Number(m[2]) : minPax }
}

export function parseVehicleRules(
  raw: unknown,
  where: string,
): { vehicleRules: VehicleRule[]; bromoJeepRule: string; roomingRules: string[] } {
  const file = rec(raw, where)
  const vehicleRules = recList(file.vehicleRules, `${where}.vehicleRules`).map((r, i) => ({
    ...parseGroupSize(str(r.groupSize, `${where}.vehicleRules[${i}].groupSize`), `${where}.vehicleRules[${i}].groupSize`),
    vehicle: str(r.vehicle, `${where}.vehicleRules[${i}].vehicle`),
  }))
  if (vehicleRules.length === 0) fail(where, 'no vehicle rules')
  const jeep = rec(file.bromoJeepRule, `${where}.bromoJeepRule`)
  return {
    vehicleRules,
    bromoJeepRule: `${str(jeep.condition, `${where}.bromoJeepRule.condition`)}: ${str(jeep.rule, `${where}.bromoJeepRule.rule`)}`,
    roomingRules: optStrList(file.roomingRules, `${where}.roomingRules`),
  }
}

export function parseLuggage(raw: unknown, where: string): { vehicle: string; capacity: string }[] {
  const plan = rec(rec(arr(rec(raw, where).vehiclePlans, `${where}.vehiclePlans`)[0], `${where}.vehiclePlans[0]`).vehiclePlan, `${where}.vehiclePlan`)
  const luggage = recList(plan.primary, `${where}.primary`).map((v, i) => ({
    vehicle: str(v.type, `${where}.primary[${i}].type`),
    capacity: str(v.baggageCapacity, `${where}.primary[${i}].baggageCapacity`),
  }))
  if (luggage.length === 0) fail(where, 'no vehicles')
  return luggage
}

// ---------------------------------------------------------------------------
// Closures and Plan B

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function parseClosures(raw: unknown, where: string): ClosureRange[] {
  const file = rec(raw, where)
  const range = (r: Rec, at: string) => ({
    start: str(r.start, `${at}.start`),
    end: str(r.end, `${at}.end`),
  })
  const closures: ClosureRange[] = [
    ...recList(file.authorityClosures, `${where}.authorityClosures`).map((r, i) => ({
      ...range(r, `${where}.authorityClosures[${i}]`),
      scope: 'authority' as const,
      area: strOrNull(r.area),
      reason: strOrNull(r.reason),
    })),
    ...recList(file.ranges, `${where}.ranges`).map((r, i) => ({
      ...range(r, `${where}.ranges[${i}]`),
      scope: 'jvto' as const,
      area: null,
      reason: strOrNull(r.reason),
    })),
  ]
  for (const c of closures) if (!ISO_DATE.test(c.start) || !ISO_DATE.test(c.end)) fail(where, `closure dates must be YYYY-MM-DD (${c.start} to ${c.end})`)
  return closures
}

export function parsePlanB(
  raw: unknown,
  where: string,
): { alternatives: { destination: string; text: string }[]; steps: string[]; boundary: string | null } {
  const file = rec(raw, where)
  const alternatives = Object.entries(rec(file.alternatives, `${where}.alternatives`)).flatMap(([key, value]) => {
    if (!isRec(value) || value.ownerApproved !== true) return []
    const places = recList(value.pois, `${where}.alternatives.${key}.pois`).map((p, i) => {
      const name = str(p.name, `${where}.alternatives.${key}.pois[${i}].name`)
      const area = strOrNull(p.area)
      return area ? `${name} (${area})` : name
    })
    return places.length ? [{ destination: key.replace(/^dest:/, ''), text: places.join('; ') }] : []
  })
  return { alternatives, steps: optStrList(file.planBSteps, `${where}.planBSteps`), boundary: strOrNull(file.restrictionBoundary) }
}

// ---------------------------------------------------------------------------
// Commercial rules

export function parseDeposit(raw: unknown, where: string): { rules: DepositRules; statements: string[] } {
  const rules = recList(rec(raw, where).rules, `${where}.rules`)
  const byId = (id: string): Rec => rules.find((r) => r.id === id) ?? fail(where, `missing rule ${id}`)

  const standard = byId('standard-deposit')
  const closeCondition = str(byId('close-departure-full-payment').condition, `${where}.close-departure-full-payment.condition`)
  // "Day 1 is within 14 days": the number after "within", not the "1" of "Day 1".
  const within = /within\s+(\d+)\s+days?/i.exec(closeCondition)
  if (!within) fail(where, `cannot read the number of days from "${closeCondition}"`)

  return {
    rules: {
      depositPercent: num(standard.value, `${where}.standard-deposit.value`),
      fullPaymentWithinDays: Number(within[1]),
      balanceDeadlines: rules
        .filter((r) => r.type === 'balance_deadline')
        .map((r) => ({
          methods: strList(r.paymentMethods, `${where}.${String(r.id)}.paymentMethods`),
          daysBeforeDay1: num(r.deadlineDaysBeforeDay1, `${where}.${String(r.id)}.deadlineDaysBeforeDay1`),
        })),
      cashAtOfficeCondition: str(byId('cash-office-balance').condition, `${where}.cash-office-balance.condition`),
    },
    statements: rules.filter((r) => r.type === 'deposit').flatMap((r) => strOrNull(r.statement) ?? []),
  }
}

export function parseGroupDiscount(raw: unknown, where: string): GroupDiscountRules {
  const file = rec(raw, where)
  return {
    rules: recList(file.rules, `${where}.rules`).map((r, i) => ({
      minPayingGuests: num(r.minPayingGuests, `${where}.rules[${i}].minPayingGuests`),
      focSeats: num(r.focSeats, `${where}.rules[${i}].focSeats`),
      additionalDiscountPercent: numOrNull(r.additionalDiscountPercent),
    })),
    conditions: optStrList(file.conditions, `${where}.conditions`),
  }
}

export function parseCredit(raw: unknown, where: string): { rules: CreditRules; text: string } {
  const list = recList(rec(raw, where).rules, `${where}.rules`)
  const rules = list.map((r, i) => ({
    id: str(r.id, `${where}.rules[${i}].id`),
    type: str(r.type, `${where}.rules[${i}].type`),
    condition: str(r.condition, `${where}.rules[${i}].condition`),
    outcome: strOrNull(r.outcome),
    cashRefund: typeof r.cashRefund === 'boolean' ? r.cashRefund : null,
    refundSchedule: optRecList(r.refundSchedule, `${where}.rules[${i}].refundSchedule`).map((s, j) => ({
      condition: str(s.condition, `${where}.rules[${i}].refundSchedule[${j}].condition`),
      cashRefundPercent: num(s.cashRefundPercent, `${where}.rules[${i}].refundSchedule[${j}].cashRefundPercent`),
    })),
    recoveryFeePercent: numOrNull(r.recoveryFeePercent),
  }))
  const text = rules
    .map((r, i) => {
      const extra = list[i] ?? {}
      return [
        sentence(r.condition),
        r.outcome ? sentence(r.outcome) : null,
        r.cashRefund === false ? 'No cash refund.' : null,
        strOrNull(extra.creditExpiry) ? `Credit expiry: ${String(extra.creditExpiry)}.` : null,
        strOrNull(extra.transferability) ? `Transferability: ${String(extra.transferability)}.` : null,
        r.refundSchedule.length ? `Cash refund: ${r.refundSchedule.map((s) => `${s.condition} ${s.cashRefundPercent}%`).join('; ')}.` : null,
        r.recoveryFeePercent !== null ? `Recovery fee: ${r.recoveryFeePercent}%.` : null,
      ]
        .filter(Boolean)
        .join(' ')
    })
    .join('\n')
  return { rules: { rules }, text }
}

export function parseBookingChannel(raw: unknown, where: string): { rules: BookingRules; text: string } {
  const list = recList(rec(raw, where).rules, `${where}.rules`)
  const byId = (id: string): Rec => list.find((r) => r.id === id) ?? fail(where, `missing rule ${id}`)
  const websiteOnly = byId('website-only-booking')
  const payment = byId('official-payment-boundary')
  const paymentBoundary = str(payment.statement, `${where}.official-payment-boundary.statement`)
  const text = [
    str(websiteOnly.statement, `${where}.website-only-booking.statement`),
    strOrNull(websiteOnly.supportChannelBoundary),
    paymentBoundary,
  ]
    .filter(Boolean)
    .join(' ')
  return {
    rules: { websiteOnly: true, supportChannels: strList(websiteOnly.supportChannels, `${where}.supportChannels`), paymentBoundary },
    text,
  }
}

// ---------------------------------------------------------------------------
// Ijen text rules and wording

export function parseScreeningText(raw: unknown, where: string): string {
  const file = rec(raw, where)
  return [
    sentence(str(file.requirement, `${where}.requirement`)),
    ...strList(file.workflow, `${where}.workflow`).map(sentence),
    strOrNull(file.notClearedOutcome) ? sentence(String(file.notClearedOutcome)) : null,
    strOrNull(file.riskBoundary) ? sentence(String(file.riskBoundary)) : null,
  ]
    .filter(Boolean)
    .join(' ')
}

export function parseAccessText(raw: unknown, where: string): string {
  const access = rec(rec(raw, where).accessStatus, `${where}.accessStatus`)
  const field = (key: string): string => str(access[key], `${where}.accessStatus.${key}`)
  const gate = isRec(access.gateHours) ? access.gateHours : null
  return [
    `Ijen crater rim: ${field('rim')}.`,
    `Crater floor: ${field('floor')}.`,
    `Blue fire: ${field('blueFire')}.`,
    `Regular closure: ${field('regularClosure')}.`,
    `Health requirement: ${field('healthRequirement')}.`,
    gate ? `Trail opens ${String(gate.trailOpens)}, closes ${String(gate.trailCloses)}; hotel departure ${String(gate.hotelDeparture)}.` : null,
  ]
    .filter(Boolean)
    .join(' ')
}

export function parseProhibitedWording(raw: unknown, where: string): string[] {
  const groups = rec(rec(raw, where).prohibitedWording, `${where}.prohibitedWording`)
  return dedupe(Object.entries(groups).flatMap(([key, list]) => strList(list, `${where}.prohibitedWording.${key}`)))
}
