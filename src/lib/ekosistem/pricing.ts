// Quote and add-on logic over the read-only EkoSnapshot. Typed port of the behaviour of the internal MCP's
// price_quote / addon_search (jvto-internal-mcp/src/ekosistem/pricing.ts), minus the matrix cross-check and the
// channel map, which the bot does not use. Nothing here invents a price: every number comes from the snapshot.
import type { AddOn, BaliTransport, EkoPackage, EkoSnapshot, PriceTier, VehicleRule, VehicleSize } from './types'

export type AddOnLine = {
  id: string
  name: string
  transportType: VehicleSize | null
  unitPrice: number
  qty: number
  subtotal: number
  note: string
}

export type Quote = {
  slug: string
  pax: number
  tier: PriceTier | null
  noTierForPax: boolean
  pricePerPerson: number | null
  packageSubtotal: number | null
  groupBenefit: { focSeats: number; discountPercent: number; discount: number } | null
  addOns: AddOnLine[]
  total: number | null
  deposit: { percent: number; amount: number | null; fullPaymentMayBeRequired: boolean; balanceDeadlines: string[] }
}

const TRANSPORT_NOTE = 'one way, one vehicle'
const PER_GUEST_NOTE = 'per guest'

export function pickTier(tiers: PriceTier[], pax: number): PriceTier | null {
  return tiers.find((t) => pax >= t.paxMin && (t.paxMax === null || pax <= t.paxMax)) ?? null
}

function assertPax(pax: number): void {
  if (!Number.isInteger(pax) || pax < 1) throw new Error(`Invalid pax: ${pax} (must be an integer >= 1)`)
}

/** 1-3 small (MPV), 4-9 medium (Hiace), 10+ big (vehicle-rooming-pax-rules.json). */
export function vehicleSizeForPax(pax: number): VehicleSize {
  assertPax(pax)
  if (pax <= 3) return 'small'
  if (pax <= 9) return 'medium'
  return 'big'
}

export function vehicleLabelForPax(pax: number, rules: VehicleRule[]): string {
  const rule = rules.find((r) => pax >= r.minPax && (r.maxPax === null || pax <= r.maxPax))
  return rule?.vehicle ?? ''
}

const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)

export function quote(
  snapshot: EkoSnapshot,
  slug: string,
  pax: number,
  opts: { today: string; dayOneIso?: string; addOns?: AddOnLine[] },
): Quote {
  assertPax(pax)
  const pkg = snapshot.packages.find((p) => p.slug === slug)
  if (!pkg) throw new Error(`Unknown package: ${slug}`)

  const tier = pickTier(pkg.tiers, pax)
  const pricePerPerson = tier ? tier.pricePerPerson : null
  const packageSubtotal = pricePerPerson === null ? null : pricePerPerson * pax
  const addOns = opts.addOns ?? []
  const addOnsTotal = addOns.reduce((sum, l) => sum + l.subtotal, 0)

  // Group benefit: pax is the total head count; take the rule with the most FOC seats that still leaves
  // minPayingGuests paying guests. The % discount applies to the paying guests' package price, not add-ons.
  let groupBenefit: Quote['groupBenefit'] = null
  if (pricePerPerson !== null) {
    const hit = [...snapshot.groupDiscount.rules]
      .sort((a, b) => b.focSeats - a.focSeats)
      .find((r) => pax - r.focSeats >= r.minPayingGuests)
    if (hit) {
      const discountPercent = hit.additionalDiscountPercent ?? 0
      const extra = Math.round(((pax - hit.focSeats) * pricePerPerson * discountPercent) / 100)
      groupBenefit = { focSeats: hit.focSeats, discountPercent, discount: hit.focSeats * pricePerPerson + extra }
    }
  }

  const total = packageSubtotal === null ? null : packageSubtotal + addOnsTotal - (groupBenefit?.discount ?? 0)

  const { depositPercent, fullPaymentWithinDays, balanceDeadlines } = snapshot.deposit
  const daysToGo = opts.dayOneIso ? daysBetween(opts.today, opts.dayOneIso) : NaN
  return {
    slug,
    pax,
    tier,
    noTierForPax: tier === null,
    pricePerPerson,
    packageSubtotal,
    groupBenefit,
    addOns,
    total,
    deposit: {
      percent: depositPercent,
      amount: total === null ? null : Math.round((total * depositPercent) / 100),
      fullPaymentMayBeRequired: Number.isFinite(daysToGo) && daysToGo >= 0 && daysToGo <= fullPaymentWithinDays,
      balanceDeadlines: balanceDeadlines.map((d) => `${d.methods.join('/')}: ${d.daysBeforeDay1} days before Day 1`),
    },
  }
}

const normalize = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

// Extra spellings guests use, per destination name in bali-transport-addons.json (lower-case, normalized).
const DESTINATION_ALIASES: Record<string, string[]> = {
  'airport ngurah rai': ['ngurah rai', 'airport', 'dps', 'bandara'],
  tanahlot: ['tanah lot'],
  nusadua: ['nusa dua'],
  'balian beach': ['balian'],
  'tirta gangga': ['tirtagangga'],
  padangbay: ['padang bay', 'padangbai'],
}

function destinationTerms(destination: string): string[] {
  const name = normalize(destination)
  const terms = [name, ...(DESTINATION_ALIASES[name] ?? [])]
  // "SINGARAJA KOTA" is just "Singaraja" in a guest's text.
  if (name.endsWith(' kota')) terms.push(name.slice(0, -' kota'.length))
  return terms
}

/** Longest matching term wins, so "Tirta Gangga" is not shadowed by a shorter name. Word-boundary matching. */
function matchDestination(transports: BaliTransport[], text: string): BaliTransport | null {
  const haystack = ` ${normalize(text)} `
  let best: { transport: BaliTransport; length: number } | null = null
  for (const transport of transports) {
    for (const term of destinationTerms(transport.destination)) {
      if (haystack.includes(` ${term} `) && (!best || term.length > best.length)) best = { transport, length: term.length }
    }
  }
  return best?.transport ?? null
}

function transportLine(snapshot: EkoSnapshot, transport: BaliTransport, pax: number): AddOnLine {
  const size = vehicleSizeForPax(pax)
  const id = transport.addOnIds[size]
  const unitPrice = transport.prices[size]
  const name = snapshot.addOns.find((a) => a.id === id)?.name ?? `Transport to ${transport.destination}`
  return { id, name, transportType: size, unitPrice, qty: 1, subtotal: unitPrice, note: TRANSPORT_NOTE }
}

/** Bali transport add-on only for packages that end in Bali and list the destination; one way, once. */
export function baliDropoffAddOn(snapshot: EkoSnapshot, pkg: EkoPackage, areaText: string, pax: number): AddOnLine | null {
  if (!pkg.dropoffCities.some((c) => c.toLowerCase() === 'bali')) return null
  const transport = matchDestination(
    snapshot.baliTransport.filter((t) => t.packageSlugs.includes(pkg.slug)),
    areaText,
  )
  return transport ? transportLine(snapshot, transport, pax) : null
}

function perGuestLine(addOn: AddOn, pax: number): AddOnLine {
  return { id: addOn.id, name: addOn.name, transportType: null, unitPrice: addOn.price, qty: pax, subtotal: addOn.price * pax, note: PER_GUEST_NOTE }
}

/**
 * Add-ons the text points at. Transport comes only from the typed Bali table (the legacy transport rows in
 * add-ons-index.json have no size or a zero price and are never used), and only when a package is given.
 * Other add-ons need a positive price, a word of >= 5 letters from the text inside their name, and (when a package
 * is given) that package in their list.
 */
export function findAddOnsByText(snapshot: EkoSnapshot, pkg: EkoPackage | null, text: string, pax: number): AddOnLine[] {
  const lines: AddOnLine[] = []
  if (pkg) {
    const dropoff = baliDropoffAddOn(snapshot, pkg, text, pax)
    if (dropoff) lines.push(dropoff)
  }
  const words = normalize(text).split(' ').filter((w) => w.length >= 5)
  if (words.length === 0) return lines
  for (const addOn of snapshot.addOns) {
    if (addOn.type === 'transport' || addOn.price <= 0) continue
    if (pkg && !addOn.packageSlugs.includes(pkg.slug)) continue
    const name = normalize(addOn.name)
    if (words.some((w) => name.includes(w))) lines.push(perGuestLine(addOn, pax))
  }
  return lines
}
