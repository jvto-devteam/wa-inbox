// Turn understanding for the verified bot (spec §5.3): one TurnIntent per inbound message, merged with the
// conversation memory (Conversation.tripBrief). Deterministic wherever the wording allows it; the only model
// calls are the two existing ones (extractTripPreferences, classifyAllTopics), run in parallel. Dates come from
// parseDates (Task 3), never from a second parser.

import { parseDates, type ParsedDate } from '@/lib/ekosistem/dates'
import type { EkoSnapshot } from '@/lib/ekosistem/types'
import { classifyAllTopics } from '@/lib/bot/multi-topic-classifier'
import { titleCaseCity } from '@/lib/bot/package-match'
import { extractTripPreferences } from '@/lib/bot/trip-preferences-extractor'
import type { TripBrief } from '@/lib/bot/types'

export type AddOnDirection = 'dropoff' | 'pickup' | 'both' | 'unknown'

export type TurnIntent = {
  questions: string[]
  origin: string | null
  unsupportedOrigin: string | null
  finish: string | null
  days: number | null
  destinations: string[]
  excludedDestinations: string[]
  onlyListedDestinations: boolean
  outOfScope: string[]
  packageMentions: string[]
  followUpSlugs: string[]
  pax: number | null
  dates: ParsedDate[]
  dateRole: 'tour_start' | 'ijen_climb' | 'unknown'
  addOnMentions: Array<{ area: string; direction: AddOnDirection }>
  topics: string[]
  /** The message is about choosing or buying a tour (D2): only then does a reply carry a package list or a package price. */
  shopping: boolean
}

/** A message of the recent conversation, as compose receives it. */
export type HistoryTurn = { role: 'user' | 'assistant'; content: string }

// --- Place lists ---------------------------------------------------------------------------------------------

// Places a customer may name as a start/pick-up point that JVTO does not serve. This is the verified path's own list:
// package-match.ts's UNSUPPORTED_ORIGIN_CITIES minus the Bali areas (Canggu, Padangbai: a Bali origin is served) plus the
// East Java / Lombok places customers really ask from. Every Bali transport destination is removed again at runtime
// (see placeSets), so a destination added to bali-transport-addons.json can never be called "unsupported".
export const UNSUPPORTED_ORIGINS: readonly string[] = [
  'yogyakarta', 'yogjakarta', 'jogjakarta', 'jogja', 'jakarta', 'bandung', 'semarang', 'solo', 'surakarta', 'malang',
  'jember', 'banyuwangi', 'probolinggo', 'lombok',
]

/** Places outside what JVTO sells (spec §5.4 item 6a). Canonical names; aliases are in OUT_OF_SCOPE_ALIASES. */
export const OUT_OF_SCOPE_DESTINATIONS: readonly string[] = [
  'komodo', 'labuan bajo', 'lombok', 'rinjani', 'gili', 'nusa penida', 'borobudur', 'prambanan', 'yogyakarta', 'raja ampat',
]

const OUT_OF_SCOPE_ALIASES: Record<string, string[]> = {
  yogyakarta: ['yogjakarta', 'jogjakarta', 'jogja'],
  'nusa penida': ['penida'],
}

// Extra spellings of Bali transport destinations (keyed by the destination name in the snapshot).
const BALI_AREA_EXTRA_ALIASES: Record<string, string[]> = {
  PADANGBAY: ['padang bai', 'padangbai', 'padang bay'],
  NUSADUA: ['nusa dua'],
  TANAHLOT: ['tanah lot'],
  'AIRPORT NGURAH RAI': ['ngurah rai'],
  'BALIAN BEACH': ['balian'],
}

// Words dropped from a route entry to get the destination word ("Mount Bromo" -> "bromo").
const ROUTE_NOISE = /\b(?:crater|mount|mt|waterfalls?|falls|volcano|national park|kawah|gunung|air terjun|beach|pantai|area|park)\b/g
const WATERFALL_TERMS = ['madakaripura', 'tumpak sewu']
const WATERFALL_PATTERN = /\bwaterfalls?\b|\bair terjun\b/
const BLUE_FIRE_PATTERN = /\bblue\s*fire\b/

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const phraseRe = (term: string) => escapeRe(term).replace(/\s+/g, '\\s+')

type Mention = { term: string; canonical: string; index: number; end: number }

/** All mentions of the given terms (term -> canonical) in `low`, in reading order, longest term first at each position. */
function findMentions(low: string, terms: Map<string, string>): Mention[] {
  if (terms.size === 0) return []
  const alternation = [...terms.keys()].sort((a, b) => b.length - a.length).map(phraseRe).join('|')
  const out: Mention[] = []
  for (const m of low.matchAll(new RegExp(`\\b(?:${alternation})\\b`, 'g'))) {
    const index = m.index ?? 0
    const term = m[0].replace(/\s+/g, ' ')
    out.push({ term, canonical: terms.get(term) ?? term, index, end: index + m[0].length })
  }
  return out
}

// "from X", "pick us up from X", "start in X", "Start / Pick-up: X", "jemput di X", "dari X": X is where the customer
// starts. A place after anything else ("to X", "visit X", "X tour") is a destination.
const ORIGIN_CUE = new RegExp(
  '(?:\\bfrom|\\bdari|\\bdeparting|\\bstart(?:ing|s)?|\\bpick(?:ed)?[\\s-]?(?:(?:us|me|them|him|her)\\s+)?up|\\bpick-?up\\s+point' +
    '|\\bjemput(?:\\s+(?:kami|saya))?)' +
    '(?:\\s*[/&,-]\\s*(?:start|pick[\\s-]?up)(?:\\s+point)?)?' +
    '\\s*(?:(?:in|at|from|di|dari|on)\\s+)?:?\\s*(?:the\\s+)?$'
)

// "finish in X", "end Bali", "drop off at X", "back to X", "selesai di X": X is where the trip ends. The package-match
// parser takes the first city word in the text, so "from Bali, finish in Surabaya" came out as finish Bali.
const FINISH_CUE = new RegExp(
  '(?:\\bfinish(?:ing|es|ed)?|\\bend(?:ing|s)?|\\bdrop(?:ped)?[\\s-]?(?:off|(?:us|me|them)(?:\\s+off)?)?|\\bback\\s+to|' +
    '\\breturn(?:ing)?\\s+to|\\bselesai|\\bturun|\\bberakhir)\\s*(?:(?:in|at|to|di|off|the)\\s+)*:?\\s*$'
)

function inFinishPosition(low: string, index: number): boolean {
  return FINISH_CUE.test(low.slice(Math.max(0, index - 40), index))
}

function inOriginPosition(low: string, index: number): boolean {
  return ORIGIN_CUE.test(low.slice(Math.max(0, index - 50), index))
}

const titleWords = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase())

type PlaceSets = {
  baliAreas: Map<string, string> // alias -> snapshot destination (e.g. "uluwatu" -> "ULUWATU")
  unsupported: Map<string, string> // alias -> alias (origin position: unsupportedOrigin)
  outOfScope: Map<string, string> // alias -> canonical out-of-scope name
}

function placeSets(snapshot: EkoSnapshot): PlaceSets {
  const baliAreas = new Map<string, string>()
  const addArea = (alias: string, destination: string) => baliAreas.set(alias, destination)
  for (const { destination } of snapshot.baliTransport) {
    const lower = destination.toLowerCase()
    addArea(lower, destination)
    addArea(lower.replace(/\s+kota$/, ''), destination)
    addArea(lower.replace(/^airport\s+/, ''), destination)
    for (const alias of BALI_AREA_EXTRA_ALIASES[destination] ?? []) addArea(alias, destination)
  }
  const unsupported = new Map<string, string>()
  const outOfScope = new Map<string, string>()
  for (const name of OUT_OF_SCOPE_DESTINATIONS) {
    for (const alias of [name, ...(OUT_OF_SCOPE_ALIASES[name] ?? [])]) outOfScope.set(alias, name)
  }
  for (const name of [...UNSUPPORTED_ORIGINS, ...outOfScope.keys()]) unsupported.set(name, name)
  for (const area of baliAreas.keys()) {
    unsupported.delete(area)
    outOfScope.delete(area)
  }
  return { baliAreas, unsupported, outOfScope }
}

// --- Pax ---------------------------------------------------------------------------------------------------

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
}
const BER_WORDS: Record<string, number> = {
  berdua: 2, bertiga: 3, berempat: 4, berlima: 5, berenam: 6, bertujuh: 7, berdelapan: 8, bersembilan: 9, bersepuluh: 10,
}
const NUM = `(\\d{1,3}|${Object.keys(NUMBER_WORDS).join('|')})`
const MONTH_WORDS =
  'jan(?:uary|uari)?|feb(?:ruary|ruari)?|mar(?:ch|et)?|apr(?:il)?|mei|may|june?|juni|july|juli|aug(?:ust)?|agu(?:stus)?|sep(?:t|tember)?|' +
  'oct(?:ober)?|okt(?:ober)?|nov(?:ember)?|dec(?:ember)?|des(?:ember)?'
// A number followed by a unit, a date or a time is not a head count ("for 2 days", "for 5 January", "for 3 nights").
const NOT_A_COUNT = `(?!\\s*(?:days?\\b|nights?\\b|hours?\\b|hrs?\\b|jam\\b|hari\\b|malam\\b|minutes?\\b|mins?\\b|years?\\b|yrs?\\b|yo\\b|km\\b|kg\\b|(?:st|nd|rd|th)\\b|am\\b|pm\\b|(?:${MONTH_WORDS})\\b|d\\d|[\\d\\/-]|[.:]\\d))`
const KIN =
  'wife|husband|partner|girlfriend|boyfriend|fianc[eé]e?|spouse|friend|brother|sister|mother|father|mom|dad|son|daughter|colleague|boss'
const MINORS = 'kids?|children|child|toddlers?|babies|baby|infants?'

function countOf(token: string): number {
  return /^\d/.test(token) ? Number(token) : NUMBER_WORDS[token] ?? 0
}
/** Kids named right after a head count ("2 adults and 2 kids"), 0 when the text does not add any. */
function minorsAfter(low: string, from: number): number {
  const m = low
    .slice(from)
    .match(new RegExp(`^(?:\\s*(?:adults?|people|persons?|pax|guests?|travell?ers?))?\\s*(?:and|&|\\+|,)\\s*(?:my\\s+)?${NUM}\\s+(?:${MINORS})\\b`))
  return m ? countOf(m[1]) : 0
}
const sane = (n: number): number | null => (n >= 1 && n <= 200 ? n : null)

/**
 * Head count from the customer's own words, deterministic, used before the extractor's answer. "Just me and my wife"
 * is 2, not 1; a duration, a date or a time is never a head count; a count of kids is added only when it is clearly
 * part of the party ("me and my husband and 2 kids"). null when the text does not say.
 */
export function parsePaxVerified(text: string): number | null {
  const low = text.toLowerCase()

  const withKin = low.match(new RegExp(`\\b(?:me|i)\\s*(?:and|&|\\+)\\s*(?:my|our)\\s+(?:${KIN})\\b|\\bmy\\s+(?:${KIN})\\s*(?:and|&|\\+)\\s*(?:me|i)\\b`))
  if (withKin) {
    const after = low.slice((withKin.index ?? 0) + withKin[0].length)
    const extra = after.match(new RegExp(`^\\s*(?:and|&|\\+|,)\\s*(?:my\\s+)?${NUM}\\s+(?:${MINORS}|friends?|others?)\\b`))
    return sane(2 + (extra ? countOf(extra[1]) : 0))
  }
  const meAndMany = low.match(new RegExp(`\\b(?:me|i)\\s*(?:and|&|\\+)\\s*(?:my\\s+)?${NUM}\\s+(?:${MINORS}|friends?|colleagues?)\\b`))
  if (meAndMany) return sane(1 + countOf(meAndMany[1]))

  const soloLike =
    /\b(?:just|only)\s+(?:me|myself)\b(?!\s*(?:and|&|\+|,))|\bby\s+myself\b|\bon\s+my\s+own\b|\balone\b/.test(low) ||
    (/\b(?:solo|myself)\b/.test(low) && !/\b(?:from|to|in|at|via|near)\s+solo\b/.test(low))
  if (soloLike) {
    // "alone" / "just me" is 1 only when nobody travels with them ("travelling alone with my wife" is 2).
    const withKinNow = low.match(new RegExp(`\\bwith\\s+(?:my|our)\\s+(?:${KIN})\\b`))
    if (withKinNow) return sane(2 + minorsAfter(low, (withKinNow.index ?? 0) + withKinNow[0].length))
    const withMinors = low.match(new RegExp(`\\bwith\\s+(?:my\\s+)?${NUM}\\s+(?:${MINORS})\\b`))
    if (withMinors) return sane(1 + countOf(withMinors[1]))
    if (/\bwith\s+(?:my|our)\s+(?:family|kids?|children|group|friends)\b/.test(low)) return null
    return 1
  }
  if (/\b(?:a\s+)?couple\b(?!\s+of\b)/.test(low)) return 2

  const ber = low.match(/\bber[\s-]?(\d{1,3})\b/)
  if (ber) return sane(Number(ber[1]))
  const berWord = low.match(new RegExp(`\\b(${Object.keys(BER_WORDS).join('|')})\\b`))
  if (berWord) return BER_WORDS[berWord[1]]

  const group = low.match(new RegExp(`\\b(?:family|party|group|team|crew)\\s+of\\s+${NUM}\\b${NOT_A_COUNT}`))
  if (group) return sane(countOf(group[1]) + minorsAfter(low, (group.index ?? 0) + group[0].length))
  const ofUs = low.match(new RegExp(`\\b${NUM}\\s+of\\s+us\\b`))
  if (ofUs) return sane(countOf(ofUs[1]))
  const weAre = low.match(new RegExp(`\\b(?:we\\s+are|we're|we\\s+will\\s+be|there\\s+(?:are|will\\s+be)|kami(?:\\s+ada)?)\\s+${NUM}\\b${NOT_A_COUNT}`))
  if (weAre) return sane(countOf(weAre[1]) + minorsAfter(low, (weAre.index ?? 0) + weAre[0].length))

  const people = low.match(new RegExp(`\\b${NUM}\\s*(?:people|persons?|pax|ppl|orang|travell?ers?|guests?|adults?|tourists?|participants?)\\b`))
  if (people) return sane(countOf(people[1]) + minorsAfter(low, (people.index ?? 0) + people[0].length))

  const forN = low.match(new RegExp(`\\bfor\\s+${NUM}\\b${NOT_A_COUNT}`))
  if (forN) return sane(countOf(forN[1]) + minorsAfter(low, (forN.index ?? 0) + forN[0].length))
  return null
}

// --- Destinations ----------------------------------------------------------------------------------------------

/** Destination words of every package route, lowercase ("Mount Bromo" -> "bromo"). */
function destinationVocabulary(snapshot: EkoSnapshot): string[] {
  const words = new Set<string>()
  for (const pkg of snapshot.packages) {
    for (const stop of pkg.route) {
      const word = stop.toLowerCase().replace(ROUTE_NOISE, ' ').replace(/\s+/g, ' ').trim()
      if (word.length >= 3) words.add(word)
    }
  }
  return [...words]
}

type DestMention = { index: number; end: number; values: string[] }

function destinationMentions(low: string, vocabulary: string[], originOnlyPlaces: Map<string, string>): DestMention[] {
  const out: DestMention[] = []
  const vocab = new Map(vocabulary.map((w) => [w, w]))
  for (const m of findMentions(low, vocab)) {
    if (originOnlyPlaces.has(m.term) && inOriginPosition(low, m.index)) continue // "pick up from Malang" is not a trip to Malang
    out.push({ index: m.index, end: m.end, values: [m.canonical] })
  }
  for (const m of low.matchAll(new RegExp(WATERFALL_PATTERN.source, 'g'))) {
    const index = m.index ?? 0
    out.push({ index, end: index + m[0].length, values: WATERFALL_TERMS })
  }
  for (const m of low.matchAll(new RegExp(BLUE_FIRE_PATTERN.source, 'g'))) {
    const index = m.index ?? 0
    out.push({ index, end: index + m[0].length, values: ['ijen'] })
  }
  return out.sort((a, b) => a.index - b.index)
}

const EXCLUSION_CUE = new RegExp(
  "\\b(?:no|not|without|exclude|excluding|except|skip|skipping|tanpa|jangan|bukan|minus|neither|nor)\\b|\\b(?:don'?t|do not|dont)\\s+(?:want|need)\\b|\\bnot\\s+interested\\s+in\\b",
  'g'
)
const LIST_FILLER =
  /\b(?:the|any|a|an|to|visit|visiting|go|going|do|doing|need|needed|for|want|include|including|climb|climbing|see|seeing|of|or|and|nor|also|in|at|on|trip|tour|please|need)\b|[,&/]/g

/** "no Bromo", "without waterfalls", "no Bromo or Madakaripura": the cue governs everything in the list after it. */
function isExcluded(low: string, mention: DestMention, allWords: RegExp): boolean {
  const clauseStart = Math.max(low.lastIndexOf('.', mention.index), low.lastIndexOf(';', mention.index), low.lastIndexOf('\n', mention.index), low.lastIndexOf('?', mention.index), low.lastIndexOf('!', mention.index)) + 1
  const clause = low.slice(clauseStart, mention.index)
  let cueEnd = -1
  for (const m of clause.matchAll(EXCLUSION_CUE)) cueEnd = (m.index ?? 0) + m[0].length
  if (cueEnd < 0) return false
  return clause.slice(cueEnd).replace(allWords, ' ').replace(LIST_FILLER, ' ').trim() === ''
}

const ONLY_BEFORE = /\b(?:only|just|solely|cuma|hanya)\s+(?:(?:the|to|visit|see|do|go|go to)\s+)*$/
const ONLY_AFTER = /^(?:\s+[\w-]+){0,3}?\s+(?:only|saja|aja|doang|alone)\b/

// --- Questions ---------------------------------------------------------------------------------------------------

const QUESTION_START =
  /^(?:how|what|when|where|which|who|why|can|could|do|does|did|is|are|was|were|will|would|should|may|might|have|has|any|apakah|apa|berapa|bagaimana|gimana|kapan|dimana|di mana|bisa|boleh|ada|kenapa|mengapa|siapa)\b/i
const MARK = '\u0001'

function sentencesOf(text: string): string[] {
  const out: string[] = []
  for (const line of text.split('\n')) {
    for (const m of line.matchAll(/[\s\S]*?(?:[.!?]+(?=\s|$)|$)/g)) {
      const sentence = m[0].trim()
      if (sentence) out.push(sentence)
    }
  }
  return out
}

function splitQuestions(text: string): string[] {
  const marked = text
    .replace(/(^|\n)[ \t]*\(?\d{1,2}[).][ \t]+/g, `$1${MARK}`)
    .replace(/(^|\s)\(?\d{1,2}\)\s+/g, `$1${MARK}`)
    .replace(/([?:]\s+)\d{1,2}\.\s+/g, `$1${MARK}`)
  const pieces = marked.split(MARK)
  const out: string[] = []
  const plain = (chunk: string) => {
    for (const s of sentencesOf(chunk)) if (s.endsWith('?') || QUESTION_START.test(s)) out.push(s)
  }
  plain(pieces[0])
  for (const piece of pieces.slice(1)) {
    const [item, ...rest] = piece.split('\n')
    if (item.trim()) out.push(item.trim())
    plain(rest.join('\n'))
  }
  return out
}

// Greeting, thanks and ok words. No place, number, date or travel word is here, so a message made only of these carries no
// constraint and no question.
const PLEASANTRY_WORDS = new Set(
  `hi hii hello hallo halo hey hai there dear good morning afternoon evening night day thanks thank thankyou thx ty tq you so very much many a lot again
   ok okay oke okey okk great nice cool perfect awesome wonderful noted alright all right got it cheers appreciate appreciated bye see
   terima kasih makasih sip siap mantap baik`.split(/\s+/),
)

/** "Hi", "Thanks!", "Ok great, thanks": no question mark and every word a greeting, thanks or ok word (I7). */
export function isPleasantryOnly(text: string): boolean {
  if (text.includes('?')) return false
  const words = text.toLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? []
  return words.length > 0 && words.every((w) => PLEASANTRY_WORDS.has(w))
}

/** The questions in the message; when none is detected the whole message is the question, so the caller always has one. */
function questionsOf(text: string): string[] {
  const found = splitQuestions(text)
  const whole = text.trim()
  return found.length > 0 || !whole ? found : [whole]
}

// --- Packages, dates, add-ons -----------------------------------------------------------------------------------

const normalizePhrase = (s: string) => ` ${s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()} `

function packageMentions(low: string, snapshot: EkoSnapshot): string[] {
  const text = normalizePhrase(low)
  return snapshot.packages
    .filter((pkg) => {
      const name = normalizePhrase(pkg.name)
      const core = normalizePhrase(pkg.name.replace(/^\s*\d+\s*(?:days?|d)\s+/i, '').replace(/\s+from\s+\w+\s*$/i, ''))
      const leaf = normalizePhrase(pkg.slug.split('/').pop() ?? pkg.slug)
      return text.includes(name) || (core.trim().split(' ').length >= 3 && text.includes(core)) || text.includes(leaf)
    })
    .map((pkg) => pkg.slug)
}

const CLIMB_WORD = /\b(?:climb(?:ing)?|hik(?:e|ing)|trek(?:king)?|summit|ascen[dt]\w*|mendaki|naik)\b/
const START_WORD = /\b(?:start(?:ing|s|ed)?|begin(?:ning)?|depart(?:ing|ure)?|leav(?:e|ing)|arriv(?:e|es|ing|al)|pick(?:ed)?[\s-]?(?:us\s+)?up|check[\s-]?in|mulai|berangkat|tiba)\b/

function dateRoleOf(text: string, today: string): TurnIntent['dateRole'] {
  const roles = new Set<'tour_start' | 'ijen_climb'>()
  for (const sentence of sentencesOf(text)) {
    if (parseDates(sentence, today).length === 0) continue
    const low = sentence.toLowerCase()
    if (CLIMB_WORD.test(low) && (/\bijen\b/.test(low) || BLUE_FIRE_PATTERN.test(low))) roles.add('ijen_climb')
    if (START_WORD.test(low)) roles.add('tour_start')
  }
  if (roles.size !== 1) return 'unknown' // none, or both cues (which date is which is not guessed)
  return [...roles][0]
}

const DROPOFF_CUE =
  /\bdrop(?:ped)?[\s-]?(?:off|us|me|them)?\b|\bantar\w*|\bback\s+(?:to|in|at)\b|\bafter\s+(?:the\s+)?(?:tour|trip)\b|\bfinish(?:ing|ed)?\b|\bend(?:ing)?\s+(?:in|at)\b|\btake\s+(?:us|me)\s+(?:to|back)\b|\btransfer\s+to\b/g
const PICKUP_CUE = /\bpick(?:ed)?[\s-]?(?:(?:us|me|them)\s+)?up\b|\bpickup\b|\bjemput\w*|\bstart(?:ing)?\s+(?:from|in|at)\b/g
// Between two cues, only these words keep them one instruction ("jemput dan antar", "pick us up and drop us").
const CUE_JOINER = /^\s*(?:(?:and|dan|&|\+|,|then|lalu|terus|us|me|them|kami|saya)\s*)*$/

type Cue = { direction: 'dropoff' | 'pickup'; start: number; end: number }

function cuesIn(sentence: string): Cue[] {
  const cues: Cue[] = []
  for (const m of sentence.matchAll(DROPOFF_CUE)) cues.push({ direction: 'dropoff', start: m.index ?? 0, end: (m.index ?? 0) + m[0].length })
  for (const m of sentence.matchAll(PICKUP_CUE)) cues.push({ direction: 'pickup', start: m.index ?? 0, end: (m.index ?? 0) + m[0].length })
  return cues.sort((x, y) => x.start - y.start)
}

/**
 * Direction of one area mention: the nearest cue before it (the cue and its place belong together), plus the cue just
 * before that one when only a joiner sits between them ("jemput dan antar ke Uluwatu" is both). A cue that has its own
 * place in between ("pick up from Surabaya airport and drop us at Ubud") does not carry over. No cue before the mention
 * (a word order like "Uluwatu, drop off please"): the first cue after it.
 */
function directionAt(sentence: string, cues: Cue[], index: number): AddOnDirection {
  const before = cues.filter((c) => c.end <= index)
  const nearest = before[before.length - 1]
  if (!nearest) return cues[0]?.direction ?? 'unknown'
  const previous = before[before.length - 2]
  if (previous && previous.direction !== nearest.direction && CUE_JOINER.test(sentence.slice(previous.end, nearest.start))) return 'both'
  return nearest.direction
}

function mergeDirections(a: AddOnDirection, b: AddOnDirection): AddOnDirection {
  if (a === b || b === 'unknown') return a
  if (a === 'unknown') return b
  return 'both'
}

function addOnMentions(low: string, areas: Map<string, string>): TurnIntent['addOnMentions'] {
  const byArea = new Map<string, AddOnDirection>()
  for (const sentence of sentencesOf(low)) {
    const cues = cuesIn(sentence)
    for (const m of findMentions(sentence, areas)) {
      byArea.set(m.canonical, mergeDirections(byArea.get(m.canonical) ?? 'unknown', directionAt(sentence, cues, m.index)))
    }
  }
  return [...byArea].map(([area, direction]) => ({ area, direction }))
}

// --- Entry points -------------------------------------------------------------------------------------------------

export async function buildTurnIntent(input: {
  inboundText: string
  tripBrief: TripBrief
  snapshot: EkoSnapshot
  today: string
  model?: string
  /** The recent conversation (what compose receives). Trip facts: this message > the history > tripBrief (T1). */
  history?: HistoryTurn[]
}): Promise<TurnIntent> {
  const { inboundText, tripBrief, snapshot, today, model } = input
  const [extraction, topics] = await Promise.all([
    extractTripPreferences(inboundText, model),
    classifyAllTopics(inboundText, model),
  ])
  const prefs = extraction.preferences
  const low = inboundText.toLowerCase()
  const { baliAreas, unsupported, outOfScope } = placeSets(snapshot)

  // Origin. A place in origin position is only ever an origin: a Bali area means Bali, an unserved place is
  // unsupportedOrigin (and never also outOfScope); an explicit served origin beats an unserved one in the same message.
  const servedOrigins = new Map<string, string>([['surabaya', 'Surabaya'], ['juanda', 'Surabaya'], ['bali', 'Bali'], ['denpasar', 'Bali']])
  for (const area of baliAreas.keys()) servedOrigins.set(area, 'Bali')
  const history = historyFacts(input.history ?? [], snapshot, today, { baliAreas, unsupported, outOfScope, served: servedOrigins })
  const explicitServed = findMentions(low, servedOrigins).find((m) => inOriginPosition(low, m.index))
  const unsupportedMention = findMentions(low, unsupported).find((m) => inOriginPosition(low, m.index))
  const unsupportedOrigin = explicitServed || !unsupportedMention ? null : titleWords(unsupportedMention.term)
  // The extractor's bare-city fallback reads "selesai di Surabaya" as an origin; a city named only as the finish is not one.
  const servedMentions = findMentions(low, servedOrigins)
  const prefsOrigin = prefs.origin ? titleCaseCity(prefs.origin.toLowerCase()) : null
  const prefsMentions = servedMentions.filter((m) => m.canonical === prefsOrigin)
  const onlyAsFinish = prefsMentions.length > 0 && prefsMentions.every((m) => inFinishPosition(low, m.index))
  const statedOrigin = explicitServed?.canonical ?? (onlyAsFinish ? null : prefsOrigin)
  const origin = unsupportedOrigin ? null : statedOrigin ?? history.origin ?? tripBrief.origin ?? null

  const explicitFinish = servedMentions.find((m) => inFinishPosition(low, m.index))

  const outOfScopeFound: string[] = []
  for (const m of findMentions(low, outOfScope)) {
    if (!inOriginPosition(low, m.index) && !outOfScopeFound.includes(m.canonical)) outOfScopeFound.push(m.canonical)
  }

  // Destinations, exclusions and "only": the message's own, else the newest earlier customer message that names some.
  const vocabulary = destinationVocabulary(snapshot)
  const own = destinationsIn(low, vocabulary, unsupported)
  const earlier = own.destinations.length + own.excludedDestinations.length > 0 ? null : history.destinations

  const ownDates = parseDates(inboundText, today)
  const dates = ownDates.length > 0 ? ownDates : history.dates
  const dateRole = ownDates.length > 0 ? dateRoleOf(inboundText, today) : history.dates.length > 0 ? history.dateRole : 'unknown'
  const ownPackages = packageMentions(low, snapshot)
  const ownPax = parsePaxVerified(inboundText) ?? prefs.pax
  const tripFacts = statedOrigin !== null || prefs.dayCount !== null || ownPax !== null || ownDates.length > 0
  return {
    questions: questionsOf(inboundText),
    origin,
    unsupportedOrigin,
    finish:
      explicitFinish?.canonical ?? (prefs.finishCity ? titleCaseCity(prefs.finishCity.toLowerCase()) : history.finish ?? tripBrief.finishCity ?? null),
    days: prefs.dayCount ?? history.days ?? tripBrief.dayCount ?? null,
    ...(earlier ?? own),
    outOfScope: outOfScopeFound,
    packageMentions: ownPackages.length > 0 ? ownPackages : history.packageMentions,
    followUpSlugs: tripBrief.lastRecommendedSlugs ?? [],
    pax: ownPax ?? history.pax ?? tripBrief.pax ?? null,
    dates,
    dateRole,
    addOnMentions: addOnMentions(low, baliAreas),
    topics,
    // An excluded destination ("we don't want to go to Ijen") describes the trip as much as a wanted one.
    shopping: isTourShopping(inboundText, { tripFacts, destinations: own.destinations.length + own.excludedDestinations.length }),
  }
}

type Destinations = Pick<TurnIntent, 'destinations' | 'excludedDestinations' | 'onlyListedDestinations'>

function destinationsIn(low: string, vocabulary: string[], unsupported: Map<string, string>): Destinations {
  const wordPatterns = [...vocabulary, ...WATERFALL_TERMS].map(phraseRe).concat(['waterfalls?', 'air\\s+terjun', 'blue\\s*fire'])
  const allWords = new RegExp(`\\b(?:${wordPatterns.join('|')})\\b`, 'g')
  const destinations: string[] = []
  const excludedDestinations: string[] = []
  let onlyListedDestinations = false
  for (const mention of destinationMentions(low, vocabulary, unsupported)) {
    const bucket = isExcluded(low, mention, allWords) ? excludedDestinations : destinations
    for (const value of mention.values) if (!bucket.includes(value)) bucket.push(value)
    if (bucket === destinations) {
      const before = low.slice(Math.max(0, mention.index - 25), mention.index)
      const after = low.slice(mention.end, mention.end + 40).split(/[,.;!?\n]/)[0]
      if (ONLY_BEFORE.test(before) || ONLY_AFTER.test(after)) onlyListedDestinations = true
    }
  }
  return { destinations, excludedDestinations, onlyListedDestinations }
}

// --- Conversation history (T1) ------------------------------------------------------------------------------------

/** "4 days", "3-day", "4D3N", "2 hari": a trip length in days. Deterministic; used for earlier messages only. */
export function parseDaysVerified(text: string): number | null {
  const low = text.toLowerCase()
  const short = low.match(/\b(\d{1,2})\s*d\s*\d{1,2}\s*n\b/)
  const long = short ?? low.match(/\b(\d{1,2})[\s-]*(?:days?|hari)\b(?!\s+(?:before|after|prior|ago|later|sebelum|sesudah))/)
  const n = long ? Number(long[1]) : 0
  return n >= 1 && n <= 30 ? n : null
}

type HistoryFacts = {
  origin: string | null
  finish: string | null
  days: number | null
  pax: number | null
  dates: ParsedDate[]
  dateRole: TurnIntent['dateRole']
  destinations: Destinations | null
  packageMentions: string[]
}

/**
 * Trip facts the customer stated earlier in the conversation, newest message first; each field comes from the newest
 * message that states it. Only the customer's own messages count: a JVTO reply lists packages "from Bali" whatever the
 * customer asked, so reading it back would turn the bot's own guess into a fact.
 */
function historyFacts(history: HistoryTurn[], snapshot: EkoSnapshot, today: string, places: PlaceSets & { served: Map<string, string> }): HistoryFacts {
  const out: HistoryFacts = { origin: null, finish: null, days: null, pax: null, dates: [], dateRole: 'unknown', destinations: null, packageMentions: [] }
  const vocabulary = destinationVocabulary(snapshot)
  const userTexts = history.filter((h) => h.role === 'user').map((h) => h.content).reverse()
  for (const text of userTexts) {
    const low = text.toLowerCase()
    const served = findMentions(low, places.served)
    out.origin ??= served.find((m) => inOriginPosition(low, m.index))?.canonical ?? null
    out.finish ??= served.find((m) => inFinishPosition(low, m.index))?.canonical ?? null
    out.days ??= parseDaysVerified(text)
    out.pax ??= parsePaxVerified(text)
    if (out.dates.length === 0) {
      const dates = parseDates(text, today)
      if (dates.length > 0) {
        out.dates = dates
        out.dateRole = dateRoleOf(text, today)
      }
    }
    if (out.destinations === null) {
      const found = destinationsIn(low, vocabulary, places.unsupported)
      if (found.destinations.length + found.excludedDestinations.length > 0) out.destinations = found
    }
    if (out.packageMentions.length === 0) out.packageMentions = packageMentions(low, snapshot)
  }
  return out
}

// --- Tour shopping (D2) -------------------------------------------------------------------------------------------

// "how much is / for / per ...", never "how much luggage" or "how much walking".
const PRICE_ASK =
  /\b(?:prices?|pricing|priced|costs?|quot(?:e|es|ation)|budget|cheap\w*|expensive|per (?:person|pax)|tariffs?)\b|\bhow much(?=\s+(?:is|are|for|would|will|per|money|does it)\b|\s*[?.!]|\s*$)/i
// "does the jeep cost extra?", "is the ferry included in the price?": the cost of one item, not the choice of a tour;
// "what is this partial refund price about?": money of a trip already made, not a purchase.
const ITEM_COST = /\b(?:includ\w*|extra|additional|separately|add-?ons?|refund\w*|cancel\w*|compensat\w*|reimburs\w*|money back|receipt|invoice)\b/i
const TOUR_CHOICE =
  /\b(?:which|what|any|other|your|best|recommended)\s+(?:tours?|packages?|trips?)\b|\b(?:tours?|packages?)\s+(?:from|to|for|that|with|starting|available|options?)\b|\brecommend\w*|\bsuggest\w*|\bcompar(?:e|ing|ison)\b|\bdifference between\b|(?<!\b(?:our|my)\s)\bitinerar(?:y|ies)\b/i
const AVAILABILITY = /\b(?:availab\w*|any (?:spots?|seats?|space|slots?)|fully booked)\b/i
const TRIP_WORD = /\b(?:tours?|trips?|packages?|programs?|programmes?|travel\w*|visit\w*|holiday|vacation|go(?:ing)? to)\b/i
// "is it possible to do Ijen, Bromo and Tumpak Sewu?": which trip exists, with two or more destinations or a trip word.
const POSSIBLE_TRIP = /\b(?:is it possible|possible|can (?:we|i|you)|could (?:we|i|you))\b[^.?!\n]{0,30}\b(?:do|visit|combine|go to|include)\b/i
const WANT = /\b(?:want|wants|wanna|would like|['’]d like|looking for|interested|plan(?:s|ning)?|thinking (?:of|about)|consider\w*|hoping|keen)\b/i

/**
 * True when the message is about choosing or buying a tour (owner decision D2): it asks a price, for packages, options, an
 * itinerary comparison, availability for a trip or a recommendation, or it describes a trip the customer wants. Any other
 * topic (weather, payment, refund, luggage, clothing, contact, pick-up logistics ...) gets no package list and no price.
 * `tripFacts`: the message itself states an origin, a length, a group size or a date.
 */
export function isTourShopping(text: string, signals: { tripFacts: boolean; destinations: number }): boolean {
  if (PRICE_ASK.test(text) && !ITEM_COST.test(text)) return true
  if (TOUR_CHOICE.test(text)) return true
  if (AVAILABILITY.test(text) && (signals.tripFacts || TRIP_WORD.test(text))) return true
  if (POSSIBLE_TRIP.test(text) && (signals.destinations >= 2 || TRIP_WORD.test(text))) return true
  // The wish and the trip in one sentence: "we're hoping the sky is clear ... so excited about going to Bromo" is not one.
  const wish = sentencesOf(text).some((s) => WANT.test(s) && (signals.tripFacts || TRIP_WORD.test(s)))
  return wish && (signals.tripFacts || signals.destinations > 0)
}

/** What the customer's message established, for Conversation.tripBrief. Nulls and empty lists never overwrite memory. */
export function tripBriefPatchFromIntent(intent: TurnIntent): Partial<TripBrief> {
  const patch: Partial<TripBrief> = {}
  if (intent.origin) patch.origin = intent.origin
  if (intent.finish) patch.finishCity = intent.finish
  if (intent.days !== null) patch.dayCount = intent.days
  if (intent.pax !== null) patch.pax = intent.pax
  if (intent.destinations.length > 0) patch.requestedTokens = intent.destinations
  return patch
}
