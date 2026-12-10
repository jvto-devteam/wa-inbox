import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { VERIFIED_CASE_COUNT } from '@/lib/bot/eval/verified-cases'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('node:child_process', () => {
  const execFileSync = vi.fn()
  return { execFileSync, default: { execFileSync } }
})

const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

// currentCommit() memoizes per process, so every test loads a fresh copy of the module.
async function load(commit: string | Error) {
  vi.resetModules()
  const cp = await import('node:child_process')
  vi.mocked(cp.execFileSync).mockReset()
  vi.mocked(cp.execFileSync).mockImplementation(() => {
    if (commit instanceof Error) throw commit
    return `${commit}\n`
  })
  const gate = await import('./eval-gate')
  return { gate, execFileSync: vi.mocked(cp.execFileSync) }
}

beforeEach(() => {
  mockReset(mockPrisma)
})

describe('VERIFIED_PASS_RATIO', () => {
  it('is 75/84 (spec 8.2)', async () => {
    const { gate } = await load('abc')
    expect(gate.VERIFIED_PASS_RATIO).toBe(75 / 84)
  })
})

describe('currentCommit', () => {
  it('returns the trimmed git HEAD and runs git only once per process', async () => {
    const { gate, execFileSync } = await load('abc123')
    expect(gate.currentCommit()).toBe('abc123')
    expect(gate.currentCommit()).toBe('abc123')
    expect(execFileSync).toHaveBeenCalledTimes(1)
  })

  it('returns null when git fails, and does not retry', async () => {
    const { gate, execFileSync } = await load(new Error('not a git repository'))
    expect(gate.currentCommit()).toBeNull()
    expect(gate.currentCommit()).toBeNull()
    expect(execFileSync).toHaveBeenCalledTimes(1)
  })
})

describe('canSwitchToVerified', () => {
  it('is not ok when no eval run exists', async () => {
    const { gate } = await load('abc123')
    mockPrisma.botEvalRun.findFirst.mockResolvedValue(null)
    const res = await gate.canSwitchToVerified()
    expect(res.ok).toBe(false)
    expect(res.ok === false && res.reason).toMatch(/evaluasi/i)
  })

  it('looks only at the latest verified-brain run', async () => {
    const { gate } = await load('abc123')
    mockPrisma.botEvalRun.findFirst.mockResolvedValue(null)
    await gate.canSwitchToVerified()
    expect(mockPrisma.botEvalRun.findFirst).toHaveBeenCalledWith({
      where: { brain: 'verified' },
      orderBy: { createdAt: 'desc' },
    })
  })

  it('is not ok when the latest run did not pass', async () => {
    const { gate } = await load('abc123')
    mockPrisma.botEvalRun.findFirst.mockResolvedValue({ commit: 'abc123', passed: false } as never)
    const res = await gate.canSwitchToVerified()
    expect(res.ok).toBe(false)
    expect(res.ok === false && res.reason).toMatch(/tidak lulus/i)
  })

  it('is not ok when the passing run was for a different commit', async () => {
    const { gate } = await load('abc123')
    mockPrisma.botEvalRun.findFirst.mockResolvedValue({ commit: 'old999', passed: true } as never)
    const res = await gate.canSwitchToVerified()
    expect(res.ok).toBe(false)
    expect(res.ok === false && res.reason).toMatch(/commit/i)
  })

  it('is not ok when the running commit cannot be determined', async () => {
    const { gate } = await load(new Error('no git'))
    mockPrisma.botEvalRun.findFirst.mockResolvedValue({ commit: 'abc123', passed: true } as never)
    const res = await gate.canSwitchToVerified()
    expect(res.ok).toBe(false)
    expect(res.ok === false && res.reason).toMatch(/commit/i)
  })

  it('is ok when the latest run passed for the running commit, over 3 rounds of the full case set', async () => {
    const { gate } = await load('abc123')
    mockPrisma.botEvalRun.findFirst.mockResolvedValue({ commit: 'abc123', passed: true, runs: 3, maxScore: 3 * VERIFIED_CASE_COUNT } as never)
    expect(await gate.canSwitchToVerified()).toEqual({ ok: true })
  })

  it('M2: a passing run of fewer than 3 rounds, or on a reduced case set, does not unlock verified', async () => {
    const { gate } = await load('abc123')
    mockPrisma.botEvalRun.findFirst.mockResolvedValue({ commit: 'abc123', passed: true, runs: 1, maxScore: 3 * VERIFIED_CASE_COUNT } as never)
    const oneRound = await gate.canSwitchToVerified()
    expect(oneRound.ok).toBe(false)
    expect(oneRound.ok === false && oneRound.reason).toMatch(/3 putaran/)

    mockPrisma.botEvalRun.findFirst.mockResolvedValue({ commit: 'abc123', passed: true, runs: 3, maxScore: 3 * VERIFIED_CASE_COUNT - 3 } as never)
    const reduced = await gate.canSwitchToVerified()
    expect(reduced.ok).toBe(false)
    expect(reduced.ok === false && reduced.reason).toMatch(new RegExp(`${VERIFIED_CASE_COUNT} soal`))
  })
})
