// What the model must not work out itself: weekdays and Ijen closures for the dates the customer named, and the group
// totals and deposits for the head count the customer gave. Computed here and handed to the writer as part of the data.

import { alternativeIjenDates, alternativeStartDates, dateFacts, parseDates } from '@/lib/ekosistem/dates'
import type { EkoPackage, EkoSnapshot } from '@/lib/ekosistem/types'
import { parsePaxVerified } from './intent'

const MAX_DATES = 4

export type ComputedFacts = {
  text: string
  /** Head count from the customer's own words, newest message first; null when never said. */
  pax: number | null
  /** Per package at that head count: the per-person price, the group total, and totals including a Bali drop-off. */
  totals: { perPerson: number; total: number; withDropOff: number[] }[]
}

const long = (iso: string): string => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const plusDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const idr = (n: number): string => `IDR ${n.toLocaleString('en-US')}`

function dateLines(customer: string[], snapshot: EkoSnapshot, today: string): string[] {
  const isos = [...new Set(customer.flatMap((t) => parseDates(t, today).flatMap((d) => (d.iso && d.iso >= today ? [d.iso] : []))))].slice(0, MAX_DATES)
  const climbDays = [...new Set(snapshot.packages.flatMap((p) => (p.ijenDayNumber ? [p.ijenDayNumber] : [])))].sort()
  const closed = (iso: string) => dateFacts([{ raw: iso, iso }], snapshot, today)[0].ijenClosedIfClimbDay
  return isos.flatMap((iso) => {
    const [fact] = dateFacts([{ raw: iso, iso }], snapshot, today)
    const own = fact.ijenClosedIfClimbDay
      ? `Ijen is CLOSED on that day${fact.isFirstFriday ? ' (first Friday of the month, Rijik cleanup)' : ''}; nearest open climb dates: ${alternativeIjenDates(iso, snapshot, today).map(long).join(', ')}`
      : 'no Ijen closure is known for that day'
    const asStart = climbDays
      .filter((n) => n > 1 && closed(plusDays(iso, n - 1)))
      .map((n) => {
        const pkg = snapshot.packages.find((p) => p.ijenDayNumber === n) as EkoPackage
        return `- A tour that STARTS on ${long(iso)} and climbs Ijen on day ${n} would climb on ${long(plusDays(iso, n - 1))}: CLOSED. Start dates that work instead: ${alternativeStartDates(pkg, iso, snapshot, today).map(long).join(', ')}.`
      })
    return [`- ${long(iso)} is a ${fact.weekday}; ${own}.`, ...asStart]
  })
}

function priceFacts(pax: number, asked: string, snapshot: EkoSnapshot): { lines: string[]; totals: ComputedFacts['totals'] } {
  const size = pax <= 3 ? 'small' : pax <= 9 ? 'medium' : 'big'
  const text = asked.toLowerCase()
  const dropOffs = snapshot.baliTransport.filter((b) => {
    const name = b.destination.toLowerCase().replace(/ kota$|^airport /, '')
    return name !== '' && text.includes(name)
  })
  // A deposit nobody asked for gets repeated (and is wrong when a drop-off is added), so it is given only on request.
  const asksToPay = /deposit|\bdp\b|\bpay|bayar|\bbook/.test(text)
  const deposit = (n: number) => (asksToPay ? `, deposit ${idr(Math.round((n * snapshot.deposit.depositPercent) / 100))}` : '')
  const totals: ComputedFacts['totals'] = []
  const lines = snapshot.packages.map((p) => {
    const tier = p.tiers.find((t) => pax >= t.paxMin && pax <= (t.paxMax || 999))
    const label = `- ${p.name} (${p.originCity} -> ${p.endCity})`
    if (!tier) return `${label}: NOT SOLD for ${pax} guest(s).`
    const total = tier.pricePerPerson * pax
    const withDropOff: number[] = []
    const extra = dropOffs
      .filter((b) => b.packageSlugs.includes(p.slug))
      .map((b) => {
        const sum = total + b.prices[size]
        withDropOff.push(sum)
        return ` With the one-way drop-off at ${b.destination} (add-on ${idr(b.prices[size])}, once): total ${idr(sum)}${deposit(sum)}.`
      })
    const own = extra.length ? ` Without the drop-off: total ${idr(total)}.` : `, total ${idr(total)}${deposit(total)}.`
    totals.push({ perPerson: tier.pricePerPerson, total, withDropOff })
    return `${label}: ${idr(tier.pricePerPerson)} per person${extra.length ? '.' : ''}${own}${extra.join('')}`
  })
  return { lines, totals }
}

// Every tour between the two cities the customer named, so none of them is left out or called impossible.
function routeLines(asked: string, snapshot: EkoSnapshot): string[] {
  const text = asked.toLowerCase()
  const start = /(?:\bfrom|start(?:ing)? (?:in|from|at)|arriv\w* (?:in|at))\s+(surabaya|bali)/.exec(text)?.[1]
  const end = /(?:finish\w*|end\w*|drop(?:ped)?[ -]?off|continue)(?: (?:the )?(?:tour|trip))? (?:in|at|to)\s+(surabaya|bali)/.exec(text)?.[1]
  if (!start || !end) return []
  const found = snapshot.packages.filter((p) => p.originCity.toLowerCase() === start && p.endCity.toLowerCase() === end)
  return found.map((p) => `- ${p.days}D${p.nights}N ${p.name}: ${p.route.join(', ')}`)
}

export function computeFacts(input: { inboundText: string; history: { role: string; content: string }[]; snapshot: EkoSnapshot; today: string }): ComputedFacts {
  const customer = [...input.history.filter((h) => h.role === 'user').map((h) => h.content), input.inboundText].reverse()
  const pax = customer.map(parsePaxVerified).find((n) => n !== null) ?? null
  const dates = dateLines(customer, input.snapshot, input.today)
  const routes = routeLines(customer.join('\n'), input.snapshot)
  const prices = pax === null ? { lines: [], totals: [] } : priceFacts(pax, customer.join('\n'), input.snapshot)
  // A closure that ended lately: customers still ask whether it is on.
  const ended = input.snapshot.closures
    .filter((c) => c.scope === 'authority' && c.end < input.today && Date.parse(input.today) - Date.parse(c.end) < 120 * 864e5)
    .map((c) => `- ${c.area} was closed from ${long(c.start)} to ${long(c.end)} (${c.reason}). That closure has ENDED: it is open again.`)
  const text = [
    ...(routes.length ? ['## ALL TOURS BETWEEN THE CITIES THIS CUSTOMER NAMED (complete list)', ...routes] : []),
    ...(ended.length ? ['## CLOSURES THAT HAVE ENDED', ...ended] : []),
    ...(dates.length ? ['## DATE FACTS (computed by code; never work out a weekday or closure yourself)', ...dates] : []),
    ...(prices.lines.length ? [`## PRICES FOR THIS CUSTOMER'S GROUP OF ${pax} (computed by code; use these numbers)`, ...prices.lines] : []),
  ].join('\n')
  return { text, pax, totals: prices.totals }
}
