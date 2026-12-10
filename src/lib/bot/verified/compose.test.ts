import os from 'node:os'
import path from 'node:path'
import { promises as fsp } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadEkoSnapshot, resetEkoCache } from '@/lib/ekosistem/client'
import type { EkoSnapshot, KnowledgeDoc } from '@/lib/ekosistem/types'
import { callLLM } from '@/lib/bot/llm'
import { checkAttribution, checkDeterministic, checkInclusions, checkPolicies, splitTagged, type ClaimFinding } from './claim-check'
import {
  composeVerified,
  isAnswerable,
  minimalReply,
  noDataReply,
  pleasantryReply,
  scrubTags,
  stripSentences,
  toReplyVerification,
  type VerifiedOutcome,
} from './compose'
import { buildFactSheet, renderFactSheet, type FactSheet } from './fact-sheet'
import type { TurnIntent } from './intent'
import { VERIFIED_PERSONA } from './persona'

// The model is mocked in sequence: first the compose call, then at most one rewrite call. No checker model exists.
vi.mock('@/lib/bot/llm', () => ({ callLLM: vi.fn() }))
// The checkers stay real; checkInclusions is a pass-through spy so one test can make it throw.
vi.mock('./claim-check', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./claim-check')>()
  return { ...actual, checkInclusions: vi.fn(actual.checkInclusions) }
})

const FIXTURES = path.join(__dirname, '../../ekosistem/__fixtures__')
const SNAPSHOT_FILE = path.join(os.tmpdir(), `compose-snap-${process.pid}.json`)
const TODAY = '2026-12-10'
const BALI_3D = 'tours/from-bali/bromo-ijen-3d2n'
const NAME = '3 Day Bromo & Ijen Volcano Discovery from Bali'
const URL = 'https://javavolcano-touroperator.com/tours/from-bali/bromo-ijen-3d2n'

let snap: EkoSnapshot
let bromoCold: KnowledgeDoc & { ref: string }

beforeAll(async () => {
  resetEkoCache()
  snap = await loadEkoSnapshot({ dir: FIXTURES, snapshotFile: SNAPSHOT_FILE })
  const doc = snap.knowledge.find((d) => d.id.startsWith('eko_destination:mount-bromo:') && d.id.endsWith(':how-cold-what-to-bring'))
  if (!doc) throw new Error('fixture lacks the Bromo how-cold answer block')
  bromoCold = { ...doc, text: `${doc.title}\n${doc.text}`, ref: 'K:1' }
})
afterAll(async () => {
  await fsp.rm(SNAPSHOT_FILE, { force: true })
})
beforeEach(() => {
  vi.mocked(callLLM).mockReset()
})

const baseIntent: TurnIntent = {
  questions: ['How much is the Bali tour?'],
  origin: null,
  unsupportedOrigin: null,
  finish: null,
  days: null,
  destinations: [],
  excludedDestinations: [],
  onlyListedDestinations: false,
  outOfScope: [],
  packageMentions: [BALI_3D],
  followUpSlugs: [],
  pax: null,
  dates: [],
  dateRole: 'unknown',
  addOnMentions: [],
  topics: ['price', 'booking'],
  shopping: true,
}
const intentOf = (over: Partial<TurnIntent> = {}): TurnIntent => ({ ...baseIntent, ...over })
const noKnowledge: Array<KnowledgeDoc & { ref: string }> = []
const fsOf = (over: Partial<TurnIntent> = {}, knowledge = noKnowledge): FactSheet => buildFactSheet(intentOf(over), snap, { extraUrls: [], knowledge }, TODAY)

const history: Array<{ role: 'user' | 'assistant'; content: string }> = [{ role: 'user', content: 'Hello' }]
const run = (over: Partial<TurnIntent> = {}, extra: { knowledge?: Array<KnowledgeDoc & { ref: string }>; isFirstBotReply?: boolean; inboundText?: string } = {}) => {
  const knowledge = extra.knowledge ?? noKnowledge
  const intent = intentOf(over)
  return composeVerified({
    inboundText: extra.inboundText ?? intent.questions.join(' '),
    history,
    intent,
    fs: buildFactSheet(intent, snap, { extraUrls: [], knowledge }, TODAY),
    knowledge,
    isFirstBotReply: extra.isFirstBotReply ?? false,
  })
}
const reply = (...texts: string[]) => {
  for (const t of texts) vi.mocked(callLLM).mockResolvedValueOnce(t)
}
const callPrompt = (n: number): string => String(vi.mocked(callLLM).mock.calls[n][0])
const callOpts = (n: number) => vi.mocked(callLLM).mock.calls[n][1]

// Sentences that pass every check for the Bali 3D2N package at 2 people.
const PRICE = `The *${NAME}* is *Rp4.050.000* per person for 2 people {F:P1-price}.`
const HOTELS = 'You stay at Joglo Kecombrang Bromo and Riverside Homestay {F:P1-hotels}.'
const CLEAN = `${PRICE} ${HOTELS}`

describe('composeVerified: clean draft', () => {
  it('passes with one model call, the persona as system and the fact sheet, numbered knowledge and counts as context', async () => {
    reply(CLEAN)
    const out = await run({}, { knowledge: [bromoCold] })
    expect(out.action).toBe('passed')
    expect(out.attempts).toBe(1)
    expect(out.noData).toBe(false)
    expect(out.findings).toEqual([])
    expect(callLLM).toHaveBeenCalledTimes(1)
    const opts = callOpts(0)
    expect(opts?.system).toBe(VERIFIED_PERSONA)
    expect(opts?.history).toBe(history)
    const ctx = opts?.context ?? ''
    expect(ctx).toContain(renderFactSheet(fsOf({}, [bromoCold])))
    expect(ctx).toContain('K:1')
    expect(ctx).toContain('cold')
    expect(ctx).toMatch(/recommend exactly 1 package\b/i)
    expect(ctx).toMatch(/not .*first reply|NOT the first/i)
    expect(ctx).toMatch(/cite every fact line/i)
    expect(ctx).toContain('P1-vehicle')
    expect(ctx).toContain('P1-inc')
    expect(out.reply).toBe(`The *${NAME}* is *Rp4.050.000* per person for 2 people. You stay at Joglo Kecombrang Bromo and Riverside Homestay.`)
  })

  it('says a greeting is allowed only on the first bot reply, and keeps "Hi!" only there', async () => {
    reply(`Hi! ${CLEAN}`)
    const first = await run({}, { isFirstBotReply: true })
    expect(callOpts(0)?.context).toMatch(/first reply of the conversation/i)
    expect(first.reply.startsWith('Hi!')).toBe(true)

    reply(`Hi! ${CLEAN}`)
    const later = await run({}, { isFirstBotReply: false })
    expect(later.reply.startsWith('Hi!')).toBe(false)
    expect(later.action).toBe('passed')
  })

  it('removes every {F...}/{K...} tag and still runs cleanStyle (filler is removed, one emoji kept)', async () => {
    reply(`Great question! ${CLEAN} 😊 👍`)
    const out = await run()
    expect(out.reply).not.toMatch(/[{}]/)
    expect(out.reply).not.toMatch(/great question/i)
    expect((out.reply.match(/\p{Extended_Pictographic}/gu) ?? []).length).toBeLessThanOrEqual(1)
  })
})

describe('composeVerified: rewrite', () => {
  it('a foreign amount triggers one rewrite whose prompt lists the finding; a clean rewrite is "rewritten"', async () => {
    reply(`The *${NAME}* is *Rp5.123.000* per person for 2 people {F:P1-price}. ${HOTELS}`, CLEAN)
    const out = await run()
    expect(out.action).toBe('rewritten')
    expect(out.attempts).toBe(2)
    expect(callLLM).toHaveBeenCalledTimes(2)
    const prompt = callPrompt(1)
    expect(prompt).toContain('5.123.000')
    expect(prompt).toMatch(/not an allowed amount|amount/i)
    expect(prompt).toContain(NAME)
    expect(callOpts(1)?.system).toBe(VERIFIED_PERSONA)
    expect(out.findings.some((f) => f.kind === 'amount' && f.amount === 5123000)).toBe(true)
    expect(out.reply).toContain('Rp4.050.000')
    expect(out.reply).not.toContain('5.123.000')
  })

  it('a rewrite that is still wrong in one sentence of three is "stripped": the wrong one goes, the other two stay', async () => {
    const wrong = `The Bromo jeep costs *Rp5.123.000* per person {F:P1-price}.`
    reply(`${PRICE} ${wrong} ${HOTELS}`, `${PRICE} ${wrong} ${HOTELS}`)
    const out = await run()
    expect(out.action).toBe('stripped')
    expect(out.attempts).toBe(2)
    expect(out.reply).toContain('Rp4.050.000')
    expect(out.reply).toContain('Joglo Kecombrang Bromo')
    expect(out.reply).not.toContain('5.123.000')
    expect(callLLM).toHaveBeenCalledTimes(2)
  })

  it('every sentence wrong gives the minimal reply, assembled by code', async () => {
    const bad = `It costs *Rp5.123.000* per person {F:P1-price}. Rp6.222.000 in total {F:P1-price}.`
    reply(bad, bad)
    const fs = fsOf()
    const out = await run()
    expect(out.action).toBe('minimal')
    expect(out.reply).toBe(minimalReply(fs))
  })

  it('a model that throws on the compose call gives the minimal reply and does not throw', async () => {
    vi.mocked(callLLM).mockRejectedValueOnce(new Error('timeout'))
    const out = await run()
    expect(out.action).toBe('minimal')
    expect(out.reply).toBe(minimalReply(fsOf()))
    expect(callLLM).toHaveBeenCalledTimes(1)
  })

  it('a model that throws on the rewrite strips the draft instead', async () => {
    const wrong = `The Bromo jeep costs *Rp5.123.000* per person {F:P1-price}.`
    reply(`${PRICE} ${wrong}`)
    vi.mocked(callLLM).mockRejectedValueOnce(new Error('timeout'))
    const out = await run()
    expect(out.action).toBe('stripped')
    expect(out.reply).toContain('Rp4.050.000')
    expect(out.reply).not.toContain('5.123.000')
  })

  it('a 5-sentence draft is rewritten because of length; a rewrite that is still 5 sentences is cut, keeping the answer', async () => {
    const long = `${PRICE} ${HOTELS} The difficulty is moderate to strenuous {F:P1-difficulty}. The pick-up is at 08:00 {F:P1-note-1}. The vehicle is a Toyota Hiace for 4 people {F:P1-vehicle}.`
    reply(long, long)
    const out = await run()
    expect(callLLM).toHaveBeenCalledTimes(2)
    expect(callPrompt(1)).toMatch(/too long|shorter/i)
    expect(out.action).toBe('stripped')
    expect(out.findings.some((f) => f.kind === 'length')).toBe(true)
    expect(out.reply).toContain('Rp4.050.000')
    expect(splitTagged(out.reply).length).toBeLessThanOrEqual(3)
  })

  it('an unsupported finding (current status) goes into the correction list and is dropped when it survives the rewrite', async () => {
    const status = 'Bromo is open right now {F:P1}.'
    reply(`${PRICE} ${status}`, `${PRICE} ${status}`)
    const out = await run()
    expect(callPrompt(1)).toContain('Bromo is open right now')
    expect(out.findings.some((f) => f.kind === 'current_status' && f.verdict === 'unsupported')).toBe(true)
    expect(out.action).toBe('stripped')
    expect(out.reply).not.toMatch(/open right now/)
    expect(out.reply).toContain('Rp4.050.000')
  })
})

describe('composeVerified: sources', () => {
  const KNOWN_BAD = 'Bromo is around 5–15°C before sunrise. {K:1}'

  it('an ungrounded {K} sentence is replaced by the source sentence of the cited document, not by the model', async () => {
    reply(`${PRICE} ${KNOWN_BAD}`, `${PRICE} ${KNOWN_BAD}`)
    const out = await run({ questions: ['How much is the Bali tour and how cold is Bromo?'] }, { knowledge: [bromoCold] })
    expect(out.action).toBe('stripped')
    expect(out.reply).toContain('Before sunrise the Bromo viewpoints are usually 5 to 10°C')
    expect(out.reply).not.toContain('5–15')
    expect(out.reply).toContain('Rp4.050.000')
    expect(out.reply).not.toMatch(/[{}]/)
  })

  it('an unsourced information sentence is dropped, not replaced', async () => {
    const free = 'Bring a jacket and good shoes.'
    reply(`${PRICE} ${free}`, `${PRICE} ${free}`)
    const out = await run()
    expect(callPrompt(1)).toContain('Bring a jacket and good shoes.')
    expect(out.action).toBe('stripped')
    expect(out.reply).not.toContain('jacket')
    expect(out.reply).toContain('Rp4.050.000')
  })
})

describe('stripSentences', () => {
  it('drops the sentences with a finding and keeps the tags of the others', () => {
    const findings: ClaimFinding[] = [{ kind: 'amount', sentence: 'The jeep costs Rp5.123.000.', detail: 'x', verdict: 'contradicted', amount: 5123000 }]
    const out = stripSentences(`${PRICE} The jeep costs Rp5.123.000 {F:P1-price}.\n• ${NAME} · ${URL} {F:P1}`, findings)
    expect(out).toContain('Rp4.050.000')
    expect(out).not.toContain('5.123.000')
    expect(out).toContain('• ')
    expect(out).toContain('{F:P1}')
  })

  it('returns an empty string when nothing is left', () => {
    const findings: ClaimFinding[] = [{ kind: 'amount', sentence: 'It costs Rp5.123.000.', detail: 'x', verdict: 'contradicted', amount: 5123000 }]
    expect(stripSentences('It costs Rp5.123.000 {F:P1-price}.', findings).trim()).toBe('')
  })
})

describe('minimalReply', () => {
  it('is one sentence plus one line per package, no question', () => {
    const out = minimalReply(fsOf())
    expect(out).toBe(`Here are the options:\n• ${NAME} · Rp4.050.000 per person for 2 people · ${URL}`)
    expect(out).not.toContain('?')
  })
})

describe('isAnswerable', () => {
  it('a question no knowledge or fact row covers is not answerable (ATM near the Ijen homestay)', () => {
    expect(isAnswerable('Is there an ATM near the Ijen homestay?', fsOf(), [bromoCold])).toBe(false)
  })
  it('a question that shares two content words with a knowledge document is answerable', () => {
    expect(isAnswerable('How cold is Bromo and what should I wear?', fsOf({}), [bromoCold])).toBe(true)
  })
  it('a price question with a priced candidate is answerable', () => {
    expect(isAnswerable('How much for 2 people?', fsOf(), noKnowledge)).toBe(true)
  })
  it('a Klook booking confirmation question is never answerable', () => {
    expect(isAnswerable('Can you confirm my Klook booking?', fsOf(), noKnowledge)).toBe(false)
  })
})

describe('no-data questions', () => {
  const ATM = 'Is there an ATM near the Ijen homestay?'

  it('acknowledges briefly and quotes the nearest sourced fact, never "team"', async () => {
    const intent = { questions: [ATM], topics: [] as string[] }
    const out = await run(intent, { knowledge: [bromoCold], inboundText: ATM })
    expect(out.noData).toBe(true)
    expect(out.reply).toMatch(/^I don't have (the details on that|that information)\./)
    expect(out.reply).toContain('at least IDR 500,000 per person')
    expect(out.reply).not.toMatch(/team/i)
    expect(out.reply).not.toMatch(/[{}]/)
    expect(callLLM).not.toHaveBeenCalled()
  })

  it('the code-built no-data reply passes every check (the amount is exact-only, the tag is real)', () => {
    const nearest = [{ text: 'It is recommended to carry at least IDR 500,000 per person for personal expenses {F:P1-inc-17}.' }]
    const text = noDataReply(ATM, nearest)
    expect(text).toContain('{F:P1-inc-17}')
    expect(text).not.toMatch(/team/i)
    const verdicts = (fs: FactSheet): ClaimFinding[] => [
      ...checkDeterministic(text, fs, { questionCount: 1, packageLines: 0 }),
      ...checkInclusions(text, fs),
      ...checkPolicies(text, fs),
      ...checkAttribution(splitTagged(text), fs, [bromoCold], intentOf({ questions: [ATM] })),
    ]
    // An exclusion amount with "per person" is not a package price: nothing is flagged, whether or not the group size is known.
    expect(verdicts(fsOf({ questions: [ATM], topics: [], pax: 2 }))).toEqual([])
    expect(verdicts(fsOf({ questions: [ATM], topics: [] }))).toEqual([])
  })

  it('a Klook confirmation question gets only the booking-channel-policy quote, with no "voucher"', async () => {
    const q = 'I booked through Klook, can you confirm my booking?'
    expect(fsOf({ questions: [q], topics: [] }).policies.map((p) => p.id)).toContain('POL-booking')
    const out = await run({ questions: [q], topics: [] }, { inboundText: q })
    expect(out.noData).toBe(true)
    expect(out.reply).toContain('WhatsApp and email are support channels only')
    expect(out.reply).toContain('never create, confirm, modify, cancel, or transfer a booking')
    expect(out.reply).not.toMatch(/voucher|team|don't have/i)
    expect(out.reply).not.toMatch(/[{}]/)
    expect(callLLM).not.toHaveBeenCalled()
  })

  it('in a mixed message the model only answers the answerable question; the no-data line is added by code', async () => {
    const qs = ['How much is the Bali tour?', ATM]
    reply(CLEAN)
    const out = await run({ questions: qs }, { inboundText: qs.join(' ') })
    expect(out.noData).toBe(true)
    expect(out.action).toBe('passed')
    expect(callLLM).toHaveBeenCalledTimes(1)
    expect(callOpts(0)?.context).toContain('How much is the Bali tour?')
    expect(callOpts(0)?.context).not.toContain(`- ${ATM}`)
    expect(out.reply).toContain('Rp4.050.000')
    expect(out.reply).toContain("I don't have")
    expect(out.reply).toContain('at least IDR 500,000 per person')
  })
})

describe('add-on total', () => {
  it('Bali 3D2N for 4 + Uluwatu: add-on 1.300.000, total 15.500.000, deposit 3.100.000 pass the checks', async () => {
    // "transport", the price line's own word for the add-on ("add-on Transport to Uluwatu"): a paraphrase is not grounded.
    const text = `The total with the Uluwatu transport is *Rp15.500.000* and the deposit is *Rp3.100.000* {F:P1-price}.`
    reply(text)
    const out = await run({ pax: 4, addOnMentions: [{ area: 'uluwatu', direction: 'dropoff' }], questions: ['How much for 4 people with a drop-off at Uluwatu?'] })
    expect(out.action).toBe('passed')
    expect(out.reply).toContain('Rp15.500.000')
    expect(out.reply).toContain('Rp3.100.000')
  })
})

describe('toReplyVerification', () => {
  const outcome = (over: Partial<VerifiedOutcome>): VerifiedOutcome => ({ reply: 'x', findings: [], attempts: 1, action: 'passed', noData: false, ...over })

  it('maps a stripped outcome', () => {
    const findings: ClaimFinding[] = [
      { kind: 'amount', sentence: 'a', detail: 'Rp5.123.000 is not a fact', verdict: 'contradicted', amount: 5123000 },
      { kind: 'hotel', sentence: 'b', detail: 'Hotel Foo is not in the plan', verdict: 'contradicted' },
      { kind: 'wrong_tier', sentence: 'c', detail: 'tier', verdict: 'contradicted', amount: 2850000 },
      { kind: 'url', sentence: 'd', detail: 'https://evil.example is not an allowed link', verdict: 'contradicted' },
      { kind: 'guarantee', sentence: 'e', detail: 'no promises', verdict: 'contradicted' },
      { kind: 'prohibited', sentence: 'f', detail: '"zero risk" is prohibited wording', verdict: 'contradicted' },
    ]
    const v = toReplyVerification(outcome({ findings, attempts: 2, action: 'stripped' }))
    expect(v.status).toBe('PASSED_AFTER_RETRY')
    expect(v.attempts).toBe(2)
    expect(v.fabricatedPrices).toEqual([5123000])
    expect(v.wrongPaxTierPrices).toEqual([2850000])
    expect(v.unknownUrls).toEqual(['https://evil.example'])
    expect(v.guaranteeViolations).toHaveLength(2)
    expect(v.unsupportedClaims).toEqual(['hotel: Hotel Foo is not in the plan'])
    expect(v.unverifiedPrices).toEqual([])
    expect(v.misdirectedUrls).toEqual([])
  })

  it('a passed outcome is PASSED', () => {
    expect(toReplyVerification(outcome({})).status).toBe('PASSED')
  })
})

describe('the context of the compose call', () => {
  it('asks for several packages when the fact sheet recommends several', async () => {
    reply(CLEAN)
    await run({ packageMentions: [], origin: 'Surabaya', questions: ['What do you recommend from Surabaya?'] })
    const n = fsOf({ packageMentions: [], origin: 'Surabaya' }).recommended.length
    expect(callOpts(0)?.context).toMatch(new RegExp(`recommend exactly ${n} packages?`, 'i'))
  })
})

describe('send guard: malformed tags never reach the customer', () => {
  const HOMESTAY = 'You stay at Joglo Kecombrang Bromo and Riverside Homestay'
  const TAGLIKE = /[{}[\]]|\bP\d+-[a-z]|\b[FK]:/i

  it.each([
    ['a spaced tag next to a valid one', `${HOMESTAY} {F:P1-hotels} {F: P1-hotels}.`],
    ['a tag without its F prefix', `${HOMESTAY} {P1-hotels} {F:P1-hotels}.`],
    ['a bare id in parentheses', `${HOMESTAY} (P1-hotels) {F:P1-hotels}.`],
    ['a square-bracket tag', `${HOMESTAY} [F:P1-hotels] {F:P1-hotels}.`],
  ])('%s is removed', async (_label, draft) => {
    reply(draft)
    const out = await run()
    expect(out.reply).toBe(`${HOMESTAY}.`)
    expect(out.reply).not.toMatch(TAGLIKE)
  })

  it('a stray brace that cannot be removed falls back to the minimal reply', async () => {
    reply(`${HOMESTAY} {F:P1-hotels} }`)
    const out = await run()
    expect(out.action).toBe('minimal')
    expect(out.reply).toBe(minimalReply(fsOf()))
  })
})

describe('connector-only replies', () => {
  it('a draft that is only a connector gives the minimal reply', async () => {
    reply('Here are the options:')
    const out = await run()
    expect(out.action).toBe('minimal')
    expect(out.reply).toBe(minimalReply(fsOf()))
  })

  it('a connector plus one unsourced line that is dropped after the rewrite gives the minimal reply', async () => {
    const draft = 'Here are the options:\n• Bali sunrise jeep included for free'
    reply(draft, draft)
    const out = await run()
    expect(callLLM).toHaveBeenCalledTimes(2)
    expect(out.action).toBe('minimal')
    expect(out.reply).toBe(minimalReply(fsOf()))
  })

  it('an acknowledgement alone for an ATM question becomes the acknowledgement plus the nearest sourced fact', async () => {
    reply("I don't have that information.")
    const out = await run({ questions: ['Is there an ATM near the hotel?'], topics: [] })
    expect(out.reply).toMatch(/^I don't have (the details on that|that information)\./)
    expect(out.reply).toContain('at least IDR 500,000 per person')
    expect(out.reply).not.toMatch(/team|[{}]/)
  })

  it('never two acknowledgement sentences in a row (no recommendation + a no-data question)', async () => {
    const ATM = 'Is there an ATM near the Ijen homestay?'
    const intent = intentOf({ questions: ['How cold is Bromo and what should I wear?', ATM] })
    const fs = { ...buildFactSheet(intent, snap, { extraUrls: [], knowledge: [bromoCold] }, TODAY), recommended: [] }
    vi.mocked(callLLM).mockRejectedValueOnce(new Error('timeout'))
    const out = await composeVerified({ inboundText: intent.questions.join(' '), history, intent, fs, knowledge: [bromoCold], isFirstBotReply: false })
    expect(out.action).toBe('minimal')
    expect((out.reply.match(/I don't have/g) ?? []).length).toBe(1)
  })
})

describe('promises and marketing claims', () => {
  it('"our team will check" is removed even with a valid tag', async () => {
    const promise = `Our team will check the availability of the ${NAME} for you {F:P1}.`
    reply(`${PRICE} ${promise}`, `${PRICE} ${promise}`)
    const out = await run()
    expect(out.findings.some((f) => f.kind === 'promise')).toBe(true)
    expect(out.action).toBe('stripped')
    expect(out.reply).not.toMatch(/team|check/i)
    expect(out.reply).toContain('Rp4.050.000')
  })

  it('a promise clause is cut and the correct part of the sentence stays', async () => {
    const mixed = `The *${NAME}* is *Rp4.050.000* per person for 2 people and the team will check it {F:P1-price}.`
    reply(mixed, mixed)
    const out = await run()
    expect(out.action).toBe('stripped')
    expect(out.reply).toBe(`The *${NAME}* is *Rp4.050.000* per person for 2 people.`)
  })

  it('a marketing clause is cut and the price stays', async () => {
    const mixed = `The *${NAME}* is *Rp4.050.000* per person for 2 people and it is the most popular choice {F:P1-price}.`
    reply(mixed, mixed)
    const out = await run()
    expect(out.findings.some((f) => f.kind === 'marketing' && f.verdict === 'unsupported')).toBe(true)
    expect(out.reply).toBe(`The *${NAME}* is *Rp4.050.000* per person for 2 people.`)
  })

  it('a promise or marketing clause that is not a trailing statement drops the whole sentence, never a fragment', async () => {
    const cases: Array<[string, string]> = [
      ['a list that shares the verb', 'Joglo Kecombrang Bromo and Riverside Homestay are highly rated {F:P1-hotels}.'],
      ['a bad first clause', `Our most popular trip is the *${NAME}*, at *Rp4.050.000* per person for 2 people {F:P1-price}.`],
      ['a bad first clause with "it"', 'It is our most popular trip, at *Rp4.050.000* per person for 2 people {F:P1-price}.'],
    ]
    for (const [, sentence] of cases) {
      vi.mocked(callLLM).mockReset()
      reply(`${HOTELS} ${sentence}`, `${HOTELS} ${sentence}`)
      const out = await run()
      expect(out.action).toBe('stripped')
      expect(out.reply).toBe('You stay at Joglo Kecombrang Bromo and Riverside Homestay.')
    }
  })

  it('a trailing statement clause is cut and the clean head stays', async () => {
    const mixed = `The *${NAME}* is *Rp4.050.000* per person for 2 people, which is the most popular choice {F:P1-price}.`
    reply(mixed, mixed)
    const out = await run()
    expect(out.reply).toBe(`The *${NAME}* is *Rp4.050.000* per person for 2 people.`)
  })

  it('a trailing clause without source words is cut and the clean head stays (C1)', async () => {
    const mixed = `The *${NAME}* is *Rp4.050.000* per person for 2 people, and it is a great choice for families {F:P1-price}.`
    reply(mixed, mixed)
    const out = await run()
    expect(out.findings.some((f) => f.kind === 'ungrounded')).toBe(true)
    expect(out.reply).toBe(`The *${NAME}* is *Rp4.050.000* per person for 2 people.`)
  })

  it('an unsourced rule riding on a price never reaches the customer (C1)', async () => {
    const mixed = `The *${NAME}* is *Rp4.050.000* per person for 2 people, payable later {F:P1-price}.`
    reply(mixed, mixed)
    const out = await run()
    expect(out.reply).not.toMatch(/later/i)
  })

  it('a correct price sentence is never touched', async () => {
    reply(CLEAN)
    const out = await run()
    expect(out.action).toBe('passed')
  })
})

describe('acknowledgements and tag-like text', () => {
  it('two acknowledgement sentences on one line keep only the first', async () => {
    reply(`${PRICE} I don't have that information. I don't have the details on that.`)
    const out = await run()
    expect((out.reply.match(/I don't have/g) ?? []).length).toBe(1)
    expect(out.reply).toContain('Rp4.050.000')
  })

  it('text that only looks like a tag is untouched: (p1 and p2), p3-course, f: 5 degrees; real tag spellings are removed', () => {
    const plain = 'See (p1 and p2), a p3-course meal and f: 5 degrees.'
    expect(scrubTags(plain)).toBe(plain)
    expect(scrubTags('You stay here {F: P1-hotels} (P1-hotels) [F:x] P1-hotels.')).toBe('You stay here.')
    expect(scrubTags('You stay here }')).toBeNull()
  })
})

describe('robustness', () => {
  it('a checker that throws still gives a reply (the minimal one), never an exception', async () => {
    const { checkInclusions } = await import('./claim-check')
    vi.mocked(checkInclusions).mockImplementationOnce(() => {
      throw new Error('boom')
    })
    reply(CLEAN)
    const out = await run()
    expect(out.action).toBe('minimal')
    expect(out.reply).toBe(minimalReply(fsOf()))
  })

  it('the booking policy is built from the inbound text when the intent has no questions', async () => {
    const q = 'I booked via Klook, can you confirm?'
    const intent = intentOf({ questions: [], topics: [] })
    const fs = buildFactSheet(intent, snap, { extraUrls: [], knowledge: [], inboundText: q }, TODAY)
    expect(fs.policies.map((p) => p.id)).toContain('POL-booking')
    const out = await composeVerified({ inboundText: q, history, intent, fs, knowledge: [], isFirstBotReply: false })
    expect(out.noData).toBe(true)
    expect(out.reply).toContain('WhatsApp and email are support channels only')
    expect(out.reply).not.toMatch(/voucher|team/i)
  })
})

describe('pleasantryReply (I7)', () => {
  const opts = { isFirstBotReply: false, hasRecommendation: false, prohibitedWording: ['our expert team'] }

  it('is a short fixed connector: no fact, no question, no acknowledgement of missing data', () => {
    for (const text of [pleasantryReply(opts), pleasantryReply({ ...opts, hasRecommendation: true }), pleasantryReply({ ...opts, isFirstBotReply: true })]) {
      expect(text).not.toMatch(/\?|\d|don't have|team|\{/i)
      expect(text.split(/(?<=[.!])\s+/).length).toBeLessThanOrEqual(2)
    }
  })

  it('greets only on the first bot reply, and refers back to the booking only when packages were recommended', () => {
    expect(pleasantryReply(opts)).toBe('Happy to help with your trip.')
    expect(pleasantryReply({ ...opts, isFirstBotReply: true })).toBe('Hi! Happy to help with your trip.')
    expect(pleasantryReply({ ...opts, hasRecommendation: true })).toBe('Happy to help with your booking.')
  })
})

describe('nearestFacts without a link (M6)', () => {
  it('a package with no tier for the group size and no url never leaves "on the official page:" dangling', async () => {
    const q = 'Can I bring my drone?'
    const intent = intentOf({ questions: [q], topics: [], packageMentions: ['tours/from-surabaya/ijen-2d1n'], pax: 1 })
    const fs = buildFactSheet(intent, snap, { extraUrls: [], knowledge: noKnowledge }, TODAY)
    expect(fs.recommended[0]?.quote.noTierForPax).toBe(true)
    fs.recommended[0] = { ...fs.recommended[0], url: null }
    const out = await composeVerified({ inboundText: q, history, intent, fs, knowledge: noKnowledge, isFirstBotReply: false })
    expect(out.noData).toBe(true)
    expect(out.reply).not.toMatch(/official page/i)
    expect(out.reply.trim()).not.toMatch(/:$/)
    expect(out.reply).toContain(fs.recommended[0].pkg.name)
  })
})
