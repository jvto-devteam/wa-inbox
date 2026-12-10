import os from 'node:os'
import path from 'node:path'
import { promises as fsp } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadEkoSnapshot, resetEkoCache } from '@/lib/ekosistem/client'
import { parseDates } from '@/lib/ekosistem/dates'
import type { EkoSnapshot, KnowledgeDoc } from '@/lib/ekosistem/types'
import { buildFactSheet, factIds, legacyShortlinks, rankCandidates, recommendationCount, renderFactSheet } from './fact-sheet'
import type { TurnIntent } from './intent'

const FIXTURES = path.join(__dirname, '../../ekosistem/__fixtures__')
const SNAPSHOT_FILE = path.join(os.tmpdir(), `fact-sheet-snap-${process.pid}.json`)
const TODAY = '2026-12-10'

const BALI_3D = 'tours/from-bali/bromo-ijen-3d2n'
const BALI_JOURNEY = 'tours/from-bali/ijen-bromo-madakaripura-3d2n'
const SBY_BALI_3D = 'tours/from-surabaya/bromo-madakaripura-ijen-3d2n'
const SBY_BALI_4D = 'tours/from-surabaya/tumpak-sewu-bromo-ijen-4d3n'
const SBY_JOURNEY = 'tours/from-surabaya/ijen-bromo-madakaripura-3d2n'
const IJEN_2D = 'tours/from-surabaya/ijen-2d1n'

let snap: EkoSnapshot

beforeAll(async () => {
  resetEkoCache()
  snap = await loadEkoSnapshot({ dir: FIXTURES, snapshotFile: SNAPSHOT_FILE })
})
afterAll(async () => {
  await fsp.rm(SNAPSHOT_FILE, { force: true })
})

const baseIntent: TurnIntent = {
  questions: ['question'],
  origin: null,
  unsupportedOrigin: null,
  finish: null,
  days: null,
  destinations: [],
  excludedDestinations: [],
  onlyListedDestinations: false,
  outOfScope: [],
  packageMentions: [],
  followUpSlugs: [],
  pax: null,
  dates: [],
  dateRole: 'unknown',
  addOnMentions: [],
  topics: [],
  shopping: true,
}
const intent = (over: Partial<TurnIntent> = {}): TurnIntent => ({ ...baseIntent, ...over })
const noExtras: { extraUrls: string[]; knowledge: Array<KnowledgeDoc & { ref: string }>; inboundText?: string } = { extraUrls: [], knowledge: [] }
const build = (over: Partial<TurnIntent> = {}, extras = noExtras) => buildFactSheet(intent(over), snap, extras, TODAY)
const slugsOf = (fs: ReturnType<typeof build>) => fs.recommended.map((r) => r.pkg.slug)

describe('recommendations', () => {
  it('a general message gets 3 packages priced for 2 people, assumed', () => {
    const fs = build({ destinations: ['bromo', 'ijen'] })
    expect(fs.recommended).toHaveLength(3)
    for (const r of fs.recommended) {
      expect(r.paxIsAssumed).toBe(true)
      expect(r.referencePax).toBe(2)
      expect(r.quote.pax).toBe(2)
    }
    expect(fs.todayIso).toBe(TODAY)
  })

  it('start + finish + days that fit one package recommends only that one, with the contract price', () => {
    const fs = build({ origin: 'Surabaya', finish: 'Bali', days: 3, pax: 2 })
    expect(slugsOf(fs)).toEqual([SBY_BALI_3D])
    expect(fs.recommended[0].quote.pricePerPerson).toBe(3570000)
    expect(fs.recommended[0].quote.total).toBe(7140000)
    expect(fs.recommended[0].paxIsAssumed).toBe(false)
    expect(fs.notOffered).toEqual([])
  })

  it('a named package is first and the only one', () => {
    const i = intent({ packageMentions: [IJEN_2D], origin: 'Surabaya' })
    const ranked = rankCandidates(i, snap)
    expect(ranked[0].pkg.slug).toBe(IJEN_2D)
    expect(ranked[0].reasons).toContain('named')
    expect(recommendationCount(ranked, i)).toBe(1)
  })

  it('a package named in both its Bali and Surabaya variants keeps the one matching the start city', () => {
    const both = [BALI_JOURNEY, SBY_JOURNEY]
    const bali = rankCandidates(intent({ packageMentions: both, origin: 'Bali' }), snap)
    expect(bali.filter((c) => c.reasons.includes('named')).map((c) => c.pkg.slug)).toEqual([BALI_JOURNEY])
    // finish decides when the start does not
    const byFinish = rankCandidates(intent({ packageMentions: both, finish: 'Surabaya' }), snap)
    expect(byFinish.filter((c) => c.reasons.includes('named')).map((c) => c.pkg.slug).sort()).toEqual([BALI_JOURNEY, SBY_JOURNEY].sort())
  })

  it('a still ambiguous named pair keeps both and recommends 2', () => {
    const i = intent({ packageMentions: [BALI_JOURNEY, SBY_JOURNEY] })
    const ranked = rankCandidates(i, snap)
    expect(recommendationCount(ranked, i)).toBe(2)
    expect(slugsOf(buildFactSheet(i, snap, noExtras, TODAY)).sort()).toEqual([BALI_JOURNEY, SBY_JOURNEY].sort())
  })

  it('drops packages that contradict the stated start or contain an excluded destination', () => {
    const fs = build({ origin: 'Surabaya', excludedDestinations: ['madakaripura'] })
    expect(fs.recommended.every((r) => r.pkg.originCity === 'Surabaya')).toBe(true)
    expect(fs.recommended.every((r) => !r.pkg.route.some((s) => /madakaripura/i.test(s)))).toBe(true)
  })

  it('follow-up slugs are the recommendation, priced for the new pax', () => {
    const fs = build({ followUpSlugs: [BALI_3D, IJEN_2D], pax: 4 })
    expect(slugsOf(fs).sort()).toEqual([BALI_3D, IJEN_2D].sort())
    for (const r of fs.recommended) {
      expect(r.quote.pax).toBe(4)
      expect(r.quote.tier?.paxMin).toBeLessThanOrEqual(4)
    }
    expect(fs.recommended.find((r) => r.pkg.slug === BALI_3D)?.quote.pricePerPerson).toBe(3550000)
  })

  it('an unsupported start city is carried and still gets recommendations', () => {
    const fs = build({ unsupportedOrigin: 'Jember' })
    expect(fs.unsupportedOrigin).toBe('Jember')
    expect(fs.recommended.length).toBeGreaterThanOrEqual(1)
    expect(renderFactSheet(fs)).toContain('Jember')
  })

  it('a package without a tier for the pax says so instead of inventing a price', () => {
    const fs = build({ packageMentions: [IJEN_2D], pax: 1 })
    expect(fs.recommended[0].quote.noTierForPax).toBe(true)
    expect(fs.recommended[0].quote.pricePerPerson).toBeNull()
    expect(renderFactSheet(fs)).toMatch(/no price tier/i)
  })

  it('every recommended package has an official link and a vehicle with luggage capacity', () => {
    const fs = build({ destinations: ['bromo'], pax: 3 })
    for (const r of fs.recommended) {
      expect(r.url?.startsWith('https://javavolcano-touroperator.com/tours/')).toBe(true)
      expect(r.vehicle).toMatch(/MPV/)
      expect(r.luggage).toMatch(/MPV/)
      expect(r.luggage).toMatch(/3 medium bags/)
    }
  })
})

describe('ranking when the destination score is capped', () => {
  it('the only package meeting all four requested destinations ranks first', () => {
    const ranked = rankCandidates(intent({ destinations: ['bromo', 'ijen', 'madakaripura', 'malang'] }), snap)
    expect(ranked[0].pkg.slug).toBe('tours/from-surabaya/ijen-bromo-madakaripura-malang-5d4n')
  })

  it('the only package meeting all five requested destinations ranks first', () => {
    const ranked = rankCandidates(intent({ origin: 'Surabaya', destinations: ['bromo', 'ijen', 'tumpak sewu', 'papuma', 'malang'] }), snap)
    expect(ranked[0].pkg.slug).toBe('tours/from-surabaya/ijen-papuma-tumpak-sewu-bromo-malang-6d5n')
  })

  it('a unique full match is recommended alone even though others tie on score', () => {
    const i = intent({ origin: 'Surabaya', finish: 'Surabaya', destinations: ['bromo', 'ijen', 'madakaripura', 'malang'] })
    const ranked = rankCandidates(i, snap)
    expect(ranked[0].pkg.slug).toBe('tours/from-surabaya/ijen-bromo-madakaripura-malang-5d4n')
    expect(recommendationCount(ranked, i)).toBe(1)
  })
})

describe('recommendationCount', () => {
  it('is 3 without parameters and 2 when only two candidates exist', () => {
    const general = intent({ destinations: ['bromo', 'ijen'] })
    expect(recommendationCount(rankCandidates(general, snap), general)).toBe(3)
    const two = intent({ origin: 'Surabaya', finish: 'Bali' })
    expect(rankCandidates(two, snap)).toHaveLength(2)
    expect(recommendationCount(rankCandidates(two, snap), two)).toBe(2)
  })

  it('is not 1 when the best candidate does not meet every stated constraint', () => {
    const i = intent({ origin: 'Surabaya', finish: 'Bali', days: 4, destinations: ['bromo', 'ijen', 'madakaripura'] })
    const ranked = rankCandidates(i, snap)
    expect(ranked[0].pkg.slug).toBe(SBY_BALI_3D)
    expect(recommendationCount(ranked, i)).toBe(2)
  })
})

describe('notOffered', () => {
  it('names what is unmet for a request no package meets, with the nearest real packages', () => {
    const fs = build({ origin: 'Surabaya', finish: 'Bali', days: 4, destinations: ['bromo', 'ijen', 'madakaripura'] })
    expect(fs.notOffered).toHaveLength(1)
    expect(fs.notOffered[0].unmet.join(' ')).toMatch(/4 days|madakaripura/i)
    expect(fs.notOffered[0].nearestSlugs).toEqual(expect.arrayContaining([SBY_BALI_3D, SBY_BALI_4D]))
    expect(slugsOf(fs)).toEqual(expect.arrayContaining([SBY_BALI_3D, SBY_BALI_4D]))
  })

  it('Ijen only from Bali is not offered, and no price of an invented package appears', () => {
    const fs = build({ origin: 'Bali', destinations: ['ijen'], onlyListedDestinations: true })
    expect(fs.notOffered[0].requested).toContain('Ijen-only from Bali')
    expect(fs.notOffered[0].nearestSlugs.length).toBeGreaterThan(0)
    const real = new Set(snap.packages.flatMap((p) => p.tiers.map((t) => t.pricePerPerson)))
    for (const amount of fs.allowedAmounts) {
      const fromQuote = fs.recommended.some((r) => [r.quote.packageSubtotal, r.quote.total, r.quote.deposit.amount].includes(amount))
      expect(real.has(amount) || fromQuote).toBe(true)
    }
  })

  it('Ijen only from Surabaya is offered', () => {
    const fs = build({ origin: 'Surabaya', destinations: ['ijen'], onlyListedDestinations: true })
    expect(fs.notOffered).toEqual([])
    expect(slugsOf(fs)).toContain(IJEN_2D)
  })

  it('an out-of-scope destination is recorded and the top East Java packages are recommended', () => {
    const fs = build({ outOfScope: ['komodo'], pax: 2 })
    expect(fs.notOffered).toHaveLength(1)
    expect(fs.notOffered[0].requested).toBe('Komodo')
    expect(fs.notOffered[0].nearestSlugs.length).toBeGreaterThan(0)
    expect(fs.recommended).toHaveLength(3)
    expect(fs.recommended[0].pkg.slug).toBe(BALI_3D)
  })

  it('renders the not-offered line with the nearest packages', () => {
    const text = renderFactSheet(build({ outOfScope: ['komodo'] }))
    expect(text).toContain('[F:NOT-OFFERED-1]')
    expect(text).toContain('Komodo')
  })
})

describe('dates', () => {
  const datesOf = (text: string) => parseDates(text, TODAY)

  it('a tour start of 30 December puts the Ijen climb on the closed first Friday and offers real alternatives', () => {
    const fs = build({ origin: 'Bali', days: 3, destinations: ['bromo', 'ijen'], dates: datesOf('30 December'), dateRole: 'tour_start' })
    const bali = fs.recommended.find((r) => r.pkg.slug === BALI_3D)
    expect(bali?.ijenDate?.iso).toBe('2027-01-01')
    expect(bali?.ijenDate?.ijenClosedIfClimbDay).toBe(true)
    expect(bali?.alternativeStartDates).toEqual(['2026-12-29', '2026-12-31'])
    expect(fs.ijenClimbCheck).toBeNull()
    expect(fs.dates[0].iso).toBe('2026-12-30')
  })

  it('an unknown date role is treated as the tour start', () => {
    const fs = build({ origin: 'Bali', days: 3, destinations: ['bromo', 'ijen'], dates: datesOf('30 December'), dateRole: 'unknown' })
    expect(fs.recommended.find((r) => r.pkg.slug === BALI_3D)?.ijenDate?.iso).toBe('2027-01-01')
    expect(fs.ijenClimbCheck).toBeNull()
  })

  it('a date given as the Ijen climb is checked as it is, with alternative climb dates', () => {
    const fs = build({ destinations: ['ijen'], dates: datesOf('climb Ijen on Friday 1 January 2027'), dateRole: 'ijen_climb' })
    expect(fs.ijenClimbCheck?.fact.iso).toBe('2027-01-01')
    expect(fs.ijenClimbCheck?.fact.ijenClosedIfClimbDay).toBe(true)
    expect(fs.ijenClimbCheck?.alternatives).toEqual(['2026-12-31', '2027-01-02'])
    for (const r of fs.recommended) {
      expect(r.ijenDate).toBeNull()
      expect(r.alternativeStartDates).toEqual([])
    }
  })

  it('an open climb date has no alternatives, and the render never calls it confirmed', () => {
    const fs = build({ destinations: ['ijen'], dates: datesOf('climb Ijen on 20 January 2027'), dateRole: 'ijen_climb' })
    expect(fs.ijenClimbCheck?.fact.ijenClosedIfClimbDay).toBe(false)
    expect(fs.ijenClimbCheck?.alternatives).toEqual([])
    // No internal caveat in the cited line (T2); the "not a confirmation" rule is in the compose instructions.
    expect(renderFactSheet(fs)).toMatch(/no Ijen closure is recorded\./i)
    expect(renderFactSheet(fs)).not.toMatch(/does not confirm/i)
  })

  it('a date that cannot be read is carried as ambiguous', () => {
    const fs = build({ dates: datesOf('3/4/2027'), dateRole: 'tour_start' })
    expect(fs.dates[0].iso).toBeNull()
    expect(renderFactSheet(fs)).toMatch(/ambiguous/i)
  })
})

describe('date lines', () => {
  const lineOf = (text: string, id: string) => text.split('\n').find((l) => l.startsWith(`[F:${id}]`)) ?? ''

  it('a tour start inside an authority closure shows that closure', () => {
    const fs = buildFactSheet(intent({ destinations: ['ijen'], dates: parseDates('10 September', '2026-09-01'), dateRole: 'tour_start' }), snap, noExtras, '2026-09-01')
    const line = lineOf(renderFactSheet(fs), 'D1')
    expect(line).toMatch(/Tour start 2026-09-10/)
    expect(line).toMatch(/authority closure \(TWA Kawah Ijen\)/)
    expect(line).not.toMatch(/No closure is recorded/)
  })

  it('another date next to an Ijen climb date gets a neutral label', () => {
    const fs = build({ destinations: ['ijen'], dates: parseDates('climb Ijen on 1 January 2027, hotel on 30 December', TODAY), dateRole: 'ijen_climb' })
    const text = renderFactSheet(fs)
    expect(lineOf(text, 'D1')).toMatch(/Ijen climb date 2027-01-01/)
    expect(lineOf(text, 'D2')).toMatch(/\] Date 2026-12-30/)
    expect(lineOf(text, 'D2')).not.toMatch(/Tour start/)
  })

  it('a date that has passed says so and has no lead-time sentence', () => {
    const fs = build({ dates: parseDates('1 December 2026', TODAY), dateRole: 'tour_start' })
    const line = lineOf(renderFactSheet(fs), 'D1')
    expect(line).toMatch(/already passed/)
    expect(line).not.toMatch(/lead time|too late to book/i)
  })
})

describe('add-ons and notes', () => {
  const uluwatu = (direction: 'dropoff' | 'pickup' | 'both' | 'unknown') => ({ area: 'ULUWATU', direction })

  it('a drop-off in Uluwatu is one add-on of Rp 1,000,000 on a Bali-ending package, and moves the total', () => {
    const fs = build({ packageMentions: [BALI_3D], pax: 3, addOnMentions: [uluwatu('dropoff')] })
    expect(fs.addOns).toHaveLength(1)
    expect(fs.addOns[0].subtotal).toBe(1000000)
    expect(fs.recommended[0].quote.total).toBe(12400000)
    expect(fs.allowedAmounts).toEqual(expect.arrayContaining([11400000, 12400000, 1000000]))
  })

  it('both directions still make only one drop-off add-on and no pick-up add-on', () => {
    const fs = build({ packageMentions: [BALI_3D], pax: 3, addOnMentions: [uluwatu('both')] })
    expect(fs.addOns).toHaveLength(1)
    expect(fs.addOns[0].subtotal).toBe(1000000)
  })

  it('an unclear direction counts as the drop-off', () => {
    expect(build({ packageMentions: [BALI_3D], pax: 3, addOnMentions: [uluwatu('unknown')] }).addOns).toHaveLength(1)
  })

  it('a pick-up never gets an add-on; the standard Bali hotel pick-up at 08:00 is stated instead', () => {
    const fs = build({ packageMentions: [BALI_3D], pax: 3, addOnMentions: [uluwatu('pickup')] })
    expect(fs.addOns).toEqual([])
    expect(fs.recommended[0].quote.addOns).toEqual([])
    expect(fs.recommended[0].standardNotes.join(' ')).toMatch(/Bali Hotel at 08:00/)
    expect(fs.recommended[0].standardNotes.join(' ')).toMatch(/drop-off.*add-on/i)
  })

  it('a package that does not end in Bali gets no Bali transport add-on', () => {
    const fs = build({ packageMentions: [IJEN_2D], pax: 3, addOnMentions: [uluwatu('dropoff')] })
    expect(fs.addOns).toEqual([])
  })

  it('the add-on is sized by the pax: 4 guests use the medium vehicle price', () => {
    const fs = build({ packageMentions: [BALI_3D], pax: 4, addOnMentions: [uluwatu('dropoff')] })
    expect(fs.addOns[0].subtotal).toBe(1300000)
  })

  it('add-on rows are listed among the inclusion rows as add-ons', () => {
    const fs = build({ packageMentions: [BALI_3D], pax: 3, addOnMentions: [uluwatu('dropoff')] })
    expect(fs.inclusionRows.filter((r) => r.status === 'addon')).toHaveLength(1)
  })
})

describe('inclusions and knowledge amounts', () => {
  it('lists every contract inclusion and exclusion; the Personal Expenses amount is exact-only', () => {
    const fs = build({ packageMentions: [BALI_3D] })
    const personal = fs.inclusionRows.find((r) => r.label === 'Personal Expenses')
    expect(personal?.status).toBe('excluded')
    expect(personal?.text).toContain('IDR 500,000')
    expect(fs.exactOnlyAmounts).toContain(500000)
    expect(fs.allowedAmounts).not.toContain(500000)
    expect(fs.inclusionRows.find((r) => r.label === 'Ferry Tickets')?.status).toBe('included')
    expect(fs.inclusionRows.filter((r) => r.slug === BALI_3D)).toHaveLength(18)
    const text = renderFactSheet(fs)
    expect(text).toContain('[F:P1-inc-')
    expect(factIds(fs).has(personal?.id ?? 'missing')).toBe(true)
    expect(text).toContain(`[F:${personal?.id}]`)
  })

  it('a package that does not list ferry tickets says it is not in the data', () => {
    const fs = build({ packageMentions: [IJEN_2D] })
    expect(fs.inclusionRows.some((r) => r.label === 'Ferry Tickets')).toBe(false)
  })

  it('amounts and links in knowledge are exact-only, never derivable', () => {
    const knowledge = [
      { id: 'k1', source: 'eko_feed' as const, title: 'Bromo horse', text: 'Horse ride IDR 250,000 one way. Info: https://example.org/horse', priority: 1 as const, ref: 'K:1' },
    ]
    const fs = build({ destinations: ['bromo'] }, { extraUrls: ['https://jvto.me/extra'], knowledge })
    expect(fs.exactOnlyAmounts).toContain(250000)
    expect(fs.allowedAmounts).not.toContain(250000)
    expect(fs.allowedUrls).toEqual(expect.arrayContaining(['https://example.org/horse', 'https://jvto.me/extra', snap.websiteUrl]))
    for (const p of snap.packages) expect(fs.allowedUrls).toContain(p.url)
  })
})

describe('amounts', () => {
  it('allows every tier of every candidate, the subtotal, total, deposit and the other tiers are flagged', () => {
    const fs = build({ origin: 'Surabaya', finish: 'Bali', days: 3, pax: 2 })
    const r = fs.recommended[0]
    for (const t of r.pkg.tiers) expect(fs.allowedAmounts).toContain(t.pricePerPerson)
    expect(fs.allowedAmounts).toEqual(expect.arrayContaining([7140000, r.quote.deposit.amount]))
    expect(fs.otherTierPrices.map((t) => t.amount)).not.toContain(3570000)
    expect(fs.otherTierPrices).toContainEqual({ amount: 2450000, paxMin: 11, paxMax: null })
    expect(fs.packageNames).toContain(r.pkg.name)
  })

  it('carries the vehicle rules, prohibited wording and policy rules of the snapshot', () => {
    const fs = build({})
    expect(fs.vehicleRules).toEqual(snap.vehicleRules)
    expect(fs.prohibitedWording).toEqual(snap.prohibitedWording)
    expect(fs.policyRules).toEqual({ deposit: snap.deposit, credit: snap.creditRules, booking: snap.bookingRules })
  })
})

describe('policies', () => {
  const policyIds = (topics: string[], questions = ['question']) => build({ topics, questions }).policies.map((p) => p.id)

  it('price and booking topics carry the deposit and booking rules, from the snapshot', () => {
    const fs = build({ topics: ['price'] })
    expect(fs.policies.map((p) => p.id)).toEqual(['POL-deposit', 'POL-booking'])
    const deposit = fs.policies.find((p) => p.id === 'POL-deposit')?.text ?? ''
    expect(deposit).toContain('20%')
    expect(deposit).toMatch(/5 days/)
    expect(deposit).toMatch(/3 days/)
    expect(deposit).toMatch(/within 14 days.*100%/)
    expect(fs.policies.find((p) => p.id === 'POL-booking')?.text).toBe(snap.bookingChannelText)
  })

  it('a cancellation topic adds the credit rule, with no cash refund', () => {
    const credit = build({ topics: ['cancellation'] }).policies.find((p) => p.id === 'POL-credit')
    expect(credit?.text).toBe(snap.creditPolicyText)
    expect(credit?.text).toMatch(/100% Lifetime Package Credit/)
    expect(credit?.text).toMatch(/No cash refund/)
  })

  it('no policy for an unrelated topic; the question wording is a fallback when the classifier gave nothing', () => {
    expect(policyIds(['vehicle'], ['What car do you use?'])).toEqual([])
    expect(policyIds([], ['Can I get a refund if I cancel?'])).toContain('POL-credit')
    expect(policyIds([], ['How much is the deposit?'])).toContain('POL-deposit')
  })

  it('a message about a booking, Klook, a reservation or a confirmation carries the booking-channel policy', () => {
    expect(policyIds([], ['Bisakah saya confirm booking Klook kami dengan nomor XXX000000?'])).toContain('POL-booking')
    expect(policyIds([], ['I booked via Klook, can you confirm?'])).toContain('POL-booking')
    expect(policyIds([], ['Can I make a reservation for next week?'])).toContain('POL-booking')
  })

  it('any word form of book / reserve / confirm / Klook counts, and the inbound text stands in for missing questions', () => {
    expect(policyIds([], ['Is it reserved? Bookings confirmed?'])).toContain('POL-booking')
    const fs = build({ topics: [], questions: [] }, { ...noExtras, inboundText: 'Bisakah saya confirm booking Klook kami?' })
    expect(fs.policies.map((p) => p.id)).toContain('POL-booking')
    expect(build({ topics: [], questions: [] }).policies).toEqual([])
  })
})

describe('renderFactSheet', () => {
  it('starts every line with an id and factIds returns exactly those ids', () => {
    const fs = build({ packageMentions: [BALI_3D], pax: 3, topics: ['price', 'cancellation'], addOnMentions: [{ area: 'ULUWATU', direction: 'dropoff' }], dates: parseDates('30 December', TODAY), dateRole: 'tour_start' })
    const text = renderFactSheet(fs)
    expect(text).toContain(TODAY)
    const lines = text.split('\n').filter((l) => l.trim() !== '')
    expect(lines.every((l) => /^\[F:[A-Za-z0-9-]+\] /.test(l))).toBe(true)
    const ids = factIds(fs)
    expect(ids.size).toBe(lines.length)
    for (const id of ['P1', 'P1-price', 'A1', 'D1', 'POL-deposit', 'POL-booking', 'POL-credit']) expect(ids.has(id)).toBe(true)
  })

  it('shows no raw data tokens such as bank_wire', () => {
    const fs = build({ packageMentions: [BALI_3D], topics: ['price', 'cancellation'], dates: parseDates('30 December', TODAY) })
    const text = renderFactSheet(fs)
    expect(text).toMatch(/bank transfer or Wise/)
    expect(text).toMatch(/Physical difficulty: moderate to strenuous/)
    expect(text.split('\n').filter((l) => /\b[a-z]+_[a-z]+\b/.test(l))).toEqual([])
  })

  it('writes "for 2 people" when the pax was not given', () => {
    const text = renderFactSheet(build({ destinations: ['bromo'] }))
    expect(text).toContain('for 2 people')
  })

  it('does not write it when the pax is known', () => {
    const text = renderFactSheet(build({ destinations: ['bromo'], pax: 4 }))
    expect(text).not.toContain('for 2 people')
    expect(text).toContain('for 4 people')
  })
})

describe('legacyShortlinks', () => {
  it('returns the known jvto.me links of the customer link registry', () => {
    const links = legacyShortlinks()
    expect(links.length).toBeGreaterThan(0)
    expect(links).toContain('https://jvto.me/booking')
    expect(links.every((u) => /^https?:\/\//.test(u))).toBe(true)
  })
})

describe('real-question test 2026-12-10 (D2, T2)', () => {
  const lines = (fs: ReturnType<typeof build>): string[] => renderFactSheet(fs).split('\n')
  const datesOf = (text: string) => parseDates(text, TODAY)

  it('D2: a message that is not about choosing a tour gets one context package, no price lines and no package amounts', () => {
    const fs = build({ shopping: false, destinations: ['bromo', 'ijen'] })
    expect(fs.listMode).toBe(false)
    expect(fs.recommended).toHaveLength(1)
    expect(lines(fs).filter((l) => /^\[F:P\d+-(?:price|tiers)\]/.test(l))).toEqual([])
    expect(renderFactSheet(fs)).not.toMatch(/IDR 4,050,000/)
    const tierPrices = fs.recommended.flatMap((r) => r.pkg.tiers.map((t) => t.pricePerPerson))
    expect(fs.allowedAmounts.filter((a) => tierPrices.includes(a))).toEqual([])
  })

  it('D2: the package the customer named, or the one recommended earlier, stays the context package', () => {
    expect(slugsOf(build({ shopping: false, packageMentions: [IJEN_2D], origin: 'Surabaya' }))).toEqual([IJEN_2D])
    expect(slugsOf(build({ shopping: false, followUpSlugs: [SBY_BALI_3D, SBY_BALI_4D] }))).toEqual([SBY_BALI_3D, SBY_BALI_4D])
  })

  it('D2: a drop-off add-on price stays for a logistics question, the package price does not', () => {
    const fs = build({ shopping: false, packageMentions: [BALI_3D], addOnMentions: [{ area: 'LOVINA', direction: 'dropoff' }] })
    expect(lines(fs).some((l) => l.startsWith('[F:A1]'))).toBe(true)
    expect(fs.allowedAmounts).toContain(fs.addOns[0].unitPrice)
    expect(lines(fs).some((l) => l.startsWith('[F:P1-price]'))).toBe(false)
  })

  it('D2: no "not offered" pitch for a request that is not a tour choice; an out-of-scope place still is one', () => {
    expect(build({ shopping: false, origin: 'Surabaya', finish: 'Surabaya', days: 9 }).notOffered).toEqual([])
    expect(build({ shopping: false, outOfScope: ['komodo'] }).notOffered.map((n) => n.requested)).toEqual(['Komodo'])
  })

  it('D2: a tour shopper still gets prices and up to 3 packages', () => {
    const fs = build({ shopping: true, destinations: ['bromo', 'ijen'] })
    expect(fs.listMode).toBe(true)
    expect(fs.recommended).toHaveLength(3)
    expect(lines(fs).some((l) => l.startsWith('[F:P1-price]'))).toBe(true)
  })

  it('T2: date lines carry no internal wording the model could copy', () => {
    const text = renderFactSheet(build({ packageMentions: [BALI_3D], dates: datesOf('starting 20 January 2027'), dateRole: 'tour_start' }))
    expect(text).not.toMatch(/lead time is met|this does not confirm/i)
    expect(text).toMatch(/No closure is recorded for this date\./)
  })

  it('the website is on the sheet for the no-data pointer', () => {
    expect(build().websiteUrl).toBe('https://javavolcano-touroperator.com')
  })
})
