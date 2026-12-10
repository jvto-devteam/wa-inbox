import os from 'node:os'
import path from 'node:path'
import { promises as fsp } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadEkoSnapshot, resetEkoCache } from '@/lib/ekosistem/client'
import type { EkoSnapshot } from '@/lib/ekosistem/types'
import { parseTripPreferences } from '@/lib/bot/package-match'
import { extractTripPreferences } from '@/lib/bot/trip-preferences-extractor'
import { classifyAllTopics } from '@/lib/bot/multi-topic-classifier'
import type { TripBrief } from '@/lib/bot/types'
import {
  OUT_OF_SCOPE_DESTINATIONS,
  UNSUPPORTED_ORIGINS,
  buildTurnIntent,
  isPleasantryOnly,
  parsePaxVerified,
  tripBriefPatchFromIntent,
} from './intent'

vi.mock('@/lib/bot/trip-preferences-extractor', () => ({ extractTripPreferences: vi.fn() }))
vi.mock('@/lib/bot/multi-topic-classifier', () => ({ classifyAllTopics: vi.fn() }))

const FIXTURES = path.join(__dirname, '../../ekosistem/__fixtures__')
const SNAPSHOT_FILE = path.join(os.tmpdir(), `intent-snap-${process.pid}.json`)
const TODAY = '2026-12-10'

let snap: EkoSnapshot

beforeAll(async () => {
  resetEkoCache()
  snap = await loadEkoSnapshot({ dir: FIXTURES, snapshotFile: SNAPSHOT_FILE })
})
afterAll(async () => {
  await fsp.rm(SNAPSHOT_FILE, { force: true })
})

// The LLM extractor is mocked to what its own regex fallback returns, so the tests pin our code, not the model.
beforeEach(() => {
  vi.mocked(extractTripPreferences).mockImplementation(async (message) => ({
    preferences: parseTripPreferences(message),
    source: 'regex_fallback',
  }))
  vi.mocked(classifyAllTopics).mockResolvedValue([])
})

const intentOf = (inboundText: string, tripBrief: TripBrief = {}) =>
  buildTurnIntent({ inboundText, tripBrief, snapshot: snap, today: TODAY })

describe('parsePaxVerified', () => {
  it.each([
    ['Just me and my wife', 2],
    ['just me', 1],
    ['kami berlima', 5],
    ['kami ber-6', 6],
    ['kami ber 6', 6],
    ['berdua', 2],
    ['family of 4', 4],
    ['4 adults', 4],
    ['me and my husband and 2 kids', 4],
    ['how much for 4?', 4],
    ['we are a couple', 2],
    ['party of four', 4],
    ['solo traveller', 1],
    ['a group of 12', 12],
    ['Bromo tour for 2.', 2],
    ['We are 4.', 4],
    ['We are 2 adults and 2 kids', 4],
    ['3 adults, 1 child', 4],
    ["I'm travelling alone with my wife", 2],
    ["I'm travelling alone", 1],
  ])('%s -> %s', (text, expected) => {
    expect(parsePaxVerified(text)).toBe(expected)
  })

  it.each([
    ['Is it open for 2 days?'],
    ['Can we go for 3 nights'],
    ['arriving for 5 January'],
    ['What time do you pick us up?'],
    ['pick up from Solo'],
    ['the budget is for 2.5 million'],
    ['Pick up at 10.30'],
    ['I want to go to Bromo'],
  ])('does not invent pax from %s', (text) => {
    expect(parsePaxVerified(text)).toBeNull()
  })
})

describe('buildTurnIntent: trip basics', () => {
  it('reads origin, days, pax and destination from an Indonesian message', async () => {
    const intent = await intentOf('Kak, Bromo saja 2 hari 1 malam dari Surabaya, kami ber-6')
    expect(intent.origin).toBe('Surabaya')
    expect(intent.days).toBe(2)
    expect(intent.pax).toBe(6)
    expect(intent.destinations).toEqual(['bromo'])
    expect(intent.onlyListedDestinations).toBe(true)
  })

  it('treats "Just me and my wife" as 2 even if the extractor said 1', async () => {
    vi.mocked(extractTripPreferences).mockResolvedValue({
      preferences: { origin: null, dayCount: null, finishCity: null, pax: 1 },
      source: 'llm',
    })
    expect((await intentOf('Just me and my wife, Bromo please')).pax).toBe(2)
  })

  it('falls back to the extractor pax, then to the trip brief', async () => {
    vi.mocked(extractTripPreferences).mockResolvedValue({
      preferences: { origin: null, dayCount: null, finishCity: null, pax: 3 },
      source: 'llm',
    })
    expect((await intentOf('hello')).pax).toBe(3)
    vi.mocked(extractTripPreferences).mockResolvedValue({
      preferences: { origin: null, dayCount: null, finishCity: null, pax: null },
      source: 'llm',
    })
    expect((await intentOf('hello', { pax: 5 })).pax).toBe(5)
  })

  it('uses the trip brief for origin, finish, days and pax when the message does not say them', async () => {
    const intent = await intentOf('is it hard?', { origin: 'Surabaya', finishCity: 'Bali', dayCount: 3, pax: 4 })
    expect(intent).toMatchObject({ origin: 'Surabaya', finish: 'Bali', days: 3, pax: 4 })
  })

  it('lets the message win over the trip brief', async () => {
    const intent = await intentOf('3 days from Bali', { origin: 'Surabaya', finishCity: 'Surabaya', dayCount: 2 })
    expect(intent).toMatchObject({ origin: 'Bali', finish: 'Surabaya', days: 3 })
  })

  it('passes the model to the LLM helpers and puts the topics in the intent', async () => {
    vi.mocked(classifyAllTopics).mockResolvedValue(['payment', 'blue_fire'])
    const intent = await buildTurnIntent({ inboundText: 'deposit?', tripBrief: {}, snapshot: snap, today: TODAY, model: 'm-x' })
    expect(intent.topics).toEqual(['payment', 'blue_fire'])
    expect(vi.mocked(classifyAllTopics)).toHaveBeenCalledWith('deposit?', 'm-x')
    expect(vi.mocked(extractTripPreferences).mock.lastCall?.[1]).toBe('m-x')
  })
})

describe('buildTurnIntent: finish', () => {
  it.each([
    ['3 days from Bali, finish in Surabaya', 'Bali', 'Surabaya'],
    ['start Surabaya end Bali', 'Surabaya', 'Bali'],
    ['drop off at Ubud after the tour', null, 'Bali'],
    ['selesai di Surabaya', null, 'Surabaya'],
    ['start in Surabaya, ending at Surabaya airport', 'Surabaya', 'Surabaya'],
  ])('%s', async (text, origin, finish) => {
    const intent = await intentOf(text)
    expect(intent.origin).toBe(origin)
    expect(intent.finish).toBe(finish)
  })

  it('an explicit finish beats the extractor and the brief', async () => {
    vi.mocked(extractTripPreferences).mockResolvedValue({
      preferences: { origin: null, dayCount: null, finishCity: 'bali', pax: null },
      source: 'llm',
    })
    expect((await intentOf('we will finish in Surabaya', { finishCity: 'Bali' })).finish).toBe('Surabaya')
  })
})

describe('buildTurnIntent: origin position vs destination position', () => {
  it('Jember is an unsupported origin, not an origin, and the finish is Bali', async () => {
    const intent = await intentOf('from Jember with drop off at the harbour to Bali')
    expect(intent.unsupportedOrigin).toBe('Jember')
    expect(intent.origin).toBeNull()
    expect(intent.finish).toBe('Bali')
  })

  it('Komodo as a destination is out of scope', async () => {
    const intent = await intentOf('Komodo tour for 2')
    expect(intent.outOfScope).toEqual(['komodo'])
    expect(intent.unsupportedOrigin).toBeNull()
    expect(intent.pax).toBe(2)
  })

  it('Yogyakarta in origin position is only an unsupported origin, never out of scope', async () => {
    const intent = await intentOf('from Yogyakarta to Bromo')
    expect(intent.unsupportedOrigin).toBe('Yogyakarta')
    expect(intent.outOfScope).toEqual([])
    expect(intent.destinations).toEqual(['bromo'])
  })

  it('Yogyakarta in destination position is out of scope', async () => {
    const intent = await intentOf('Can we visit Yogyakarta after Bromo?')
    expect(intent.outOfScope).toEqual(['yogyakarta'])
    expect(intent.unsupportedOrigin).toBeNull()
  })

  it('a Bali area in origin position means origin Bali', async () => {
    const intent = await intentOf('pick us up from Canggu')
    expect(intent.origin).toBe('Bali')
    expect(intent.unsupportedOrigin).toBeNull()
  })

  it.each([['Padangbai'], ['Padang Bai'], ['Uluwatu'], ['Ubud'], ['Seminyak']])('%s is a Bali origin', async (area) => {
    const intent = await intentOf(`we start from ${area}`)
    expect(intent.origin).toBe('Bali')
    expect(intent.unsupportedOrigin).toBeNull()
  })

  it('Lombok in origin position is an unsupported origin', async () => {
    const intent = await intentOf('from Lombok')
    expect(intent.unsupportedOrigin).toBe('Lombok')
    expect(intent.outOfScope).toEqual([])
  })

  it('a message-level unsupported origin is not hidden by the trip brief origin', async () => {
    const intent = await intentOf('actually we start from Banyuwangi', { origin: 'Surabaya' })
    expect(intent.unsupportedOrigin).toBe('Banyuwangi')
    expect(intent.origin).toBeNull()
  })

  it('a Malang mention in origin position is not a destination', async () => {
    const intent = await intentOf('pick up from Malang for Bromo')
    expect(intent.unsupportedOrigin).toBe('Malang')
    expect(intent.destinations).toEqual(['bromo'])
  })

  it('reads the form-style "Start / Pick-up: Yogyakarta" as an unsupported origin', async () => {
    const intent = await intentOf('Start / Pick-up: Yogyakarta')
    expect(intent.unsupportedOrigin).toBe('Yogyakarta')
    expect(intent.outOfScope).toEqual([])
  })

  it('Yogyakarta after "to" is out of scope even when the start is Surabaya', async () => {
    const intent = await intentOf('from Surabaya to Yogyakarta')
    expect(intent).toMatchObject({ origin: 'Surabaya', unsupportedOrigin: null, outOfScope: ['yogyakarta'] })
  })

  it('exports the lists with the right membership', () => {
    for (const city of ['bandung', 'surakarta', 'jember', 'banyuwangi', 'probolinggo', 'lombok', 'yogyakarta', 'malang']) {
      expect(UNSUPPORTED_ORIGINS).toContain(city)
    }
    for (const area of ['canggu', 'padangbai', 'padang bai']) expect(UNSUPPORTED_ORIGINS).not.toContain(area)
    for (const place of ['komodo', 'labuan bajo', 'lombok', 'rinjani', 'gili', 'nusa penida', 'borobudur', 'prambanan', 'yogyakarta', 'raja ampat']) {
      expect(OUT_OF_SCOPE_DESTINATIONS).toContain(place)
    }
  })
})

describe('buildTurnIntent: destinations', () => {
  it('"Ijen only, no Bromo, no waterfall"', async () => {
    const intent = await intentOf('Ijen only, no Bromo, no waterfall')
    expect(intent.destinations).toEqual(['ijen'])
    expect(intent.onlyListedDestinations).toBe(true)
    expect(intent.excludedDestinations).toContain('bromo')
    expect(intent.excludedDestinations).toContain('madakaripura')
  })

  it('a list of exclusions covers every item in the list', async () => {
    const intent = await intentOf('Ijen please, but no Bromo or Madakaripura')
    expect(intent.destinations).toEqual(['ijen'])
    expect(intent.excludedDestinations).toEqual(['bromo', 'madakaripura'])
  })

  it('maps blue fire to Ijen and waterfall to the waterfalls', async () => {
    const intent = await intentOf('we want the blue fire and a waterfall')
    expect(intent.destinations).toEqual(expect.arrayContaining(['ijen', 'madakaripura', 'tumpak sewu']))
  })

  it('"only" without a destination is not onlyListedDestinations', async () => {
    expect((await intentOf('only 2 of us, Bromo and Ijen')).onlyListedDestinations).toBe(false)
  })

  it('"just me and my wife" does not turn on only-listed', async () => {
    expect((await intentOf('Just me and my wife, Bromo and Ijen')).onlyListedDestinations).toBe(false)
  })
})

describe('buildTurnIntent: dates', () => {
  it('"starting 30 December" is a tour start date', async () => {
    const intent = await intentOf('starting 30 December')
    expect(intent.dates).toEqual([{ raw: '30 December', iso: '2026-12-30' }])
    expect(intent.dateRole).toBe('tour_start')
  })

  it('"climb Ijen on Friday 1 January" is the Ijen climb date', async () => {
    const intent = await intentOf('We want to climb Ijen on Friday 1 January')
    expect(intent.dates[0]?.iso).toBe('2027-01-01')
    expect(intent.dateRole).toBe('ijen_climb')
  })

  it('a bare date has an unknown role, no date has an unknown role', async () => {
    expect((await intentOf('30 December for Bromo')).dateRole).toBe('unknown')
    const none = await intentOf('what is included?')
    expect(none.dates).toEqual([])
    expect(none.dateRole).toBe('unknown')
  })

  it('conflicting cues in one message stay unknown', async () => {
    const intent = await intentOf('starting 30 December and we climb Ijen on 1 January')
    expect(intent.dateRole).toBe('unknown')
  })
})

describe('buildTurnIntent: questions', () => {
  it('splits a numbered list into one question each', async () => {
    const intent = await intentOf('Three questions: 1) How much is Bromo for 4? 2) Is pickup included? 3) Can we stop in Malang?')
    expect(intent.questions).toHaveLength(3)
    expect(intent.questions[1]).toBe('Is pickup included?')
  })

  it('splits "1." numbering on separate lines', async () => {
    const intent = await intentOf('Hi\n1. price for 4\n2. what time is pickup\n3. is lunch included')
    expect(intent.questions).toEqual(['price for 4', 'what time is pickup', 'is lunch included'])
  })

  it('splits on question marks and ignores plain statements', async () => {
    const intent = await intentOf('Hi! We are 4 people from Surabaya. How much is Bromo 2D1N? Is pickup included? Thanks')
    expect(intent.questions).toEqual(['How much is Bromo 2D1N?', 'Is pickup included?'])
  })

  it('when no question is detected the whole message is the question', async () => {
    expect((await intentOf('  We want Bromo for 4 people  ')).questions).toEqual(['We want Bromo for 4 people'])
  })

  it('keeps a decimal as part of one question', async () => {
    const intent = await intentOf('Is a 2.5 hour drive normal?')
    expect(intent.questions).toEqual(['Is a 2.5 hour drive normal?'])
  })
})

describe('buildTurnIntent: follow-ups and package mentions', () => {
  it('"how much for 4?" carries the last recommended packages', async () => {
    const intent = await intentOf('how much for 4?', { lastRecommendedSlugs: ['a', 'b'] })
    expect(intent.followUpSlugs).toEqual(['a', 'b'])
    expect(intent.pax).toBe(4)
  })

  it('no previous recommendation, no follow-up slugs', async () => {
    expect((await intentOf('how much for 4?')).followUpSlugs).toEqual([])
  })

  it('finds a package by its name or its slug', async () => {
    const byName = await intentOf('I like the 2 Day Kawah Ijen Expedition from Surabaya')
    expect(byName.packageMentions).toEqual(['tours/from-surabaya/ijen-2d1n'])
    const bySlug = await intentOf('what about bromo-ijen-3d2n?')
    expect(bySlug.packageMentions).toEqual(['tours/from-bali/bromo-ijen-3d2n'])
  })

  it('a destination word alone is not a package mention', async () => {
    expect((await intentOf('Bromo saja 2 hari')).packageMentions).toEqual([])
  })
})

describe('buildTurnIntent: add-on mentions', () => {
  it('drop-off at a villa in Uluwatu after the tour', async () => {
    const intent = await intentOf('drop us at our villa in Uluwatu after the tour')
    expect(intent.addOnMentions).toEqual([{ area: 'ULUWATU', direction: 'dropoff' }])
  })

  it('pick up from Uluwatu', async () => {
    expect((await intentOf('pick us up from Uluwatu')).addOnMentions).toEqual([{ area: 'ULUWATU', direction: 'pickup' }])
  })

  it('Indonesian pick up and drop together is both', async () => {
    expect((await intentOf('jemput dan antar ke vila kami di Uluwatu')).addOnMentions).toEqual([
      { area: 'ULUWATU', direction: 'both' },
    ])
  })

  it('an area without a direction word is unknown', async () => {
    expect((await intentOf('is Ubud possible?')).addOnMentions).toEqual([{ area: 'UBUD', direction: 'unknown' }])
  })

  it('maps spelling variants to the snapshot destination', async () => {
    expect((await intentOf('drop us at Padang Bai')).addOnMentions).toEqual([{ area: 'PADANGBAY', direction: 'dropoff' }])
  })

  it('the same area in two clauses with different directions merges to both', async () => {
    const intent = await intentOf('Pick us up from Ubud. Then drop us back in Ubud.')
    expect(intent.addOnMentions).toEqual([{ area: 'UBUD', direction: 'both' }])
  })

  it.each([
    ['Pick up from Surabaya airport and drop us at our villa in Ubud', [['UBUD', 'dropoff']]],
    ['Pick up in Surabaya, drop off at Canggu and Ubud', [['CANGGU', 'dropoff'], ['UBUD', 'dropoff']]],
    ['Please pick us up from Malang and drop us at Ubud villa', [['UBUD', 'dropoff']]],
    ['drop us at Ubud and pick us up at Uluwatu', [['UBUD', 'dropoff'], ['ULUWATU', 'pickup']]],
    ['pick us up and drop us at Ubud', [['UBUD', 'both']]],
    ['Uluwatu please, drop off after the tour', [['ULUWATU', 'dropoff']]],
  ] as Array<[string, Array<[string, string]>]>)('direction is per area: %s', async (text, expected) => {
    expect((await intentOf(text)).addOnMentions).toEqual(expected.map(([area, direction]) => ({ area, direction })))
  })

  it('no Bali area, no add-on mention', async () => {
    expect((await intentOf('from Surabaya to Bromo')).addOnMentions).toEqual([])
  })
})

describe('tripBriefPatchFromIntent', () => {
  it('only carries what the message established', async () => {
    const patch = tripBriefPatchFromIntent(await intentOf('Kak, Bromo saja 2 hari 1 malam dari Surabaya, kami ber-6'))
    expect(patch).toEqual({ origin: 'Surabaya', dayCount: 2, pax: 6, requestedTokens: ['bromo'] })
  })

  it('does not wipe the brief with nulls', async () => {
    expect(tripBriefPatchFromIntent(await intentOf('is it hard?'))).toEqual({})
  })

  it('an unsupported origin does not write an origin', async () => {
    const patch = tripBriefPatchFromIntent(await intentOf('from Jember with drop off at the harbour to Bali'))
    expect(patch).toEqual({ finishCity: 'Bali' })
  })
})

describe('isPleasantryOnly (I7)', () => {
  it('a greeting, thanks or ok with nothing else is a pleasantry', () => {
    for (const text of ['Hi', 'Hello!', 'Thanks!', 'Thank you so much!', 'Ok great, thanks', 'Good morning', 'hi there 🙏', 'Terima kasih']) {
      expect(isPleasantryOnly(text), text).toBe(true)
    }
  })

  it('a question, a constraint or any other word is not', () => {
    for (const text of ['Hi?', 'Hi, how much is Bromo?', 'Thanks, we are 4 people', 'Ok, Bali please', 'Yes', 'Thanks! What about Ijen', '', '🙏']) {
      expect(isPleasantryOnly(text), text).toBe(false)
    }
  })
})

describe('buildTurnIntent: conversation history (T1)', () => {
  type Turn = { role: 'user' | 'assistant'; content: string }
  const withHistory = (inboundText: string, history: Turn[], tripBrief: TripBrief = {}) =>
    buildTurnIntent({ inboundText, tripBrief, snapshot: snap, today: TODAY, history })

  it('fills origin, days, pax, dates and destinations from what the customer said earlier', async () => {
    const intent = await withHistory('Is breakfast included?', [
      { role: 'user', content: 'Hello, we are 3 friends, starting from Surabaya on 5 November, 4 days, Bromo and Ijen.' },
      { role: 'assistant', content: 'Thanks, noted.' },
    ])
    expect(intent).toMatchObject({ origin: 'Surabaya', pax: 3, days: 4, destinations: ['bromo', 'ijen'] })
    expect(intent.dates.map((d) => d.iso)).toEqual(['2027-11-05'])
  })

  it('the current message beats the history, the history beats the trip brief', async () => {
    const history: Turn[] = [{ role: 'user', content: 'Can you pick us up in Surabaya? We are 4 people.' }]
    expect((await withHistory('What about from Bali instead?', history)).origin).toBe('Bali')
    expect(await withHistory('Is the hotel nice?', history, { origin: 'Bali', pax: 2 })).toMatchObject({ origin: 'Surabaya', pax: 4 })
  })

  it('the newest message that says something wins', async () => {
    const intent = await withHistory('ok and the hotel?', [
      { role: 'user', content: 'We start from Bali.' },
      { role: 'user', content: 'Sorry, change of plan: we start from Surabaya.' },
    ])
    expect(intent.origin).toBe('Surabaya')
  })

  it('never reads trip facts or packages from the replies of JVTO (bot or staff)', async () => {
    const intent = await withHistory('Is breakfast included?', [
      { role: 'assistant', content: '• *3 Day Bromo & Ijen Volcano Discovery from Bali* · Rp4.050.000 per person for 2 people' },
    ])
    expect(intent).toMatchObject({ origin: null, pax: null, packageMentions: [] })
  })

  it('a package the customer named earlier is still the package', async () => {
    const intent = await withHistory('how much for 4?', [{ role: 'user', content: 'We like the 2 Day Kawah Ijen Expedition from Surabaya.' }])
    expect(intent.packageMentions).toEqual(['tours/from-surabaya/ijen-2d1n'])
  })
})

describe('buildTurnIntent: tour shopping (D2)', () => {
  it.each([
    'How much is the Bromo tour?',
    'Which tours do you have from Surabaya?',
    'Can you recommend a 3 day trip?',
    'We are 4 people from Surabaya and want to visit Bromo and Ijen in May.',
    'Is the 3 day tour available on 12 March?',
    'Can you share options and pricing?',
    'What is the difference between the 3 day and the 4 day tour?',
    'Is it possible to do Ijen, Bromo and Tumpak Sewu waterfall?',
    "We don't want to go to Ijen. What would the program look like then?",
    'Is the price per pax around 1 million?',
  ])('"%s" is shopping for a tour', async (text) => {
    expect((await intentOf(text)).shopping).toBe(true)
  })

  it.each([
    'What is the weather like at Bromo in July?',
    'Can we pay by credit card?',
    'Can I get a refund if Ijen is closed?',
    'How much luggage can we bring?',
    'Do you provide headlamps?',
    'What should we wear for Ijen?',
    'Where is the pickup point in Surabaya?',
    'Does the jeep cost extra?',
    'What payment options do you have?',
    'We want to see the blue fire, what time do we start?',
    'Our guide mentioned a partial refund because both volcanoes were closed; what is this price about?',
    'Can we see the blue fire at Ijen?',
    "How's the weather there? We're hoping the sky is clear for the sunrise. We're so excited about going to Bromo!",
    'We would like to ask for a refund of 50 each. We could not do both the Ijen and Bromo tours.',
  ])('"%s" is not shopping', async (text) => {
    expect((await intentOf(text)).shopping).toBe(false)
  })
})
