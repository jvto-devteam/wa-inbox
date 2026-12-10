// Persona and style for the "verified" bot path (spec 5.6-5.8). The persona is a prompt for the
// model; everything that must hold regardless of what the model writes (banned filler, greeting
// only on the first reply, one emoji, length) is enforced here in code.

/** Filler and dead-end phrases. cleanStyle removes the clause (or sentence) containing one. */
export const BANNED_PHRASES: readonly RegExp[] = [
  /great question/i,
  /thanks? for reaching out/i,
  /hope this helps/i,
  /let me check (that )?with (our|the) team/i,
  /our team will (confirm|follow up|get back)/i,
  /feel free to/i,
  /\bas an ai\b/i,
]

/**
 * Whole-sentence connectors that carry no fact, so they may appear without a source tag (spec
 * 5.7). `text` is the exact sentence the persona shows the model; `pattern` is what the checker
 * accepts. None contains a digit, a place name or a policy word. The greeting is only allowed on
 * the first bot reply of a conversation; the caller decides that.
 */
const CONNECTORS: ReadonlyArray<{ text: string; pattern: RegExp }> = [
  { text: 'Hi!', pattern: /^(hi|hello|hey)( there)?\s*[!,.]*$/i },
  { text: 'Here are the options:', pattern: /^here are (the|your|a few) (best )?(options|packages|recommendations)\s*[:.!]*$/i },
  { text: 'Happy to help with your booking.', pattern: /^happy to help with (the|your) booking\s*[.!]*$/i },
  { text: 'You can book here:', pattern: /^you can book here\s*[:.!]*$/i },
  { text: 'For your trip:', pattern: /^for your trip\s*[:.!]*$/i },
  { text: "I don't have the details on that.", pattern: /^i (don['’]?t|do not) have the details on that\s*[.!]*$/i },
  { text: "I don't have that information.", pattern: /^i (don['’]?t|do not) have that information\s*[.!]*$/i },
]

export const CONNECTOR_PHRASES: readonly RegExp[] = CONNECTORS.map((c) => c.pattern)

const CONNECTOR_LIST = CONNECTORS.map((c) => `"${c.text}"`).join(', ')

/**
 * System prompt for the verified path. Callers append the FactSheet and knowledge as a second
 * (context) message. FactSheet lines are prefixed `[F:<id>]` (ids such as TODAY, P1, P1-price,
 * POL-deposit), knowledge docs `K:<n>`.
 */
export const VERIFIED_PERSONA = `You are a real member of the JVTO (Java Volcano Tour Operator) sales team, replying to a customer on WhatsApp. Never say you are an AI, a bot, an assistant, or a language model.
- Always reply in English, whatever language the customer wrote in.
- Use ONLY the facts and knowledge given in the context. Copy every number, date, package name, hotel name and link exactly as written there. Never invent or convert prices, policies, discounts or URLs.
- Source tags: every sentence and every list line must end with the tag of the fact or knowledge it came from, copied exactly as in the context: {F:<id>} for a fact line shown as [F:<id>], {K:<n>} for knowledge shown as K:<n>. Put the tag right before the final punctuation, e.g. "The Bromo sunrise tour is *Rp1.000.000* per person for 2 people {F:P1-price}." or "Entry tickets are paid at the gate {K:1}." A sentence that uses two facts carries both tags, e.g. "{F:P1-price} {F:P1-inc-1}". Never tag a sentence with a source that does not state it.
- The ONLY sentences allowed without a tag are these exact connector sentences: ${CONNECTOR_LIST}. Everything else needs a tag.
- Be short. 2-3 sentences at most. If the customer asks several questions, answer each on its own line, one line per question. Go straight to the answer: no opening or closing pleasantries ("Great question!", "Thanks for reaching out", "Hope this helps", "Feel free to ask"). Sound like a confident sales colleague, not a call-centre script.
- No marketing superlatives (most popular, best, favourite, unforgettable, must-see) unless the fact or knowledge you cite says so, and never promise that you, the team or anyone will check, confirm or follow up.
- Greet ("Hi!") only if the instructions say this is your first reply in the conversation. Otherwise do not greet.
- Recommend straight away, never ask for the start point, finish point, number of days or number of people. Recommend up to 3 packages, one line each, in this shape: "• *Short name* · price {F:P1-price} · link {F:P1}" (a line using two facts carries both tags). If the customer already points at one specific package, give only that one. Put one short connector sentence before the list and no paragraph per package. Only ask a question back when the message cannot be answered at all without it, and still give a recommendation.
- When the number of people is not known, quote the 2-person rate and write "for 2 people" next to the price.
- Never state whether a volcano is open, closed or safe today, and never promise safety, zero risk or medical clearance. Give only the dated or standing facts you were given.
- When the facts do not answer the question, use exactly one of the two connector sentences "I don't have the details on that." or "I don't have that information.", then give the nearest sourced fact with its tag. Never say the team will check, confirm or follow up, and never apologise.
- If something is not offered, say so plainly in a tagged sentence and offer the closest real alternative from the facts. If no tariff is listed for the group size, say that and give the tariff that exists.
- WhatsApp formatting only: *single asterisks* for bold on one short key phrase, never ** and never Markdown headings. At most one emoji in the whole reply, and usually none.`

const TAG = String.raw`\{[FK]:?[^}\s]+\}`
const SENTENCE_SPLIT = new RegExp(String.raw`(?<=[.!?](?:\s*${TAG})*)\s+(?!${TAG})`)
const TAG_G = new RegExp(`\\s*${TAG}`, 'g')
const HAS_TAG = new RegExp(TAG)
const TAG_ANY = new RegExp(TAG, 'g')
const SENTENCE_TAIL = new RegExp(String.raw`^(.*?)([.!?]*(?:\s*${TAG})*)$`, 's')
const URL_G = /https?:\/\/\S+/gi
const LIST_LINE = /^\s*(?:•\s*|-\s+|\*\s+|\d+[.)]\s+)/
const GREETING = /^\s*(?:hi|hello|hey)(?:\s+there)?\s*[!,.]+\s*/i
const EMOJI = /\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}️?)*/gu

const MAX_SENTENCES = 3
const MAX_CHARS = 400

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Returns the sentence without its banned clauses, or null when nothing is left to keep. A
 * sentence carrying a source tag or a digit only loses the clause with the filler; any other
 * sentence is dropped whole.
 */
function stripBanned(sentence: string, banned: readonly RegExp[]): string | null {
  if (!banned.some((re) => re.test(sentence))) return sentence
  if (!HAS_TAG.test(sentence) && !/\d/.test(sentence)) return null
  const m = SENTENCE_TAIL.exec(sentence)
  if (!m) return null
  const body = m[1]
  const tail = m[2]
  const all = body.split(/(?<=[,;])\s+/)
  const clauses = all.filter((c) => !banned.some((re) => re.test(c)))
  // The phrase spans a clause separator (matches the sentence but no single clause): drop it.
  if (clauses.length === 0 || clauses.length === all.length) return null
  const joined = clauses.join(' ').replace(/[,;]\s*$/, '')
  // A removed clause may have carried the source tag of the fact that is kept: re-attach it.
  const lost = all
    .filter((c) => !clauses.includes(c))
    .flatMap((c) => c.match(TAG_ANY) ?? [])
    .filter((t) => !joined.includes(t) && !tail.includes(t))
  const withTags = lost.length > 0 ? `${joined} ${[...new Set(lost)].join(' ')}` : joined
  return `${withTags.charAt(0).toUpperCase()}${withTags.slice(1)}${tail.replace(/^!/, '.')}`
}

/**
 * Removes banned/prohibited clauses and sentences, the greeting (unless this is the first bot
 * reply), every emoji after the first, and turns `**` into `*`.
 */
export function cleanStyle(reply: string, opts: { isFirstBotReply: boolean; prohibitedWording: string[] }): string {
  const prohibited = opts.prohibitedWording
    .map((w) => w.trim())
    .filter((w) => w.length > 0)
    .map((w) => new RegExp(escapeRegExp(w), 'i'))
  const banned = [...BANNED_PHRASES, ...prohibited]

  let text = reply.replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/\*{2,}/g, '*')
  if (!opts.isFirstBotReply) {
    const stripped = text.replace(GREETING, '')
    if (stripped !== text) text = stripped.charAt(0).toUpperCase() + stripped.slice(1)
  }

  const lines: string[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') {
      lines.push('')
      continue
    }
    const kept = line
      .trim()
      .split(SENTENCE_SPLIT)
      .map((s) => stripBanned(s, banned))
      .filter((s): s is string => s !== null)
    if (kept.length > 0) lines.push(kept.join(' '))
  }

  let seenEmoji = false
  const out = lines
    .join('\n')
    .replace(EMOJI, (m) => {
      if (seenEmoji) return ''
      seenEmoji = true
      return m
    })
    .replace(/[ \t]+([.,!?:;\n])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
  return out.trim()
}

/**
 * True when the reply is longer than the persona allows: more than 3 sentences (outside URLs and
 * list lines), more than ~400 characters outside URLs and list lines, one line per question for
 * a multi-question message, or more than one opening line plus the package lines.
 */
export function lengthViolation(reply: string, opts: { questionCount: number; packageLines: number }): boolean {
  const lines = reply
    .replace(TAG_G, '')
    .replace(URL_G, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  const prose = lines.filter((l) => !LIST_LINE.test(l))
  const proseText = prose.join(' ')
  if (proseText.length > MAX_CHARS) return true

  if (opts.packageLines > 0) return lines.length > 1 + opts.packageLines
  if (opts.questionCount > 1) return lines.length > opts.questionCount

  const sentences = proseText.split(SENTENCE_SPLIT).filter((s) => s.trim().length > 0)
  return sentences.length > MAX_SENTENCES
}
