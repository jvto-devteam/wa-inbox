// Claim checker of the verified bot (spec 5.7). Code only, no model: every check below is a regex or a lookup against
// the FactSheet / the knowledge quoted this turn. It never invents or rewrites a fact; it only reports what is wrong
// (`contradicted`) or has no evidence (`unsupported`) so the caller can rewrite once and then drop the sentence.
//
//   checkDeterministic  amounts, tiers, links, dates, packages, hotels, vehicles, pick-up, status, wording, language
//   checkInclusions     included / excluded / paid add-on claims against the contract rows of the FactSheet
//   checkPolicies       deposit, balance deadlines, refunds, pay on arrival, booking through chat
//   checkAttribution    every information sentence must carry a {F:<id>} / {K:<n>} tag, and {K:n} sentences must
//                       stay inside their source text

import { extractRupiahAmounts, extractUrls, isDerivableAmount } from '@/lib/bot/reply-verifier'
import { parseDates } from '@/lib/ekosistem/dates'
import type { KnowledgeDoc } from '@/lib/ekosistem/types'
import { factIds, renderFactSheet, type FactSheet } from './fact-sheet'
import { INCLUSION_VOCAB, type InclusionStatus } from './inclusions'
import type { TurnIntent } from './intent'
import { CONNECTOR_PHRASES, lengthViolation } from './persona'

export type ClaimKind =
  | 'unsourced'
  | 'ungrounded'
  | 'amount'
  | 'wrong_tier'
  | 'pax_assumption'
  | 'url'
  | 'date'
  | 'package'
  | 'route'
  | 'hotel'
  | 'vehicle'
  | 'pickup_time'
  | 'current_status'
  | 'prohibited'
  | 'discount'
  | 'language'
  | 'data_question'
  | 'inclusion'
  | 'policy'
  | 'guarantee'
  | 'length'
  | 'promise'
  | 'marketing'
  | 'internal'

export type ClaimFinding = {
  kind: ClaimKind
  sentence: string
  detail: string
  verdict: 'contradicted' | 'unsupported'
  /** Set for `amount` and `wrong_tier`. */
  amount?: number
  /** Set for an `ungrounded` finding about one clause: the clause whose content words are not in the source. */
  clause?: string
}

export type TaggedSentence = { text: string; tags: string[]; isConnector: boolean }

type Rec = FactSheet['recommended'][number]
type KnowledgeRef = KnowledgeDoc & { ref: string }

const finding = (
  kind: ClaimKind,
  sentence: string,
  detail: string,
  verdict: ClaimFinding['verdict'],
  amount?: number,
): ClaimFinding => (amount === undefined ? { kind, sentence, detail, verdict } : { kind, sentence, detail, verdict, amount })

// --- Splitting ---------------------------------------------------------------------------------------------------

const TAG_SRC = String.raw`\{[FK]:?[^}\s]+\}`
const TAG_RE = /\{([FK]):?([^}\s]+)\}/g
const TAG_STRIP = new RegExp(String.raw`\s*${TAG_SRC}`, 'g')
// A sentence ends at . ! ? (then optional tags) and the next one starts with a capital, digit, quote, bracket, bullet or emoji.
const SENTENCE_SPLIT = new RegExp(String.raw`(?<=[.!?](?:\s*${TAG_SRC})*)\s+(?!${TAG_SRC})(?=[\p{Lu}\d"“'(*•]|\p{Extended_Pictographic})`, 'u')
const LIST_LINE = /^\s*(?:•\s*|-\s+|\*\s+|\d+[.)]\s+)/
const ABBREVIATION = /\b(?:e\.g|i\.e|vs|approx|incl|mt|mr|mrs|dr|st|no|jl|a\.m|p\.m)\./gi
const DOT_MARK = '\u0001'

const protectAbbreviations = (s: string): string => s.replace(ABBREVIATION, (m) => m.replace(/\./g, DOT_MARK))
const restoreAbbreviations = (s: string): string => s.replace(new RegExp(DOT_MARK, 'g'), '.')

/** A unit with no word left once links and punctuation are gone (a bare link, an emoji) states nothing. */
const hasNoWords = (text: string): boolean => !/[\p{L}\p{N}]/u.test(text.replace(/https?:\/\/\S+/gi, ''))

/**
 * One unit per sentence, and one per list line. `text` is the unit without its source tags and list bullet; `tags` are
 * the tags as written, without braces ("F:P1-price", "K:1").
 */
export function splitTagged(reply: string): TaggedSentence[] {
  const out: TaggedSentence[] = []
  for (const rawLine of reply.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    const parts = LIST_LINE.test(line) ? [line] : protectAbbreviations(line).split(SENTENCE_SPLIT).map(restoreAbbreviations)
    for (const part of parts) {
      const tags = [...part.matchAll(TAG_RE)].map((m) => `${m[1]}:${m[2]}`)
      const text = part
        .replace(TAG_STRIP, '')
        .replace(LIST_LINE, '')
        .replace(/\s+([.,!?:;])/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .trim()
      if (text === '') continue
      out.push({ text, tags, isConnector: hasNoWords(text) || CONNECTOR_PHRASES.some((re) => re.test(text)) })
    }
  }
  return out
}

const infoUnits = (reply: string): TaggedSentence[] => splitTagged(reply).filter((u) => !u.isConnector)

// --- Shared helpers ----------------------------------------------------------------------------------------------

const norm = (s: string): string => s.toLowerCase().replace(/[*_]/g, '').replace(/\s+/g, ' ').trim()
const sameAmount = (a: number, b: number): boolean => Math.abs(a - b) < 0.5
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const NEGATION = /\b(?:cannot|can['’]?t|can not|not|never|no|won['’]?t|isn['’]?t|aren['’]?t|don['’]?t|doesn['’]?t|do not|unable|without)\b/i

/** The clause (between commas, semicolons and dashes) that contains position `at`. */
function clauseAround(text: string, at: number): string {
  const before = text.slice(0, at)
  const start = Math.max(before.lastIndexOf(','), before.lastIndexOf(';'), before.lastIndexOf('—'), before.lastIndexOf('–')) + 1
  const next = /[,;—–]/.exec(text.slice(at))
  return text.slice(start, next ? at + next.index : text.length)
}

/** True when `re` matches somewhere and that match is not negated inside its own clause ("No problem, I can ..." is not). */
function hasUnnegatedMatch(text: string, re: RegExp): boolean {
  const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
  for (const m of text.matchAll(global)) if (!NEGATION.test(clauseAround(text, m.index ?? 0))) return true
  return false
}

/** The recommended packages a sentence is about: by its fact tags (P1, P2-price ...), else by the package name in it. */
function recsFor(u: TaggedSentence, fs: FactSheet): Rec[] {
  const byTag = fs.recommended.filter((r) => u.tags.some((t) => t === `F:${r.id}` || t.startsWith(`F:${r.id}-`)))
  if (byTag.length > 0) return byTag
  const text = norm(u.text)
  return fs.recommended.filter((r) => text.includes(norm(r.pkg.name)))
}

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 }
const COUNT = `(\\d{1,3}|${Object.keys(WORD_NUMBERS).join('|')})`
const PAX_UNIT = '(?:people|persons?|pax|guests?|travell?ers?|adults?|of you|participants?|orang)'
const countOf = (token: string): number => (/^\d/.test(token) ? Number(token) : (WORD_NUMBERS[token.toLowerCase()] ?? 0))

/** Group sizes a sentence states: "for 4 people", "11 or more guests", "4-9 guests", "the two of you", "for 2". */
function paxCounts(text: string, loose = false): number[] {
  const found = new Set<number>()
  const add = (n: number) => {
    if (n >= 1 && n <= 200) found.add(n)
  }
  const range = new RegExp(`(\\d{1,3})\\s*(?:-|–|—|to)\\s*(\\d{1,3})${loose ? `(?:\\s*${PAX_UNIT})?` : `\\s*${PAX_UNIT}`}\\b`, 'gi')
  for (const m of text.matchAll(range)) {
    const lo = Number(m[1])
    const hi = Number(m[2])
    if (hi >= lo && hi - lo <= 60) for (let n = lo; n <= hi; n++) add(n)
  }
  for (const m of text.matchAll(new RegExp(`\\b${COUNT}\\s*(?:\\+|or more|and (?:above|more)|plus)?\\s*${PAX_UNIT}\\b`, 'gi'))) add(countOf(m[1]))
  for (const m of text.matchAll(new RegExp(`\\bfor\\s+${COUNT}\\b(?!\\s*(?:days?|nights?|hours?|%|k\\b|\\d|\\.\\d))`, 'gi'))) add(countOf(m[1]))
  for (const m of text.matchAll(new RegExp(`\\b(?:group|party) of ${COUNT}\\b`, 'gi'))) add(countOf(m[1]))
  return [...found]
}

const RANGE_UPPER =
  /(?:rp|idr)\s*\.?\s*[\d.,]*\d\s*(?:rb|ribu|jt|juta|k)?\s*(?:[-–—]|to)\s*(\d[\d.,]*\d|\d)\s*(rb|ribu|jt|juta|k)?\b/gi

/** Rupiah amounts of a sentence, including the upper end of a range ("Rp250.000–350.000"). */
const TRAILING_RUPIAH = /(\d[\d.,]*\d|\d)\s*(?:idr|rupiah)\b/gi
const MILLION_RUPIAH = /(\d+(?:[.,]\d+)?)\s*million\s*(?:rupiah|idr)\b/gi
const FOREIGN_CURRENCY =
  /\b(?:usd|aud|sgd|eur|gbp|us\$|a\$|s\$)\s*(\d[\d.,]*)|[$€£]\s*(\d[\d.,]*)|(\d[\d.,]*)\s*(?:usd|aud|sgd|eur|gbp|dollars?|euros?)\b/gi

/** Amounts written in a currency other than rupiah ("USD 300", "$300", "300 euros"). */
function foreignAmounts(text: string): number[] {
  return [...text.matchAll(FOREIGN_CURRENCY)].map((m) => Number.parseFloat((m[1] ?? m[2] ?? m[3]).replace(/,/g, '')) || 0)
}

function amountsIn(text: string): number[] {
  const out = extractRupiahAmounts(text)
  for (const m of text.matchAll(TRAILING_RUPIAH)) out.push(...extractRupiahAmounts(`Rp${m[1]}`))
  for (const m of text.matchAll(MILLION_RUPIAH)) out.push(Number(m[1].replace(',', '.')) * 1_000_000)
  for (const m of text.matchAll(RANGE_UPPER)) {
    for (const a of extractRupiahAmounts(`Rp${m[1]}${m[2] ?? ''}`)) if (a >= 1000) out.push(a)
  }
  return out
}

// --- Dates -------------------------------------------------------------------------------------------------------

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const WEEKDAY_RE = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi
const weekdayName = (iso: string): string => WEEKDAYS[new Date(`${iso}T12:00:00Z`).getUTCDay()]

const CLOSED_CLAIM = /\b(?:closed?|closes|closing|shut|tutup)\b|\b(?:not|isn['’]?t|aren['’]?t)\s+(?:open|available)\b|\bunavailable\b/i
const NOT_CLOSED = /\b(?:not|never|no)\s+(?:be\s+)?(?:closed|shut)\b|\bno\s+closures?\b/i
const STRONG_OPEN = /\b(?:open|available|definitely|certainly|guaranteed|for sure|pasti|buka)\b/i
const WEAK_OPEN = /\b(?:fine|ok|okay|possible|works?|no problem|good to go)\b/i

const STATUS_NOW: readonly RegExp[] = [
  /\b(?:currently|right now|at the moment|for now|as of now|today|this morning|tonight|these days|this week|nowadays|lately)\b[^.?!]{0,40}\b(?:open|closed|shut|safe|erupting|erupted|active|calm|quiet)\b/i,
  /\b(?:open|closed|shut|safe|erupting|active|calm|quiet)\b[^.?!]{0,25}\b(?:currently|right now|at the moment|as of now|today|now|these days|this week|nowadays|lately)\b/i,
  // Safety and sightings are never stated as a fact: "safe to visit", "blue fire is visible every night".
  /\bsafe to (?:visit|climb|hike|trek|go)\b|\b(?:is|are|it['’]s)\s+(?:(?:completely|totally|perfectly|very|quite|generally|usually)\s+)?safe\b|\bvisible every\b/i,
  /\b(?:will|would|is going to)\s+(?:definitely |certainly |surely |always )?be\s+(?:open|closed)\b/i,
  /\b(?:definitely|certainly|surely|for sure|guaranteed)\s+(?:be\s+)?(?:open|closed|safe)\b/i,
  /\b(?:alert\s+level|status|level)\s+(?:is|at|of)?\s*(?:\d|one|two|three|four|normal|waspada|siaga|awas)\b|\bsiaga\b|\bwaspada\b|\bawas\b/i,
]

type DateKnowledge = { closed: boolean; confirmedOpen: boolean }

const isFirstFriday = (iso: string): boolean => weekdayName(iso) === 'friday' && Number(iso.slice(8, 10)) <= 7
const CLIMB_CONTEXT = /\bijen\b[^.]*\b(?:climb|hike|trek)\w*|\b(?:climb|hike|trek)\w*\b[^.]*\bijen\b/i

function dateKnowledge(iso: string, fs: FactSheet, named: Rec[], climbContext: boolean): DateKnowledge | null {
  const climb = fs.ijenClimbCheck
  if (climb && climb.fact.iso === iso) return { closed: climb.fact.ijenClosedIfClimbDay || climb.fact.closures.length > 0, confirmedOpen: false }
  if (climb?.alternatives.includes(iso) || fs.recommended.some((r) => r.alternativeStartDates.includes(iso))) return { closed: false, confirmedOpen: true }
  if (climbContext) {
    // The sentence itself calls this date the Ijen climb day: judge it as one, whatever role the customer's date had.
    const fact = fs.dates.find((d) => d.iso === iso)
    return { closed: fact ? fact.ijenClosedIfClimbDay || fact.closures.length > 0 : isFirstFriday(iso), confirmedOpen: false }
  }
  const start = fs.dates.find((d) => d.iso === iso)
  if (start) {
    const recs = named.length > 0 ? named : fs.recommended
    // A tour start is not closed by Rijik; its Ijen climb day (a few days later) is. Only a JVTO closure closes the start.
    const closed = start.closures.some((c) => c.scope === 'jvto') || recs.some((r) => r.ijenDate?.ijenClosedIfClimbDay === true)
    return { closed, confirmedOpen: false }
  }
  const asClimb = fs.recommended.find((r) => r.ijenDate?.iso === iso)?.ijenDate
  if (asClimb) return { closed: asClimb.ijenClosedIfClimbDay || asClimb.closures.length > 0, confirmedOpen: false }
  return null
}

function todayIsRecordedClosed(fs: FactSheet): boolean {
  const facts = [...fs.dates, ...(fs.ijenClimbCheck ? [fs.ijenClimbCheck.fact] : [])]
  return facts.some((f) => f.iso === fs.todayIso && (f.ijenClosedIfClimbDay || f.closures.length > 0))
}

function statusChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  if (!STATUS_NOW.some((re) => re.test(u.text))) return []
  if (CLOSED_CLAIM.test(u.text) && !/\bopen\b/i.test(u.text) && todayIsRecordedClosed(fs)) return []
  return [finding('current_status', u.text, 'a statement about whether a volcano is open, closed or safe today has no recorded closure behind it', 'unsupported')]
}

const EVERY_FRIDAY = /\b(?:every|each|all)\s+fridays?\b|\bfridays\b/i

function dateChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  const text = u.text
  if (/\bijen\b/i.test(text) && CLOSED_CLAIM.test(text) && EVERY_FRIDAY.test(text) && !NOT_CLOSED.test(text)) {
    return [finding('date', text, 'Ijen is closed on the first Friday of the month only (Rijik), not every Friday', 'contradicted')]
  }
  const parsed = parseDates(text, fs.todayIso)
  const isos = [...new Set(parsed.flatMap((d) => (d.iso ? [d.iso] : [])))]
  if (isos.length === 0) return []
  const out: ClaimFinding[] = []

  const names = [...text.matchAll(WEEKDAY_RE)].map((m) => m[1].toLowerCase())
  if (names.length > 0) {
    const wrong: string[] = []
    if (isos.length === 1) {
      for (const n of names) if (n !== weekdayName(isos[0])) wrong.push(`${n} is not ${isos[0]} (${weekdayName(isos[0])})`)
    } else {
      for (const d of parsed) {
        if (!d.iso) continue
        const at = text.indexOf(d.raw)
        const before = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b[,\s]*(?:the\s+)?$/i.exec(text.slice(Math.max(0, at - 24), at))
        if (before && before[1].toLowerCase() !== weekdayName(d.iso)) wrong.push(`${before[1].toLowerCase()} is not ${d.iso} (${weekdayName(d.iso)})`)
      }
    }
    for (const w of wrong) out.push(finding('date', text, `weekday does not match the date: ${w}`, 'contradicted'))
  }

  // "open right now" style claims are the current_status check's; this one is about a named date.
  if (STATUS_NOW.some((re) => re.test(text))) return out
  const closedClaim = CLOSED_CLAIM.test(text) && !NOT_CLOSED.test(text)
  const strongOpen = !closedClaim && STRONG_OPEN.test(text)
  const weakOpen = !closedClaim && WEAK_OPEN.test(text)
  if (!closedClaim && !strongOpen && !weakOpen) return out

  const named = recsFor(u, fs)
  for (const iso of isos) {
    const known = dateKnowledge(iso, fs, named, CLIMB_CONTEXT.test(text))
    if (closedClaim) {
      if (known?.closed) continue
      out.push(
        known?.confirmedOpen
          ? finding('date', text, `${iso} is recorded as an open date, not a closed one`, 'contradicted')
          : finding('date', text, `no closure is recorded for ${iso}`, 'unsupported'),
      )
    } else if (known?.closed) {
      out.push(finding('date', text, `${iso} is closed for Ijen in the fact sheet`, 'contradicted'))
    } else if (strongOpen && !known?.confirmedOpen) {
      out.push(finding('date', text, `the fact sheet does not confirm ${iso} is open (no recorded closure is not a confirmation)`, 'unsupported'))
    }
  }
  return out
}

// --- Amounts -----------------------------------------------------------------------------------------------------

/** Amounts of the quote that are not tier prices: this tier's price, subtotal, total, deposit, group discount, add-ons. */
function nonTierAmounts(fs: FactSheet): number[] {
  const out: number[] = []
  // Not a tour choice (D2): the package quote is not stated, only the add-ons the customer asked about.
  for (const r of fs.listMode ? fs.recommended : []) {
    const q = r.quote
    for (const a of [q.pricePerPerson, q.packageSubtotal, q.total, q.deposit.amount, q.groupBenefit?.discount ?? null]) if (a !== null) out.push(a)
    for (const line of q.addOns) out.push(line.unitPrice, line.subtotal)
  }
  for (const line of fs.addOns) out.push(line.unitPrice, line.subtotal)
  return out
}

const PER_PERSON = /\bper\s+(?:person|pax|guest|head)\b|\beach\b|\bpp\b|\/\s*pax\b|\bp\.p\./i
const FOR_TWO = /\bfor\s+(?:2|two)\b(?!\s*(?:nights?|days?)\b)|\b(?:2|two)\s+(?:people|persons?|pax|guests?|travell?ers?|adults?)\b/i

const inTier = (tier: { paxMin: number; paxMax: number | null }, n: number): boolean => n >= tier.paxMin && (tier.paxMax === null || n <= tier.paxMax)

function amountChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  const amounts = amountsIn(u.text)
  const foreign = foreignAmounts(u.text)
  if (amounts.length === 0 && foreign.length === 0) return []
  const out: ClaimFinding[] = foreign.map((x) => finding('amount', u.text, 'prices are only ever stated in rupiah, as in the fact sheet', 'contradicted', x))
  const legit = nonTierAmounts(fs)
  // Sums are derived from the quote's own amounts only. A tier price of another group size is allowed exactly (and then
  // only with its own group size, below), never as a base for multiplying.
  const tierPrices = fs.recommended.flatMap((r) => r.pkg.tiers.map((t) => t.pricePerPerson))
  const derivationBase = [...fs.allowedAmounts.filter((a) => !tierPrices.some((t) => sameAmount(t, a))), ...legit]
  const pax = paxCounts(u.text)
  for (const x of amounts) {
    const allowed = isDerivableAmount(x, derivationBase) || fs.allowedAmounts.some((a) => sameAmount(a, x)) || fs.exactOnlyAmounts.some((a) => sameAmount(a, x))
    if (!allowed) {
      out.push(finding('amount', u.text, `Rp${x.toLocaleString('id-ID')} is neither in the fact sheet nor a simple sum or multiple of the quote`, 'contradicted', x))
      continue
    }
    const own = fs.recommended.flatMap((r) => (r.quote.tier && r.quote.pricePerPerson !== null && sameAmount(r.quote.pricePerPerson, x) ? [r.quote.tier] : []))
    if (own.length > 0) {
      if (pax.length > 0 && !own.some((t) => pax.some((n) => inTier(t, n)))) {
        out.push(finding('wrong_tier', u.text, `Rp${x.toLocaleString('id-ID')} is the price for the quoted group size, but the sentence states another one`, 'contradicted', x))
      }
      continue
    }
    if (legit.some((a) => sameAmount(a, x))) continue
    const tiers = fs.otherTierPrices.filter((t) => sameAmount(t.amount, x))
    if (tiers.length > 0 && !tiers.some((t) => pax.some((n) => inTier(t, n)))) {
      const range = tiers.map((t) => `${t.paxMin}${t.paxMax === null ? '+' : t.paxMax === t.paxMin ? '' : `-${t.paxMax}`}`).join(' / ')
      out.push(finding('wrong_tier', u.text, `Rp${x.toLocaleString('id-ID')} is the price for ${range} people, but the sentence does not say that group size`, 'contradicted', x))
    }
  }

  const assumed = fs.recommended.filter((r) => r.paxIsAssumed)
  if (assumed.length > 0) {
    const isAssumedPrice = amounts.some((x) => assumed.some((r) => r.quote.pricePerPerson !== null && sameAmount(r.quote.pricePerPerson, x)))
    // "per person" next to an exact-only amount (an exclusion row or knowledge text, e.g. "carry at least IDR 500,000 per
    // person") is not a package price: only package price amounts need the group size.
    const exactOnly = (x: number): boolean => fs.exactOnlyAmounts.some((a) => sameAmount(a, x)) && !fs.allowedAmounts.some((a) => sameAmount(a, x))
    const perPersonWords = PER_PERSON.test(u.text) && amounts.some((x) => !exactOnly(x))
    const stated = isAssumedPrice ? FOR_TWO.test(u.text) || pax.includes(2) : pax.length > 0
    if ((isAssumedPrice || perPersonWords) && !stated) {
      out.push(finding('pax_assumption', u.text, 'the group size is not known: a per-person price must say "for 2 people"', 'contradicted'))
    }
  }
  return out
}

// --- Language and questions --------------------------------------------------------------------------------------

const INDONESIAN_MARKERS = /\b(?:yang|dan|untuk|kami|harga|orang|bisa|tidak)\b/gi
const ENGLISH_FUNCTION_WORDS = /\b(?:the|is|are|you|your|we|with|to|of|in|it|this|that|will|and|a)\b/i
const DATA_QUESTION =
  /\b(?:how many|what dates?|which dates?|when (?:are|would|will) you|where (?:will|are|do) you (?:start|finish|end)|how long|berapa orang|tanggal berapa|your (?:travel |trip )?dates?|group size|(?:are|will) you (?:start(?:ing)?|travell?ing|leaving|departing|finish(?:ing)?|end(?:ing)?)|(?:start(?:ing)?|finish(?:ing)?|end(?:ing)?) (?:from|in) (?:bali|surabaya))\b/i
// "Let me know your dates", "Could you share the group size": a request for the same data, even with a full stop.
const DATA_REQUEST =
  /\b(?:let me know|could you (?:please )?(?:share|tell|send|give|confirm)|can you (?:please )?(?:share|tell|send|give|confirm)|please (?:share|tell|send|let me know|confirm)|tell me|kindly (?:share|send|tell))\b[^.?!]*\b(?:dates?|group size|how many|pax|people|guests|travell?ers|starting|start|finish|end|cities|city|days|nights)\b/i

function languageChecks(u: TaggedSentence): ClaimFinding[] {
  const out: ClaimFinding[] = []
  const markers = new Set((u.text.match(INDONESIAN_MARKERS) ?? []).map((m) => m.toLowerCase()))
  if (markers.size >= 2 && !ENGLISH_FUNCTION_WORDS.test(u.text)) out.push(finding('language', u.text, 'the reply must be in English', 'contradicted'))
  if ((u.text.trim().endsWith('?') && DATA_QUESTION.test(u.text)) || DATA_REQUEST.test(u.text)) out.push(finding('data_question', u.text, 'never ask the customer for dates, group size, cities or length', 'contradicted'))
  return out
}

// --- Packages, routes, hotels, vehicles, pick-up ------------------------------------------------------------------

const PACKAGE_NAME = /\b\d+[\s-]*Days?\s+[A-Z][^.!?\n•·|{}]*?\s+from\s+[A-Z][a-z]+(?:\s+to\s+[A-Z][a-z]+)?/g
const END_CLAIM = /\b(?:ends?|ending|finish(?:es|ing)?|returns?|returning|drops?\s+(?:you|guests|everyone)?\s*off|dropped\s+off)\s+(?:in|at|to|back\s+(?:in|to))\s+([A-Z][a-z]+)/g
const START_CLAIM = /\b(?:starts?|starting|begins?|departs?)\s+(?:in|from|at)\s+([A-Z][a-z]+)/g

function packageChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  const official = new Set(fs.packageNames.map(norm))
  const out: ClaimFinding[] = []
  for (const m of u.text.replace(/\*/g, '').matchAll(PACKAGE_NAME)) {
    if (!official.has(norm(m[0]))) out.push(finding('package', u.text, `"${m[0]}" is not the official name of a package in the fact sheet`, 'contradicted'))
  }
  return out
}

function routeChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  let recs = recsFor(u, fs)
  if (recs.length === 0 && fs.recommended.length === 1) recs = fs.recommended
  if (recs.length === 0) return []
  const cities = new Set([
    ...STATIC_PLACES,
    ...fs.recommended.flatMap((r) => [r.pkg.originCity, r.pkg.endCity, ...r.pkg.dropoffCities, ...r.pkg.pickupCities]).map((c) => c.toLowerCase()),
  ])
  const out: ClaimFinding[] = []
  const check = (re: RegExp, pick: (r: Rec) => string, what: string) => {
    for (const m of u.text.matchAll(re)) {
      const city = m[1].toLowerCase()
      if (!cities.has(city)) continue
      for (const r of recs) {
        if (pick(r).toLowerCase() !== city) out.push(finding('route', u.text, `${r.pkg.name} ${what} ${pick(r)}, not ${m[1]}`, 'contradicted'))
      }
    }
  }
  check(END_CLAIM, (r) => r.pkg.endCity, 'ends in')
  check(START_CLAIM, (r) => r.pkg.originCity, 'starts in')
  return out
}

// Words that are a place or a kind of lodging, not the name of a hotel.
const LODGING_WORDS = new Set(['hotel', 'homestay', 'villa', 'resort', 'cabin', 'lodge', 'guesthouse', 'inn', 'hostel', 'accommodation', 'accommodations'])
const GENERIC_PLACE_WORDS = new Set(['mount', 'mt', 'crater', 'beach', 'area', 'city', 'town', 'village', 'east', 'west', 'north', 'south', 'central', 'java', 'bali', 'indonesia', 'national', 'park', 'the'])
const STAY_CLAIM =
  /\b(?:stay(?:ing|s)?|sleep(?:ing)?|overnight|accommodated|check(?:ing)?[\s-]in|lodged|booked)\s+(?:at|in|into)\s+(?:the\s+)?([A-Z][\w&'’.-]*(?:\s+(?:[A-Z][\w&'’.-]*|&))*)/g
const NAMED_LODGING = /\b((?:[A-Z][\w'’-]*\s+){0,3}(?:Hotel|Homestay|Villa|Resort|Cabin|Lodge|Guesthouse|Inn)(?:\s+[A-Z][\w'’-]*){0,3})\b/g

function hotelChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  const recs = (() => {
    const named = recsFor(u, fs)
    return named.length > 0 ? named : fs.recommended
  })()
  const hotelNames = recs.flatMap((r) => r.pkg.hotels.map((h) => norm(h.name)))
  const placeWords = new Set<string>(GENERIC_PLACE_WORDS)
  for (const r of fs.recommended) {
    for (const part of [...r.pkg.route, r.pkg.originCity, r.pkg.endCity, ...r.pkg.hotels.map((h) => h.area)]) for (const w of norm(part).split(/\W+/)) if (w) placeWords.add(w)
  }
  for (const w of STATIC_PLACES.flatMap((p) => p.split(' '))) placeWords.add(w)

  const candidates = new Set<string>()
  for (const re of [STAY_CLAIM, NAMED_LODGING]) for (const m of u.text.matchAll(re)) candidates.add(m[1].trim())
  const out: ClaimFinding[] = []
  for (const name of candidates) {
    const words = norm(name).split(/[^a-z0-9]+/).filter((w) => w !== '' && w !== '&')
    const isName = words.some((w) => !placeWords.has(w) && !LODGING_WORDS.has(w))
    if (!isName) continue
    const n = norm(name)
    if (hotelNames.some((h) => h.includes(n) || n.includes(h))) continue
    out.push(finding('hotel', u.text, `"${name}" is not in the accommodation plan of the package${hotelNames.length > 0 ? ` (${recs.flatMap((r) => r.pkg.hotels.map((h) => h.name)).join(', ')})` : ''}`, 'contradicted'))
  }
  return out
}

function vehicleTags(vehicle: string): Set<string> {
  const v = vehicle.toLowerCase()
  const tags = new Set<string>()
  if (/\bmpv\b|avanza/.test(v)) tags.add('mpv')
  if (/hiace|minibus/.test(v)) tags.add('hiace')
  return tags
}

function vehicleChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  const claimed = vehicleTags(u.text)
  if (claimed.size === 0) return []
  let pax = paxCounts(u.text, true)
  if (pax.length === 0) {
    const known = fs.recommended.filter((r) => !r.paxIsAssumed)
    if (known.length === 0) return []
    pax = [known[0].referencePax]
  }
  const allowed = new Set<string>()
  for (const n of pax) {
    const rule = fs.vehicleRules.find((r) => n >= r.minPax && (r.maxPax === null || n <= r.maxPax))
    if (rule) for (const t of vehicleTags(rule.vehicle)) allowed.add(t)
  }
  if (allowed.size === 0) return []
  const wrong = [...claimed].filter((t) => !allowed.has(t))
  return wrong.length === 0
    ? []
    : [finding('vehicle', u.text, `for ${pax.join(', ')} guests the vehicle rule is ${[...allowed].join(' + ')}, not ${wrong.join(' / ')}`, 'contradicted')]
}

const PICKUP_CONTEXT = /\bpick[\s-]?ups?\b|\bpick(?:s|ed)?\s+(?:you|us|guests)\s+up\b|\bjemput\b/i
const CLOCK = /\b(\d{1,2})[:.](\d{2})\s*(am|pm)?\b|\b(\d{1,2})\s*(am|pm)\b/gi

function clockTimes(text: string): string[] {
  const out: string[] = []
  const withoutAmounts = text.replace(/(?:rp|idr)\s*\.?\s*[\d.,]+/gi, ' ')
  for (const m of withoutAmounts.matchAll(CLOCK)) {
    let hour = Number(m[1] ?? m[4])
    const minute = m[2] ?? '00'
    const meridiem = (m[3] ?? m[5])?.toLowerCase()
    if (meridiem === 'pm' && hour < 12) hour += 12
    if (meridiem === 'am' && hour === 12) hour = 0
    if (hour > 23 || Number(minute) > 59) continue
    out.push(`${String(hour).padStart(2, '0')}:${minute}`)
  }
  return out
}

function pickupChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  // Knowledge sentences are checked word for word against their source instead.
  if (u.tags.some((t) => t.startsWith('K:')) || !PICKUP_CONTEXT.test(u.text)) return []
  const times = clockTimes(u.text)
  if (times.length === 0) return []
  const named = recsFor(u, fs)
  const recs = named.length > 0 ? named : fs.recommended
  const official = new Set(recs.flatMap((r) => (r.pkg.pickupStartTime ? [r.pkg.pickupStartTime] : [])))
  if (official.size === 0) return [finding('pickup_time', u.text, 'no pick-up time is recorded for the package', 'unsupported')]
  return times
    .filter((t) => !official.has(t))
    .map((t) => finding('pickup_time', u.text, `${t} is not the pick-up time of the package (${[...official].join(' / ')})`, 'contradicted'))
}

// --- Wording, discounts, guarantees ------------------------------------------------------------------------------

const DISCOUNT_WORD =
  /\b(?:\d+(?:[.,]\d+)?\s*%\s*(?:off|discount)|discounts?|discounted|diskon|potongan|promo|special (?:offer|price|rate)|cheaper|price cut|reduce the price|lower the price|knock off)\b/i
const GROUP_WORDS = /\b(?:group|free seats?|free places?|foc|free of charge|complimentary seats?|paying guests?)\b/i

// No child price or free traveller is recorded: "children travel free", "kids go for free", "free for infants".
const FREE_TRAVELLER =
  /\b(?:child(?:ren)?|kids?|infants?|bab(?:y|ies)|toddlers?)\b[^.?!]{0,40}\b(?:free|at no (?:extra )?(?:cost|charge))\b|\bfree\b[^.?!]{0,20}\b(?:child(?:ren)?|kids?|infants?|bab(?:y|ies)|toddlers?)\b/i

function discountChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  if (hasUnnegatedMatch(u.text, FREE_TRAVELLER)) {
    return [finding('discount', u.text, 'no free or discounted traveller (children included) is recorded; every traveller pays the tier price', 'contradicted')]
  }
  if (!hasUnnegatedMatch(u.text, DISCOUNT_WORD)) return []
  const benefits = fs.recommended.flatMap((r) => (r.quote.groupBenefit ? [r.quote.groupBenefit] : []))
  if (benefits.length > 0 && GROUP_WORDS.test(u.text)) {
    const percents = [...u.text.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].map((m) => Number(m[1].replace(',', '.')))
    if (percents.every((p) => benefits.some((b) => b.discountPercent === p))) return []
  }
  return [finding('discount', u.text, 'the only discount is the group benefit in the fact sheet; no other discount may be offered', 'contradicted')]
}

const PROMISE_WORD = /\b(?:guarantee[ds]?|definitely|certainly|for sure|absolutely|promise[ds]?|pasti|dijamin|100\s*%\s*(?:sure|certain|safe))\b/i
const PROMISE_TOPIC = /\b(?:blue\s*fire|weather|sunrise|sunset|crater|summit|safe|safety|eruption|rain|fog|cloud|clear sky|views?|visibility|open)\b/i

function guaranteeChecks(u: TaggedSentence): ClaimFinding[] {
  if (!PROMISE_TOPIC.test(u.text) || !hasUnnegatedMatch(u.text, PROMISE_WORD)) return []
  return [finding('guarantee', u.text, 'blue fire, weather, sunrise, crater access and safety can never be promised', 'contradicted')]
}

// The promise family (owner: never, from the start). Each part is a way of saying that someone will act on this request.
const PROMISE_PARTS: readonly RegExp[] = [
  // "our team will check / confirm / follow up", "we'll confirm it shortly", "we will check."
  /\b(?:our |the )?(?:team|staff|office|agents?|someone|somebody|we|i)\b[^.!?]{0,15}(?:\b(?:will|can|shall)\b|['’]ll)[^.!?]{0,15}\b(?:check (?:it|that|this|(?:the )?availability|for you|with|on (?:that|it)|if|whether)|check(?=\s*(?:[.!?{]|$))|look into (?:it|this|that|your)|confirm (?:it|that|(?:the )?availability|for you|shortly|later|with|(?:your|the) (?:booking|reservation|availability))|verify (?:it|that|for you|(?:the )?availability)|get back to you|let you know|update you|follow up|get in touch|reach out|contact you|revert)\b/,
  // "our team adjusts it from our side", "the office arranges a different hotel for you": the team acting, with no "will".
  /\b(?:our|the)\s+(?:team|staff|office|agents?)\s+(?:(?:will|can|shall|would)\s+|['’]ll\s+)?(?:adjust|arrange|handle|sort|look into|take care|process|chang)\w*/,
  /\bfrom our side\b/,
  // "I've passed this to our team", "I have forwarded your question to the team".
  /\b(?:i|we)(?:['’]ve|\s+have)?\s+(?:just\s+)?(?:passed|forwarded|shared|sent|escalated)\s+(?:this|it|that|your\s+(?:question|request|message))\s+(?:on\s+)?(?:to|with)\s+(?:our|the)\s+(?:team|staff|office|colleagues?)\b/,
]
/** "our team will check / confirm / follow up": a promise the bot cannot keep, wrong even when the sentence carries a valid tag. */
export const PROMISE_TO_CHECK = new RegExp(PROMISE_PARTS.map((re) => `(?:${re.source})`).join('|'), 'i')
/** Marketing superlatives: unsupported unless the cited source line itself uses the word. */
export const MARKETING_CLAIM = /\b(?:most popular|best[- ]?sell(?:ing|er)|best|top[- ]rated|highly rated|favou?rite|unforgettable|must[- ]see)\b|\bnumber one\b/i

function promiseChecks(u: TaggedSentence): ClaimFinding[] {
  // "I can't confirm your booking here" says what does not happen: not a promise.
  if (!hasUnnegatedMatch(u.text, PROMISE_TO_CHECK)) return []
  return [finding('promise', u.text, 'the bot cannot promise that anyone will check, confirm or follow up', 'contradicted')]
}

// FactSheet wording that is for the model only, and meta talk about the data (T2): never shown to a customer.
const INTERNAL_WORDING =
  /\bthis does not confirm\b|\blead time is met\b|\bnearest (?:sourced |real )?(?:facts?|packages?)\b|\bfact ?sheet\b|\bdated facts\b|\bI can only quote\b|\bthe (?:facts|data) (?:I have|given|provided)\b/i

function internalChecks(u: TaggedSentence): ClaimFinding[] {
  if (!INTERNAL_WORDING.test(u.text)) return []
  return [finding('internal', u.text, 'internal fact-sheet wording or talk about the data is never shown to a customer', 'contradicted')]
}

function prohibitedChecks(u: TaggedSentence, fs: FactSheet): ClaimFinding[] {
  const low = u.text.toLowerCase()
  return fs.prohibitedWording.filter((w) => w.trim() !== '' && low.includes(w.toLowerCase())).map((w) => finding('prohibited', u.text, `"${w}" is prohibited wording`, 'contradicted'))
}

// --- checkDeterministic ------------------------------------------------------------------------------------------

export function checkDeterministic(reply: string, fs: FactSheet, opts: { questionCount: number; packageLines: number }): ClaimFinding[] {
  const out: ClaimFinding[] = []
  if (lengthViolation(reply, opts)) out.push(finding('length', '', 'the reply is longer than the persona allows', 'contradicted'))

  const units = splitTagged(reply)
  for (const u of units.filter((x) => !x.isConnector)) {
    out.push(
      ...languageChecks(u),
      ...amountChecks(u, fs),
      ...dateChecks(u, fs),
      ...statusChecks(u, fs),
      ...packageChecks(u, fs),
      ...routeChecks(u, fs),
      ...hotelChecks(u, fs),
      ...vehicleChecks(u, fs),
      ...pickupChecks(u, fs),
      ...discountChecks(u, fs),
      ...guaranteeChecks(u),
      ...promiseChecks(u),
      ...internalChecks(u),
      ...prohibitedChecks(u, fs),
    )
  }

  const allowedUrls = new Set(fs.allowedUrls.map((x) => x.toLowerCase().replace(/\/+$/, '')))
  const joined = units.map((u) => u.text).join('\n')
  for (const url of extractUrls(joined)) {
    if (allowedUrls.has(url.toLowerCase().replace(/\/+$/, ''))) continue
    const sentence = units.find((u) => u.text.includes(url))?.text ?? url
    out.push(finding('url', sentence, `${url} is not an allowed link`, 'contradicted'))
  }
  return out
}

// --- Inclusions --------------------------------------------------------------------------------------------------

const NO_EXTRA_COST = /\b(?:no|without)\s+(?:extra|additional)\s+(?:cost|charge|fee)s?\b|\bat no (?:extra|additional)\b/i
const NEGATIVE_CLAIM =
  /\b(?:not included|isn['’]?t included|aren['’]?t included|excluded|not covered|not provided|not free|not complimentary|extra|additional (?:cost|charge|fee)s?|paid|add-?ons?|at your own expense|your own expense|separately|surcharge|tidak termasuk|costs?|charged|pay for)\b/i
const POSITIVE_CLAIM = /\b(?:included|includes?|comes? with|complimentary|free of charge|for free|free|provided|provides?|covered|termasuk|gratis)\b/i
const STRONG_UNLABELLED =
  /\b(?:is|are|be|come|comes|get|gets)\s+(?:all\s+)?included\b|\bcomplimentary\b|\bfree of charge\b|\bfor free\b|\bcomes? with\b|\btermasuk\b|\bat no (?:extra|additional) (?:cost|charge)\b/i
const PICKUP = /\bpick[\s-]?ups?\b|\bpick(?:s|ed)?\s+(?:you|us|them)\s+up\b|\bjemput\b/i
const DROPOFF = /\bdrop[\s-]?offs?\b|\bdropped\s+off\b|\bdrop\s+(?:you|us|them)\s+off\b|\bantar\b/i
const CLAUSE_SPLIT = /\s*(?:;|—|–|\bbut\b|\bwhile\b|\bwhereas\b|\bhowever\b)\s*/i
const BROAD_LABELS = new Set(['Hotel Accommodation', 'Full Assistance'])
// "Transport to Uluwatu is a paid add-on, one way, one vehicle": a transfer, not the package's own private transport.
const TRANSFER = /\btransfers?\b|\btransport(?:ation)?\s+(?:to|from)\b/i
// The crew a tip or an expense is for ("tips for drivers and guides"): not a claim about the transport or the guides.
const CREW_LABELS = new Set(['Private Transport', 'Tour Guides'])

function claimPolarity(clause: string): 'positive' | 'negative' | null {
  if (NO_EXTRA_COST.test(clause)) return 'positive'
  if (NEGATIVE_CLAIM.test(clause)) return 'negative'
  if (POSITIVE_CLAIM.test(clause)) return 'positive'
  return null
}

function judge(polarity: 'positive' | 'negative', status: InclusionStatus): 'ok' | 'contradicted' | 'unsupported' {
  if (status === 'unknown') return 'unsupported'
  const included = status === 'included'
  return (polarity === 'positive') === included ? 'ok' : 'contradicted'
}

export function checkInclusions(reply: string, fs: FactSheet): ClaimFinding[] {
  const out: ClaimFinding[] = []
  for (const u of infoUnits(reply)) {
    const named = recsFor(u, fs)
    const recs = named.length > 0 ? named : fs.recommended.slice(0, 1)
    const hasKnowledge = u.tags.some((t) => t.startsWith('K:'))
    for (const clause of u.text.split(CLAUSE_SPLIT)) {
      const polarity = claimPolarity(clause)
      if (polarity === null) continue
      const movement = PICKUP.test(clause) || DROPOFF.test(clause)
      let labels = INCLUSION_VOCAB.filter((v) => v.pattern.test(clause)).map((v) => v.label)
      // "drop-off to your hotel in Ubud" is a transfer, not Hotel Accommodation; "assistance" there is not Full Assistance;
      // "priced per area and vehicle size" there is not a claim about the private transport.
      if (movement || TRANSFER.test(clause)) labels = labels.filter((l) => !BROAD_LABELS.has(l) && l !== 'Private Transport')
      if (labels.some((l) => INCLUSION_VOCAB.find((v) => v.label === l)?.kind === 'exclusion')) labels = labels.filter((l) => !CREW_LABELS.has(l))
      if (labels.includes('Meals Not Stated in Itinerary')) labels = labels.filter((l) => l !== 'Meals')

      if (recs.length === 0 && labels.length > 0) {
        out.push(finding('inclusion', u.text, 'no package in the fact sheet to check the inclusion against', 'unsupported'))
        continue
      }
      for (const rec of recs) {
        for (const label of labels) {
          const row = fs.inclusionRows.find((r) => r.slug === rec.pkg.slug && r.label.toLowerCase() === label.toLowerCase())
          const verdict = judge(polarity, row?.status ?? 'unknown')
          if (verdict === 'ok') continue
          out.push(
            finding(
              'inclusion',
              u.text,
              verdict === 'contradicted'
                ? `${label} is ${row?.status ?? 'unknown'} for ${rec.pkg.name}, the sentence says the opposite`
                : `${label} is not stated for ${rec.pkg.name}`,
              verdict,
            ),
          )
        }
        if (PICKUP.test(clause)) {
          const hasPickup = rec.pkg.pickupPlace !== null || rec.pkg.pickupStartTime !== null
          if (polarity === 'positive' && !hasPickup) out.push(finding('inclusion', u.text, `no standard pick-up is recorded for ${rec.pkg.name}`, 'unsupported'))
          if (polarity === 'negative') {
            out.push(
              hasPickup
                ? finding('inclusion', u.text, `pick-up never needs an add-on (${rec.pkg.name})`, 'contradicted')
                : finding('inclusion', u.text, `no standard pick-up is recorded for ${rec.pkg.name}`, 'unsupported'),
            )
          }
        }
        if (DROPOFF.test(clause)) {
          const paid = rec.standardNotes.some((n) => /drop-off[^.]*paid add-on/i.test(n))
          if (!paid) out.push(finding('inclusion', u.text, `no drop-off rule is recorded for ${rec.pkg.name}`, 'unsupported'))
          else if (polarity === 'positive') out.push(finding('inclusion', u.text, `drop-off to a specific hotel or area in Bali is a paid add-on (${rec.pkg.name})`, 'contradicted'))
        }
      }
      if (labels.length === 0 && !movement && !hasKnowledge && STRONG_UNLABELLED.test(clause) && polarity === 'positive') {
        out.push(finding('inclusion', u.text, 'this item is not listed in the inclusions of the package data', 'unsupported'))
      }
    }
  }
  return out
}

// --- Policies ----------------------------------------------------------------------------------------------------

const REFUND = /\b(?:refund(?:s|ed|able)?|money back|cash back|reimburs\w*|uang kembali)\b/i
const PARTIAL_CANCEL =
  /\b(?:one of (?:you|us|them|the)|some of you|a traveller|a traveler|one traveller|one traveler|one person|someone|a guest|one guest|part of the group|partial|remaining|at least (?:2|two)|the others?|rest of the group)\b/i
const PAY_ARRIVAL =
  /\b(?:pay|paid|payment|settle|balance|bayar)\b[^.?!]{0,60}\b(?:on arrival|upon arrival|when you arrive|when you get here|at arrival|on the day|at pick-?up|to the (?:driver|guide)|on site|at the (?:start|hotel)|di tempat|saat tiba|pas tiba)\b|\bcash\b[^.?!]{0,40}\b(?:on arrival|upon arrival|when you arrive|on the day|at pick-?up|to the (?:driver|guide)|on site)\b|\bbayar di tempat\b/i
const CHAT_WORD = /\b(?:whatsapp|wa|chat|dm|e-?mail|message|this conversation)\b/i
const CHAT_ACTION = /\b(?:you can|you may|can|i can|we can|i['’]ll|we['’]ll|let['’]s|just|simply)\s+(?:\w+\s+){0,3}(?:book|pay|reserve|confirm|secure|transfer)\b/i
const CHAT_SUPPORT_ONLY = /\b(?:support|help|questions?|assist\w*|info(?:rmation)?)\b/i
const SELF_CONFIRM = /\b(?:i|we)(?:['’]ll| will| can)\s+(?:book|reserve|confirm|secure)\s+(?:it|this|that|you|your|the)\b/i

// Payment timing the policy never allows: the balance is due H-5 (card/QRIS) or H-3 (bank/Wise), never on Day 1, after
// the tour, "later" or weeks ahead. "later" is fine when the sentence itself states the deadline in days.
const PAY_SUBJECT = String.raw`\b(?:pay|paid|payable|payment|settle[ds]?|balance|full payment|final payment|pelunasan)\b`
const PAY_TIMING = new RegExp(
  String.raw`${PAY_SUBJECT}[^.?!]{0,60}?\b(?:on (?:day 1|the first day)|after the (?:tour|trip)|(?:\d+|one|two|three|four|a) weeks? (?:before|prior|ahead)|(?<!within )one week)\b`,
  'i',
)
const PAY_LATER = new RegExp(String.raw`${PAY_SUBJECT}[^.?!]{0,40}?\blater\b`, 'i')
const STATED_DEADLINE = /\d+\s*days?\s+(?:before|prior|ahead)|\bH-\d+/i
const FREE_CANCEL = /\bfree\s+(?:of\s+charge\s+)?cancell?ations?\b|\bcancel\w*\b[^.?!]{0,30}\b(?:for free|free of charge|at no (?:cost|charge))\b/i

function timingChecks(text: string): ClaimFinding[] {
  const out: ClaimFinding[] = []
  if (hasUnnegatedMatch(text, PAY_TIMING) || (!STATED_DEADLINE.test(text) && hasUnnegatedMatch(text, PAY_LATER))) {
    out.push(finding('policy', text, 'the balance is due before Day 1 (card/QRIS 5 days, bank/Wise 3 days); never on Day 1, after the tour or later', 'contradicted'))
  }
  if (hasUnnegatedMatch(text, FREE_CANCEL)) {
    out.push(finding('policy', text, 'cancelling gives a Lifetime Package Credit (48 hours or more before Day 1), not a free cancellation', 'contradicted'))
  }
  return out
}

function remainingTravellers(text: string): number | null {
  if (/at least\s+(?:2|two)\b|\b(?:2|two|three|\d+)\s+(?:paying\s+)?(?:travell?ers|guests|people)\s+(?:remain|stay|are left|are still)/i.test(text)) return 2
  const m = new RegExp(`one of (?:the\\s+)?${COUNT}\\b`, 'i').exec(text)
  return m ? countOf(m[1]) - 1 : null
}

/** Hours before Day 1 a sentence says the cancellation happens, -1 for after Day 1, null when it does not say. */
function hoursBefore(text: string): number | null {
  if (/after day 1|tour (?:has )?started|no-show/i.test(text)) return -1
  if (/(?:less than|under|within|inside|fewer than)\s+(?:48\s*(?:hours?|hrs?)|2\s*days?|two days)/i.test(text)) return 47
  if (/(?:at least\s+)?48\s*(?:hours?|hrs?)\s*(?:or more)?\s*(?:before|prior)|at least 48 hours/i.test(text)) return 48
  const h = /(\d+)\s*(?:hours?|hrs?)\s+(?:or more\s+)?(?:before|prior)/i.exec(text)
  if (h) return Number(h[1])
  const d = /(\d+)\s*days?\s+(?:or more\s+)?(?:before|prior)/i.exec(text)
  return d ? Number(d[1]) * 24 : null
}

function refundChecks(text: string, fs: FactSheet): ClaimFinding[] {
  if (!hasUnnegatedMatch(text, REFUND)) return []
  if (/\bcredit\b/i.test(text) && !/\bcash\b/i.test(text)) return []
  const partial = fs.policyRules.credit.rules.find((r) => r.type === 'partial_cancellation')
  if (!PARTIAL_CANCEL.test(text)) {
    return [finding('policy', text, 'cancelling the whole booking gives a Lifetime Package Credit, never a cash refund', 'contradicted')]
  }
  const remaining = remainingTravellers(text)
  if (remaining === null) return [finding('policy', text, 'a cash refund needs at least 2 paying travellers remaining; the sentence does not say so', 'unsupported')]
  if (remaining < 2) return [finding('policy', text, 'a partial cancellation only gets a cash refund when at least 2 paying travellers remain', 'contradicted')]

  const hours = hoursBefore(text)
  const schedule = partial?.refundSchedule ?? []
  if (hours === null || schedule.length === 0) return []
  const expected = hours < 0 ? 0 : hours >= 48 ? 100 : 50
  const claimedPercent = /(\d+)\s*%/.exec(text)
  const claimed = claimedPercent ? Number(claimedPercent[1]) : /\bfull\b/i.test(text) ? 100 : null
  if (claimed === null || claimed === expected) return []
  return [finding('policy', text, `the cash refund schedule gives ${expected}% for this timing, not ${claimed}%`, 'contradicted')]
}

function depositChecks(text: string, fs: FactSheet): ClaimFinding[] {
  const { depositPercent, fullPaymentWithinDays, balanceDeadlines } = fs.policyRules.deposit
  const out: ClaimFinding[] = []

  if (/\b(?:deposit|down\s*payment|up-?front|advance payment)\b/i.test(text)) {
    for (const m of text.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)) {
      const p = Number(m[1].replace(',', '.'))
      if (p !== depositPercent && p !== 100) out.push(finding('policy', text, `the deposit is ${depositPercent}% (up to 100% when Day 1 is within ${fullPaymentWithinDays} days), not ${p}%`, 'contradicted'))
    }
  }

  if (/\b(?:balance|full payment|final payment|remaining|settle[d]?|pelunasan|due|rest)\b/i.test(text)) {
    const days = [...text.matchAll(/(\d+)\s*days?\s+(?:before|prior|ahead)|\bH-(\d+)/gi)].map((m) => Number(m[1] ?? m[2]))
    if (days.length > 0) {
      const methods: string[] = []
      if (/\b(?:card|credit card|debit card)\b/i.test(text)) methods.push('card')
      if (/\bqris\b/i.test(text)) methods.push('qris')
      if (/\b(?:bank|wire|transfer)\b/i.test(text)) methods.push('bank_wire')
      if (/\bwise\b/i.test(text)) methods.push('wise')
      const allowed = new Set<number>([fullPaymentWithinDays])
      for (const d of balanceDeadlines) {
        if (methods.length === 0 || d.methods.some((m) => methods.includes(m.toLowerCase()))) allowed.add(d.daysBeforeDay1)
      }
      if (methods.length > 0) allowed.delete(fullPaymentWithinDays)
      for (const n of days) {
        if (!allowed.has(n)) out.push(finding('policy', text, `the balance deadline is ${balanceDeadlines.map((d) => `${d.methods.join('/')} ${d.daysBeforeDay1} days`).join(', ')} before Day 1, not ${n} days`, 'contradicted'))
      }
    }
  }
  return out
}

export function checkPolicies(reply: string, fs: FactSheet): ClaimFinding[] {
  const out: ClaimFinding[] = []
  for (const u of infoUnits(reply)) {
    const text = u.text
    out.push(...refundChecks(text, fs), ...depositChecks(text, fs), ...timingChecks(text))
    const officeWithApproval = /\boffice\b/i.test(text) && /\b(?:approv\w*|written|in writing)\b/i.test(text)
    if (hasUnnegatedMatch(text, PAY_ARRIVAL) && !officeWithApproval) {
      out.push(finding('policy', text, 'the balance is settled before Day 1 through official checkout or bank accounts; cash on arrival is not possible', 'contradicted'))
    }
    const viaChat = CHAT_WORD.test(text) && hasUnnegatedMatch(text, CHAT_ACTION) && !CHAT_SUPPORT_ONLY.test(text)
    if (viaChat || SELF_CONFIRM.test(text)) {
      out.push(finding('policy', text, 'bookings and payments only happen through the official website checkout; WhatsApp and email are support channels', 'contradicted'))
    }
  }
  return out
}

// --- Attribution -------------------------------------------------------------------------------------------------

const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'was', 'were', 'you', 'your', 'our', 'with', 'that', 'this', 'from', 'have', 'has', 'had', 'can', 'will', 'its',
  'but', 'not', 'all', 'any', 'one', 'out', 'who', 'what', 'when', 'where', 'how', 'which', 'there', 'their', 'they', 'them', 'then', 'than',
  'also', 'into', 'over', 'about', 'just', 'too', 'very', 'may', 'might', 'would', 'could', 'should', 'does', 'did', 'been', 'being', 'such',
  'only', 'each', 'both', 'per', 'via', 'yes', 'here', 'she', 'him', 'her', 'his', 'hers', 'ours', 'yours', 'these', 'those', 'some', 'more',
  'most', 'other', 'while', 'because', 'so', 'if', 'jvto', 'tour', 'tours', 'trip', 'package', 'packages', 'price', 'priced', 'prices', 'cost',
  'costs', 'total', 'link', 'links', 'book', 'booking', 'option', 'options',
  // Generic price and group words, and the inclusion polarity words (checkInclusions judges polarity against the rows).
  'rate', 'rates', 'tariff', 'person', 'persons', 'people', 'pax', 'guest', 'guests', 'idr', 'rupiah', 'include', 'includes',
  'included', 'including', 'exclude', 'excludes', 'excluded',
])
const NEGATION_WORD = /\b(?:not|no|never|none|nothing|nobody|cannot|without|neither|nor|tidak)\b|n['’]t\b/gi
// A cited line that states the item negatively ("excluded: Tips", "bars visitors") licenses "not" / "isn't" in the reply.
const NEGATIVE_POLARITY = /\bexclu\w*|\bbar(?:s|red)?\b|\bprohibit\w*|\bforbid\w*|\bbann(?:ed)?\b|\bunavailable\b/i

export function stem(w: string): string {
  let s = w
  if (s.length > 4) s = s.replace(/(?:ing|ed|es|s)$/, '')
  else if (s.length === 4 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1)
  return s.replace(/e$/, '')
}
/** Content words: letters only, 3+ characters, not a function word, lightly stemmed. */
function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !STOPWORDS.has(w)).map(stem)
}

const normaliseNegation = (m: string): string => (/n['’]t$/i.test(m) ? 'not' : m.toLowerCase())

// Places a reply may name. A sentence naming one that its source does not mention is not grounded in that source.
const DESTINATION_WORDS = ['bromo', 'ijen', 'madakaripura', 'tumpak sewu', 'papuma', 'malang', 'semeru', 'taman safari', 'prigen']
const STATIC_PLACES: readonly string[] = [
  ...DESTINATION_WORDS,
  'surabaya', 'bali', 'banyuwangi', 'penanjakan', 'ketapang', 'gilimanuk', 'jember', 'probolinggo', 'yogyakarta', 'jakarta', 'lombok', 'komodo',
  'rinjani', 'gili', 'nusa penida', 'borobudur', 'prambanan', 'raja ampat', 'ubud', 'kuta', 'seminyak', 'canggu', 'sanur', 'uluwatu', 'jimbaran',
  'nusa dua', 'denpasar', 'lovina', 'amed', 'candidasa', 'kintamani', 'tanah lot',
]

const wordRe = (phrase: string): RegExp => new RegExp(`\\b${escapeRe(phrase).replace(/\s+/g, '\\s+')}\\b`, 'i')

function placeVocabulary(fs: FactSheet, intent: TurnIntent): string[] {
  const set = new Set<string>(STATIC_PLACES)
  const add = (s: string) => {
    const w = s.toLowerCase().trim()
    if (w.length >= 3) set.add(w)
  }
  for (const d of intent.destinations) add(d)
  for (const r of fs.recommended) {
    for (const stop of r.pkg.route) add(stop.toLowerCase().replace(/\b(?:crater|mount|mt|waterfalls?|falls|volcano|national park|kawah|gunung|beach|park)\b/g, ' ').replace(/\s+/g, ' '))
    for (const c of [r.pkg.originCity, r.pkg.endCity, ...r.pkg.pickupCities, ...r.pkg.dropoffCities]) add(c)
    for (const h of r.pkg.hotels) add(h.area.toLowerCase().replace(/\b(?:crater|mount|mt)\b/g, ' ').replace(/\s+/g, ' '))
  }
  return [...set]
}

function sourceDestinations(doc: KnowledgeDoc): string[] {
  const m = /^eko_destination:([^:]+):/.exec(doc.id)
  const hay = (m ? m[1].replace(/-/g, ' ') : doc.title).toLowerCase()
  return DESTINATION_WORDS.filter((d) => wordRe(d).test(hay))
}

/** Source text of a knowledge doc; numberKnowledge already puts the question in front of the answer of destination docs. */
const sourceText = (doc: KnowledgeDoc): string => (doc.text.startsWith(doc.title) ? doc.text : `${doc.title}\n${doc.text}`)

function splitSource(text: string): string[] {
  // A sentence hard-wrapped in the source ("treated as a full\ncancellation.") stays one sentence.
  return text
    .replace(/([^\n.!?:;])\n(?=[a-z])/g, '$1 ')
    .split(/\n+/)
    .flatMap((line) => protectAbbreviations(line).split(/(?<=[.!?])\s+(?=[A-Z0-9“"'(])/).map(restoreAbbreviations))
    .map((s) => s.trim())
    .filter((s) => s !== '')
}

type Numbers = { values: Set<string>; pairs: Set<string> }

// "5 to 10", "5-10", "5°C to 25°C", "from 3 (°C) up to 8", "between 3 and 35°C": the pair is what the text states.
const NUM = String.raw`(\d+(?:\.\d+)?)`
const UNIT = String.raw`(?:\s*°\s*[CF]?|\s*km\/h|\s*km\b|\s*m\b|\s*%|\s*hours?\b|\s*hrs?\b)?`
const RANGE_WITH_UNITS = new RegExp(String.raw`${NUM}${UNIT}\s*(?:–|—|-|\bup to\b|\bto\b|\buntil\b)\s*${NUM}`, 'gi')
const BETWEEN_RANGE = new RegExp(String.raw`\bbetween\s+${NUM}${UNIT}\s+and\s+${NUM}`, 'gi')

/** The numbers of a text: rupiah amounts ("amt:1500000"), plain numbers, and "a-b" / "a to b" pairs. */
function numbersIn(text: string): Numbers {
  const values = new Set<string>()
  const pairs = new Set<string>()
  for (const a of amountsIn(text)) values.add(`amt:${a}`)
  const plain = text
    .replace(/(?:rp|idr)\s*\.?\s*[\d.,]*\d(?:\s*(?:rb|ribu|jt|juta|k)\b)?/gi, ' ')
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '')
  const n = (token: string): string => (token.includes('.') ? token : String(Number(token)))
  for (const m of plain.matchAll(/\d+(?:\.\d+)?/g)) values.add(n(m[0]))
  for (const re of [RANGE_WITH_UNITS, BETWEEN_RANGE]) for (const m of plain.matchAll(re)) pairs.add(`${n(m[1])}|${n(m[2])}`)
  return { values, pairs }
}

const subsetOf = <T>(a: Set<T>, b: Set<T>): boolean => [...a].every((x) => b.has(x))

function normaliseFTag(tag: string): string {
  return tag.slice(2)
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** A fact line says "2027-01-01"; a reply says "1 January 2027". Both spellings are in the source text. */
const withLongDates = (line: string): string =>
  line.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, y: string, mo: string, d: string) => `${m} ${Number(d)} ${MONTH_NAMES[Number(mo) - 1] ?? ''} ${y}`)

// Clause boundaries for grounding: punctuation (not the thousands comma of "4,050,000"), brackets and joining words.
const GROUNDING_CLAUSE = /,(?!\d)|[;—–()]|\b(?:and|but|while|with|which|or|so|because|since|plus)\b/i

// Status and rule predicates (N1). A clause stating one needs the same predicate in a cited line, whatever its word
// count: "and Ijen is closed", "the deposit is refundable". `said` is the predicate in the reply, `sourced` what in the
// cited text licenses it ("opening hours" never licenses "open").
const PREDICATES: ReadonlyArray<{ said: RegExp; sourced: RegExp }> = [
  { said: /\b(?:closed|closes|closing|shut)\b/i, sourced: /\b(?:clos\w*|shut)\b/i },
  { said: /\b(?:open|opens|opened|reopen\w*)\b/i, sourced: /\b(?:open|opens|opened|reopen\w*)\b/i },
  { said: /\bactive\b/i, sourced: /\bactiv\w*/i },
  { said: /\berupt\w*/i, sourced: /\berupt\w*/i },
  { said: /\baccessible\b/i, sourced: /\baccessib\w*/i },
  { said: /\binaccessible\b/i, sourced: /\binaccessib\w*/i },
  { said: /\b(?:operating|operational|running)\b/i, sourced: /\b(?:operat\w*|running)\b/i },
  { said: /\bsuspend\w*/i, sourced: /\bsuspend\w*/i },
  { said: /\bcancell?ed\b/i, sourced: /\bcancel\w*/i },
  { said: /\bcalm\b/i, sourced: /\bcalm\b/i },
  { said: /\brefundable\b/i, sourced: /\brefundable\b/i },
  { said: /\brefund(?:s|ed)?\b/i, sourced: /\brefund\w*/i },
  { said: /\bwaiv\w*/i, sourced: /\bwaiv\w*/i },
  { said: /\boptional\b/i, sourced: /\boptional\b/i },
  { said: /\bmandatory\b/i, sourced: /\bmandatory\b/i },
  { said: /\brequired\b/i, sourced: /\brequir\w*/i },
  { said: /\bflexib\w*/i, sourced: /\bflexib\w*/i },
  { said: /\bfixed\b/i, sourced: /\bfixed\b/i },
]

type GroundingFailure = { reason: string; clause?: string }

function groundingFailures(text: string, docs: KnowledgeRef[], fs: FactSheet, intent: TurnIntent, facts: string[]): GroundingFailure[] {
  const failures: GroundingFailure[] = []
  const sources = docs.map(sourceText)
  const sourceLow = sources.join('\n').toLowerCase()
  const factText = facts.join('\n')

  // 1. Content words: at least 60 % of them are in the sources, in every clause. A whole-sentence count lets a short
  //    unsourced clause ("..., and children travel free") ride on a long grounded head. A status or rule predicate must
  //    also be in the cited text itself, even when the rest of its clause is covered ("and Mount Bromo is erupting").
  const sourceWords = new Set(contentWords(`${sources.join('\n')}\n${factText}`))
  const citedText = `${sources.join('\n')}\n${factText}`
  for (const clause of text.split(GROUNDING_CLAUSE).map((c) => c.replace(/[.!?:]+\s*$/, '').trim())) {
    const clauseWords = contentWords(clause)
    const covered = clauseWords.filter((w) => sourceWords.has(w)).length
    if (clauseWords.length > 0 && covered / clauseWords.length < 0.6) {
      failures.push({ reason: `only ${covered} of ${clauseWords.length} content words of "${clause}" are in the source`, clause })
      continue
    }
    const predicate = PREDICATES.find((p) => p.said.test(clause) && !p.sourced.test(citedText))
    if (predicate) failures.push({ reason: `"${predicate.said.exec(clause)?.[0] ?? ''}" in "${clause}" is not in the source`, clause })
  }

  // 2. Negations the source does not have.
  const sourceNegations = new Set((`${sourceLow}\n${factText.toLowerCase()}`.match(NEGATION_WORD) ?? []).map(normaliseNegation))
  const newNegations = (text.match(NEGATION_WORD) ?? []).map(normaliseNegation).filter((n) => !sourceNegations.has(n))
  if (newNegations.length > 0 && !NEGATIVE_POLARITY.test(`${sourceLow}\n${factText}`)) failures.push({ reason: `"${newNegations[0]}" is not in the source` })

  // 3. Place names the source does not have.
  const haystack = `${sourceLow}\n${factText.toLowerCase()}`
  const missingPlaces = placeVocabulary(fs, intent).filter((p) => wordRe(p).test(text) && !wordRe(p).test(haystack))
  if (missingPlaces.length > 0) failures.push({ reason: `"${missingPlaces[0]}" is not in the source` })

  // 4. The source's destination is the destination asked about.
  const asked = intent.destinations.map((d) => d.toLowerCase())
  const destinations = docs.map(sourceDestinations)
  if (asked.length > 0 && destinations.some((d) => d.length > 0)) {
    const compatible = destinations.some((d) => d.length === 0 || d.some((x) => asked.some((a) => a.includes(x) || x.includes(a))))
    if (!compatible) failures.push({ reason: `the source is about ${destinations.flat().join(' / ')}, the question is about ${asked.join(' / ')}` })
  }

  // 5. Numbers and ranges.
  const mine = numbersIn(text)
  if (mine.values.size > 0 || mine.pairs.size > 0) {
    const knowledgeSentences = sources.flatMap(splitSource).map(numbersIn)
    if (facts.length === 0) {
      const ok = knowledgeSentences.some((s) => subsetOf(mine.values, s.values) && subsetOf(mine.pairs, s.pairs))
      if (!ok) failures.push({ reason: 'the numbers are not all in one source sentence, or a range is not an adjacent pair there' })
    } else {
      const all = [...knowledgeSentences, ...facts.map(numbersIn)]
      const ok = [...mine.values].every((v) => all.some((s) => s.values.has(v))) && [...mine.pairs].every((p) => all.some((s) => s.pairs.has(p)))
      if (!ok) failures.push({ reason: 'a number or range is not in any tagged source' })
    }
  }
  return failures
}

/**
 * Every information sentence needs a source tag that exists this turn; a sentence tagged {K:n} must stay inside that
 * text (content words, negations, places, destination, numbers). A sentence tagged with a fact AND knowledge may take
 * its numbers from either.
 */
export function checkAttribution(sentences: TaggedSentence[], fs: FactSheet, knowledge: KnowledgeRef[], intent: TurnIntent): ClaimFinding[] {
  const out: ClaimFinding[] = []
  const ids = factIds(fs)
  const refs = new Map(knowledge.map((d) => [d.ref, d]))
  let factLines: Map<string, string> | null = null
  const factLine = (id: string): string => {
    if (factLines === null) {
      factLines = new Map([...renderFactSheet(fs).matchAll(/^\[F:([^\]]+)\] (.*)$/gm)].map((m) => [m[1], m[2]]))
    }
    return factLines.get(id) ?? ''
  }

  for (const s of sentences) {
    if (s.isConnector) continue
    if (s.tags.length === 0) {
      out.push(finding('unsourced', s.text, 'an information sentence has no source tag', 'unsupported'))
      continue
    }
    const unknown = s.tags.filter((t) => (t.startsWith('F:') ? !ids.has(normaliseFTag(t)) : !refs.has(t)))
    if (unknown.length > 0) {
      out.push(finding('unsourced', s.text, `${unknown.join(', ')} does not exist this turn`, 'unsupported'))
      continue
    }
    const docs = s.tags.flatMap((t) => (t.startsWith('K:') ? (refs.get(t) ?? []) : []))
    // A fact-tagged sentence is held to the lines it cites, plus the package line (name, route) of a P<n>-... tag.
    const lineIds = [...new Set(s.tags.filter((t) => t.startsWith('F:')).flatMap((t) => [normaliseFTag(t), /^(P\d+)-/.exec(normaliseFTag(t))?.[1] ?? '']))].filter((id) => id !== '')
    const facts = lineIds.map((id) => withLongDates(factLine(id)))
    const text = s.text.replace(/https?:\/\/\S+/gi, ' ')
    const sourceText = [...facts, ...docs.map((d) => d.text)].join(' ').toLowerCase()
    for (const word of new Set((s.text.match(new RegExp(MARKETING_CLAIM.source, 'gi')) ?? []).map((w) => w.toLowerCase()))) {
      if (!sourceText.includes(word)) out.push(finding('marketing', s.text, `"${word}" is a marketing claim no cited source makes`, 'unsupported'))
    }
    for (const f of groundingFailures(text, docs, fs, intent, facts)) {
      out.push(f.clause === undefined ? finding('ungrounded', s.text, f.reason, 'contradicted') : { ...finding('ungrounded', s.text, f.reason, 'contradicted'), clause: f.clause })
    }
  }
  return out
}

/** The sentence of the source document most like `sentence` (shared content words), used to replace an ungrounded one. */
export function sourceSentenceFor(sentence: string, doc: KnowledgeDoc): string {
  const candidates = splitSource(doc.text).filter((c) => norm(c) !== norm(doc.title) && !c.startsWith('|'))
  if (candidates.length === 0) return doc.text.trim()
  const mine = new Set(contentWords(sentence))
  let best = candidates[0]
  let bestScore = -1
  for (const candidate of candidates) {
    const theirs = new Set(contentWords(candidate))
    const shared = [...mine].filter((w) => theirs.has(w)).length
    const score = shared / (mine.size + theirs.size - shared || 1)
    if (score > bestScore) {
      best = candidate
      bestScore = score
    }
  }
  // Source text is Markdown on some docs; a sentence sent to a customer is plain.
  return best.replace(/\*\*/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
}
