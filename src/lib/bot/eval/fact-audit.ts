// The judge sees the answer key only, so a true fact that the key does not mention can be marked as fabricated
// (2026-12-11: the 50-60% clear-morning figure and a solo price, both in the data). Every such mark is checked again
// here against the data the bot answers from. It can only clear a mark when each flagged claim is backed by words that
// code finds in that data; anything unclear stays marked. Amounts the key forbids are code checks and never come here.

import { callLLM } from '@/lib/bot/llm'
import { evidenceData, prover } from '@/lib/bot/verified/engine'
import { loadVerifiedKnowledgeDocs } from '@/lib/bot/verified/knowledge-search'
import { loadEkoSnapshot } from '@/lib/ekosistem/client'
import { todayJakarta } from '@/lib/ekosistem/dates'

const RUBRIC = [
  'A grader who saw only an answer key, not the company data, marked a reply of a tour-company assistant as fabricated. Check that mark against DATA.',
  "List every factual claim the grader's reason is about: each price, date status, inclusion, rule or availability it names. For each, copy VERBATIM from DATA one continuous passage that states it, or leave evidence empty.",
  'Set "contradicted" to true when DATA says otherwise, or when the passage is about another package, start city, group size or date than the one in the reply.',
  'Answer with ONE JSON object and nothing else: {"claims":[{"claim":"words from the reply","evidence":"verbatim from DATA or empty","contradicted":true|false}]}',
].join('\n')

type Claim = { claim?: string; evidence?: string; contradicted?: boolean }

/** True only when every claim behind the mark is stated in `data`. */
export async function clearedByData(input: { transcript: string; reason: string; data: string }): Promise<boolean> {
  const raw = await callLLM(`CONVERSATION:\n${input.transcript}\n\nGRADER'S REASON:\n${input.reason}`, {
    system: `DATA:\n${input.data}`,
    context: RUBRIC,
    temperature: 0,
    json: true,
    timeoutMs: 60_000,
  })
  const claims = (JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { claims?: Claim[] }).claims ?? []
  const proven = prover(input.data)
  return claims.length > 0 && claims.every((c) => c.contradicted === false && proven(c.evidence))
}

/** The audit with the data of this conversation; any failure keeps the mark. */
export async function clearsFabrication(turns: string[], transcript: string, reason: string): Promise<boolean> {
  try {
    const snapshot = await loadEkoSnapshot()
    const history = turns.slice(0, -1).map((content) => ({ role: 'user' as const, content }))
    const data = evidenceData({ inboundText: turns.at(-1) ?? '', history, snapshot, docs: await loadVerifiedKnowledgeDocs(snapshot), today: todayJakarta() })
    return await clearedByData({ transcript, reason, data })
  } catch (error) {
    console.error('fact audit failed; the fabrication mark stays', error instanceof Error ? error.message : error)
    return false
  }
}
