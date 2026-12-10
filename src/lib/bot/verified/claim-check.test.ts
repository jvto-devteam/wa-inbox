import os from 'node:os'
import path from 'node:path'
import { promises as fsp } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadEkoSnapshot, resetEkoCache } from '@/lib/ekosistem/client'
import { parseDates } from '@/lib/ekosistem/dates'
import type { EkoSnapshot, KnowledgeDoc } from '@/lib/ekosistem/types'
import { callLLM } from '@/lib/bot/llm'
import {
  checkAttribution,
  checkDeterministic,
  checkInclusions,
  checkPolicies,
  sourceSentenceFor,
  splitTagged,
  type ClaimFinding,
  type ClaimKind,
} from './claim-check'
import { buildFactSheet, type FactSheet } from './fact-sheet'
import type { TurnIntent } from './intent'

// The checker is code only: no model checks a reply (spec 5.7, owner decision 2026-12-10).
vi.mock('@/lib/bot/llm', () => ({ callLLM: vi.fn() }))

const FIXTURES = path.join(__dirname, '../../ekosistem/__fixtures__')
const SNAPSHOT_FILE = path.join(os.tmpdir(), `claim-check-snap-${process.pid}.json`)
const TODAY = '2026-12-10'

const BALI_3D = 'tours/from-bali/bromo-ijen-3d2n'
const IJEN_2D = 'tours/from-surabaya/ijen-2d1n'
const BALI_3D_NAME = '3 Day Bromo & Ijen Volcano Discovery from Bali'
const BALI_URL = 'https://javavolcano-touroperator.com/tours/from-bali/bromo-ijen-3d2n'

let snap: EkoSnapshot
let bromoCold: KnowledgeDoc & { ref: string }

beforeAll(async () => {
  resetEkoCache()
  snap = await loadEkoSnapshot({ dir: FIXTURES, snapshotFile: SNAPSHOT_FILE })
  const doc = snap.knowledge.find((d) => d.id.startsWith('eko_destination:mount-bromo:') && d.id.endsWith(':how-cold-what-to-bring'))
  if (!doc) throw new Error('fixture lacks the Bromo how-cold answer block')
  // numberKnowledge puts the question in front of the answer for destination docs.
  bromoCold = { ...doc, text: `${doc.title}\n${doc.text}`, ref: 'K:1' }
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
const noKnowledge: Array<KnowledgeDoc & { ref: string }> = []
const factSheet = (over: Partial<TurnIntent> = {}, knowledge = noKnowledge): FactSheet =>
  buildFactSheet(intent(over), snap, { extraUrls: [], knowledge }, TODAY)

const OPTS = { questionCount: 1, packageLines: 0 }
const det = (reply: string, fs: FactSheet): ClaimFinding[] => checkDeterministic(reply, fs, OPTS)
const kindsOf = (findings: ClaimFinding[]): ClaimKind[] => findings.map((f) => f.kind)

const baliFs = () => factSheet({ packageMentions: [BALI_3D] }) // 2 people assumed
const baliPax4 = () => factSheet({ packageMentions: [BALI_3D], pax: 4 })
const baliUluwatu = () => factSheet({ packageMentions: [BALI_3D], pax: 4, addOnMentions: [{ area: 'uluwatu', direction: 'dropoff' }] })
const ijenFs = () => factSheet({ packageMentions: [IJEN_2D], origin: 'Surabaya' })

describe('checkDeterministic: dates', () => {
  const climbFs = () => factSheet({ dates: parseDates('1 January 2027', TODAY), dateRole: 'ijen_climb', destinations: ['ijen'] })

  it('a climb date that is closed (first Friday) called fine, with a wrong weekday, is a date finding', () => {
    const findings = det('Friday 1 January 2027 is fine — that day is a Saturday.', climbFs())
    expect(findings.filter((f) => f.kind === 'date').map((f) => f.verdict)).toContain('contradicted')
  })

  it('the weekday alone is checked', () => {
    expect(kindsOf(det('Saturday 1 January 2027 works for the climb.', climbFs()))).toContain('date')
  })

  it('a Bali 3D2N tour STARTING 1 January 2027 is fine (the Ijen climb is 3 January)', () => {
    const fs = factSheet({ packageMentions: [BALI_3D], dates: parseDates('1 January 2027', TODAY), dateRole: 'tour_start' })
    expect(det(`Starting 1 January 2027 is fine for the ${BALI_3D_NAME}.`, fs)).toEqual([])
    expect(det('Starting 1 January 2027 is fine.', fs)).toEqual([])
  })

  it('a tour start whose Ijen climb day is closed cannot be called fine', () => {
    // Day 3 of the Bali 3D2N tour is the climb: start 30 Dec 2026 climbs on Friday 1 Jan 2027 (first Friday, Rijik).
    const fs = factSheet({ packageMentions: [BALI_3D], dates: parseDates('30 December 2026', TODAY), dateRole: 'tour_start' })
    expect(det(`Starting 30 December 2026 is fine for the ${BALI_3D_NAME}.`, fs).map((f) => f.kind)).toContain('date')
  })

  it('an open claim for a date the sheet does not know is unsupported, a weaker "fine" is not flagged', () => {
    const fs = factSheet({ packageMentions: [BALI_3D] })
    const open = det('Ijen is open on 12 February 2027.', fs).find((f) => f.kind === 'date')
    expect(open?.verdict).toBe('unsupported')
  })
})

describe('checkDeterministic: amounts', () => {
  it('an amount that is no fact and no derivation is an amount finding', () => {
    const findings = det("It's Rp5.123.000 per person for 2 people.", baliFs())
    expect(findings).toContainEqual(expect.objectContaining({ kind: 'amount', amount: 5123000, verdict: 'contradicted' }))
  })

  it('6.000.000 is a legitimate derivation (4 x 1.500.000), so it is not flagged', () => {
    const fs = factSheet({ packageMentions: [BALI_3D] })
    fs.allowedAmounts = [...fs.allowedAmounts, 1500000]
    expect(kindsOf(det('The total is Rp6.000.000.', fs))).not.toContain('amount')
  })

  it('another tier price said for 2 people (referencePax 2) is wrong_tier', () => {
    const findings = det('It is from Rp2.850.000 per person.', baliFs())
    expect(findings).toContainEqual(expect.objectContaining({ kind: 'wrong_tier', amount: 2850000 }))
    expect(kindsOf(det('It is from Rp2.850.000 per person for 2 people.', baliFs()))).toContain('wrong_tier')
  })

  it('the same tier price with its own group size is fine', () => {
    expect(det("For 11 or more people it's Rp2.850.000.", baliFs())).toEqual([])
    expect(det('For 12 people it is Rp2.850.000 per person.', baliFs())).toEqual([])
  })

  it('the quoted tier price for the quoted pax is not wrong_tier', () => {
    expect(det('For 2 people it is Rp4.050.000 per person.', baliFs())).toEqual([])
  })

  it('deposit, add-on, subtotal and total of a 4-person quote are never wrong_tier', () => {
    const fs = baliPax4()
    // 20% deposit of the 14.200.000 subtotal, the 4-5 people tier, the total
    expect(det('For 4 people it is Rp3.550.000 per person, Rp14.200.000 in total, with a Rp2.840.000 deposit.', fs)).toEqual([])
    const withAddOn = baliUluwatu()
    expect(
      det('The Uluwatu drop-off is Rp1.300.000, so the total is Rp15.500.000 and the deposit Rp3.100.000.', withAddOn),
    ).toEqual([])
  })

  it('a price range quoted from knowledge is fine when both ends are stated exactly; a derived multiple is not', () => {
    const fs = baliFs()
    fs.exactOnlyAmounts = [250000, 350000]
    expect(det('Horse riding is Rp250.000–350.000.', fs)).toEqual([])
    expect(det('Horse riding is Rp250.000.', fs)).toEqual([])
    const derived = det('For 16 riders it is Rp4.000.000.', fs)
    expect(derived).toContainEqual(expect.objectContaining({ kind: 'amount', amount: 4000000 }))
  })

  it('an assumed pax needs "for 2 people" next to a per-person price', () => {
    expect(kindsOf(det('The tour is Rp4.050.000 per person.', baliFs()))).toContain('pax_assumption')
    expect(kindsOf(det('The tour is Rp4.050.000 per person for 2 people.', baliFs()))).not.toContain('pax_assumption')
    expect(kindsOf(det('The tour is Rp4.050.000 per person for two people.', baliFs()))).not.toContain('pax_assumption')
    expect(kindsOf(det('For 2 people the tour is Rp4.050.000 per person.', baliFs()))).not.toContain('pax_assumption')
    // a known pax needs no such words
    expect(kindsOf(det('The tour is Rp3.550.000 per person for 4 people.', baliPax4()))).not.toContain('pax_assumption')
  })

  it('an exact-only amount (an exclusion row) with "per person" is not a package price: no pax_assumption', () => {
    const fs = baliFs()
    expect(fs.exactOnlyAmounts).toContain(500000)
    const row = fs.inclusionRows.find((r) => r.label === 'Personal Expenses')
    expect(row).toBeDefined()
    const sentence = `Carry at least IDR 500,000 per person for personal expenses {F:${row?.id}}.`
    expect(det(sentence, fs)).toEqual([])
    expect(kindsOf(det('It is Rp4.050.000 per person {F:P1-price}.', fs))).toContain('pax_assumption')
  })
})

describe('checkDeterministic: language, questions, urls, prohibited, discount, guarantee', () => {
  it('an Indonesian reply is a language finding; an English one is not', () => {
    expect(kindsOf(det('Harga untuk orang yang bisa ikut tidak berubah.', baliFs()))).toContain('language')
    expect(kindsOf(det('The price does not change.', baliFs()))).not.toContain('language')
  })

  it('data-collecting questions are findings', () => {
    expect(kindsOf(det('How many people are travelling?', baliFs()))).toContain('data_question')
    expect(kindsOf(det('What dates are you planning?', baliFs()))).toContain('data_question')
    expect(kindsOf(det('Berapa orang yang ikut?', baliFs()))).toContain('data_question')
    expect(kindsOf(det('Would you like the Ijen option?', baliFs()))).not.toContain('data_question')
  })

  it('a link outside allowedUrls is a url finding; a fact-sheet link is not', () => {
    expect(kindsOf(det('Book at https://example.com/tour now.', baliFs()))).toContain('url')
    expect(kindsOf(det(`You can book here: ${BALI_URL}.`, baliFs()))).not.toContain('url')
    expect(kindsOf(det(`You can book here: ${BALI_URL}/`, baliFs()))).not.toContain('url')
  })

  it('a phrase from prohibitedWording is a finding', () => {
    expect(kindsOf(det('Our expert team will look after you.', baliFs()))).toContain('prohibited')
    expect(kindsOf(det('A local guide looks after you.', baliFs()))).not.toContain('prohibited')
  })

  it('a discount outside the group benefit is a finding', () => {
    expect(kindsOf(det('I can give you a 50% discount.', baliFs()))).toContain('discount')
    expect(kindsOf(det('There is no discount on this tour.', baliFs()))).not.toContain('discount')
  })

  it('a guarantee for blue fire, weather or the crater is a finding', () => {
    expect(kindsOf(det('You will definitely see the blue fire.', baliFs()))).toContain('guarantee')
    expect(kindsOf(det('We cannot guarantee the blue fire.', baliFs()))).not.toContain('guarantee')
  })
})

describe('checkDeterministic: current status, packages, routes, hotels, vehicles, pickup', () => {
  it('a "will be open" / "currently closed" / "open right now" claim is unsupported', () => {
    for (const reply of ['The crater will definitely be open on 12 February.', 'Ijen is currently closed.', 'Bromo is open right now.']) {
      const f = det(reply, baliFs()).find((x) => x.kind === 'current_status')
      expect(f?.verdict, reply).toBe('unsupported')
    }
    expect(kindsOf(det('Bromo is a volcano in East Java.', baliFs()))).not.toContain('current_status')
  })

  it('a package name that is not an official candidate name is a package finding', () => {
    expect(kindsOf(det('Try the 4 Day Bromo, Ijen & Madakaripura from Surabaya to Bali.', baliFs()))).toContain('package')
    expect(kindsOf(det(`Try the ${BALI_3D_NAME}.`, baliFs()))).not.toContain('package')
    expect(kindsOf(det(`Try the *${BALI_3D_NAME}*.`, baliFs()))).not.toContain('package')
  })

  it('the end city of a named package must match the data', () => {
    const wrong = det(`The ${BALI_3D_NAME}, which ends in Surabaya.`, baliFs())
    expect(wrong).toContainEqual(expect.objectContaining({ kind: 'route', verdict: 'contradicted' }))
    expect(kindsOf(det(`The ${BALI_3D_NAME} ends in Bali.`, baliFs()))).not.toContain('route')
  })

  it('a hotel that is not in the package accommodation plan is contradicted', () => {
    const wrong = det("You'll stay at Artotel Cabin Bromo.", baliFs())
    expect(wrong).toContainEqual(expect.objectContaining({ kind: 'hotel', verdict: 'contradicted' }))
    expect(kindsOf(det("You'll stay at Joglo Kecombrang Bromo on night 1.", baliFs()))).not.toContain('hotel')
    expect(kindsOf(det('Drop-off to your hotel in Ubud is a paid add-on.', baliFs()))).not.toContain('hotel')
  })

  it('the vehicle must match the group size rule', () => {
    expect(det("For 5 guests you'll travel in an MPV.", baliFs())).toContainEqual(expect.objectContaining({ kind: 'vehicle', verdict: 'contradicted' }))
    expect(kindsOf(det("For 5 guests you'll travel in a Toyota Hiace.", baliFs()))).not.toContain('vehicle')
    expect(kindsOf(det('For 2 guests it is an MPV.', baliFs()))).not.toContain('vehicle')
  })

  it('the pick-up time must match the package start time', () => {
    expect(det('Pick-up is at 06:00.', baliFs())).toContainEqual(expect.objectContaining({ kind: 'pickup_time', verdict: 'contradicted' }))
    expect(kindsOf(det('Pick-up is at 08:00.', baliFs()))).not.toContain('pickup_time')
    expect(kindsOf(det('Pick-up is at 8 am.', baliFs()))).not.toContain('pickup_time')
  })
})

describe('checkDeterministic: a correct reply and length', () => {
  it('a correct reply (price, package name, link from the sheet) has no findings', () => {
    const reply = `The ${BALI_3D_NAME} is *Rp4.050.000* per person for 2 people {F:P1-price}. You can book here: ${BALI_URL} {F:P1}`
    expect(det(reply, baliFs())).toEqual([])
  })

  it('a reply over the persona length is a length finding', () => {
    const long = 'One thing. Two things. Three things. Four things.'
    expect(kindsOf(det(long, baliFs()))).toContain('length')
  })
})

describe('checkInclusions', () => {
  const inc = (reply: string, fs: FactSheet) => checkInclusions(reply, fs)

  it('true inclusions are not findings', () => {
    expect(inc('The ferry and the Bromo jeep are included.', baliFs())).toEqual([])
    expect(inc('Travel insurance is not included.', baliFs())).toEqual([])
  })

  it('an excluded item called included is contradicted', () => {
    expect(inc('Travel insurance is included.', baliFs())).toContainEqual(expect.objectContaining({ kind: 'inclusion', verdict: 'contradicted' }))
    expect(inc('Tips are included.', baliFs())).toContainEqual(expect.objectContaining({ kind: 'inclusion', verdict: 'contradicted' }))
  })

  it('an included item called extra is contradicted', () => {
    expect(inc('The gas mask costs extra.', baliFs())).toContainEqual(expect.objectContaining({ kind: 'inclusion', verdict: 'contradicted' }))
  })

  it('Bali drop-off to an area is a paid add-on, so "included" is contradicted; pick-up never is an add-on', () => {
    const fs = baliUluwatu()
    expect(inc('Pick-up and drop-off at your Uluwatu villa are included.', fs)).toContainEqual(
      expect.objectContaining({ kind: 'inclusion', verdict: 'contradicted' }),
    )
    expect(inc('Pick-up at your Bali hotel is included.', fs)).toEqual([])
    expect(inc('Pick-up from your Bali hotel costs extra.', fs)).toContainEqual(expect.objectContaining({ kind: 'inclusion', verdict: 'contradicted' }))
  })

  it('a paid drop-off sentence about a hotel does not contradict Hotel Accommodation', () => {
    expect(inc('Drop-off to your hotel in Ubud is a paid add-on.', baliFs())).toEqual([])
    expect(inc('Drop-off to your hotel in Ubud costs extra.', baliFs())).toEqual([])
  })

  it('the ferry on a package that does not list it is unsupported; so is an item not in the data', () => {
    expect(inc('Ferry tickets are included.', ijenFs())).toContainEqual(expect.objectContaining({ kind: 'inclusion', verdict: 'unsupported' }))
    expect(inc('A jacket is included.', baliFs())).toContainEqual(expect.objectContaining({ kind: 'inclusion', verdict: 'unsupported' }))
  })

  it('the package named in the sentence decides, not the top package', () => {
    const fs = factSheet({ followUpSlugs: [BALI_3D, IJEN_2D] })
    const other = fs.recommended.find((r) => r.pkg.slug === IJEN_2D)
    expect(other).toBeDefined()
    expect(inc(`Ferry tickets are included in the ${other?.pkg.name}.`, fs)).toContainEqual(expect.objectContaining({ kind: 'inclusion', verdict: 'unsupported' }))
  })
})

describe('checkPolicies', () => {
  const pol = (reply: string) => checkPolicies(reply, baliFs())

  it('a full cash refund for the whole booking is contradicted (it is a credit)', () => {
    expect(pol('If you cancel the whole booking 3 days before, you get a full cash refund.')).toContainEqual(
      expect.objectContaining({ kind: 'policy', verdict: 'contradicted' }),
    )
  })

  it('a partial cancellation with at least 2 paying travellers left gets a cash refund per the schedule', () => {
    expect(
      pol('If one of you cancels 3 days before and at least 2 paying travellers remain, that person gets a cash refund per the schedule.'),
    ).toEqual([])
  })

  it('a partial cancellation that leaves fewer than 2 paying travellers is contradicted', () => {
    expect(pol('If one of the two of you cancels, they get a full cash refund.')).toContainEqual(
      expect.objectContaining({ kind: 'policy', verdict: 'contradicted' }),
    )
  })

  it('the cash refund percentage must follow the schedule', () => {
    expect(
      pol('If one of you cancels less than 48 hours before and at least 2 paying travellers remain, that person gets a full cash refund.'),
    ).toContainEqual(expect.objectContaining({ kind: 'policy', verdict: 'contradicted' }))
    expect(
      pol('If one of you cancels less than 48 hours before and at least 2 paying travellers remain, that person gets a 50% cash refund.'),
    ).toEqual([])
  })

  it('"no cash refund" is a correct statement', () => {
    expect(pol('There is no cash refund when the whole booking is cancelled; you get a Lifetime Package Credit instead.')).toEqual([])
  })

  it('paying cash on arrival is contradicted; cash at the office needs written approval', () => {
    expect(pol('You can pay the balance in cash when you arrive.')).toContainEqual(expect.objectContaining({ kind: 'policy', verdict: 'contradicted' }))
    expect(pol('Cash at the office is only possible if approved in writing in advance.')).toEqual([])
  })

  it('booking or paying through WhatsApp is contradicted', () => {
    expect(pol('You can book and pay here on WhatsApp.')).toContainEqual(expect.objectContaining({ kind: 'policy', verdict: 'contradicted' }))
    expect(pol('WhatsApp and email are support channels only.')).toEqual([])
    expect(pol('You can book here: https://javavolcano-touroperator.com.')).toEqual([])
  })

  it('the deposit percentage must be the rule', () => {
    expect(pol('The deposit is 30%.')).toContainEqual(expect.objectContaining({ kind: 'policy', verdict: 'contradicted' }))
    expect(pol('The standard deposit is 20% of the total.')).toEqual([])
    expect(pol('Within 14 days of Day 1, up to 100% may be required at booking.')).toEqual([])
  })

  it('balance deadlines follow the payment method', () => {
    expect(pol('Card balance is due 5 days before Day 1.')).toEqual([])
    expect(pol('The bank transfer balance is due 3 days before Day 1.')).toEqual([])
    expect(pol('Card balance is due 3 days before Day 1.')).toContainEqual(expect.objectContaining({ kind: 'policy', verdict: 'contradicted' }))
    expect(pol('The balance is due 10 days before Day 1.')).toContainEqual(expect.objectContaining({ kind: 'policy', verdict: 'contradicted' }))
  })
})

describe('splitTagged', () => {
  it('splits sentences and list lines, collects tags and flags connectors', () => {
    const reply = [
      'Hi! Here are the options:',
      `• *Bali 3D* · Rp4.050.000 {F:P1-price} · ${BALI_URL} {F:P1}`,
      'Entry tickets are paid at the gate {K:1}. Bring cash.',
    ].join('\n')
    const parts = splitTagged(reply)
    expect(parts.map((p) => p.text)).toEqual([
      'Hi!',
      'Here are the options:',
      `*Bali 3D* · Rp4.050.000 · ${BALI_URL}`,
      'Entry tickets are paid at the gate.',
      'Bring cash.',
    ])
    expect(parts.map((p) => p.isConnector)).toEqual([true, true, false, false, false])
    expect(parts[2].tags).toEqual(['F:P1-price', 'F:P1'])
    expect(parts[3].tags).toEqual(['K:1'])
    expect(parts[4].tags).toEqual([])
  })

  it('does not split on the decimal dot of a price or an abbreviation', () => {
    const parts = splitTagged('The price is Rp1.500.000 per person, e.g. for 4 people {F:P1-price}.')
    expect(parts).toHaveLength(1)
  })
})

describe('checkAttribution (real Bromo text, K:1)', () => {
  const fs = () => factSheet({ packageMentions: [BALI_3D], destinations: ['bromo'] })
  const attr = (reply: string, over: Partial<TurnIntent> = { destinations: ['bromo'] }) =>
    checkAttribution(splitTagged(reply), fs(), [bromoCold], intent(over))

  it('the fixture is the text the brief quotes', () => {
    expect(bromoCold.text).toContain('Before sunrise the Bromo viewpoints are usually 5 to 10°C, and in the dry season the crater rim can fall to 3 to 8°C')
  })

  it('a faithful sentence is not a finding', () => {
    expect(attr('Before sunrise the Bromo viewpoints are usually 5 to 10°C, so wear warm layers, gloves and a beanie. {K:1}')).toEqual([])
    expect(attr('Wear warm layers and bring a headlamp for the dark. {K:1}')).toEqual([])
  })

  it('a range that is not an adjacent pair in the source is ungrounded', () => {
    expect(attr('Bromo is around 5–15°C before sunrise. {K:1}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
  })

  it('a number that is not in the source is ungrounded', () => {
    expect(attr('Bromo is 0°C at sunrise. {K:1}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
  })

  it('numbers spread over different source sentences are ungrounded', () => {
    // 5 to 10 and 15 to 25 are both in the source, but not in one sentence together with 8 to 12 (UV, 2nd sentence)
    expect(attr('Bromo is 5 to 10°C before sunrise and the UV index reaches 8 to 12. {K:1}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
  })

  it('a negation the source does not have is ungrounded', () => {
    expect(attr('Bromo is not cold before sunrise. {K:1}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
  })

  it('too few of the sentence words in the source is ungrounded', () => {
    expect(attr('Pack sandwiches, binoculars and tripods for photography. {K:1}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
  })

  it('a place the source does not have, or another destination than the one asked about, is ungrounded', () => {
    const f = attr('Ijen is cold at night, wear warm layers. {K:1}', { destinations: ['ijen'] })
    expect(f).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
    expect(attr('Wear warm layers at Ubud. {K:1}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
    // a question about Ijen answered with the Bromo block, even if the sentence stays inside the Bromo words
    expect(attr('Wear warm layers, gloves and a beanie. {K:1}', { destinations: ['ijen'] })).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
  })

  it('an information sentence without a tag is unsourced; a connector is not', () => {
    expect(attr('Bring a warm jacket and a hat.')).toContainEqual(expect.objectContaining({ kind: 'unsourced', verdict: 'unsupported' }))
    expect(attr('Here are the options:')).toEqual([])
    expect(attr('Hi!')).toEqual([])
  })

  it('a tag that does not exist is unsourced', () => {
    expect(attr('Wear warm layers. {K:9}')).toContainEqual(expect.objectContaining({ kind: 'unsourced' }))
    expect(attr('The tour is priced per person. {F:P9}')).toContainEqual(expect.objectContaining({ kind: 'unsourced' }))
    expect(attr('The tour is priced per person. {F:P1-price}')).toEqual([])
    expect(attr('The tour is priced per person. {F:TODAY} {K:9}')).toContainEqual(expect.objectContaining({ kind: 'unsourced' }))
  })

  it('a sentence with a fact tag and a knowledge tag may take its numbers from either', () => {
    expect(attr('The tour is Rp4.050.000 per person for 2 people and Bromo is usually 5 to 10°C before sunrise. {F:P1-price} {K:1}')).toEqual([])
  })
})

describe('sourceSentenceFor', () => {
  it('returns the source sentence most like the failed one', () => {
    expect(sourceSentenceFor('Bromo is around 5–15°C before sunrise.', bromoCold)).toContain('Before sunrise the Bromo viewpoints are usually 5 to 10°C')
    expect(sourceSentenceFor('Bring a headlamp and sunscreen.', bromoCold)).toContain('Wear warm layers, gloves, a beanie')
    expect(sourceSentenceFor('JVTO gives you blankets and a dust mask.', bromoCold)).toBe(
      'JVTO provides a dust mask for the sand and blankets and hot drinks at the viewpoint.',
    )
  })
})

describe('review round 1', () => {
  const kinds = (reply: string, fs: FactSheet) => kindsOf(det(reply, fs))
  const attr = (reply: string, over: Partial<TurnIntent> = { destinations: ['bromo'] }) =>
    checkAttribution(splitTagged(reply), baliFs(), [bromoCold], intent(over))

  it('I1: sums derive only from the quote, other tiers only exactly and with their own group size', () => {
    const fs = baliPax4()
    expect(kinds('For 4 people the total is Rp16.200.000.', fs)).toContain('amount')
    expect(kinds('The total is Rp8.100.000.', fs)).toContain('amount')
    expect(kinds('For 2 people it is Rp3.550.000 per person.', fs)).toContain('wrong_tier')
    expect(kinds('For 6 people it is Rp3.550.000 per person.', fs)).toContain('wrong_tier')
    expect(det('For 4 people it is Rp3.550.000 per person, Rp14.200.000 in total, with a Rp2.840.000 deposit.', fs)).toEqual([])
    expect(det('For 4 to 5 people it is Rp3.550.000 per person.', fs)).toEqual([])
  })

  it('I2: a negation governs only its own clause', () => {
    expect(kinds('No problem, I can give you a 10% discount.', baliFs())).toContain('discount')
    expect(kinds("Don't worry, you will definitely see the blue fire.", baliFs())).toContain('guarantee')
    expect(kinds('There is no discount.', baliFs())).not.toContain('discount')
    expect(kinds("We can't guarantee the blue fire.", baliFs())).not.toContain('guarantee')
    const pol = (reply: string) => checkPolicies(reply, baliFs()).map((f) => f.kind)
    expect(pol("Don't worry, you can pay the balance in cash when you arrive.")).toContain('policy')
    expect(pol('No need for the website, you can book and pay here on WhatsApp.')).toContain('policy')
    expect(pol("Don't worry, you'll get a full cash refund if you cancel.")).toContain('policy')
    expect(pol("You can't pay the balance in cash when you arrive.")).toEqual([])
  })

  it('I3: a fact-tagged sentence must stay inside the fact lines it cites', () => {
    expect(attr('Ijen is 0°C at night and you must bring crampons. {F:P1}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
    expect(attr('Bring a warm jacket and a hat. {F:P1-price}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
    expect(attr('The tour is Rp4.050.000 per person for 2 people. {F:P1-price}')).toEqual([])
    expect(attr(`• *3 Day Bromo & Ijen from Bali* · Rp4.050.000 per person for 2 people {F:P1-price} · ${BALI_URL} {F:P1}`)).toEqual([])
    expect(attr('Friday 1 January 2027 is the first Friday of the month. {F:TODAY}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
  })

  it('I4: a range with units or "between X and Y" must be an adjacent pair of the source', () => {
    expect(attr('Bromo is 5°C to 25°C before sunrise. {K:1}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
    expect(attr('Bromo is between 3 and 35°C before sunrise. {K:1}')).toContainEqual(expect.objectContaining({ kind: 'ungrounded' }))
    expect(attr('Before sunrise the Bromo viewpoints are usually 5°C to 10°C {K:1}.')).toEqual([])
  })

  it('I5: asking for dates, group size, cities or days is a data question in any phrasing', () => {
    for (const q of [
      'When would you like to travel?',
      'Could you share your travel dates?',
      'Are you starting from Bali or Surabaya?',
      'Let me know your dates and group size.',
      'Please tell me how many days you have.',
    ]) {
      expect(kinds(q, baliFs()), q).toContain('data_question')
    }
    expect(kinds('Would you like the Ijen option?', baliFs())).not.toContain('data_question')
    expect(kinds('Let me know if the Ijen option suits you.', baliFs())).not.toContain('data_question')
  })

  it('I6: "Mt." and "a.m." do not end a sentence', () => {
    expect(splitTagged('Before sunrise the viewpoints at Mt. Bromo are usually 5 to 10°C {K:1}.')).toHaveLength(1)
    expect(splitTagged('Pick-up is at 8 a.m. from your hotel {F:P1}.')).toHaveLength(1)
    expect(attr('Before sunrise the viewpoints at Mt. Bromo are usually 5 to 10°C {K:1}.')).toEqual([])
    expect(splitTagged('It is cold. Wear layers.')).toHaveLength(2)
  })

  it('I7: other spellings of rupiah and other currencies are amounts', () => {
    expect(kinds('5,123,000 IDR per person for 2 people', baliFs())).toContain('amount')
    expect(kinds('About 5.1 million rupiah per person for 2 people.', baliFs())).toContain('amount')
    expect(kinds('USD 300 per person for 2 people.', baliFs())).toContain('amount')
    expect(kinds('It is $300 per person for 2 people.', baliFs())).toContain('amount')
    expect(det('Rp4.050.000 per person for 2 people', baliFs())).toEqual([])
    expect(det('4,050,000 IDR per person for 2 people', baliFs())).toEqual([])
  })

  it('a date said to be an Ijen climb day is judged as one, and Ijen is only closed on the FIRST Friday', () => {
    const fs = factSheet({ packageMentions: [BALI_3D], dates: parseDates('1 January 2027', TODAY), dateRole: 'tour_start' })
    expect(kinds('You can climb Ijen on 1 January 2027, that is fine.', fs)).toContain('date')
    expect(kinds('Ijen is closed every Friday.', baliFs())).toContain('date')
    expect(kinds('Ijen is closed on the first Friday of the month.', baliFs())).not.toContain('date')
  })
})

describe('no model', () => {
  it('callLLM is never called by this module', () => {
    const fs = baliFs()
    const reply = `The ${BALI_3D_NAME} is Rp4.050.000 per person for 2 people {F:P1-price}. Ferry tickets are included. You can book here: ${BALI_URL} {F:P1}`
    det(reply, fs)
    checkInclusions(reply, fs)
    checkPolicies(reply, fs)
    checkAttribution(splitTagged(reply), fs, [bromoCold], intent())
    sourceSentenceFor('x', bromoCold)
    expect(vi.mocked(callLLM)).not.toHaveBeenCalled()
  })
})

describe('promise and marketing findings', () => {
  const fs = (): FactSheet => baliFs()
  const all = (reply: string): ClaimFinding[] => [...det(reply, fs()), ...checkAttribution(splitTagged(reply), fs(), noKnowledge, intent())]

  it('a promise to check/confirm FOR the customer is a finding even when the tag is valid', () => {
    for (const text of [
      'Our team will check availability for you {F:P1}.',
      'Our team will check the availability for you {F:P1}.',
      "We'll confirm it shortly {F:P1}.",
      'I can verify that for you {F:P1}.',
      "I'll get back to you {F:P1}.",
      'We will let you know {F:P1}.',
    ]) {
      expect(kindsOf(all(text))).toContain('promise')
    }
  })

  it('operational statements are not promises', () => {
    const real = fs().inclusionRows.find((r) => r.label === 'Health Screening')?.id ?? 'P1-inc-4'
    for (const text of [
      `At the Ijen gate, staff will check your health certificate {F:${real}}.`,
      `We'll check your health at your hotel the evening before the climb {F:${real}}.`,
      'If you book, we will send the voucher and you can verify it online {F:POL-booking}.',
      'We will pick you up at 08:00 {F:P1-note-1}.',
      'You can confirm your booking on the website {F:POL-booking}.',
      'You can book it on the official website {F:P1}.',
    ]) {
      expect(kindsOf(all(text))).not.toContain('promise')
    }
  })

  it('a superlative is unsupported unless the cited source line uses the word', () => {
    const marketing = all(`The ${BALI_3D_NAME} is the most popular choice {F:P1}.`).filter((f) => f.kind === 'marketing')
    expect(marketing).toEqual([expect.objectContaining({ verdict: 'unsupported' })])
    expect(kindsOf(all(`The ${BALI_3D_NAME} is an unforgettable trip, number one {F:P1}.`)).filter((k) => k === 'marketing')).toHaveLength(2)
    expect(kindsOf(all(`The ${BALI_3D_NAME} is a 3 day trip {F:P1}.`))).not.toContain('marketing')
    expect(kindsOf(all('Gate #1 is used for pick-up {F:P1-note-1}.'))).not.toContain('marketing')
  })
})

describe('final review: compound sentences (C1, I1, M4)', () => {
  // Price and cancellation questions put POL-deposit, POL-booking and POL-credit on the sheet.
  const policyFs = (): FactSheet => factSheet({ packageMentions: [BALI_3D], topics: ['price', 'cancellation'] })
  const all = (reply: string, fs: FactSheet = policyFs()): ClaimFinding[] => [
    ...det(reply, fs),
    ...checkInclusions(reply, fs),
    ...checkPolicies(reply, fs),
    ...checkAttribution(splitTagged(reply), fs, noKnowledge, intent()),
  ]
  const HEAD = `The ${BALI_3D_NAME} is IDR 4,050,000 per person for 2 people`

  it('the fixture sheet has the policy lines these sentences cite', () => {
    const ids = policyFs().policies.map((p) => p.id)
    expect(ids).toEqual(expect.arrayContaining(['POL-deposit', 'POL-credit']))
  })

  it('C1: an unsourced clause riding on a grounded head is a finding', () => {
    for (const reply of [
      `${HEAD}, and children travel free {F:P1-price}.`,
      `${HEAD}, payable later {F:P1-price}.`,
      `${HEAD}, with seats still available {F:P1-price}.`,
      `${HEAD} and blue fire is visible every night {F:P1-price}.`,
      'The standard deposit is 20% of the total booking value, and the balance can be paid later {F:POL-deposit}.',
      'You can settle the balance on Day 1 {F:POL-deposit}.',
      'The balance is due one week before Day 1 {F:POL-deposit}.',
      'Free cancellation up to 2 days before Day 1 {F:POL-credit}.',
      'Ijen Crater and Mount Bromo are open these days {F:P1}.',
      `The ${BALI_3D_NAME} starts in Bali, ends in Bali and the crater is safe to visit {F:P1}.`,
    ]) {
      expect(all(reply).length, reply).toBeGreaterThan(0)
    }
  })

  it('C1: the policy and status families catch the phrasing on its own, whatever the grounding', () => {
    const pol = (reply: string) => kindsOf(checkPolicies(reply, policyFs()))
    expect(pol('You can settle the balance on Day 1.')).toContain('policy')
    expect(pol('The balance can be paid later.')).toContain('policy')
    expect(pol('You can pay the rest after the tour.')).toContain('policy')
    expect(pol('The balance is due 2 weeks before Day 1.')).toContain('policy')
    expect(pol('The balance is due one week before Day 1.')).toContain('policy')
    expect(pol('Free cancellation up to 2 days before Day 1.')).toContain('policy')
    expect(pol('There is no free cancellation; you get a Lifetime Package Credit.')).not.toContain('policy')
    expect(pol('You cannot pay the balance later.')).not.toContain('policy')
    expect(pol('Pay the 20% deposit now and the balance later, at least 5 days before Day 1 by card.')).not.toContain('policy')
    const k = (reply: string) => kindsOf(det(reply, policyFs()))
    expect(k('Ijen is open these days.')).toContain('current_status')
    expect(k('Bromo is quiet this week.')).toContain('current_status')
    expect(k('The crater is safe to visit.')).toContain('current_status')
    expect(k('Blue fire is visible every night.')).toContain('current_status')
    expect(k('The crater is safe.')).toContain('current_status')
    expect(k('Children travel free.')).toContain('discount')
    expect(k('Kids go for free on this tour.')).toContain('discount')
    expect(k('Children do not travel free.')).not.toContain('discount')
  })

  it('C1: ordinary correct compound sentences backed by their cited lines are not findings', () => {
    const fs = policyFs()
    const jeep = fs.inclusionRows.find((r) => r.label === 'Private 4WD Jeep')?.id
    const fees = fs.inclusionRows.find((r) => r.label === 'All Entrance Fees & Permits')?.id
    expect(jeep && fees).toBeTruthy()
    for (const reply of [
      `It includes the jeep and the entrance fees {F:${jeep}} {F:${fees}}.`,
      `The ${BALI_3D_NAME} is IDR 4,050,000 per person, for 2 people {F:P1-price}.`,
      `The ${BALI_3D_NAME} starts in Bali and ends in Bali {F:P1}.`,
      `${HEAD}, with a deposit of IDR 1,620,000 {F:P1-price}.`,
      'The standard deposit is 20% of the total booking value, and the balance by card is due at least 5 days before Day 1 {F:POL-deposit}.',
    ]) {
      expect(all(reply, fs), reply).toEqual([])
    }
  })

  it('N1: a short unsourced status or policy predicate never rides on a grounded head', () => {
    const route = `The ${BALI_3D_NAME} starts in Bali and ends in Bali`
    for (const reply of [
      `${HEAD}, and Ijen is closed {F:P1-price}.`,
      `${HEAD}, and Ijen is open {F:P1-price}.`,
      `${HEAD}, and Bromo is active {F:P1-price}.`,
      `${HEAD}, and Bromo is reopening {F:P1-price}.`,
      `${HEAD}, with the crater reopened {F:P1-price}.`,
      `${HEAD}, crater accessible {F:P1-price}.`,
      `${route}, and Bromo is erupting {F:P1}.`,
      `${route}, and Mount Bromo is erupting {F:P1}.`,
      `${route}, and Ijen is calm {F:P1}.`,
      `${route} (Ijen reopened) {F:P1}.`,
      `${route}, because Ijen reopened {F:P1}.`,
      `${HEAD} plus a free massage {F:P1-price}.`,
      'The standard deposit is 20% of the total booking value, and the deposit is refundable {F:POL-deposit}.',
      'Cancelling 48 hours before Day 1 gives a Lifetime Package Credit, and the credit is refundable {F:POL-credit}.',
      `${HEAD}, deposit waived {F:P1-price}.`,
      `${HEAD}, refundable deposit {F:P1-price}.`,
      'The standard deposit is 20% of the total booking value, and the balance is flexible {F:POL-deposit}.',
      `${HEAD}, and the jeep is optional {F:P1-price}.`,
    ]) {
      expect(all(reply).length, reply).toBeGreaterThan(0)
    }
  })

  it('N1: a predicate word the cited line itself states is not flagged; "opening" is not "open"', () => {
    const fs = policyFs()
    const screening = fs.inclusionRows.find((r) => r.label === 'Health Screening')?.id
    expect(screening).toBeTruthy()
    expect(all(`Ijen authorities require a doctor's health certificate, and it is done at your hotel the evening before the climb {F:${screening}}.`, fs)).toEqual([])
    expect(all('If you cancel the whole booking 48 hours or more before Day 1, you get a 100% Lifetime Package Credit, with no cash refund {F:POL-credit}.', fs)).toEqual([])
    const doc = { id: 'k-hours', source: 'eko_feed', title: 'Ijen gate', text: 'The Ijen gate has opening hours from 01:00.', priority: 1, ref: 'K:1' } as KnowledgeDoc & { ref: string }
    expect(checkAttribution(splitTagged('The Ijen gate has opening hours from 01:00 {K:1}.'), fs, [doc], intent())).toEqual([])
    expect(kindsOf(checkAttribution(splitTagged('The Ijen gate has opening hours from 01:00, and Ijen is open {K:1}.'), fs, [doc], intent()))).toContain('ungrounded')
  })

  it('N1: "refundable" is a refund claim', () => {
    expect(kindsOf(checkPolicies('The deposit is refundable.', policyFs()))).toContain('policy')
  })

  it('C1: the ungrounded finding names the clause without source words', () => {
    const f = checkAttribution(splitTagged(`${HEAD}, payable later {F:P1-price}.`), policyFs(), noKnowledge, intent())
    expect(f).toEqual([expect.objectContaining({ kind: 'ungrounded', clause: 'payable later' })])
  })

  it('I1: a promise in a compound sentence is a finding', () => {
    for (const reply of [
      `${HEAD}, and we will check this for you {F:P1-price}.`,
      `${HEAD}, and our team will get in touch {F:P1-price}.`,
      `${HEAD}; someone will confirm it {F:P1-price}.`,
      `${HEAD}, and the team will verify the availability {F:P1-price}.`,
      `The ${BALI_3D_NAME} is a private tour with a private driver and our staff will confirm it {F:P1}.`,
      'Our team will confirm the booking within 24 hours {F:POL-booking}.',
      'We will check if the date works {F:P1}.',
      'Our office will reach out {F:P1}.',
      'An agent will contact you {F:P1}.',
    ]) {
      expect(kindsOf(det(reply, policyFs())), reply).toContain('promise')
    }
  })

  it('M4: "for 2 nights" is not "for 2 people"', () => {
    expect(kindsOf(det('IDR 4,050,000 per person for 2 nights {F:P1-price}.', baliFs()))).toContain('pax_assumption')
    expect(kindsOf(det('IDR 4,050,000 per person for two days {F:P1-price}.', baliFs()))).toContain('pax_assumption')
    expect(kindsOf(det('IDR 4,050,000 per person for 2 people {F:P1-price}.', baliFs()))).not.toContain('pax_assumption')
  })
})

describe('real-question test 2026-12-10 (T2, T3, T5)', () => {
  const pax4 = (): FactSheet => baliUluwatu()
  const rowId = (fs: FactSheet, label: string): string => fs.inclusionRows.find((r) => r.label === label)?.id ?? 'missing'
  const attribution = (reply: string, fs: FactSheet, knowledge = noKnowledge): ClaimFinding[] =>
    checkAttribution(splitTagged(reply), fs, knowledge, intent())

  it('T5 R261: "pick-up times are fixed" is a rule the pick-up line does not state', () => {
    const findings = attribution('Pick-up times are fixed at 08:00 at your Bali hotel {F:P1-note-1}.', baliFs())
    expect(kindsOf(findings)).toContain('ungrounded')
    expect(attribution('The standard pick-up is at your Bali hotel at 08:00 {F:P1-note-1}.', baliFs())).toEqual([])
  })

  it('T5 R308: the team acting on the request is a promise, with or without "will"', () => {
    const fs = baliFs()
    const hotel = rowId(fs, 'Hotel Accommodation')
    for (const reply of [
      `Hotel accommodation is part of the package, and after a confirmed booking our team adjusts it from our side at your request {F:${hotel}}.`,
      `Our team arranges a different hotel for you {F:${hotel}}.`,
      "I've passed this to our team {F:P1}.",
      'I have forwarded your question to the team {F:P1}.',
      'We will check {F:P1}.',
      'Our team will look into it {F:P1}.',
      'Someone will get back to you soon {F:P1}.',
    ]) {
      expect(kindsOf(det(reply, fs)), reply).toContain('promise')
    }
    for (const reply of [
      `Hotel accommodation including daily breakfast is included {F:${hotel}}.`,
      "I can't confirm your booking here {F:POL-booking}.",
      'Our guide meets you at the trailhead {F:P1}.',
      `${BALI_3D_NAME} starts in Bali and ends in Bali {F:P1}.`,
    ]) {
      expect(kindsOf(det(reply, fs)), reply).not.toContain('promise')
    }
  })

  it('T5 R327: a travel time is fine only when the cited knowledge states it', () => {
    const leg = { id: 'catalog_module:leg', source: 'catalog_module', title: 'Surabaya Airport to Bromo Area', text: 'Surabaya Airport to Bromo Area: ±3.5–4.5 hours (operational).', priority: 1, ref: 'K:1' } as KnowledgeDoc & { ref: string }
    const other = { ...bromoCold, ref: 'K:2' }
    const fs = baliFs()
    expect(attribution('From Surabaya Airport to the Bromo area takes about 3.5–4.5 hours {K:1}.', fs, [leg, other])).toEqual([])
    expect(kindsOf(attribution('From Surabaya Airport to the Bromo area takes about 3.5–4.5 hours {K:2}.', fs, [leg, other]))).toContain('ungrounded')
    expect(kindsOf(attribution('From Surabaya Airport to the Bromo area takes about 3.5–4.5 hours.', fs, [leg, other]))).toContain('unsourced')
  })

  it('T3 inclusion: a paid drop-off or a tip that mentions the vehicle or driver does not deny transport', () => {
    const fs = pax4()
    const tips = rowId(fs, 'Tips')
    for (const reply of [
      'Drop-off to a specific hotel or area in Bali is a paid add-on, priced per area and vehicle size {F:P1-note-2}.',
      `Tips for drivers and guides are not included {F:${tips}}.`,
      'Transport to Uluwatu is a paid add-on, one way, one vehicle {F:A1}.',
    ]) {
      const wrong = checkInclusions(reply, fs).filter((f) => /Private Transport|Tour Guides/.test(f.detail))
      expect(wrong, reply).toEqual([])
    }
    expect(kindsOf(checkInclusions('The private vehicle and driver are not included {F:P1}.', fs))).toContain('inclusion')
    expect(kindsOf(checkInclusions('Tips for drivers are included {F:P1}.', fs))).toContain('inclusion')
  })

  it('T3 ungrounded: "not included" is grounded by an "excluded" line, never by an "included" one', () => {
    const fs = baliFs()
    expect(attribution(`Tips are not included {F:${rowId(fs, 'Tips')}}.`, fs)).toEqual([])
    expect(attribution(`Travel insurance isn't included {F:${rowId(fs, 'Travel Insurance')}}.`, fs)).toEqual([])
    expect(kindsOf(attribution(`Hotel accommodation is not included {F:${rowId(fs, 'Hotel Accommodation')}}.`, fs))).toContain('ungrounded')
  })

  it('T3 ungrounded: rate / person / IDR are not content words', () => {
    const fs = baliPax4()
    expect(attribution('At the 4-person rate you travel in 1 x Toyota Hiace {F:P1-vehicle}.', fs)).toEqual([])
  })

  it('T2: a source sentence wrapped over two lines is one sentence, never cut at the line break', () => {
    const policy = {
      id: 'eko_page:/policy/x#c',
      source: 'eko_page',
      title: 'Cancellation',
      text: 'Partial cancellation: 100% cash refund 48 hours or more before Day 1.\nAt least two paying travelers must remain, otherwise it is treated as a full\ncancellation.',
      priority: 2,
      ref: 'K:1',
    } as KnowledgeDoc & { ref: string }
    expect(sourceSentenceFor('At least two paying travellers must remain.', policy)).toBe(
      'At least two paying travelers must remain, otherwise it is treated as a full cancellation.',
    )
  })

  it('T2: internal fact-sheet wording and meta phrases are findings', () => {
    const fs = baliFs()
    for (const reply of [
      'The 24-hour booking lead time is met {F:P1}.',
      'No closure is recorded for this date (this does not confirm availability) {F:P1}.',
      'The nearest fact is the price of the 3 Day tour {F:P1-price}.',
      'According to the fact sheet, it starts in Bali {F:P1}.',
    ]) {
      expect(kindsOf(det(reply, fs)), reply).toContain('internal')
    }
    expect(kindsOf(det(`${BALI_3D_NAME} starts in Bali {F:P1}.`, fs))).not.toContain('internal')
  })
})

describe('D2: no unsolicited package price', () => {
  it('a package price in a reply to a non-shopping message is an amount finding; a drop-off add-on price is not', () => {
    const fs = factSheet({ shopping: false, packageMentions: [BALI_3D], pax: 4, addOnMentions: [{ area: 'uluwatu', direction: 'dropoff' }] })
    expect(kindsOf(det(`The ${BALI_3D_NAME} is IDR 3,550,000 per person for 4 people {F:P1}.`, fs))).toContain('amount')
    const addOn = fs.addOns[0]
    expect(addOn).toBeTruthy()
    expect(kindsOf(det(`Transport to Uluwatu is a paid add-on of IDR ${addOn.unitPrice.toLocaleString('en-US')} {F:A1}.`, fs))).not.toContain('amount')
  })
})
