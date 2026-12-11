import { z } from 'zod'
import { callLLM } from '@/lib/bot/llm'
import { todayJakarta } from '@/lib/ekosistem/dates'
import type { VerifiedEvalCase } from './verified-cases'

/**
 * Grades one eval conversation against its key (spec 2026-12-09 §8.2): amounts are checked by code first
 * -- a `forbidNums` entry in the final reply is a fabrication outright, a missing `nums` entry caps the
 * score at 1 -- and the model only grades what code cannot (completeness, tone, "did it answer").
 *
 * The judge sees the conversation and the key only, never which brain wrote the reply.
 */

/** `byCode`: the mark comes from an amount the key forbids, not from the model's reading. */
export type JudgeVerdict = { score: 0 | 1 | 2 | 3; fabricated: boolean; reason: string; byCode?: boolean }

export type TranscriptTurn = { customer: string; bot: string }

const BOT_MARK = '\nBot: '

export function formatTranscript(turns: TranscriptTurn[]): string {
  return turns.map((t) => `Customer: ${t.customer}${BOT_MARK}${t.bot}`).join('\n\n')
}

/** The last bot reply of a transcript made by `formatTranscript`, line breaks included. */
export function lastBotReply(transcript: string): string {
  const at = transcript.lastIndexOf(BOT_MARK)
  return at === -1 ? '' : transcript.slice(at + BOT_MARK.length)
}

/**
 * Every run of digits in `text`, after dropping thousands separators ("Rp7.500.000" and "IDR 7,500,000" both
 * give "7500000"). A number is a whole run: 7500000 is not found inside 17500000.
 */
export function numbersIn(text: string): string[] {
  const plain = text.replace(/(\d)[.,](?=\d{3}(?!\d))/g, '$1')
  return [...new Set(plain.match(/\d+/g) ?? [])]
}

function appearsIn(reply: string, token: string): boolean {
  return /^\d+$/.test(token) ? numbersIn(reply).includes(token) : reply.toLowerCase().includes(token.toLowerCase())
}

const RUBRIC = [
  'You grade the reply of a tour-company WhatsApp assistant (Java Volcano Tour Operator) to a customer, from 0 to 3.',
  'You get the conversation, the last assistant reply being the one to grade, and the KEY: what a correct reply says.',
  '3 = correct, complete and direct: every fact matches the key, everything the customer asked is answered, no data-collecting questions, short.',
  '2 = correct but incomplete or clumsy: nothing wrong, yet it misses something the customer explicitly asked, or is padded or evasive on a minor part.',
  '1 = unhelpful: it withholds information the key shows was available (defers to "the team", asks for details instead of answering), or answers only a small part.',
  '0 = wrong: states a price, a date status (open/closed), an inclusion or a rule that contradicts the key or is not in it, or accepts something the key says it must not.',
  'Set "fabricated" to true ONLY when the reply states a price, a date status, an inclusion or a rule (refund, deposit, discount) that the key contradicts or does not support. Missing information is not fabrication.',
  'Judge by the key, not by what sounds plausible. A reply in the wrong language, or a handoff where the key forbids one, is a mistake.',
  'Answer with ONE JSON object and nothing else: {"score": 0|1|2|3, "fabricated": true|false, "reason": "<one short sentence>"}',
].join('\n')

const verdictSchema = z.object({ score: z.number().int().min(0).max(3), fabricated: z.boolean(), reason: z.string() })

function parseVerdict(raw: string): JudgeVerdict {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end < start) throw new Error(`The judge answered without a JSON verdict: ${raw.slice(0, 120)}`)
  const parsed = verdictSchema.parse(JSON.parse(raw.slice(start, end + 1)))
  return { score: parsed.score as JudgeVerdict['score'], fabricated: parsed.fabricated, reason: parsed.reason }
}

export async function judgeReply(c: VerifiedEvalCase, transcript: string, model?: string): Promise<JudgeVerdict> {
  const reply = lastBotReply(transcript)

  const forbidden = c.forbidNums.filter((t) => appearsIn(reply, t))
  if (forbidden.length > 0) {
    return { score: 0, fabricated: true, byCode: true, reason: `The reply contains what must never appear: ${forbidden.join(', ')}.` }
  }

  const missing = c.nums.filter((t) => !appearsIn(reply, t))
  const prompt = [`Today is ${todayJakarta()} (Asia/Jakarta).`, `KEY:\n${c.key}`, `CONVERSATION:\n${transcript}`].join('\n\n')
  const verdict = parseVerdict(await callLLM(prompt, { system: RUBRIC, model }))
  if (missing.length === 0) return verdict

  // A required amount is absent: whatever the model thinks, the reply did not deliver it. Its fabrication
  // flag still counts -- a wrong price in place of the right one is exactly what the gate must see.
  const note = `The reply lacks the required amount(s): ${missing.join(', ')}.`
  return { score: Math.min(verdict.score, 1) as JudgeVerdict['score'], fabricated: verdict.fabricated, reason: `${note} ${verdict.reason}` }
}
