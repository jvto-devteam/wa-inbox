import path from 'node:path'
import os from 'node:os'
import { promises as fsp } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadEkoSnapshot, resetEkoCache } from './client'
import type { EkoPackage, EkoSnapshot } from './types'
import { alternativeIjenDates, alternativeStartDates, dateFacts, ijenClimbDate, parseDates, todayJakarta } from './dates'

const FIXTURES = path.join(__dirname, '__fixtures__')
const BALI = 'tours/from-bali/bromo-ijen-3d2n'
const TODAY = '2026-12-10' // a Thursday

let snap: EkoSnapshot
let bali: EkoPackage
const SNAPSHOT_FILE = path.join(os.tmpdir(), `dates-snap-${process.pid}.json`)

beforeAll(async () => {
  resetEkoCache()
  snap = await loadEkoSnapshot({ dir: FIXTURES, snapshotFile: SNAPSHOT_FILE })
  bali = snap.packages.find((p) => p.slug === BALI)!
})
afterAll(async () => {
  await fsp.rm(SNAPSHOT_FILE, { force: true })
})

const isos = (text: string, today = TODAY) => parseDates(text, today).map((d) => d.iso)
const fact = (iso: string, today = TODAY, minLeadTimeHours?: number) =>
  dateFacts([{ raw: iso, iso }], snap, today, minLeadTimeHours ? { minLeadTimeHours } : undefined)[0]

describe('todayJakarta', () => {
  it('uses the Asia/Jakarta calendar day, not UTC', () => {
    expect(todayJakarta(new Date('2026-12-10T20:00:00Z'))).toBe('2026-12-11') // 03:00 WIB next day
    expect(todayJakarta(new Date('2026-12-10T16:59:00Z'))).toBe('2026-12-10') // 23:59 WIB
  })
})

describe('parseDates', () => {
  it('parses English and Indonesian day-month-year', () => {
    expect(isos('1 January 2027')).toEqual(['2027-01-01'])
    expect(isos('Friday 1 January 2027')).toEqual(['2027-01-01'])
    expect(isos('tanggal 5 Agustus 2027')).toEqual(['2027-08-05'])
    expect(isos('1st of March 2027')).toEqual(['2027-03-01'])
  })

  it('parses month-first, numeric and ISO forms', () => {
    expect(isos('January 14, 2027')).toEqual(['2027-01-14'])
    expect(isos('Jan 14th')).toEqual(['2027-01-14'])
    expect(isos('1/1/2027')).toEqual(['2027-01-01'])
    expect(isos('2027-01-01')).toEqual(['2027-01-01'])
  })

  it('numeric dates: day-first when unambiguous, month-first when only that works, null when ambiguous', () => {
    expect(parseDates('3/4/2027', TODAY)).toEqual([{ raw: '3/4/2027', iso: null }])
    expect(parseDates('03/04', TODAY)).toEqual([{ raw: '03/04', iso: null }])
    expect(isos('14/1/2027')).toEqual(['2027-01-14']) // day part > 12
    expect(isos('1/1/2027')).toEqual(['2027-01-01']) // equal parts
    expect(isos('1/14/2027')).toEqual(['2027-01-14']) // second part > 12 -> M/D
    expect(isos('14/1')).toEqual(['2027-01-14']) // year-less resolves to the next occurrence
    expect(parseDates('31/13/2027', TODAY)).toEqual([{ raw: '31/13/2027', iso: null }])
    expect(parseDates('it costs 3.5 million', TODAY)).toEqual([])
  })

  it('"may" is a month only as "May" or with a year', () => {
    expect(isos('we are 10, may we join?')).toEqual([])
    expect(isos('we are 10 may join')).toEqual([])
    expect(isos('10 May')).toEqual(['2027-05-10'])
    expect(isos('10 may 2027')).toEqual(['2027-05-10'])
    expect(isos('May 10')).toEqual(['2027-05-10'])
    expect(isos('may 10')).toEqual([])
    expect(isos('10 Mei')).toEqual(['2027-05-10'])
  })

  it('splits a range into two dates and resolves a year-less range to the next occurrence', () => {
    expect(isos('14-16 Januari')).toEqual(['2027-01-14', '2027-01-16'])
    expect(isos('14–16 Januari 2027')).toEqual(['2027-01-14', '2027-01-16'])
    expect(isos('21-27 November')).toEqual(['2027-11-21', '2027-11-27'])
  })

  it('keeps both ends of a year-less range in the same year', () => {
    // 21 Nov is already past on 24 Nov, 27 Nov is not: both must still land in 2027
    expect(isos('21-27 November', '2026-11-24')).toEqual(['2027-11-21', '2027-11-27'])
  })

  it('year-less dates resolve to the next occurrence on or after today', () => {
    expect(isos('10 December')).toEqual(['2026-12-10'])
    expect(isos('9 December')).toEqual(['2027-12-09'])
    expect(isos('29 Feb')).toEqual(['2028-02-29'])
  })

  it('finds several dates in one message, in order', () => {
    expect(isos('arrive 28 Dec, leave 2 Jan')).toEqual(['2026-12-28', '2027-01-02'])
  })

  it('parses relative dates', () => {
    expect(isos('besok')).toEqual(['2026-12-11'])
    expect(isos('tomorrow')).toEqual(['2026-12-11'])
  })

  it('does not treat "today" / "hari ini" as a date', () => {
    expect(isos('promo hari ini?')).toEqual([])
    expect(isos('can I go today')).toEqual([])
  })

  it('"next <weekday>" is ambiguous unless a full week away', () => {
    // today is Thursday 2026-12-10
    expect(parseDates('next Friday', TODAY)).toEqual([{ raw: 'next Friday', iso: null }])
    expect(parseDates('Jumat depan', TODAY)).toEqual([{ raw: 'Jumat depan', iso: null }])
    expect(isos('next Thursday')).toEqual(['2026-12-17'])
    expect(isos('next Friday', '2026-12-11')).toEqual(['2026-12-18'])
  })

  it('never parses "24/7" as a date', () => {
    expect(parseDates('are you open 24/7?', TODAY)).toEqual([])
    expect(parseDates('support 24/7 please', TODAY)).toEqual([])
    expect(isos('24/7/2027')).toEqual(['2027-07-24']) // an explicit year is a real date
  })

  it('rejects years outside this year .. this year + 5', () => {
    expect(parseDates('10 Januari 2500 meter', TODAY)).toEqual([])
    expect(parseDates('10 Januari 2025', TODAY)).toEqual([])
    expect(parseDates('2999-01-01', TODAY)).toEqual([])
    expect(parseDates('1/1/1999', TODAY)).toEqual([])
    expect(isos('10 Januari 2026')).toEqual(['2026-01-10'])
    expect(isos('10 Januari 2031')).toEqual(['2031-01-10'])
    expect(parseDates('10 Januari 2032', TODAY)).toEqual([])
  })

  it('a reversed range keeps the start and nulls the end', () => {
    expect(parseDates('28-2 Januari', TODAY)).toEqual([
      { raw: '28-2 Januari', iso: '2027-01-28' },
      { raw: '28-2 Januari', iso: null },
    ])
  })

  it('keeps an impossible date as raw text with a null iso', () => {
    expect(parseDates('31 February 2027', TODAY)).toEqual([{ raw: '31 February 2027', iso: null }])
  })

  it('returns nothing when there is no date', () => {
    expect(parseDates('how much for 2 people?', TODAY)).toEqual([])
  })
})

describe('dateFacts', () => {
  it('2027-01-01 is a Friday, the first Friday, so Ijen is closed if it is the climb day', () => {
    const f = fact('2027-01-01')
    expect(f.weekday).toBe('Friday')
    expect(f.isFirstFriday).toBe(true)
    expect(f.ijenClosedIfClimbDay).toBe(true)
  })

  it('2027-01-08 is the second Friday', () => {
    const f = fact('2027-01-08')
    expect(f.weekday).toBe('Friday')
    expect(f.isFirstFriday).toBe(false)
    expect(f.ijenClosedIfClimbDay).toBe(false)
  })

  it('a date in the first week that is not a Friday is not Rijik', () => {
    expect(fact('2027-01-03').isFirstFriday).toBe(false) // Sunday
  })

  it('reports the authority closure that covers a date', () => {
    const f = fact('2026-09-10', '2026-08-01')
    expect(f.closures).toHaveLength(1)
    expect(f.closures[0].scope).toBe('authority')
    expect(f.ijenClosedIfClimbDay).toBe(true)
  })

  it('a JVTO departure range is a closure but not an Ijen closure', () => {
    const f = fact('2026-03-17', '2026-02-01')
    expect(f.closures.map((c) => c.scope)).toEqual(['jvto'])
    expect(f.ijenClosedIfClimbDay).toBe(false)
  })

  it('lead time: today fails, +2 days passes, default 24 hours', () => {
    expect(fact(TODAY).leadTimeOk).toBe(false)
    expect(fact('2026-12-12').leadTimeOk).toBe(true)
  })

  it('lead time honours a 48-hour package', () => {
    expect(fact('2026-12-11', TODAY, 48).leadTimeOk).toBe(false)
    expect(fact('2026-12-12', TODAY, 48).leadTimeOk).toBe(true)
  })

  it('within14Days and isPast', () => {
    expect(fact('2026-12-20').within14Days).toBe(true) // +10
    expect(fact('2026-12-24').within14Days).toBe(true) // +14
    expect(fact('2026-12-25').within14Days).toBe(false) // +15
    expect(fact('2026-12-09').within14Days).toBe(false)
    const past = dateFacts(parseDates('21 November 2026', TODAY), snap, TODAY)[0]
    expect(past.isPast).toBe(true)
    expect(past.leadTimeOk).toBe(false)
    expect(fact(TODAY).isPast).toBe(false)
  })

  it('an unparseable date gets null facts and no closures', () => {
    const [f] = dateFacts([{ raw: '31 February 2027', iso: null }], snap, TODAY)
    expect(f).toEqual({
      raw: '31 February 2027',
      iso: null,
      weekday: null,
      isFirstFriday: false,
      ijenClosedIfClimbDay: false,
      closures: [],
      isPast: false,
      leadTimeOk: null,
      within14Days: null,
    })
  })
})

describe('ijenClimbDate', () => {
  it('is day one + (ijenDayNumber - 1)', () => {
    expect(bali.ijenDayNumber).toBe(3)
    expect(ijenClimbDate(bali, '2026-12-30')).toBe('2027-01-01')
    expect(ijenClimbDate(bali, '2026-12-29')).toBe('2026-12-31')
  })

  it('is null for a package without Ijen', () => {
    expect(ijenClimbDate({ ...bali, ijenDayNumber: null }, '2026-12-30')).toBeNull()
  })

  it('Rijik applies to the climb date: day one 2026-12-30 is closed, 2026-12-29 is not', () => {
    expect(fact(ijenClimbDate(bali, '2026-12-30')!).ijenClosedIfClimbDay).toBe(true)
    expect(fact(ijenClimbDate(bali, '2026-12-29')!).ijenClosedIfClimbDay).toBe(false)
  })

  it('a tour that STARTS on the first Friday is not closed: its Ijen day is Sunday 2027-01-03', () => {
    expect(ijenClimbDate(bali, '2027-01-01')).toBe('2027-01-03')
    expect(fact('2027-01-03').weekday).toBe('Sunday')
    expect(fact('2027-01-03').ijenClosedIfClimbDay).toBe(false)
    expect(alternativeStartDates(bali, '2027-01-01', snap, TODAY)).toEqual(['2026-12-31', '2027-01-02'])
  })
})

describe('alternative dates', () => {
  it('start dates: nearest by distance, equal distance earlier first', () => {
    expect(alternativeStartDates(bali, '2026-12-30', snap, TODAY)).toEqual(['2026-12-29', '2026-12-31'])
  })

  it('start dates skip candidates whose Ijen day is the first Friday', () => {
    // day one 2026-12-30 climbs on Friday 2027-01-01 (Rijik), so it is skipped even though it is distance 1
    const alt = alternativeStartDates(bali, '2026-12-31', snap, TODAY)
    expect(alt).not.toContain('2026-12-30')
    expect(alt).toEqual(['2027-01-01', '2026-12-29'])
  })

  it('start dates respect the package lead time', () => {
    const slow = { ...bali, minLeadTimeHours: 48 }
    expect(alternativeStartDates(slow, '2026-12-30', snap, '2026-12-28')).toEqual(['2026-12-31', '2027-01-01'])
  })

  it('start dates never suggest a JVTO departure closure', () => {
    // 2026-03-16..20 is a JVTO range: 03-20 and 03-19 are skipped
    expect(alternativeStartDates(bali, '2026-03-21', snap, '2026-02-01')).toEqual(['2026-03-22', '2026-03-23'])
  })

  it('start dates: a package without Ijen has no Rijik problem to route around', () => {
    expect(alternativeStartDates({ ...bali, ijenDayNumber: null }, '2026-12-30', snap, TODAY)).toEqual([])
  })

  it('climb dates: nearest open days around a first Friday', () => {
    expect(alternativeIjenDates('2027-01-01', snap, TODAY)).toEqual(['2026-12-31', '2027-01-02'])
  })

  it('climb dates: limited to 7 days and skip an authority closure', () => {
    // 2026-09-04..27 is closed; only 2026-09-03 (distance 7) is open within range
    expect(alternativeIjenDates('2026-09-10', snap, '2026-08-01')).toEqual(['2026-09-03'])
  })

  it('climb dates respect lead time from today', () => {
    // today 2026-12-31: 12-31 (0h) fails, 12-30 is past, 01-02 and 01-03 pass
    expect(alternativeIjenDates('2027-01-01', snap, '2026-12-31')).toEqual(['2027-01-02', '2027-01-03'])
  })
})
