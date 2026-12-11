import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callLLM } from '@/lib/bot/llm'
import { clearedByData } from './fact-audit'

vi.mock('@/lib/bot/llm', () => ({ callLLM: vi.fn() }))

const data = 'In the wet season, clear mornings still occur, roughly 50-60% of departures.\nSurabaya 3D2N 1 guest: IDR 6,300,000'
const audit = () => clearedByData({ transcript: 'Customer: x\nBot: y', reason: 'invents a figure', data })
const answers = (...claims: object[]) => vi.mocked(callLLM).mockResolvedValue(JSON.stringify({ claims }))

beforeEach(() => vi.mocked(callLLM).mockReset())

describe('clearedByData', () => {
  it('clears a mark whose claim is stated in the data', async () => {
    answers({ claim: '50-60%', evidence: 'roughly 50-60% of departures', contradicted: false })
    expect(await audit()).toBe(true)
  })

  it('keeps it when the quoted evidence is not in the data, whatever the model says', async () => {
    answers({ claim: '90% clear', evidence: 'clear mornings on 90% of departures', contradicted: false })
    expect(await audit()).toBe(false)
  })

  it('keeps it when one of several claims is contradicted or unproven, or none is listed', async () => {
    answers({ claim: '50-60%', evidence: 'roughly 50-60% of departures', contradicted: false }, { claim: 'free drone', evidence: '', contradicted: false })
    expect(await audit()).toBe(false)
    answers({ claim: 'solo price', evidence: 'Surabaya 3D2N 1 guest: IDR 6,300,000', contradicted: true })
    expect(await audit()).toBe(false)
    answers()
    expect(await audit()).toBe(false)
  })
})
