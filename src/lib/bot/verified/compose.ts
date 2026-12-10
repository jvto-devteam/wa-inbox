// Compose, check, rewrite, strip, send (spec 5.6-5.8): one model call writes the reply, code checks every sentence, at most
// one more call rewrites it from an explicit list of what is wrong, and whatever is still wrong is replaced from its source
// or dropped. No checker model, no handoff: the worst case is the minimal reply built by code from the FactSheet.

import { callLLM, type LLMOptions } from '@/lib/bot/llm'
import { extractUrls } from '@/lib/bot/reply-verifier'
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
const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+/).filter((s) => s.trim() !== '')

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

const ACK_SENTENCE = /^i (?:don['’]?t|do not) have (?:the details on that|that information)\s*[.!]*$/i

/** One acknowledgement sentence per reply: the first stays, any later one (same line or not) goes. */
function dedupeAcknowledgements(text: string): string {
  let seen = false
  const lines = text.split('\n').map((line) =>
    sentencesOf(line)
      .filter((sentence) => {
        if (!ACK_SENTENCE.test(sentence.trim())) return true
        const keep = !seen
        seen = true
        return keep
      })
      .join(' '),
  )
  return lines.filter((l) => l.trim() !== '').join('\n')
}

// --- minimalReply ------------------------------------------------------------------------------------------------

function packageLine(rec: Rec): string {
  const q = rec.quote
  const price = q.noTierForPax || q.pricePerPerson === null ? null : `${rupiah(q.pricePerPerson)} per person for ${peopleText(rec.referencePax)}`
  return `• ${[rec.pkg.name, price, rec.url].filter((p): p is string => p !== null && p !== '').join(' · ')}`
}

/** The reply of last resort, assembled by code from the FactSheet: one sentence and one line per package, no question. */
export function minimalReply(fs: FactSheet): string {
  if (fs.recommended.length === 0) return "I don't have that information."
  return ['Here are the options:', ...fs.recommended.map(packageLine)].join('\n')
}

// --- isAnswerable / noDataReply ----------------------------------------------------------------------------------

const KLOOK = /\bklook\b/i
const KLOOK_CONFIRM = /\b(?:confirm\w*|bookings?|booked|vouchers?|reservations?|reserved|status|tickets?)\b/i
const PRICE_Q = /\b(?:prices?|costs?|how much|fees?|rates?|deposit|total|expensive|cheap\w*|discount\w*|afford\w*|budget|pay|payment|per person)\b/i
const PACKAGE_Q = /\b(?:packages?|tours?|itinerary|route|recommend\w*|options?|suggest\w*|nights?|days?)\b/i
const DATE_Q = /\b(?:open|closed|closures?|dates?|available|availability|today|tomorrow|january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i
const INCLUSION_Q =
  /\b(?:includ\w*|exclud\w*|ferry|jeep|meals?|breakfast|lunch|dinner|entrance|tickets?|insurance|visa|tips?|tipping|mineral water|bottled water|drinking water|t-?shirt|gas mask|transport\w*|driver|guides?|hotels?|accommodation|vehicles?|cars?|minibus|hiace|pick-?ups?|drop-?offs?|luggage|bags?)\b/i
const POLICY_Q = /\b(?:refund\w*|cancel\w*|credit|policy|policies|book\w*|reserv\w*|deposit|balance|payment|pay)\b/i

// Words that are not content: function words, question words and travel filler. Destination names are separate (below).
const STOP = new Set(
  `the and for with that this from into onto over under before after between then than there here they them their does did doing not but just like going come take make one two any some you your our are was were been being have has had can could should would will what which when where how why who whom much many get got also about around near good best want need know tell please thanks hello people person guys tour tours trip trips package packages there`.split(
    /\s+/,
  ),
)
const DESTINATIONS = new Set(
  `bromo ijen madakaripura tumpak sewu bali surabaya malang banyuwangi yogyakarta jogja java indonesia lombok mount crater volcano waterfall jvto`.split(/\s+/),
)

function contentWords(text: string, extraDestinations: Set<string>): Set<string> {
  const words = (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w.length >= 3 && !STOP.has(w) && !DESTINATIONS.has(w) && !extraDestinations.has(w))
  return new Set(words)
}

const hasPrice = (fs: FactSheet): boolean => fs.recommended.some((r) => r.quote.total !== null)

/**
 * True when the question touches price / package / date / inclusion / policy and the FactSheet has rows for it, or a
 * knowledge document shares at least 2 content words with it (destination names do not count). A Klook confirmation
 * question is never answerable: the only thing the data can say is the booking-channel policy.
 */
export function isAnswerable(question: string, fs: FactSheet, knowledge: KnowledgeRef[]): boolean {
  if (KLOOK.test(question) && KLOOK_CONFIRM.test(question)) return false
  if (PRICE_Q.test(question) && hasPrice(fs)) return true
  if (PACKAGE_Q.test(question) && fs.recommended.length > 0) return true
  if (DATE_Q.test(question) && (fs.dates.length > 0 || fs.ijenClimbCheck !== null)) return true
  if (INCLUSION_Q.test(question) && (fs.inclusionRows.length > 0 || fs.recommended.length > 0)) return true
  if (POLICY_Q.test(question) && fs.policies.length > 0) return true

  const places = new Set(fs.recommended.flatMap((r) => [r.pkg.originCity, r.pkg.endCity, ...r.pkg.route]).flatMap((s) => s.toLowerCase().match(/[a-z]+/g) ?? []))
  const mine = contentWords(question, places)
  if (mine.size === 0) return false
  return knowledge.some((doc) => {
    const theirs = contentWords(`${doc.title} ${doc.text}`, places)
    return [...mine].filter((w) => theirs.has(w)).length >= 2
  })
}

const ACKNOWLEDGEMENTS = ["I don't have the details on that.", "I don't have that information."]

/**
 * One short acknowledgement from the fixed list, then the nearest sourced fact(s) (each `text` ends with its {F:..} tag).
 * Never "the team will check". A Klook confirmation question gets the policy quote alone.
 */
export function noDataReply(question: string, nearest: Array<{ text: string }>): string {
  const facts = nearest.map((n) => n.text.trim()).filter((t) => t !== '')
  if (KLOOK.test(question) && KLOOK_CONFIRM.test(question) && facts.length > 0) return facts.join(' ')
  const ack = ACKNOWLEDGEMENTS[question.length % ACKNOWLEDGEMENTS.length]
  return [ack, ...facts].join(' ')
}

const MONEY = /\b(?:atm|atms|cash|money|withdraw\w*|currency|exchange|bank|spend\w*|souvenirs?)\b/i

/** The nearest sourced fact for a question the data does not answer. */
function nearestFacts(question: string, fs: FactSheet): Array<{ text: string }> {
  const first = fs.recommended[0]
  if (KLOOK.test(question) && KLOOK_CONFIRM.test(question)) {
    const policy = fs.policies.find((p) => p.id === 'POL-booking')
    const sentence = policy ? sentencesOf(policy.text).find((s) => /whatsapp/i.test(s)) : undefined
    return sentence ? [{ text: `${sentence} {F:POL-booking}` }] : []
  }
  if (!first) return []
  if (MONEY.test(question)) {
    const row = fs.inclusionRows.find((r) => r.slug === first.pkg.slug && r.label === 'Personal Expenses')
    const sentence = row ? sentencesOf(row.text).find((s) => /\d/.test(s)) : undefined
    if (row && sentence) return [{ text: `${sentence.replace(/\bfor these\b/i, 'for personal expenses')} {F:${row.id}}` }]
  }
  const q = first.quote
  if (q.noTierForPax || q.pricePerPerson === null) {
    // Without a link the package line still gives a whole sentence: its route, never a dangling "on the official page:".
    return first.url
      ? [{ text: `${first.pkg.name} is on the official page: ${first.url} {F:${first.id}}` }]
      : [{ text: `The *${first.pkg.name}* starts in ${first.pkg.originCity} and ends in ${first.pkg.endCity} {F:${first.id}}.` }]
  }
  return [{ text: `The *${first.pkg.name}* is *${rupiah(q.pricePerPerson)}* per person for ${peopleText(first.referencePax)} {F:${first.id}-price}.` }]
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
  const rules = [
    `Answer these questions, one line each when there are several:\n${questions.map((q) => `- ${q}`).join('\n')}`,
    n > 0 ? `Recommend exactly ${n} package${n === 1 ? '' : 's'}: ${fs.recommended.map((r) => r.id).join(', ')} (decided by code, do not add or drop any).` : null,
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

  const lengthOpts = (reply: string): LengthOpts => ({
    questionCount: questions.length,
    packageLines: reply.split('\n').some((l) => LIST_LINE.test(l)) ? fs.recommended.length : 0,
  })
  const check = (reply: string, withAttribution: boolean): ClaimFinding[] => [
    ...checkDeterministic(reply, fs, lengthOpts(reply)),
    ...checkInclusions(reply, fs),
    ...checkPolicies(reply, fs),
    ...(withAttribution ? checkAttribution(splitTagged(reply), fs, knowledge, intent) : []),
  ]

  let draft: string
  try {
    draft = cleanStyle(normaliseTags(await callLLM(input.inboundText, llm)), style)
  } catch {
    return minimal([], 1)
  }
  if (draft === '') return minimal([], 1)

  const first = check(draft, true)
  if (first.length === 0) return { reply: draft, findings: [], attempts: 1, action: 'passed' }

  let rewrite: string | null = null
  try {
    const text = cleanStyle(normaliseTags(await callLLM(rewritePrompt(input.inboundText, draft, first), llm)), style)
    rewrite = text === '' ? null : text
  } catch {
    rewrite = null
  }
  const current = rewrite ?? draft
  const second = rewrite === null ? first : check(rewrite, true)
  if (rewrite !== null && second.length === 0) return { reply: rewrite, findings: first, attempts: 2, action: 'rewritten' }

  const all = dedupe([...first, ...second])
  const stripped = cleanStyle(
    stripSentences(current, second, { knowledge, length: lengthOpts(current), coreTerms: fs.packageNames }),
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
  const { fs, knowledge } = input
  const style = { isFirstBotReply: input.isFirstBotReply, prohibitedWording: fs.prohibitedWording }
  const questions = input.intent.questions.length > 0 ? input.intent.questions : [input.inboundText]
  const answerable = questions.filter((q) => isAnswerable(q, fs, knowledge))
  const noDataQuestions = questions.filter((q) => !answerable.includes(q))
  const noDataText = noDataQuestions.map((q) => noDataReply(q, nearestFacts(q, fs)))

  const composed: Body | null = answerable.length > 0 ? await composeBody(input, answerable) : null
  let body = composed
  // Tagged text still to be cleaned and sent, and text that code already built ready to send.
  let tagged: string | null = body && body.action !== 'minimal' ? body.reply : null
  let built: string | null = body && body.action === 'minimal' ? body.reply : null

  // A reply made only of connectors states nothing: an acknowledgement alone gets the nearest fact, anything else the minimal reply.
  if (body && tagged !== null) {
    const units = splitTagged(tagged)
    if (units.every((u) => u.isConnector)) {
      const question = answerable[0]
      const ackOnly = units.length > 0 && units.every((u) => ACK_SENTENCE.test(u.text))
      tagged = ackOnly ? noDataReply(question, nearestFacts(question, fs)) : null
      built = ackOnly ? null : minimalReply(fs)
      body = { ...body, action: 'minimal' }
    }
  }

  const parts: string[] = []
  if (built !== null) parts.push(built)
  if (tagged !== null) {
    const clean = scrubTags(removeTags(cleanStyle(tagged, style)))
    if (clean === null || clean === '') {
      parts.push(minimalReply(fs))
      if (body) body = { ...body, action: 'minimal' }
    } else {
      parts.push(clean)
    }
  }
  const noDataPart = removeTags(cleanStyle(noDataText.join('\n'), style))
  if (noDataPart !== '') parts.push(noDataPart)

  return {
    reply: dedupeAcknowledgements(parts.join('\n')),
    findings: body?.findings ?? [],
    attempts: body?.attempts ?? 1,
    action: body?.action ?? 'passed',
    noData: noDataQuestions.length > 0,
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
