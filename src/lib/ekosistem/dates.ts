// Date facts for the verified bot (spec §5.4 item 4). Pure code, no model: weekday, Rijik (first Friday),
// closures, lead time and nearest open alternatives. "Today" is always a parameter (Asia/Jakarta, YYYY-MM-DD).
//
// Rijik closes Ijen on the CLIMB date, not on the tour start date. `ijenClosedIfClimbDay` is only meaningful
// for a climb date; use `ijenClimbDate` to turn a tour start date into one.

import type { ClosureRange, EkoPackage, EkoSnapshot } from './types'

const TIME_ZONE = 'Asia/Jakarta'
const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_LEAD_TIME_HOURS = 24
const MAX_ALTERNATIVE_DISTANCE_DAYS = 7
const MAX_ALTERNATIVES = 2
const MAX_YEARS_AHEAD = 5

const WEEKDAY = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, weekday: 'long' })
const YMD = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })

// --- ISO date arithmetic (UTC noon, so the Jakarta calendar day is the same date) ---------------------------

function noon(iso: string): Date {
  return new Date(`${iso}T12:00:00Z`)
}

function addDays(iso: string, days: number): string {
  return new Date(noon(iso).getTime() + days * DAY_MS).toISOString().slice(0, 10)
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((noon(toIso).getTime() - noon(fromIso).getTime()) / DAY_MS)
}

function weekdayOf(iso: string): string {
  return WEEKDAY.format(noon(iso))
}

/** The ISO string for y-m-d, or null when that day does not exist (31 February, 29 February 2027). */
function makeIso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return noon(iso).toISOString().slice(0, 10) === iso ? iso : null
}

export function todayJakarta(now: Date = new Date()): string {
  const part = (type: string) => YMD.formatToParts(now).find((p) => p.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

// --- Parsing ---------------------------------------------------------------------------------------------

export type ParsedDate = { raw: string; iso: string | null }

const MONTHS: Record<string, number> = {
  januari: 1, january: 1, jan: 1,
  februari: 2, february: 2, feb: 2,
  maret: 3, march: 3, mar: 3,
  april: 4, apr: 4,
  mei: 5, may: 5,
  juni: 6, june: 6, jun: 6,
  juli: 7, july: 7, jul: 7,
  agustus: 8, august: 8, agu: 8, agt: 8, ags: 8, aug: 8,
  september: 9, sept: 9, sep: 9,
  oktober: 10, october: 10, okt: 10, oct: 10,
  november: 11, nov: 11,
  desember: 12, december: 12, des: 12, dec: 12,
}
const EN_WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const ID_WEEKDAYS: Record<string, string> = {
  senin: 'monday', selasa: 'tuesday', rabu: 'wednesday', kamis: 'thursday', jumat: 'friday', "jum'at": 'friday',
  "jum’at": 'friday', sabtu: 'saturday',
}

const MONTH = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|')
const ORD = '(?:st|nd|rd|th)?'
const YEAR = '(?:,?\\s+(\\d{4})(?!\\d))?'
const RANGE_SEP = '(?:-|–|—|to|until|till|sampai|hingga|s\\/d|sd)'

// One alternation, left to right, so "1 January 2027" is one date and "14-16 Januari" is one range.
const DATE_PATTERN = new RegExp(
  [
    '(\\d{4})-(\\d{2})-(\\d{2})(?!\\d)', // 1-3   ISO
    '(\\d{1,2})([/.])(\\d{1,2})(?:\\5(\\d{4}|\\d{2}))?(?!\\d)', // 4-7   numeric a/b[/y]; year-less only with "/"
    `(\\d{1,2})${ORD}\\s*${RANGE_SEP}\\s*(\\d{1,2})${ORD}\\s+(?:of\\s+)?(${MONTH})\\b${YEAR}`, // 8-11  14-16 Januari [2027]
    `(\\d{1,2})${ORD}\\s+(?:of\\s+)?(${MONTH})\\b${YEAR}`, // 12-14 1 January [2027]
    `(${MONTH})\\s+(\\d{1,2})${ORD}(?!\\d)${YEAR}`, // 15-17 January 1[, 2027]
    `next\\s+(${EN_WEEKDAYS.join('|')})\\b`, // 18
    `(${Object.keys(ID_WEEKDAYS).join('|')})\\s+depan\\b`, // 19
    '(tomorrow|besok)\\b', // 20
  ]
    .map((p) => `\\b(?:${p})`)
    .join('|'),
  'giu',
)

/** First y-m-d on or after `today` whose day exists (29 February waits for a leap year). */
function nextOccurrence(day: number, month: number, today: string): string | null {
  const startYear = Number(today.slice(0, 4))
  for (let year = startYear; year <= startYear + 8; year++) {
    const iso = makeIso(year, month, day)
    if (iso && iso >= today) return iso
  }
  return null
}

function resolveDayMonth(day: number, month: number, year: string | undefined, today: string): string | null {
  return year ? makeIso(Number(year), month, day) : nextOccurrence(day, month, today)
}

/**
 * "a/b[/y]": day/month, unless that is impossible and month/day works ("1/14/2027"). Two different parts
 * both <= 12 ("3/4/2027") are ambiguous, so no date is guessed.
 */
function resolveNumeric(a: number, b: number, year: string | undefined, today: string): string | null {
  if (a === b || (a > 12 && b <= 12)) return resolveDayMonth(a, b, year, today)
  if (b > 12 && a <= 12) return resolveDayMonth(b, a, year, today)
  return null
}

/**
 * "next Friday" / "Jumat depan": only unambiguous when the weekday is a full week away (today's own weekday).
 * Sooner than that it could mean this week's or next week's, so no date is guessed.
 */
function nextWeekday(name: string, today: string): string | null {
  const target = EN_WEEKDAYS.indexOf(name.toLowerCase())
  const todayIndex = EN_WEEKDAYS.indexOf(weekdayOf(today).toLowerCase())
  return target === todayIndex ? addDays(today, 7) : null
}

/**
 * Dates found in free text, in reading order. English and Indonesian. A range "14-16 Januari" yields two
 * dates. Without a year the next occurrence on or after `today` is used. Numeric "d/m/y" is day-first; an ambiguous one ("3/4/2027") gets a null iso.
 */
export function parseDates(text: string, today: string): ParsedDate[] {
  const out: ParsedDate[] = []
  const thisYear = Number(today.slice(0, 4))
  for (const m of text.matchAll(DATE_PATTERN)) {
    const raw = m[0].trim()
    const month = (name: string) => MONTHS[name.toLowerCase()]
    // a lowercase "may" is the verb unless a year follows ("10 may 2027")
    const notMay = (word: string, year: string | undefined) => word !== 'may' || year !== undefined
    const yearOk = (year: string | undefined) => year === undefined || (Number(year) >= thisYear && Number(year) <= thisYear + MAX_YEARS_AHEAD)
    if (m[1]) {
      if (!yearOk(m[1])) continue
      out.push({ raw, iso: makeIso(Number(m[1]), Number(m[2]), Number(m[3])) })
    } else if (m[4]) {
      if (m[5] === '.' && m[7] === undefined) continue // "3.5" is a number, not a date
      if (m[4] === '24' && m[6] === '7' && m[7] === undefined) continue // "24/7" means always open
      const year = m[7] && (m[7].length === 2 ? String(2000 + Number(m[7])) : m[7])
      if (!yearOk(year || undefined)) continue
      out.push({ raw, iso: resolveNumeric(Number(m[4]), Number(m[6]), year || undefined, today) })
    } else if (m[8]) {
      if (!notMay(m[10], m[11]) || !yearOk(m[11])) continue
      const mo = month(m[10])
      const first = resolveDayMonth(Number(m[8]), mo, m[11], today)
      // the end of a range shares the month and, when none was typed, the year the start resolved to;
      // an end before the start ("28-2 Januari") would cross a month, so it is not guessed
      const year = m[11] ?? first?.slice(0, 4)
      const second = year && Number(m[9]) >= Number(m[8]) ? makeIso(Number(year), mo, Number(m[9])) : null
      out.push({ raw, iso: first }, { raw, iso: second })
    } else if (m[12]) {
      if (!notMay(m[13], m[14]) || !yearOk(m[14])) continue
      out.push({ raw, iso: resolveDayMonth(Number(m[12]), month(m[13]), m[14], today) })
    } else if (m[15]) {
      if (!notMay(m[15], m[17]) || !yearOk(m[17])) continue
      out.push({ raw, iso: resolveDayMonth(Number(m[16]), month(m[15]), m[17], today) })
    } else if (m[18]) {
      out.push({ raw, iso: nextWeekday(m[18], today) })
    } else if (m[19]) {
      out.push({ raw, iso: nextWeekday(ID_WEEKDAYS[m[19].toLowerCase()], today) })
    } else if (m[20]) {
      out.push({ raw, iso: addDays(today, 1) })
    }
  }
  return out
}

// --- Facts -----------------------------------------------------------------------------------------------

export type DateFact = {
  raw: string
  iso: string | null
  weekday: string | null
  isFirstFriday: boolean
  /** Only meaningful for an Ijen CLIMB date. A tour start date is never "closed" by this flag. */
  ijenClosedIfClimbDay: boolean
  closures: ClosureRange[]
  isPast: boolean
  leadTimeOk: boolean | null
  within14Days: boolean | null
}

function closuresOn(iso: string, snapshot: EkoSnapshot): ClosureRange[] {
  return snapshot.closures.filter((c) => c.start <= iso && iso <= c.end)
}

function isFirstFriday(iso: string): boolean {
  return weekdayOf(iso) === 'Friday' && Number(iso.slice(8, 10)) <= 7
}

function meetsLeadTime(iso: string, today: string, hours: number): boolean {
  return daysBetween(today, iso) * 24 >= hours
}

function ijenClosed(iso: string, snapshot: EkoSnapshot): boolean {
  return isFirstFriday(iso) || closuresOn(iso, snapshot).some((c) => /ijen/i.test(c.area ?? ''))
}

export function dateFacts(
  dates: ParsedDate[],
  snapshot: EkoSnapshot,
  today: string,
  opts?: { minLeadTimeHours?: number },
): DateFact[] {
  const leadHours = opts?.minLeadTimeHours ?? DEFAULT_LEAD_TIME_HOURS
  return dates.map(({ raw, iso }): DateFact => {
    if (!iso) {
      return {
        raw, iso, weekday: null, isFirstFriday: false, ijenClosedIfClimbDay: false, closures: [],
        isPast: false, leadTimeOk: null, within14Days: null,
      }
    }
    const ahead = daysBetween(today, iso)
    return {
      raw,
      iso,
      weekday: weekdayOf(iso),
      isFirstFriday: isFirstFriday(iso),
      ijenClosedIfClimbDay: ijenClosed(iso, snapshot),
      closures: closuresOn(iso, snapshot),
      isPast: ahead < 0,
      leadTimeOk: meetsLeadTime(iso, today, leadHours),
      within14Days: ahead >= 0 && ahead <= 14,
    }
  })
}

// --- Ijen climb date and alternatives --------------------------------------------------------------------

/** The day the package climbs Ijen, or null when the package has no Ijen climb. */
export function ijenClimbDate(pkg: EkoPackage, dayOneIso: string): string | null {
  return pkg.ijenDayNumber === null ? null : addDays(dayOneIso, pkg.ijenDayNumber - 1)
}

/** Nearest dates around `centerIso` (never the date itself): by distance, earlier first on a tie, max 2. */
function nearestDates(centerIso: string, accept: (iso: string) => boolean): string[] {
  const found: string[] = []
  for (let distance = 1; distance <= MAX_ALTERNATIVE_DISTANCE_DAYS; distance++) {
    for (const iso of [addDays(centerIso, -distance), addDays(centerIso, distance)]) {
      if (accept(iso)) found.push(iso)
    }
    if (found.length >= MAX_ALTERNATIVES) break
  }
  return found.slice(0, MAX_ALTERNATIVES)
}

/**
 * Alternative tour start dates when the Ijen climb of `dayOneIso` is closed. A candidate needs an open climb
 * day, the package lead time, and must not be a JVTO departure closure. A package without Ijen has none.
 */
export function alternativeStartDates(pkg: EkoPackage, dayOneIso: string, snapshot: EkoSnapshot, today: string): string[] {
  return nearestDates(dayOneIso, (start) => {
    const climb = ijenClimbDate(pkg, start)
    return (
      climb !== null &&
      !ijenClosed(climb, snapshot) &&
      meetsLeadTime(start, today, pkg.minLeadTimeHours) &&
      !closuresOn(start, snapshot).some((c) => c.scope === 'jvto')
    )
  })
}

/** Alternative Ijen climb dates when the customer named the climb date directly (no package). */
export function alternativeIjenDates(climbIso: string, snapshot: EkoSnapshot, today: string): string[] {
  return nearestDates(climbIso, (iso) => !ijenClosed(iso, snapshot) && meetsLeadTime(iso, today, DEFAULT_LEAD_TIME_HOURS))
}
