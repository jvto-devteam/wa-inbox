import { isRec, strOrNull } from '@/lib/ekosistem/parse'
import type { Rec } from '@/lib/ekosistem/parse'
import type { EkoSnapshot, KnowledgeDoc } from '@/lib/ekosistem/types'
import { readCatalogFile } from '@/lib/bot/catalog'
import { loadPublishedManagedKnowledge } from '@/lib/bot/managed-knowledge'
import { extractRupiahAmounts, extractUrls } from '@/lib/bot/reply-verifier'

// Knowledge search for the verified bot path (spec §5.5): BM25 over one chunk per entry, with the operator's
// entries winning ties on the same topic (operator = the latest correction).

const K1 = 1.5
const B = 0.75
const DEFAULT_K = 8
const PRIORITY_WEIGHT = 0.25

// Function words only: without them "is it cold at bromo" is matched on "is", "it" and "at" as much as on "cold".
// Every content word ("time", "price", "included") stays searchable. No stemming.
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'for', 'is', 'are', 'was', 'be', 'do', 'does',
  'did', 'can', 'could', 'we', 'i', 'you', 'it', 'my', 'our', 'your', 'me', 'us', 'there', 'this', 'that', 'with',
])

/** Lowercase letters and digits. */
const tokenize = (text: string): string[] => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !STOPWORDS.has(t))

type Chunk = { doc: KnowledgeDoc; tf: Map<string, number>; length: number }

export type KnowledgeIndex = { chunks: Chunk[]; df: Map<string, number>; avgLength: number }

export function buildKnowledgeIndex(docs: KnowledgeDoc[]): KnowledgeIndex {
  const df = new Map<string, number>()
  const chunks = docs.map((doc) => {
    const tokens = [...tokenize(doc.title), ...tokenize(doc.text)]
    const tf = new Map<string, number>()
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1)
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1)
    return { doc, tf, length: tokens.length }
  })
  const avgLength = chunks.reduce((sum, c) => sum + c.length, 0) / (chunks.length || 1)
  return { chunks, df, avgLength }
}

// Typical customer words for topics the documents name differently (T4): "where are you located" is the contact page,
// "hire a coat" is the jacket rental, "by boat" is the ferry crossing. The words are added to the query, never replace it.
const QUERY_SYNONYMS: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:address|located|location|office|where are you|find you|phone|telephone|call|e-?mail|whats\s?app|contact|reach you)\b/i, 'contact office'],
  [/\b(?:open|closed|status|situation|erupt\w*|fires?|haze)\b/i, 'open closed closure status'],
  [/\b(?:rent|rental|hire|borrow)\b/i, 'rental rent'],
  [/\b(?:coats?|jackets?|warm clothes)\b/i, 'jacket'],
  [/\b(?:head\s?lamps?|head\s?lights?|flash\s?lights?|torch(?:es)?)\b/i, 'headlamp'],
  [/\b(?:student|isic)\b/i, 'isic student'],
  [/\b(?:ferry|boat|crossing|across)\b/i, 'ferry crossing'],
  [/\b(?:pick[\s-]?up|meeting)\s+(?:point|place|spot|location)\b|\bmeet\s+(?:you|us)\b/i, 'pick-up point'],
  [/\bdrones?\b/i, 'drone drones'],
]

function expandQuery(query: string): string {
  return [query, ...QUERY_SYNONYMS.flatMap(([re, words]) => (re.test(query) ? [words] : []))].join(' ')
}

export function searchKnowledge(index: KnowledgeIndex, query: string, k: number = DEFAULT_K): KnowledgeDoc[] {
  const terms = [...new Set(tokenize(expandQuery(query)))]
  const n = index.chunks.length
  const scored: Array<{ doc: KnowledgeDoc; score: number }> = []
  for (const chunk of index.chunks) {
    let bm25 = 0
    for (const term of terms) {
      const f = chunk.tf.get(term)
      if (!f) continue
      const df = index.df.get(term) ?? 0
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5))
      bm25 += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * chunk.length) / (index.avgLength || 1)))
    }
    if (bm25 > 0) scored.push({ doc: chunk.doc, score: bm25 * (1 + PRIORITY_WEIGHT * (chunk.doc.priority - 1)) })
  }
  // Array.sort is stable, so equal scores keep the order the docs were given in.
  return scored.sort((a, b) => b.score - a.score).slice(0, k).map((s) => s.doc)
}

/**
 * Refs K:1, K:2, ... in the order given (search-result order). Destination and per-package FAQ docs carry the
 * question as their title and only the answer as their text, so the question is put in front of the answer here.
 */
export function numberKnowledge(docs: KnowledgeDoc[]): Array<KnowledgeDoc & { ref: string }> {
  return docs.map((doc, i) => {
    const withQuestion = doc.source === 'eko_destination' || doc.source === 'eko_contract_faq'
    return { ...doc, text: withQuestion ? `${doc.title}\n${doc.text}` : doc.text, ref: `K:${i + 1}` }
  })
}

// "IDR 250,000-350,000": the pattern only reads the first number of a range, so the upper end is read here.
const RANGE_UPPER = /(?:rp|idr)\s*\.?\s*[\d.,]*\d\s*(?:[-–—]|to)\s*(\d[\d.,]*\d)/gi

export function amountsAndUrlsIn(docs: KnowledgeDoc[]): { amounts: number[]; urls: string[] } {
  const amounts = new Set<number>()
  const urls = new Set<string>()
  for (const { text } of docs) {
    for (const a of extractRupiahAmounts(text)) amounts.add(a)
    for (const m of text.matchAll(RANGE_UPPER)) for (const a of extractRupiahAmounts(`IDR ${m[1]}`)) amounts.add(a)
    for (const u of extractUrls(text)) urls.add(u)
  }
  return { amounts: [...amounts], urls: [...urls] }
}

const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : [])

function packageFaqDocs(snapshot: EkoSnapshot): KnowledgeDoc[] {
  // Task 1 already builds one eko_contract_faq doc per package FAQ, titled "<question> (<package name>)".
  // Re-title those with the package name first instead of adding the same FAQs a second time.
  return snapshot.knowledge.map((doc) => {
    if (doc.source !== 'eko_contract_faq') return doc
    const pkg = snapshot.packages.find((p) => doc.title.endsWith(` (${p.name})`))
    return pkg ? { ...doc, title: `${pkg.name}: ${doc.title.slice(0, -` (${pkg.name})`.length)}` } : doc
  })
}

async function managedDocs(): Promise<KnowledgeDoc[]> {
  const managed = await loadPublishedManagedKnowledge()
  return managed.entries.flatMap((entry) =>
    entry.items.map((item, i): KnowledgeDoc => {
      const prices = (item.prices ?? []).map((p) => `${p.label}: ${p.currency} ${p.amount.toLocaleString('en-US')}${p.note ? ` (${p.note})` : ''}`)
      const links = (item.links ?? []).map((l) => `${l.label}: ${l.url}`)
      return {
        id: `managed:${entry.sourceKey}:${i}`,
        source: 'managed',
        title: item.question,
        text: [item.answer, ...prices, ...links].join('\n'),
        priority: 3,
      }
    }),
  )
}

function catalogDoc(id: string, title: string | null, parts: Array<string | null>): KnowledgeDoc[] {
  const text = parts.filter(Boolean).join('\n')
  return title && text ? [{ id: `catalog_module:${id}`, source: 'catalog_module', title, text, priority: 1 }] : []
}

function catalogDocs(): KnowledgeDoc[] {
  const docs: KnowledgeDoc[] = []
  // Same visibility rule as catalog.ts (buildNoteIndex): customer-visible AND approved.
  for (const m of list(readCatalogFile('general-modules.json'))) {
    if (m.customer_visible !== true || m.approval_status !== 'approved') continue
    const id = strOrNull(m.module_id)
    if (id) docs.push(...catalogDoc(id, strOrNull(m.title), [strOrNull(m.short_answer), strOrNull(m.detail_summary)]))
  }
  for (const c of list(readCatalogFile('policy-cards.json'))) {
    const id = strOrNull(c.id)
    if (id) docs.push(...catalogDoc(id, strOrNull(c.title), [strOrNull(c.description), strOrNull(c.body)]))
  }
  for (const g of list(readCatalogFile('destination-guidance.json'))) {
    const id = strOrNull(g.id)
    const access = Array.isArray(g.access_requirements) ? g.access_requirements.flatMap((s) => strOrNull(s) ?? []) : []
    if (id) {
      docs.push(
        ...catalogDoc(id, strOrNull(g.title), [
          strOrNull(g.description),
          strOrNull(g.typical_schedule) && `Typical schedule: ${String(g.typical_schedule)}`,
          strOrNull(g.effort) && `Effort: ${String(g.effort)}`,
          access.length ? `Access requirements: ${access.join('; ')}` : null,
        ]),
      )
    }
  }
  return docs
}

/** Ecosystem knowledge + package FAQs + the operator's PUBLISHED items + the catalog modules. Never throws on a missing source. */
export async function loadVerifiedKnowledgeDocs(snapshot: EkoSnapshot): Promise<KnowledgeDoc[]> {
  return [...packageFaqDocs(snapshot), ...(await managedDocs()), ...catalogDocs()]
}
