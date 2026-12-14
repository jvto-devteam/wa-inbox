// The verified brain's answering engine: the whole ekosistem corpus goes to the writer model (no retrieval, no intent
// step), a second call must show the words in the data that prove each factual sentence, code checks amounts, dates,
// times, links and group-size prices, one rewrite is allowed, and a sentence still without proof is not sent.

import { callLLM, type LLMOptions } from '@/lib/bot/llm'
import { extractRupiahAmounts, extractUrls } from '@/lib/bot/reply-verifier'
import type { EkoSnapshot, KnowledgeDoc } from '@/lib/ekosistem/types'
import { computeFacts, type ComputedFacts } from './computed-facts'
import officialPages from './official-pages.json'

// Owner decisions. They override the data.
const OWNER = `OWNER RULES (override anything in the data):
- English only, even when the customer writes another language. Short and natural, like a person on WhatsApp.
- Never invent. Never promise that someone will check, confirm, send or arrange anything.
- If the data does not answer part of the question: answer what the data does answer and add ONE official page link on that topic. Never write "I don't have the details" or similar.
- Packages and prices only when the customer is looking for a tour. Group size unknown: price "for 2 people" and say so.
- JVTO does NOT provide headlamps/torches; guests bring their own.
- Payment is through the website. Guests may book their own hotel (the price is reduced). ISIC student offer exists.
- Bali transport add-on is drop-off only.
- Luggage stays in the private vehicle during the tour and can be taken into the guest's hotel room.`

const WRITER = `You are the WhatsApp assistant of JVTO (Java Volcano Tour Operator), private volcano tours in East Java.
Answer the customer's message using ONLY the DATA below and the owner rules.
- Answer exactly what was asked, first sentence first. Keep it short for WhatsApp: about 80 words in total, even when the customer asks several things: one short sentence per question, and every question gets its answer (a short list is fine for options or a day-by-day plan). When the customer asks you to confirm their route, dates or nights, confirm it in ONE sentence (places in order, number of nights, the dates they gave), then answer their other questions. Never list everything the tour includes or excludes unless asked: when they ask what is included, give the 3 or 4 main items and the tour page link. No filler, no sales talk, no question funnel. Do not add warnings or remarks the customer did not ask about, such as how hard or strenuous the tour is.
- Use the conversation so far to understand what "it", "that tour", "day 2" refer to.
- Pick only the data that is relevant. A fact about another package, origin or group size does not apply.
- Reply in English even when the customer writes Indonesian or any other language.
- A date without a year means its next occurrence after today.
- Use the price tier whose range contains the group size.
- Before recommending or answering about a tour, go through the CATALOG: check every tour that matches the start city, end city, length and destinations. Never say there is only one option, or none, without checking all of them.
- A solo traveller asking about a tour that is "NOT SOLD for 1 guest": say so first, then give that tour's price "for 2 people" with its page link, then at most name the closest tours that do take 1 guest, with their 1-guest price. A solo traveller looking for a tour: only tours with a 1-guest price.
- DATE FACTS, when present, are correct. If Ijen is closed on the date the customer plans (as climb day, or because of the start date), say that first and give the nearest dates that work.
- When PRICES FOR THIS CUSTOMER'S GROUP is present and you give a price, give per person AND the total for the group (with the drop-off total when they asked for that drop-off), and the deposit only if they ask about the deposit or paying. With a drop-off, quote only the total and deposit that include it.
- Give prices only when the customer asks for a price or is choosing a tour. A place we do not go (Komodo etc.): say so and name what we do cover, without prices.
- Never ask for the start city, dates or group size: answer with what is known (group unknown: "for 2 people").
- A booking made through Klook or another platform: it is not confirmed in this chat and WhatsApp is a support channel only. Never mention a voucher, who operates it, or whether it can be found, and do not send them to that platform, its app or their account there. Do not reply HANDOFF for this.
- Mention the Bali drop-off add-on only when they ask about drop-off, pickup, transfer or a place in Bali.
- When ALL TOURS BETWEEN THE CITIES is present and they ask whether it is possible or which tour: begin with "Yes, you can finish in <city>" (never begin with "There is no"), then name every tour in it with the length they asked for, saying which destinations differ, then the closest other length that has all of theirs.
- Asked whether a closure is still on, or when it reopens: answer from CLOSURES THAT HAVE ENDED or the closures in DATA first.
- Airport pickup time and place come from that tour's own pickup line. State a pickup or drop-off time ONLY when the customer asks about it or gave one: a date or a time the customer wrote is their preference, so never turn it into a confirmed time and never add a time they did not ask for. Never state a drop-off time unless the customer gave it.
- A yes/no question gets a clear yes or no first when the data settles it (compare the times, ages, dates yourself).
- Times, prices and pickup/drop-off come from the ONE package that matches the customer's start city, end city and length.
- Health or age mentioned: give the screening/age rule that the data has; never add your own medical judgement.
- A tour that is not in the CATALOG (one destination only, a route we do not list) is not offered: say it is not a listed tour and name the closest listed ones, never "yes" or "can be arranged".
- Do not state what the data does not state: no "yes we can" for a custom request unless the data says so; for such a request give what the data says plus one official link.
- Links: only from DATA or the OFFICIAL PAGES list, plain URL, no markdown. Plain text, *bold* allowed.
- Write like a warm human sales colleague on WhatsApp, never like a chatbot or a form. Start with a short friendly opener that uses the customer's first name (when they gave it) and ONE friendly emoji in that opener or at the very end (for example 😊 👋 🌋), unless the customer is upset or reports a problem. Never more than 2 emoji in the whole reply. Layout: short paragraphs of 1-2 sentences, with a blank line (two line breaks) between paragraphs, never one solid block. Put the key facts in *bold* (package name, price, deposit, dates) and use _italic_ lightly for a gentle note. Lists use hyphen (-) items. Keep the plain link on its own line. Friendly and natural, not stiff. Never use typographic em dashes or en dashes.
- Which link: a question about one specific tour or its hotel gets that tour's page; a general or policy question at most one official page on that topic; recommending tours, at most 3 tours, each with its page. No tour link for a guest who already booked and asks about their own trip.
- Policy questions (payment, deposit, refund, cancellation, inclusions, prices) are answered from DATA, also for booked guests.
- Reply with exactly HANDOFF (nothing else) only when the answer needs this customer's own booking or payment record, or a staff action: whether their payment or refund arrived, their pickup time tomorrow, details they are sending in (sizes, documents, hotel name), a problem happening on their trip.
Write only the reply.`

// Added to the writer only when the guest has a booking. It overrides the lines above that assume nothing is known about
// the guest (HANDOFF for "their own booking", the Klook "not confirmed here" rule, no link for a booked guest).
const BOOKED_RULES = `THIS GUEST HAS A BOOKING. The section "THIS GUEST'S BOOKING" in DATA is theirs, and it overrides any conflicting line above, including the HANDOFF line for their own booking and the line about Klook bookings not being confirmed in this chat.
- Answer questions about their own trip (dates, package, number of guests, hotels, payment and balance, pickup and drop-off, crew) from that section. When it says something is "not set yet" or "not assigned yet", say so plainly in one sentence; never guess it.
- Policy and product questions (what an add-on covers, what is included, rules) come from the rest of DATA. The booking section does not list add-ons: when the guest says which add-on they chose, confirm only what DATA says that add-on covers, and never claim what is or is not in their booking beyond that section.
- Put the guest's own booking page link on its own line at the end only when you used a fact from their booking section; never any tour page link.
- Mention booking details (dates, hotels, number of guests, booking number, payment) only when the guest asked about them or the answer needs them; never recap the booking unasked.
- Do not ask them to send what the booking already has. Never say "our team will..." or promise a follow-up.
- Reply HANDOFF only for a staff action (a change, a refund, a payment you must verify, a problem during the trip), or when neither their booking section nor DATA answers it.`

const CHECKER = `You check a draft WhatsApp reply against DATA and the owner rules. Split the draft into factual claims (including implied ones: "yes", "we can", "it is possible", "included"). A claim is supported only if DATA or an owner rule states it for this package/origin/group size. A link needs no support if it is in OFFICIAL PAGES. Also report a part of the customer's question that the DATA answers but the draft skips or misreads, and any owner rule broken. The reply is meant to be short: leaving out an extra detail (a pickup or drop-off time the customer did not write or ask for, hotel names, a full list of inclusions) is NOT a problem. Only report a skipped part when the customer asked for that exact thing.
A claim that contradicts a rule or condition in DATA (cash, deadlines, ages, closures) is a problem even if a similar sentence exists.
Return JSON: {"claims":[{"sentence":"the exact sentence of the draft","evidence":"words copied VERBATIM from DATA or the owner rules that state it, or empty"}],"problems":[{"quote":"exact words from the draft, or empty","problem":"short reason"}]}. List in claims every sentence that states a fact (service, price, time, rental, rule, permission). Evidence must be copied character for character, one continuous passage, never paraphrased. Empty problems when the draft is fine. Do not report style preferences. List ONLY real problems: never list a claim that is supported.`

const CALL_TIMEOUT_MS = 60_000

export type Problem = { quote: string; problem: string }
export type EngineResult =
  | { kind: 'reply'; reply: string; problems: Problem[]; removed: Problem[]; attempts: 1 | 2 }
  | { kind: 'handoff'; why: 'writer' | 'no_proof'; problems: Problem[] }

// --- Corpus ---------------------------------------------------------------------------------------------------------

// Knowledge answers that offer a tour the catalog does not sell. The owner's rule: the catalog is the truth.
const NOT_IN_CATALOG = /tumpak sewu only tour|ijen only tour|private trip from bali to ijen crater|private mount ijen tour with a customi[sz]ed|solo price is shown|select 1 guest|special price for solo/i

export function buildCorpus(snapshot: EkoSnapshot, docs: KnowledgeDoc[], today: string): string {
  const J = JSON.stringify
  const shared = new Map<string, number>()
  const refs = (list: string[]) =>
    list
      .map((t) => {
        if (!shared.has(t)) shared.set(t, shared.size + 1)
        return shared.get(t)
      })
      .join(',')
  const packs = snapshot.packages.map((p) =>
    [
      `### ${p.name} | ${p.url} | ${p.originCity} -> ${p.endCity} | ${p.days}D${p.nights}N | ${p.route.join(', ')} | ${p.physicalDifficulty} | Ijen on day ${p.ijenDayNumber ?? '-'}`,
      `price per person by group size (IDR): ${p.tiers.map((t) => `${t.paxMin}-${t.paxMax ?? 'up'}: ${t.pricePerPerson.toLocaleString('en-US')}`).join('; ')}`,
      `pickup ${p.pickupStartTime} ${p.pickupPlace}; pickup cities ${p.pickupCities}; dropoff cities ${p.dropoffCities}; book at least ${p.minLeadTimeHours}h ahead`,
      `hotels: ${p.hotels.map((h) => `night ${h.night} ${h.name} (${h.area})`).join('; ')} | meals: ${p.mealsByDay.map((m) => `day ${m.day} ${m.meals}`).join('; ')}`,
      `included [${refs(p.inclusions)}] excluded [${refs(p.exclusions)}] gear ${J(p.gear)} notes ${J(p.travelerNotes)}`,
      p.itinerary.map((line) => `  ${line}`).join('\n'),
    ].join('\n'),
  )
  const seen = new Set<string>()
  const knowledge = docs
    .filter((d) => d.source !== 'eko_contract_faq' && !NOT_IN_CATALOG.test(d.title) && !seen.has(d.text) && !!seen.add(d.text))
    .map((d) => `- ${d.title}: ${d.text.split('\n').filter((l) => !NOT_IN_CATALOG.test(l)).join('\n')}`)
  return [
    `Today (Asia/Jakarta): ${today}`,
    `## CATALOG: these ${snapshot.packages.length} tours are the ONLY tours that exist. If any other text names a tour, route or price that is not here, it is wrong.`,
    ...snapshot.packages.map((p) => {
      const at = (n: number) => p.tiers.find((t) => n >= t.paxMin && n <= (t.paxMax || 999))?.pricePerPerson.toLocaleString('en-US')
      return `${p.days}D${p.nights}N | ${p.originCity} -> ${p.endCity} | ${p.name} | ${p.route.join(' + ')} | 1 guest: ${at(1) ?? 'NOT SOLD for 1 guest'} | 2 guests: ${at(2) ?? '-'} per person | pickup ${p.pickupStartTime} ${p.pickupPlace}`
    }),
    '## PACKAGES',
    ...packs,
    '## INCLUSION / EXCLUSION TEXTS (numbers used above)',
    ...[...shared].map(([t, n]) => `${n}. ${t}`),
    '## ADD-ONS',
    J(snapshot.addOns.map(({ id, name, type, transportType, transportDestination, price }) => ({ id, name, type, transportType, transportDestination, price }))),
    J(snapshot.baliTransport.map(({ destination, region, prices }) => ({ destination, region, prices }))),
    '## RULES',
    J({
      vehicles: snapshot.vehicleRules,
      luggage: snapshot.luggageByVehicle,
      jeep: snapshot.bromoJeepRule,
      closures: snapshot.closures.filter((c) => c.end >= today),
      planB: snapshot.planBAlternatives,
      deposit: snapshot.deposit,
      groupDiscount: snapshot.groupDiscount,
      credit: snapshot.creditRules,
      booking: snapshot.bookingRules,
      creditPolicy: snapshot.creditPolicyText,
      channels: snapshot.bookingChannelText,
      screening: snapshot.screeningText,
      access: snapshot.generalAccessText,
    }),
    '## KNOWLEDGE',
    ...knowledge,
  ].join('\n')
}

// --- Code checks ----------------------------------------------------------------------------------------------------

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const DATE = new RegExp(`\\b(?:\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?)\\b`, 'gi')
const TIME = /\b\d{1,2}[:.]\d{2}\b(?![.,]\d)/g
const BANNED = /\b(?:(?:in|from) (?:the|our) data|the data (?:does|lists)|our team|we(?:'ll| will) (?:check|confirm|get back|send|arrange|let you know)|i(?:'ll| will) (?:check|confirm)|(?:do not|don't) have (?:the |that |any )?(?:details?|info(?:rmation)?))\b/i
const normDate = (d: string) => d.toLowerCase().replace(/(\d)(st|nd|rd|th)/g, '$1').match(/\d+|[a-z]{3}/g)!.sort().join('-')
const normTime = (t: string) => t.replace('.', ':').replace(/^0/, '')
const dayMonth = (d: Date) => `${d.getUTCDate()} ${d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })}`
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '')
const words = (t: string) => t.toLowerCase().replace(/(\d)[.,](?=\d{3})/g, '$1').match(/[a-z]+|\d+/g) ?? []

// Amounts a reply may state: anything in the data, plus tier price x group size and its 20% deposit.
function allowedAmounts(corpus: string, snapshot: EkoSnapshot): Set<number> {
  const allowed = new Set<number>(extractRupiahAmounts(corpus))
  for (const a of [...snapshot.addOns.map((x) => x.price), ...snapshot.baliTransport.flatMap((b) => Object.values(b.prices))]) allowed.add(a)
  for (const p of snapshot.packages)
    for (const t of p.tiers)
      for (let n = t.paxMin; n <= Math.min(t.paxMax || 60, 60); n++)
        for (const v of [t.pricePerPerson, t.pricePerPerson * n, (t.pricePerPerson * n) / 5]) allowed.add(v)
  return allowed
}

/** Words that only appear in Spanish, Portuguese, French, German or Indonesian text, never in an English reply. */
const FOREIGN_WORDS = new Set(
  ('que los las para con una por sus del está están sí también gracias hola buenas pero muy más como cuando nuestro su ' +
    'sobre nuestros nuestras aparece ese así puedo tengan hacia reserva recogida vuelo aeropuerto llega llegada ' +
    'vous nous avec pour est une des les pas votre merci bonjour ' +
    'und der die das nicht ist mit für wir sie ihr danke ' +
    'yang dan untuk dengan tidak anda terima kasih bisa ' +
    'você não obrigado olá uma são').split(' '),
)
/** A reply that is not in English (owner rule: English only): 3 or more such words, or Spanish opening marks. */
export function looksNonEnglish(reply: string): boolean {
  if (/[¡¿]/.test(reply)) return true
  const hits = new Set((reply.toLowerCase().match(/[a-záéíóúñüçãõàâêôèù]+/g) ?? []).filter((w) => FOREIGN_WORDS.has(w)))
  return hits.size >= 3
}

const MAX_REPLY_WORDS = 100

const TIME_ASKED = /what time|which time|how early|how late|\btimes?\b|\bjam\b|schedule|itinerary|day.?by.?day|timetable|depart|\bplan\b/i

function codeCheck(reply: string, corpus: string, asked: string, amounts: Set<number>, today: string): Problem[] {
  const out: Problem[] = []
  if (/klook/i.test(asked))
    for (const m of reply.matchAll(/[^.!?\n]*(?:voucher|klook app|operat(?:ed|or))[^.!?\n]*[.!?]?/gi))
      out.push({ quote: m[0].trim(), problem: 'for a Klook booking never mention a voucher, the Klook app or who operates it' })
  // The drop-off add-on is only for a customer who asked about getting somewhere.
  if (!/drop|transfer|villa|add.?on|antar|jemput|pick.?up|hotel|airport|bandara/i.test(asked))
    for (const m of reply.matchAll(/[^.!?\n]*add-?on[^.!?\n]*[.!?]?/gi)) out.push({ quote: m[0].trim(), problem: 'the customer did not ask about drop-off: leave the add-on out' })
  // Panjang dijaga kode, bukan hanya instruksi: lebih dari 100 kata memicu satu perbaikan (quote kosong: tidak ada kalimat yang dibuang).
  if (reply.replace(/https?:\/\/\S+/g, '').split(/\s+/).filter(Boolean).length > MAX_REPLY_WORDS)
    out.push({ quote: '', problem: `the reply is too long: cut it to about 80 words, keep the direct answer first and drop extras` })
  if (looksNonEnglish(reply)) out.push({ quote: '', problem: 'the reply must be in English, even when the customer writes another language: rewrite it in English' })
  for (const a of extractRupiahAmounts(reply)) if (!amounts.has(a)) out.push({ quote: String(a), problem: 'price not in data' })

  // Dates the customer gave, plus the days around them (an itinerary day, or the evening before).
  const year = Number(today.slice(0, 4)) + 1
  const dates = new Set([...`${corpus}\n${asked}`.matchAll(DATE)].map((m) => normDate(m[0])))
  let given = asked
  for (const m of asked.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) if (Number(m[2]) <= 12) given += ` ${dayMonth(new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[1]))))}`
  for (const m of given.matchAll(DATE)) {
    const d = new Date(`${m[0].replace(/(\d)(st|nd|rd|th)/i, '$1')} ${year} UTC`)
    if (!Number.isNaN(d.getTime())) for (let k = -1; k <= 6; k++) dates.add(normDate(dayMonth(new Date(d.getTime() + k * 864e5))))
  }
  for (const m of reply.matchAll(DATE)) if (!dates.has(normDate(m[0]))) out.push({ quote: m[0], problem: 'date not in data' })

  const times = new Set([...`${corpus}\n${asked}`.matchAll(TIME)].map((m) => normTime(m[0])))
  for (const m of reply.matchAll(TIME)) if (!times.has(normTime(m[0]))) out.push({ quote: m[0], problem: 'time not in data' })
  // A pickup or drop-off time is the customer's preference: say one only when they asked about times or wrote one.
  if (!TIME_ASKED.test(asked) && !/\d\s*(?::\s*\d{2}|\s*[ap]\.?m\b)/i.test(asked))
    for (const m of reply.matchAll(TIME)) out.push({ quote: m[0], problem: 'the customer did not ask about times: leave this time out' })

  const urls = new Set([...extractUrls(corpus), ...officialPages].map((u) => u.replace(/\/$/, '')))
  for (const u of extractUrls(reply)) if (!urls.has(u.replace(/\/$/, ''))) out.push({ quote: u, problem: 'link not official' })

  const banned = BANNED.exec(reply)
  if (banned) out.push({ quote: banned[0], problem: 'promise or "no details" wording is forbidden' })
  return out
}

// "for 2 people" next to a price: that price must be a 2-guest tier (or its total / deposit) of some package.
function tierCheck(reply: string, snapshot: EkoSnapshot): Problem[] {
  const out: Problem[] = []
  for (const s of reply.split(/\n|(?<=[.!?])\s+/)) {
    const n = Number(/\b(?:for|of) (\d{1,2}) (?:people|guests|persons|pax|adults)\b/i.exec(s)?.[1])
    const amounts = extractRupiahAmounts(s)
    if (amounts.length && /solo|\b(?:1|one)[ -](?:guest|person|pax|traveller|traveler)\b/i.test(s) && !/\b(?:[2-9]|1\d)[ -](?:guests|people|persons|pax)\b/i.test(s)) {
      const solo = snapshot.packages.flatMap((p) => p.tiers.filter((t) => t.paxMin <= 1).map((t) => t.pricePerPerson))
      if (!amounts.some((a) => solo.includes(a))) out.push({ quote: s, problem: 'this is not a 1-guest price in the CATALOG' })
    }
    if (!n || !amounts.length || /add-?on|drop-?off|solo|1[ -](?:guest|person)/i.test(s)) continue
    const valid = snapshot.packages.flatMap((p) =>
      p.tiers.filter((t) => n >= t.paxMin && n <= (t.paxMax || 999)).flatMap((t) => [t.pricePerPerson, t.pricePerPerson * n, (t.pricePerPerson * n) / 5]),
    )
    if (!amounts.some((a) => valid.includes(a))) out.push({ quote: s, problem: `price does not match the ${n}-guest tier` })
  }
  return out
}

// A per-person price for the customer's group without the group total: ask the rewrite to add it.
function totalCheck(reply: string, facts: ComputedFacts): Problem[] {
  if (facts.pax === null || facts.pax < 2) return []
  const stated = new Set(extractRupiahAmounts(reply))
  const hit = facts.totals.find((t) => stated.has(t.perPerson))
  if (!hit) return []
  const wanted = hit.withDropOff.length ? hit.withDropOff : [hit.total]
  if (facts.totals.some((t) => stated.has(t.perPerson) && (t.withDropOff.length ? t.withDropOff : [t.total]).some((n) => stated.has(n)))) return []
  return [{ quote: '', problem: `also give the total for ${facts.pax} people: IDR ${wanted[0].toLocaleString('en-US')}` }]
}

// Proof: the quote is in the data as is, or one data line has every number of it and 80% of its words.
export function prover(data: string): (evidence: string | undefined) => boolean {
  const base = norm(data)
  const lines = data.split('\n').map((l) => new Set(words(l)))
  return (evidence) => {
    const parts = (evidence ?? '').split(/\.\.\.|…/).filter((p) => norm(p).length >= 6)
    return (
      parts.length > 0 &&
      parts.every((p) => {
        if (base.includes(norm(p))) return true
        const w = words(p)
        return w.length >= 3 && lines.some((l) => w.every((x) => !/\d/.test(x) || l.has(x)) && w.filter((x) => l.has(x)).length >= 0.8 * w.length)
      })
    )
  }
}

/** Everything the writer may state for this conversation: the proof base of the checker and of the eval's audit. */
export function evidenceData(input: { inboundText: string; history: { role: string; content: string }[]; snapshot: EkoSnapshot; docs: KnowledgeDoc[]; today: string }): string {
  return [buildCorpus(input.snapshot, input.docs, input.today), computeFacts(input).text, OWNER, officialPages.join('\n')].join('\n')
}

// --- The turn -------------------------------------------------------------------------------------------------------

async function ask(prompt: string, opts: LLMOptions): Promise<string> {
  const call = () => callLLM(prompt, { ...opts, timeoutMs: CALL_TIMEOUT_MS })
  return (await call().catch(call)).trim()
}

const isHandoff = (text: string) => /^HANDOFF\b/.test(text)

export async function runEngine(input: {
  inboundText: string
  history: NonNullable<LLMOptions['history']>
  snapshot: EkoSnapshot
  docs: KnowledgeDoc[]
  today: string
  /** The guest's own booking (booking-facts.ts), when they have one: part of the proof base like the rest of DATA. */
  bookingFacts?: string
}): Promise<EngineResult> {
  const { inboundText, history, snapshot, docs, today, bookingFacts } = input
  const facts = computeFacts({ inboundText, history, snapshot, today })
  const corpus = [buildCorpus(snapshot, docs, today), facts.text, ...(bookingFacts ? [bookingFacts] : [])].join('\n')
  const writer = bookingFacts ? `${WRITER}\n\n${BOOKED_RULES}` : WRITER
  const system = `${OWNER}\n\nOFFICIAL PAGES:\n${officialPages.join('\n')}\n\nDATA:\n${corpus}`
  const asked = [...history.map((h) => h.content), inboundText].join('\n')
  const amounts = allowedAmounts(corpus, snapshot)
  const proven = prover(`${corpus}\n${OWNER}\n${officialPages.join('\n')}`)

  const check = async (reply: string): Promise<{ hard: Problem[]; soft: Problem[] }> => {
    const raw = await ask(`CONVERSATION:\n${JSON.stringify(history)}\nCUSTOMER MESSAGE:\n${inboundText}\n\nDRAFT:\n${reply}`, { system, context: CHECKER, temperature: 0, json: true })
    const verdict = JSON.parse(raw.replace(/^```(?:json)?|```$/g, '').trim()) as { claims?: { sentence: string; evidence: string }[]; problems?: Problem[] }
    const unproven = (verdict.claims ?? [])
      .filter((c) => !/^\W*(?:[\w ]{0,30}:\s*)?https?:\/\/\S+$/.test(c.sentence) && !proven(c.evidence))
      .map((c) => ({ quote: c.sentence, problem: 'no proof in DATA: remove it, or restate exactly what DATA says' }))
    // A booked guest gets their own booking page or no link, never a tour page (the writer rule, kept by code).
    const tourLinks = bookingFacts
      ? extractUrls(reply)
          .filter((u) => /javavolcano-touroperator\.com\/tours\//i.test(u))
          .map((u) => ({ quote: u, problem: "this guest already booked: no tour page link; use their own booking page link, or no link" }))
      : []
    return { hard: [...codeCheck(reply, corpus, asked, amounts, today), ...tierCheck(reply, snapshot), ...tourLinks, ...unproven], soft: [...totalCheck(reply, facts), ...(verdict.problems ?? [])] }
  }

  const draft = await ask(inboundText, { system, context: writer, history, temperature: 0.2 })
  if (isHandoff(draft)) return { kind: 'handoff', why: 'writer', problems: [] }

  const first = await check(draft)
  const problems = [...first.hard, ...first.soft]
  if (problems.length === 0) return { kind: 'reply', reply: draft, problems, removed: [], attempts: 1 }

  let reply = await ask(
    `A checker found these problems:\n${problems.map((p) => `- "${p.quote}": ${p.problem}`).join('\n')}\nRewrite the reply: remove or correct each one using only the DATA. Write only the reply.`,
    { system, context: writer, history: [...history, { role: 'user', content: inboundText }, { role: 'assistant', content: draft }], temperature: 0 },
  )
  if (isHandoff(reply)) return { kind: 'handoff', why: 'writer', problems }

  const removed = (await check(reply)).hard
  // Fail closed: a sentence still without proof is not sent.
  if (removed.length) {
    const bad = removed.map((p) => norm(p.quote)).filter(Boolean)
    const keep = (x: string) => !bad.some((q) => norm(x) && (norm(x).includes(q) || q.includes(norm(x))))
    reply = reply
      .split('\n')
      .map((line) => line.split(/(?<=[.!?])\s+/).filter(keep).join(' '))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    if (!reply) return { kind: 'handoff', why: 'no_proof', problems }
  }
  return { kind: 'reply', reply, problems, removed, attempts: 2 }
}
