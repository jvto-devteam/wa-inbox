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
    '(\\d{1,2})[/.](\\d{1,2})[/.](\\d{4}|\\d{2})(?!\\d)', // 4-6   d/m/y (Indonesian/British order)
    `(\\d{1,2})${ORD}\\s*${RANGE_SEP}\\s*(\\d{1,2})${ORD}\\s+(?:of\\s+)?(${MONTH})\\b${YEAR}`, // 7-10  14-16 Januari [2027]
    `(\\d{1,2})${ORD}\\s+(?:of\\s+)?(${MONTH})\\b${YEAR}`, // 11-13 1 January [2027]
    `(${MONTH})\\s+(\\d{1,2})${ORD}(?!\\d)${YEAR}`, // 14-16 January 1[, 2027]
    `next\\s+(${EN_WEEKDAYS.join('|')})\\b`, // 17
    `(${Object.keys(ID_WEEKDAYS).join('|')})\\s+depan\\b`, // 18
    '(tomorrow|besok|today|hari\\s+ini)\\b', // 19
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

function nextWeekday(name: string, today: string): string {
  const target = EN_WEEKDAYS.indexOf(name.toLowerCase())
  for (let ahead = 1; ahead <= 7; ahead++) {
    const iso = addDays(today, ahead)
    if (EN_WEEKDAYS.indexOf(weekdayOf(iso).toLowerCase()) === target) return iso
  }
  return addDays(today, 7)
}

/**
 * Dates found in free text, in reading order. English and Indonesian. A range "14-16 Januari" yields two
 * dates. Without a year the next occurrence on or after `today` is used. "1/1/2027" is day/month/year.
 */
export function parseDates(text: string, today: string): ParsedDate[] {
  const out: ParsedDate[] = []
  for (const m of text.matchAll(DATE_PATTERN)) {
    const raw = m[0].trim()
    const month = (name: string) => MONTHS[name.toLowerCase()]
    if (m[1]) {
      out.push({ raw, iso: makeIso(Number(m[1]), Number(m[2]), Number(m[3])) })
    } else if (m[4]) {
      const year = m[6].length === 2 ? 2000 + Number(m[6]) : Number(m[6])
      out.push({ raw, iso: makeIso(year, Number(m[5]), Number(m[4])) })
    } else if (m[7]) {
      const mo = month(m[9])
      const first = resolveDayMonth(Number(m[7]), mo, m[10], today)
      // the end of a range shares the month and, when none was typed, the year the start resolved to
      const year = m[10] ?? first?.slice(0, 4)
      const second = year ? makeIso(Number(year), mo, Number(m[8])) : null
      out.push({ raw, iso: first }, { raw, iso: second })
    } else if (m[11]) {
      out.push({ raw, iso: resolveDayMonth(Number(m[11]), month(m[12]), m[13], today) })
    } else if (m[14]) {
      out.push({ raw, iso: resolveDayMonth(Number(m[15]), month(m[14]), m[16], today) })
    } else if (m[17]) {
      out.push({ raw, iso: nextWeekday(m[17], today) })
    } else if (m[18]) {
      out.push({ raw, iso: nextWeekday(ID_WEEKDAYS[m[18].toLowerCase()], today) })
    } else if (m[19]) {
      const tomorrow = /^(tomorrow|besok)$/i.test(m[19])
      out.push({ raw, iso: tomorrow ? addDays(today, 1) : today })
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
