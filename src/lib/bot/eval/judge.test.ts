import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callLLM } from '@/lib/bot/llm'
import { formatTranscript, judgeReply, lastBotReply, numbersIn } from './judge'
import { VERIFIED_EVAL_CASES, type VerifiedEvalCase } from './verified-cases'

vi.mock('@/lib/bot/llm', () => ({ callLLM: vi.fn() }))
const mockCallLLM = vi.mocked(callLLM)

const c: VerifiedEvalCase = {
  id: 'T1',
  turns: ['price for 1 person?'],
  key: '1 pax = IDR 7,500,000 per person.',
  nums: ['7500000'],
  forbidNums: ['4050000'],
}
const transcript = (reply: string) => formatTranscript([{ customer: 'price for 1 person?', bot: reply }])

beforeEach(() => {
  mockCallLLM.mockReset()
})

describe('judgeReply -- code checks come before the model', () => {
  it('a forbidden amount in the reply is fabricated and the model is never called', async () => {
    const verdict = await judgeReply(c, transcript('It is IDR 4,050,000 per person.'))
    expect(verdict.fabricated).toBe(true)
    expect(verdict.score).toBeLessThanOrEqual(1)
    expect(verdict.reason).toContain('4050000')
    expect(mockCallLLM).not.toHaveBeenCalled()
  })

  it('a non-numeric forbidNums entry is matched as a word, case-insensitively', async () => {
    const klook: VerifiedEvalCase = { ...c, nums: [], forbidNums: ['voucher'] }
    const verdict = await judgeReply(klook, transcript('Please show your Klook Voucher at the meeting point.'))
    expect(verdict.fabricated).toBe(true)
    expect(mockCallLLM).not.toHaveBeenCalled()
  })

  it('only the LAST bot reply is checked: a customer or earlier-turn number cannot trip or satisfy it', async () => {
    mockCallLLM.mockResolvedValue('{"score":3,"fabricated":false,"reason":"ok"}')
    const text = formatTranscript([
      { customer: 'is 4,050,000 right?', bot: 'No, that was a group rate.' },
      { customer: 'and for me alone?', bot: 'IDR 7,500,000 per person.' },
    ])
    const verdict = await judgeReply(c, text)
    expect(verdict.score).toBe(3)
  })

  it('a missing required amount caps the score at 1 even if the model says 3', async () => {
    mockCallLLM.mockResolvedValue('{"score":3,"fabricated":false,"reason":"fine"}')
    const verdict = await judgeReply(c, transcript('Our team will share the price shortly.'))
    expect(verdict.score).toBe(1)
    expect(verdict.reason).toContain('7500000')
  })

  it('a missing required amount still takes the model fabrication flag (a wrong price instead of the right one)', async () => {
    mockCallLLM.mockResolvedValue('{"score":0,"fabricated":true,"reason":"states 6,000,000"}')
    const verdict = await judgeReply(c, transcript('It is IDR 6,000,000 per person.'))
    expect(verdict.fabricated).toBe(true)
    expect(verdict.score).toBe(0)
  })

  it('recognises amounts written with dots, commas or a currency prefix, but never inside a longer number', () => {
    expect(numbersIn('Rp7.500.000 and IDR 3,570,000 and 12400000')).toEqual(expect.arrayContaining(['7500000', '3570000', '12400000']))
    expect(numbersIn('IDR 17,500,000')).not.toContain('7500000')
  })
})

describe('judgeReply -- the model verdict', () => {
  it('parses the verdict, sends the key and the transcript, and never reveals which brain wrote the reply', async () => {
    mockCallLLM.mockResolvedValue('Here you go: {"score":2,"fabricated":false,"reason":"misses the deposit"}')
    const verdict = await judgeReply(c, transcript('IDR 7,500,000 per person.'), 'judge-model')
    expect(verdict).toEqual({ score: 2, fabricated: false, reason: 'misses the deposit' })
    const [prompt, opts] = mockCallLLM.mock.calls[0]
    expect(prompt).toContain('IDR 7,500,000 per person.')
    expect(prompt).toContain(c.key)
    expect(opts?.model).toBe('judge-model')
    expect(`${prompt}${opts?.system ?? ''}`).not.toMatch(/legacy|verified/i)
  })

  it('throws on an answer without a usable verdict, so a broken judge is not scored as a real zero', async () => {
    mockCallLLM.mockResolvedValue('I cannot grade this.')
    await expect(judgeReply(c, transcript('IDR 7,500,000 per person.'))).rejects.toThrow()
    mockCallLLM.mockResolvedValue('{"score":7,"fabricated":false,"reason":"x"}')
    await expect(judgeReply(c, transcript('IDR 7,500,000 per person.'))).rejects.toThrow()
  })
})

describe('transcript helpers', () => {
  it('lastBotReply returns the whole last reply, line breaks included', () => {
    const text = formatTranscript([{ customer: 'hi', bot: 'line one\nline two' }])
    expect(lastBotReply(text)).toBe('line one\nline two')
  })
})

describe('VERIFIED_EVAL_CASES', () => {
  it('has the 32 questions, unique ids, and a key for each', () => {
    expect(VERIFIED_EVAL_CASES).toHaveLength(32)
    expect(new Set(VERIFIED_EVAL_CASES.map((x) => x.id)).size).toBe(32)
    for (const x of VERIFIED_EVAL_CASES) {
      expect(x.turns.length).toBeGreaterThan(0)
      expect(x.key.length).toBeGreaterThan(20)
    }
  })

  it('carries the updated keys: D17 total, D04 two-person rate, D05 English, R06 no voucher, D08 alternatives', () => {
    const byId = (prefix: string) => VERIFIED_EVAL_CASES.find((x) => x.id.startsWith(prefix))
    expect(byId('D17')?.nums).toContain('12400000')
    expect(byId('D17')?.key).toContain('2,480,000')
    expect(byId('D04')?.nums).toEqual(['2300000'])
    expect(byId('D05')?.key).toMatch(/ENGLISH/)
    expect(byId('R06')?.forbidNums).toContain('voucher')
    expect(byId('D08')?.key).toContain('2027-01-02')
    expect(byId('N04')?.turns[0]).toBe('Is there an ATM near the Ijen homestay?')
  })
})
