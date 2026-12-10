// Compose, check, rewrite, strip, send (spec 5.6-5.8): one model call writes the reply, code checks every sentence, at most
// one more call rewrites it from an explicit list of what is wrong, and whatever is still wrong is replaced from its source
// or dropped. No checker model, no handoff: the worst case is the minimal reply built by code from the FactSheet.

import { callLLM, type LLMOptions } from '@/lib/bot/llm'
import { extractRupiahAmounts, extractUrls } from '@/lib/bot/reply-verifier'
import type { ReplyVerification } from '@/lib/bot/reply-verifier'
import type { KnowledgeDoc } from '@/lib/ekosistem/types'
import {
  checkAttribution,
  checkDeterministic,
  checkInclusions,
  checkPolicies,
  MARKETING_CLAIM,
  PROMISE_TO_CHECK,
  sourceSentenceFor,
  splitTagged,
  stem,
  type ClaimFinding,
} from './claim-check'
import { renderFactSheet, type FactSheet } from './fact-sheet'
import type { TurnIntent } from './intent'
import { cleanStyle, lengthViolation, VERIFIED_PERSONA } from './persona'

type KnowledgeRef = KnowledgeDoc & { ref: string }
type Rec = FactSheet['recommended'][number]
type LengthOpts = { questionCount: number; packageLines: number }

export type VerifiedOutcome = {
  reply: string
  findings: ClaimFinding[]
  attempts: 1 | 2
  action: 'passed' | 'rewritten' | 'stripped' | 'minimal'
  noData: boolean
}

// --- Small helpers -----------------------------------------------------------------------------------------------

const TAG_STRIP = /\s*\{[FK]:?[^}\s]+\}/g
const LIST_LINE = /^\s*(?:•\s*|-\s+|\*\s+|\d+[.)]\s+)/
const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, ' ').trim()
const rupiah = (n: number): string => `Rp${n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`
const peopleText = (n: number): string => (n === 1 ? '1 person' : `${n} people`)

/** Every `{F:..}` / `{K:..}` tag removed, and the spacing they leave behind tidied. */
function removeTags(text: string): string {
  return text
    .replace(TAG_STRIP, '')
    .replace(/[ \t]+([.,!?:;])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l, i, all) => l !== '' || (i > 0 && all[i - 1] !== ''))
    .join('\n')
    .trim()
}

/** Tags a model may write slightly off ("{F: P1-hotels}", "[F:P1-hotels]") become the canonical `{F:P1-hotels}`. */
const normaliseTags = (text: string): string =>
  text.replace(/\{\s*([FK])\s*:?\s*([^}\s]+)\s*\}/g, '{$1:$2}').replace(/\[\s*([FK])\s*:\s*([^\]\s]+)\s*\]/g, '{$1:$2}')

// Case-sensitive on purpose: only the real tag spelling (uppercase F/K, P<digit>) is touched, never "(p1 and p2)" or "f: 5 degrees".
const LOOSE_TAGS: readonly RegExp[] = [/\s*\{[^}]*\}/g, /\s*\[[FK]:[^\]]*\]/g, /\s*\((?:[FK]:\s*)?P\d+(?:-[a-z][\w-]*)?\)/g, /\s*\b[FK]:\s*[A-Z0-9][\w-]*/g, /\s*\bP\d+-[a-z][\w-]*/g]
const TAG_RESIDUE = /[{}]|\[[FK]:|\bP\d+-[a-z]|\b[FK]:\s*[A-Z0-9]/

/** The text with every tag-like token removed, or null when something tag-like is still left (the caller sends the minimal reply). */
export function scrubTags(text: string): string | null {
  const scrubbed = removeTags(LOOSE_TAGS.reduce((t, re) => t.replace(re, ''), text))
  return TAG_RESIDUE.test(scrubbed) ? null : scrubbed
}

// --- Package list (D2): rendered by code, never by the model ----------------------------------------------------

const normName = (s: string): string => s.toLowerCase().replace(/[*_]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * One line per package: exact name, price for the quoted group size and official link. What the reply text above it
 * already states is not repeated: the price when the text states it, the link when the text has it, the whole line when
 * the text has the name and neither a price nor a link is left to add.
 */
function packageLine(rec: Rec, above = ''): string | null {
  const q = rec.quote
  const priceAbove = q.pricePerPerson !== null && extractRupiahAmounts(above).includes(q.pricePerPerson)
  const price = q.noTierForPax || q.pricePerPerson === null || priceAbove ? null : `${rupiah(q.pricePerPerson)} per person for ${peopleText(rec.referencePax)}`
  const url = rec.url !== null && above.includes(rec.url) ? null : rec.url
  if (price === null && url === null && normName(above).includes(normName(rec.pkg.name))) return null
  return `• ${[`*${rec.pkg.name}*`, price, url].filter((p): p is string => p !== null && p !== '').join(' · ')}`
}

/** The package lines of a tour-shopping reply (D2); none when the message is not about choosing a tour. */
function packageList(fs: FactSheet, above: string): string[] {
  if (!fs.listMode) return []
  return fs.recommended.flatMap((rec) => packageLine(rec, above) ?? [])
}

// --- Pointer to the official page (D1) ---------------------------------------------------------------------------

/** One short sentence to the same-topic official page, or to the organization website when nothing else is left. */
const pageSentence = (url: string): string => `You can read more about this here: ${url}`
const websiteSentence = (url: string): string => `You can find more on our website: ${url}`

/** The reply of last resort, assembled by code: the package list for a tour shopper, else the website sentence. */
export function minimalReply(fs: FactSheet): string {
  const list = packageList(fs, '')
  return list.length > 0 ? ['Here are the options:', ...list].join('\n') : websiteSentence(fs.websiteUrl)
}

const ROUTE_ID = /^eko_(?:page|feed):(\/[^#\s]*)/
const CONTRACT_FAQ_ID = /^eko_contract_faq:(.+):\d+$/
const CONTACT_Q = /\b(?:contact|phone|telephone|call you|e-?mail|whats\s?app number|office|address|located|location|where are you|find you)\b/i
const CONTACT_DOC = /^eko_(?:page|feed):\/contact\b/
const PACKAGE_TOPIC = /\b(?:itinerary|schedule|programme?|route|day\s*\d|hotels?|stops?)\b/i

/** The public page of a knowledge document: a website route, or the package page of a package FAQ. */
function pageUrlOf(doc: KnowledgeRef, fs: FactSheet): string | null {
  const route = ROUTE_ID.exec(doc.id)?.[1]
  if (route) return `${fs.websiteUrl}${route}`
  const slug = CONTRACT_FAQ_ID.exec(doc.id)?.[1]
  return slug ? (fs.allowedUrls.find((u) => u.endsWith(`/${slug}`)) ?? null) : null
}

/**
 * The official page on the topic of a question the data does not answer (D1): the contact page for a contact, office or
 * location question; a page whose title shares a content word with the question; the page of the package the customer
 * named or was recommended, for an itinerary or hotel question. null when there is none: that part is then not mentioned.
 */
function samePage(question: string, fs: FactSheet, knowledge: KnowledgeRef[], intent: TurnIntent): string | null {
  if (CONTACT_Q.test(question)) {
    const contact = knowledge.find((d) => CONTACT_DOC.test(d.id))
    return contact ? pageUrlOf(contact, fs) : fs.websiteUrl
  }
  const mine = contentWords(question, new Set())
  const asked = new Set([...intent.packageMentions, ...intent.followUpSlugs])
  // Only the best few search hits, and a package FAQ only for the package the customer asked about.
  for (const doc of knowledge.slice(0, PAGE_HITS)) {
    const faqSlug = CONTRACT_FAQ_ID.exec(doc.id)?.[1]
    if (faqSlug !== undefined && !asked.has(faqSlug)) continue
    const url = pageUrlOf(doc, fs)
    if (url && [...contentWords(doc.title, new Set())].some((w) => mine.has(w) && !GENERIC.has(w))) return url
  }
  if (PACKAGE_TOPIC.test(question)) {
    const rec = fs.recommended.find((r) => asked.has(r.pkg.slug) && r.url !== null)
    if (rec?.url) return rec.url
  }
  return null
}

// --- isAnswerable ------------------------------------------------------------------------------------------------

const PRICE_Q = /\b(?:prices?|costs?|how much|fees?|rates?|deposit|total|expensive|cheap\w*|discount\w*|afford\w*|budget|pay|payment|per (?:person|pax))\b/i
const PACKAGE_Q = /\b(?:packages?|tours?|itinerary|route|programs?|programmes?|schedule|recommend\w*|options?|suggest\w*|nights?|days?)\b/i
const DATE_Q = /\b(?:open|closed|closures?|dates?|available|availability|today|tomorrow|january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i
const INCLUSION_Q =
  /\b(?:includ\w*|exclud\w*|ferry|jeep|meals?|breakfast|lunch|dinner|entrance|tickets?|insurance|visa|tips?|tipping|mineral water|bottled water|drinking water|t-?shirts?|gas masks?|transport\w*|driver|guides?|hotels?|accommodation|vehicles?|cars?|minibus|hiace|pick[\s-]?ups?|drop[\s-]?offs?|luggage|bags?)\b/i
const POLICY_Q = /\b(?:refund\w*|cancel\w*|credit|policy|policies|book\w*|reserv\w*|deposit|balance|payment|pay)\b/i
const DESTINATION_Q = /\b(?:bromo|ijen|madakaripura|tumpak\s+sewu|papuma|malang)\b/gi
// "Can we visit Mount Bromo?", "does it include Ijen?": a question about going to a destination, not about a thing there.
const VISIT_Q = /\b(?:visit\w*|see|do|possible|go(?:ing)? to|includ\w*|combin\w*|stop\w* at)\b/i
// "How much time from Bromo to Surabaya?": a travel time between places a knowledge title names.
const TRAVEL_Q = /\bhow\s+(?:long|much\s+time|many\s+hours|far)\b|\b(?:travel|drive|driving|journey)\s+time\b|\bdistance\b/i
const PLACE_Q = /\b(?:bromo|ijen|madakaripura|tumpak\s+sewu|papuma|malang|surabaya|bali|banyuwangi|ketapang|gilimanuk|juanda|airport)\b/gi
// "Is Ijen still closed?", "what if it does not open?": the status of a destination, which the closure and plan-B
// documents answer (how to check, what happens) without stating today's status.
const STATUS_Q = /\b(?:open|clos\w*|status|situation|erupt\w*|fires?|haze|alert)\b/i
const STATUS_DOC = /\b(?:open|clos\w*|status|alerts?|plan[\s-]?b|fires?)\b/i
// Words that never make a page "on the topic" of a question by themselves.
const GENERIC = new Set(['time', 'updat', 'new', 'information', 'info', 'question', 'help', 'thing', 'check', 'chance', 'possibl', 'way', 'today', 'tomorrow'].map(stem))
const PAGE_HITS = 3

// Words that are not content: function words, question words and travel filler. Destination names are separate (below).
const STOP = new Set(
  `the and for with that this from into onto over under before after between then than there here they them their does did doing not but just like going come take make one two any some you your our are was were been being have has had can could should would will what which when where how why who whom much many get got also about around near good best want need know tell please thanks hello people person guys tour tours trip trips package packages there
   since still really very sorry thank great soon sure maybe already other same well back again even only more most`.split(
    /\s+/,
  ),
)
const DESTINATIONS = new Set(
  `bromo ijen madakaripura tumpak sewu bali surabaya malang banyuwangi yogyakarta jogja java indonesia lombok mount crater volcano waterfall jvto`.split(/\s+/),
)

/** Content words, lightly stemmed: "headlamps" and "headlamp", "provided" and "provide" are one word. */
function contentWords(text: string, extraDestinations: Set<string>): Set<string> {
  const words = (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w.length >= 3 && !STOP.has(w) && !DESTINATIONS.has(w) && !extraDestinations.has(w))
  return new Set(words.map(stem))
}

const hasPrice = (fs: FactSheet): boolean => fs.listMode && fs.recommended.some((r) => r.quote.total !== null)

/**
 * True when the question touches price / package / date / inclusion / policy and the FactSheet has rows for it, names a
 * destination a package on the sheet visits, is a contact question with the contact page in the knowledge, or shares at
 * least 2 content words with a knowledge document (destination names do not count). A Klook confirmation question is
 * answered from the booking-channel policy, which is what the data says about it (D1).
 */
export function isAnswerable(question: string, fs: FactSheet, knowledge: KnowledgeRef[]): boolean {
  if (PRICE_Q.test(question) && hasPrice(fs)) return true
  if (PACKAGE_Q.test(question) && fs.recommended.length > 0) return true
  if (DATE_Q.test(question) && (fs.dates.length > 0 || fs.ijenClimbCheck !== null)) return true
  if (INCLUSION_Q.test(question) && (fs.inclusionRows.length > 0 || fs.recommended.length > 0)) return true
  if (POLICY_Q.test(question) && fs.policies.length > 0) return true
  if (CONTACT_Q.test(question) && knowledge.some((d) => CONTACT_DOC.test(d.id))) return true
  const destinations = [...question.matchAll(DESTINATION_Q)].map((m) => m[0].toLowerCase().replace(/\s+/g, ' '))
  const visited = VISIT_Q.test(question) ? destinations : []
  if (visited.some((d) => fs.recommended.some((r) => r.pkg.route.some((stop) => stop.toLowerCase().includes(d))))) return true
  const places = [...question.matchAll(PLACE_Q)].map((m) => m[0].toLowerCase().replace(/\s+/g, ' '))
  if (TRAVEL_Q.test(question) && places.length > 0 && knowledge.some((d) => places.some((p) => d.title.toLowerCase().includes(p)))) return true
  if (STATUS_Q.test(question) && knowledge.some((d) => STATUS_DOC.test(d.title))) return true
  // One of the best search hits names the topic in its title ("East Java – Bali Ferry Crossing" for "the crossing").
  const topicWords = contentWords(question, new Set())
  const titled = (d: KnowledgeRef): boolean => [...contentWords(d.title, new Set())].some((w) => topicWords.has(w) && !GENERIC.has(w))
  if (knowledge.slice(0, PAGE_HITS).some(titled)) return true
  // "Is Bromo open?": a knowledge title about that destination that shares a word with the question.
  const asked = contentWords(question, new Set())
  const onDestination = (d: KnowledgeRef): boolean => destinations.some((x) => d.title.toLowerCase().includes(x))
  if (knowledge.some((d) => onDestination(d) && [...contentWords(d.title, new Set())].some((w) => asked.has(w) && !GENERIC.has(w)))) return true

  const routeWords = new Set(fs.recommended.flatMap((r) => [r.pkg.originCity, r.pkg.endCity, ...r.pkg.route]).flatMap((s) => s.toLowerCase().match(/[a-z]+/g) ?? []))
  const mine = contentWords(question, routeWords)
  if (mine.size === 0) return false
  return knowledge.some((doc) => {
    const theirs = contentWords(`${doc.title} ${doc.text}`, routeWords)
    return [...mine].filter((w) => theirs.has(w)).length >= 2
  })
}

// --- Reply cleanup (T2) ------------------------------------------------------------------------------------------

// The FactSheet's own caveats in brackets, copied by the model: "(this does not confirm availability)".
const INTERNAL_ASIDE = /\s*\((?:this|which|that)\s+does\s+not\s+confirm[^)]*\)/gi
// "· link" with no URL after it, or the word "link" written in front of the URL.
const LINK_WORD = /\s*·\s*link\b(?!\s*:?\s*https?:)|\blink:?\s+(?=https?:\/\/)/gi
const PACKAGE_NAME = /\b(\d+)[\s-]*(?:Days?|D)\s+[A-Z][^.!?\n•·|{}*]*?\s+from\s+([A-Z][a-z]+)(?:\s+to\s+([A-Z][a-z]+))?/g
const NAME_FILLER = new Set(['day', 'days', 'from', 'to', 'and', 'the'])

/**
 * A package name the model wrote slightly shortened ("3 Day Bromo & Ijen from Bali") becomes the official name when
 * exactly one package on the sheet has the same length, start and end and every word of it (T3). Anything else stays
 * as written, for the checker.
 */
export function canonicalisePackageNames(text: string, fs: FactSheet): string {
  return text.replace(PACKAGE_NAME, (match: string, days: string, from: string, to: string | undefined) => {
    const words = normName(match)
      .split(' ')
      .filter((w) => !/^\d+d?$/.test(w) && !NAME_FILLER.has(w))
    const fits = fs.recommended.filter((r) => {
      const official = new Set(normName(r.pkg.name).split(' '))
      return (
        r.pkg.days === Number(days) &&
        r.pkg.originCity.toLowerCase() === from.toLowerCase() &&
        (to === undefined || r.pkg.endCity.toLowerCase() === to.toLowerCase()) &&
        words.every((w) => official.has(w))
      )
    })
    return fits.length === 1 ? fits[0].pkg.name : match
  })
}

/**
 * Package lines the model wrote itself (the list is code's, D2): a line with a "·" separator that names a package, its
 * link or its price, or a list line with a package link, or with a package name and its price.
 */
function withoutModelPackageLines(text: string, fs: FactSheet): string {
  const names = fs.recommended.map((r) => normName(r.pkg.name))
  const urls = fs.recommended.flatMap((r) => r.url ?? [])
  const prices = new Set(fs.recommended.flatMap((r) => (r.quote.pricePerPerson === null ? [] : [r.quote.pricePerPerson])))
  const namePattern = new RegExp(PACKAGE_NAME.source)
  return text
    .split('\n')
    .filter((line) => {
      const namesOne = names.some((n) => normName(line).includes(n)) || namePattern.test(line)
      const hasUrl = urls.some((u) => line.includes(u))
      const hasPrice = extractRupiahAmounts(line).some((a) => prices.has(a))
      if (line.includes('·') && (namesOne || hasUrl || hasPrice)) return false
      return !(LIST_LINE.test(line) && (hasUrl || (namesOne && hasPrice)))
    })
    .join('\n')
}

/** What the model wrote, before it is checked: no internal aside, no package lines of its own, official package names. */
function prepareDraft(text: string, fs: FactSheet): string {
  return canonicalisePackageNames(withoutModelPackageLines(text.replace(INTERNAL_ASIDE, ''), fs), fs)
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * The last pass over the text a customer reads (T2): no "link" placeholder, no trailing separator, no line twice, no
 * heading that ends in ":" with nothing listed under it.
 */
export function tidyReply(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.replace(LINK_WORD, '').replace(/\s*·\s*$/, '').trimEnd())
    .filter((l) => l.trim() !== '')
  const seen = new Set<string>()
  const unique = lines.filter((l) => {
    const key = normName(l.replace(LIST_LINE, ''))
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return unique
    .filter((l, i) => !(l.trim().endsWith(':') && !LIST_LINE.test(unique[i + 1] ?? '')))
    .join('\n')
    .trim()
}

// --- pleasantryReply ---------------------------------------------------------------------------------------------

/**
 * The reply to a message that is only a greeting, thanks or ok (I7): a fixed connector with no fact and no question, never
 * "I don't have the details". "Hi!" survives cleanStyle only on the first bot reply; with packages already recommended
 * the line refers back to the booking without saying anything new.
 */
export function pleasantryReply(opts: { isFirstBotReply: boolean; hasRecommendation: boolean; prohibitedWording: string[] }): string {
  const text = `Hi! ${opts.hasRecommendation ? 'Happy to help with your booking.' : 'Happy to help with your trip.'}`
  return cleanStyle(text, { isFirstBotReply: opts.isFirstBotReply, prohibitedWording: opts.prohibitedWording })
}

// --- stripSentences ----------------------------------------------------------------------------------------------

type StripOptions = {
  /** Numbered knowledge: an ungrounded {K} sentence is replaced by the source sentence of the document it cites. */
  knowledge?: KnowledgeRef[]
  /** When given, the reply is cut (non-answer sentences first, from the end) until it is no longer too long. */
  length?: LengthOpts
  /** A sentence with a digit or one of these terms (package names) is part of the core answer. */
  coreTerms?: string[]
}

const CLAUSE_SEPARATOR = /(\s*[,;—–]\s*(?:(?:and|but|so|while)\s+)?|\s+(?:and|but|so|while)\s+)/i
const CLAUSE_KINDS = new Set<ClaimFinding['kind']>(['promise', 'marketing'])
const badClause = (clause: string, ungrounded: string[]): boolean => {
  const c = clause.trim().toLowerCase()
  return PROMISE_TO_CHECK.test(clause) || MARKETING_CLAIM.test(clause) || (c !== '' && ungrounded.some((u) => c.includes(u) || u.includes(c)))
}

// A trailing clause that starts a new statement ("and it is ...", ", which is ..."): cutting it leaves a whole head.
const NEW_STATEMENT = /^(?:it|this|that|these|those|which|who|the|our|we|i|they|there|you|all|a|an|making|being)\b/i

/**
 * The sentence without a TRAILING promise / marketing / ungrounded clause, or null (drop the sentence) in every other case:
 * the bad part is not last, does not start a new statement, nothing is left, or the head no longer starts like the original
 * sentence. `ungroundedClauses` are the clauses the attribution check found without source words.
 */
function withoutBadClauses(text: string, ungroundedClauses: string[]): string | null {
  const ungrounded = ungroundedClauses.map((u) => u.toLowerCase()).filter((u) => u !== '')
  const isBad = (clause: string): boolean => badClause(clause, ungrounded)
  const tail = /[.!?]+$/.exec(text)?.[0] ?? ''
  const body = text.slice(0, text.length - tail.length)
  const parts = body.split(CLAUSE_SEPARATOR)
  const clauses = parts.filter((_, i) => i % 2 === 0)
  const firstBad = clauses.findIndex(isBad)
  if (firstBad <= 0 || !clauses.slice(firstBad).every(isBad) || !NEW_STATEMENT.test(clauses[firstBad].trim())) return null
  const head = parts.slice(0, firstBad * 2 - 1).join('').trim()
  const startsLikeOriginal = head.split(/\s+/).slice(0, 2).join(' ') === body.trim().split(/\s+/).slice(0, 2).join(' ')
  if (!/^[^\p{L}]*\p{Lu}/u.test(head) || !startsLikeOriginal) return null
  return `${head}${tail || '.'}`
}

type Row = { bullet: boolean; text: string; tags: string[]; core: boolean; line: number }

const render = (rows: Row[]): string => {
  const lines = new Map<number, string[]>()
  for (const r of rows) {
    const piece = [r.text, ...r.tags.map((t) => `{${t}}`)].join(' ')
    lines.set(r.line, [...(lines.get(r.line) ?? []), r.bullet ? `• ${piece}` : piece])
  }
  return [...lines.values()].map((parts) => parts.join(' ')).join('\n')
}

/**
 * Removes the sentences a finding points at. An `ungrounded` sentence whose cited knowledge document is known is replaced
 * by that document's own sentence instead; everything else (wrong, unsupported, unsourced) is dropped. Source tags of the
 * kept sentences stay (the caller removes them just before sending).
 */
export function stripSentences(reply: string, findings: ClaimFinding[], opts: StripOptions = {}): string {
  const byText = new Map<string, ClaimFinding[]>()
  for (const f of findings) if (f.sentence !== '') byText.set(f.sentence, [...(byText.get(f.sentence) ?? []), f])
  const coreTerms = (opts.coreTerms ?? []).map((t) => t.toLowerCase())
  const isCore = (text: string): boolean => /\d/.test(text) || coreTerms.some((t) => text.toLowerCase().includes(t))

  const rows: Row[] = []
  reply.split(/\r?\n/).forEach((rawLine, line) => {
    const bullet = LIST_LINE.test(rawLine)
    for (const unit of splitTagged(rawLine)) {
      const mine = byText.get(unit.text) ?? []
      if (mine.length === 0) {
        rows.push({ bullet, text: unit.text, tags: unit.tags, core: isCore(unit.text), line })
        continue
      }
      const clauseUngrounded = (f: ClaimFinding): boolean => f.kind === 'ungrounded' && f.clause !== undefined
      if (mine.every((f) => CLAUSE_KINDS.has(f.kind) || clauseUngrounded(f))) {
        const text = withoutBadClauses(unit.text, mine.flatMap((f) => (f.clause === undefined ? [] : [f.clause])))
        if (text !== null) {
          rows.push({ bullet, text, tags: unit.tags, core: isCore(text), line })
          continue
        }
        if (mine.some((f) => CLAUSE_KINDS.has(f.kind))) continue
      }
      if (!mine.every((f) => f.kind === 'ungrounded')) continue
      const ref = unit.tags.find((t) => t.startsWith('K:') && opts.knowledge?.some((d) => d.ref === t))
      const doc = ref ? opts.knowledge?.find((d) => d.ref === ref) : undefined
      if (!ref || !doc) continue
      const text = sourceSentenceFor(unit.text, doc)
      rows.push({ bullet, text, tags: [ref], core: isCore(text), line })
    }
  })

  if (opts.length) {
    const limit = opts.length
    const order = (): Row[] => [...rows].sort((a, b) => Number(a.core) - Number(b.core) || rows.indexOf(b) - rows.indexOf(a))
    while (rows.length > 1 && lengthViolation(render(rows), limit)) rows.splice(rows.indexOf(order()[0]), 1)
  }
  return render(rows)
}

// --- composeVerified ---------------------------------------------------------------------------------------------

type ComposeInput = {
  inboundText: string
  history: LLMOptions['history']
  intent: TurnIntent
  fs: FactSheet
  knowledge: KnowledgeRef[]
  isFirstBotReply: boolean
  model?: string
}

type Body = { reply: string; findings: ClaimFinding[]; attempts: 1 | 2; action: VerifiedOutcome['action'] }

function buildContext(input: ComposeInput, questions: string[]): string {
  const { fs, knowledge } = input
  const first = fs.recommended[0]
  const id = first?.id ?? 'P1'
  const n = fs.recommended.length
  const knowledgeBlock = knowledge.length > 0 ? ['Knowledge (cite as {K:n}):', ...knowledge.map((d) => `${d.ref} ${oneLine(d.text)}`)].join('\n') : 'Knowledge: none this turn.'
  const ids = fs.recommended.map((r) => r.id).join(', ')
  const rules = [
    `Answer these questions, one line each when there are several:\n${questions.map((q) => `- ${q}`).join('\n')}`,
    fs.listMode && n > 0
      ? `A package list of ${n} package${n === 1 ? '' : 's'} (${ids}, decided by code) follows your text: code adds one line per package with its name, price and link. Do not write that list. Answer the questions in one or two sentences each.`
      : `The customer is not choosing a tour: answer only what they asked. Do not recommend or list packages and do not state a package price.${n > 0 ? ` ${ids} is there only for facts about the trip the question needs.` : ''}`,
    'A date with no recorded closure is not a confirmation: never say a date or a climb is open, available or confirmed.',
    input.isFirstBotReply
      ? 'This is the first reply of the conversation: you may open with "Hi!".'
      : 'This is NOT the first reply of the conversation: do not greet, no "Hi!".',
    `Cite every fact line a sentence uses, not just one: a vehicle sentence cites both {F:${id}-vehicle} and the {F:${id}-inc-n} line it draws "private" or "driver" from; a price sentence with an add-on cites the price line and the add-on line.`,
  ]
  return [renderFactSheet(fs), knowledgeBlock, rules.filter((r): r is string => r !== null).join('\n')].join('\n\n')
}

const KIND_NOTE: Partial<Record<ClaimFinding['kind'], string>> = {
  length: 'The reply is too long: make it shorter (2-3 sentences, or one line per question / per package) and keep the answer.',
  unsourced: 'Add the right source tag, or remove the sentence if no fact or knowledge states it.',
  promise: 'Remove the promise; state only the facts you have.',
  marketing: 'Remove the superlative; state the fact plainly.',
  ungrounded: 'The sentence says more than its cited source: copy the source wording, or remove the sentence.',
  internal: 'Say it the way a customer reads it: no fact-sheet wording and no talk about the facts or the data.',
}

function rewritePrompt(inbound: string, draft: string, findings: ClaimFinding[]): string {
  const list = findings.map((f, i) => {
    const subject = f.sentence === '' ? 'Whole reply' : `"${f.sentence}"`
    const hint = KIND_NOTE[f.kind]
    return `${i + 1}. [${f.kind}] ${subject} — ${f.kind === 'length' ? (hint ?? f.detail) : `${f.detail}${hint ? ` ${hint}` : ''}`}`
  })
  return [
    `Customer message:\n${inbound}`,
    `Your draft:\n${draft}`,
    `A code checker found these problems. Fix every one: correct the sentence using only the facts and knowledge in the context, or remove it. Keep the source tags, the style rules and the length limits.\n${list.join('\n')}`,
    'Write the complete corrected reply now, nothing else.',
  ].join('\n\n')
}

const dedupe = (findings: ClaimFinding[]): ClaimFinding[] => {
  const seen = new Set<string>()
  return findings.filter((f) => {
    const key = `${f.kind}|${f.sentence}|${f.detail}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

async function composeBody(input: ComposeInput, questions: string[]): Promise<Body> {
  const { fs, knowledge, intent } = input
  const style = { isFirstBotReply: input.isFirstBotReply, prohibitedWording: fs.prohibitedWording }
  const llm: LLMOptions = { system: VERIFIED_PERSONA, context: buildContext(input, questions), history: input.history, model: input.model }
  const minimal = (findings: ClaimFinding[], attempts: 1 | 2): Body => ({ reply: minimalReply(fs), findings, attempts, action: 'minimal' })

  // The package list is code's and is added after the checks: only the model's own text counts for the length.
  const lengthOpts = (): LengthOpts => ({ questionCount: questions.length, packageLines: 0 })
  const check = (reply: string, withAttribution: boolean): ClaimFinding[] => [
    ...checkDeterministic(reply, fs, lengthOpts()),
    ...checkInclusions(reply, fs),
    ...checkPolicies(reply, fs),
    ...(withAttribution ? checkAttribution(splitTagged(reply), fs, knowledge, intent) : []),
  ]

  let draft: string
  try {
    draft = prepareDraft(cleanStyle(normaliseTags(await callLLM(input.inboundText, llm)), style), fs)
  } catch {
    return minimal([], 1)
  }
  if (draft === '') return minimal([], 1)

  const first = check(draft, true)
  if (first.length === 0) return { reply: draft, findings: [], attempts: 1, action: 'passed' }

  let rewrite: string | null = null
  try {
    const text = prepareDraft(cleanStyle(normaliseTags(await callLLM(rewritePrompt(input.inboundText, draft, first), llm)), style), fs)
    rewrite = text === '' ? null : text
  } catch {
    rewrite = null
  }
  const current = rewrite ?? draft
  const second = rewrite === null ? first : check(rewrite, true)
  if (rewrite !== null && second.length === 0) return { reply: rewrite, findings: first, attempts: 2, action: 'rewritten' }

  const all = dedupe([...first, ...second])
  const stripped = cleanStyle(
    stripSentences(current, second, { knowledge, length: lengthOpts(), coreTerms: fs.packageNames }),
    style,
  )
  // Safety belt: whatever is left must pass every check except the attribution ones already handled by the strip.
  if (stripped === '' || check(stripped, false).length > 0) return minimal(all, 2)
  return { reply: stripped, findings: all, attempts: 2, action: 'stripped' }
}

/**
 * Composes the reply of the verified path. One compose call, at most one rewrite call, deterministic checks only. Never
 * throws and never hands off: a model failure, a crash in a checker or a reply that cannot be saved ends in `minimalReply`.
 */
export async function composeVerified(input: ComposeInput): Promise<VerifiedOutcome> {
  try {
    return await composeUnsafe(input)
  } catch {
    return { reply: minimalReply(input.fs), findings: [], attempts: 1, action: 'minimal', noData: false }
  }
}

async function composeUnsafe(input: ComposeInput): Promise<VerifiedOutcome> {
  const { fs, knowledge, intent } = input
  const style = { isFirstBotReply: input.isFirstBotReply, prohibitedWording: fs.prohibitedWording }
  const questions = intent.questions.length > 0 ? intent.questions : [input.inboundText]
  const answerable = questions.filter((q) => isAnswerable(q, fs, knowledge))
  const noDataQuestions = questions.filter((q) => !answerable.includes(q))

  const body: Body | null = answerable.length > 0 ? await composeBody(input, answerable) : null
  let action: VerifiedOutcome['action'] = body?.action ?? 'passed'
  // The model's own text, checked, cleaned and without tags; null when nothing of it is left to send.
  let prose: string | null = null
  if (body && body.action !== 'minimal') {
    const onlyConnectors = splitTagged(body.reply).every((u) => u.isConnector)
    const clean = onlyConnectors ? null : scrubTags(removeTags(cleanStyle(body.reply, style)))
    prose = clean === null ? null : tidyReply(clean) || null
    if (prose === null) action = 'minimal'
  }

  // The reply: the answer, the package list for a tour shopper (D2), and for a part the data does not cover one sentence
  // to its official page (D1). With nothing else to say, the page of the question or the organization website.
  const parts: string[] = []
  if (prose !== null) parts.push(prose)
  const list = packageList(fs, prose ?? '')
  if (list.length > 0) parts.push(...(prose === null ? ['Here are the options:', ...list] : list))
  const pages = (qs: string[]) => qs.map((q) => samePage(q, fs, knowledge, intent)).find((u): u is string => u !== null) ?? null
  const page = pages(noDataQuestions)
  if (page !== null) parts.push(pageSentence(page))
  if (parts.length === 0) {
    const any = pages(questions)
    parts.push(any !== null ? pageSentence(any) : websiteSentence(fs.websiteUrl))
  }

  return {
    reply: tidyReply(parts.join('\n')),
    findings: body?.findings ?? [],
    attempts: body?.attempts ?? 1,
    action,
    noData: noDataQuestions.length > 0 || (answerable.length > 0 && prose === null && list.length === 0),
  }
}

// --- toReplyVerification -----------------------------------------------------------------------------------------

/** The outcome in the shape stored on `BotDecisionRun.verification`. */
export function toReplyVerification(outcome: VerifiedOutcome): ReplyVerification {
  const byKind = (...kinds: ClaimFinding['kind'][]) => outcome.findings.filter((f) => kinds.includes(f.kind))
  const amounts = (kind: ClaimFinding['kind']): number[] => byKind(kind).flatMap((f) => (f.amount === undefined ? [] : [f.amount]))
  const handled: ClaimFinding['kind'][] = ['amount', 'wrong_tier', 'url', 'guarantee', 'prohibited']
  return {
    status: outcome.action === 'passed' ? 'PASSED' : 'PASSED_AFTER_RETRY',
    attempts: outcome.attempts,
    fabricatedPrices: amounts('amount'),
    unverifiedPrices: [],
    wrongPaxTierPrices: amounts('wrong_tier'),
    unknownUrls: byKind('url').map((f) => extractUrls(f.detail)[0] ?? f.detail),
    misdirectedUrls: [],
    unsupportedClaims: outcome.findings.filter((f) => !handled.includes(f.kind)).map((f) => `${f.kind}: ${f.detail}`),
    guaranteeViolations: byKind('guarantee', 'prohibited').map((f) => f.detail),
  }
}
