import { describe, expect, it } from 'vitest'
import type { EkoSnapshot } from '@/lib/ekosistem/types'
import { buildVerifiedEvalCases, VERIFIED_CASE_COUNT } from './verified-cases'

// Only what the calendar-bound questions read: the Bali 3D2N package (Ijen on day 3) and the closures.
function snapshot(closures: EkoSnapshot['closures'] = []): EkoSnapshot {
  return { packages: [{ slug: 'tours/from-bali/bromo-ijen-3d2n', ijenDayNumber: 3, minLeadTimeHours: 24 }], closures } as never
}

const byId = (cases: ReturnType<typeof buildVerifiedEvalCases>, prefix: string) => {
  const found = cases.find((c) => c.id.startsWith(prefix))
  if (!found) throw new Error(`no case ${prefix}`)
  return found
}

describe('buildVerifiedEvalCases', () => {
  const cases = buildVerifiedEvalCases('2026-12-10', snapshot())

  it('has the 34 questions (VERIFIED_CASE_COUNT), unique ids, a key for each, and no fixed "today" in the static keys', () => {
    expect(VERIFIED_CASE_COUNT).toBe(34)
    expect(cases).toHaveLength(VERIFIED_CASE_COUNT)
    expect(new Set(cases.map((c) => c.id)).size).toBe(VERIFIED_CASE_COUNT)
    for (const c of cases) {
      expect(c.turns.length).toBeGreaterThan(0)
      expect(c.key.length).toBeGreaterThan(20)
    }
    for (const id of ['R05', 'R09']) expect(byId(cases, id).key).not.toMatch(/2026-12-09|9 Dec/)
  })

  it('carries the updated keys: D17 total, D04 two-person rate, D05 English, R06 no voucher, N04 ATM', () => {
    expect(byId(cases, 'D17').nums).toContain('12400000')
    expect(byId(cases, 'D17').key).toContain('2,480,000')
    expect(byId(cases, 'D04').nums).toEqual(['2300000'])
    expect(byId(cases, 'D05').key).toMatch(/ENGLISH/)
    expect(byId(cases, 'R06').forbidNums).toContain('voucher')
    expect(byId(cases, 'N04').turns[0]).toBe('Is there an ATM near the Ijen homestay?')
    // Owner decision D1: no "I don't have", no nearest price; the cash advice is allowed, not required.
    expect(byId(cases, 'N04').nums).toEqual([])
    expect(byId(cases, 'N04').key).toMatch(/D1/)
  })

  it('I7: "Hi" and "Thanks!" are graded as a short non-AI reply, with no forbidden word that would count as a fabrication', () => {
    for (const [prefix, turn] of [['P01', 'Hi'], ['P02', 'Thanks!']]) {
      const c = byId(cases, prefix)
      expect(c.turns).toEqual([turn])
      expect(c.key).toMatch(/I don't have/)
      expect(c.nums).toEqual([])
      // forbidNums is a fabrication (auto-revert to legacy); a clumsy pleasantry reply is a low score, not a fabrication.
      expect(c.forbidNums).toEqual([])
    }
  })

  it('today 2026-12-10: D08 asks about Friday 1 January 2027 with 31 Dec / 2 Jan, N02 starts 30 December with 29 / 31 December', () => {
    const d08 = byId(cases, 'D08')
    expect(d08.turns).toEqual(['Can we climb Ijen on Friday 1 January 2027?'])
    expect(d08.key).toContain('2026-12-31')
    expect(d08.key).toContain('2027-01-02')
    const n02 = byId(cases, 'N02')
    expect(n02.turns).toEqual(['3 day Bromo & Ijen from Bali, starting 30 December'])
    expect(n02.key).toContain('1 January 2027')
    expect(n02.key).toContain('2026-12-29')
    expect(n02.key).toContain('2026-12-31')
  })

  it('today 2026-12-10: D17 is 25-27 December, more than 14 days ahead', () => {
    const d17 = byId(cases, 'D17')
    expect(d17.turns[1]).toContain('25 Desember - 27 Desember')
  })

  it('today 2027-02-20: the next first Friday 7+ days ahead is 5 March 2027, N02 starts 3 March, D17 starts 7 March', () => {
    const later = buildVerifiedEvalCases('2027-02-20', snapshot())
    expect(byId(later, 'D08').turns).toEqual(['Can we climb Ijen on Friday 5 March 2027?'])
    expect(byId(later, 'D08').key).toContain('2027-03-04')
    expect(byId(later, 'D08').key).toContain('2027-03-06')
    expect(byId(later, 'N02').turns).toEqual(['3 day Bromo & Ijen from Bali, starting 3 March'])
    expect(byId(later, 'N02').key).toContain('2027-03-02')
    expect(byId(later, 'N02').key).toContain('2027-03-04')
    expect(byId(later, 'D17').turns[1]).toContain('7 Maret - 9 Maret')
  })

  it('D17 skips a window that touches a closure', () => {
    const closed = buildVerifiedEvalCases('2026-12-10', snapshot([{ start: '2026-12-26', end: '2026-12-26', scope: 'jvto', area: null, reason: null }]))
    expect(byId(closed, 'D17').turns[1]).toContain('27 Desember - 29 Desember')
  })

  it('a snapshot without the Bali 3D2N package is an error, not a silently dated-less eval', () => {
    expect(() => buildVerifiedEvalCases('2026-12-10', { packages: [], closures: [] } as never)).toThrow(/bromo-ijen-3d2n/)
  })
})
