// The guest's own booking, written as plain lines for the verified engine (writer, checker and code checks all read the
// same text). Only what a guest may be told: no profit, expense, invoice links, email or phone. Money is written as
// "Rp 1.800.000" so the amount check knows it is a real figure; a field the booking system left empty is said to be
// empty, so the writer never fills the gap with a guess.

import type { BookingData } from '@/lib/booking/client'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function ymd(value: unknown): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''))
  if (!m) return null
  const month = MONTHS[Number(m[2]) - 1]
  return month ? `${Number(m[3])} ${month} ${m[1]}` : null
}

function rupiah(value: unknown): string | null {
  const n = Number(value)
  if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return null
  return `Rp ${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function names(list: unknown): string[] {
  return Array.isArray(list) ? list.flatMap((x) => (isRecord(x) && text(x.name) ? [text(x.name) as string] : [])) : []
}

export function buildBookingFacts(booking: BookingData, opts: { portalLink?: string | null; routeLegFacts?: string[] } = {}): string {
  const lines: string[] = ["## THIS GUEST'S BOOKING (from JVTO's booking system; true for THIS guest's own trip only)"]

  lines.push(`Booking: ${text(booking.id) ?? text(booking.booking_number) ?? '-'}${text(booking.orderChannel) ? `, booked through ${text(booking.orderChannel)}` : ''}`)
  if (text(booking.guest)) lines.push(`Name on the booking: ${text(booking.guest)}`)
  if (text(booking.package)) lines.push(`Package: ${text(booking.package)}${text(booking.duration) ? ` (${text(booking.duration)})` : ''}`)
  const start = ymd(booking.date?.start_ymd)
  const end = ymd(booking.date?.end_ymd)
  if (start || end) lines.push(`Trip dates: ${start ?? '-'} to ${end ?? '-'}`)
  if (typeof booking.total_pax === 'number') lines.push(`Number of guests: ${booking.total_pax}`)

  for (const day of booking.itinerary ?? []) {
    const title = text(day.itinerary) ?? text(day.activity)
    if (title) lines.push(`Day ${day.day ?? '?'}${ymd(day.date) ? ` (${text(day.date)})` : ''}: ${title}`)
  }

  for (const h of booking.hotels ?? []) {
    const rooms = (h.rooms ?? []).map((r) => `${r.quantity ?? 1} x ${r.roomName ?? 'room'}`).join(', ')
    const meals = (h.meals ?? []).join(', ')
    if (text(h.hotel)) lines.push(`Hotel, night ${h.day ?? '?'}${text(h.checkIn) ? ` (check-in ${text(h.checkIn)})` : ''}: ${text(h.hotel)}${rooms ? `, ${rooms}` : ''}${meals ? `, meals: ${meals}` : ''}`)
  }
  if (!(booking.hotels ?? []).some((h) => text(h.hotel))) lines.push('Hotels: none listed in the booking (the guest may be using their own).')

  const pickup = booking.pickup
  const dropoff = booking.dropoff
  const pickupParts = [text(pickup?.meeting_point_value), text(pickup?.meeting_point), text(pickup?.text), text(pickup?.pickup_time) ? `time ${text(pickup?.pickup_time)}` : null].filter(Boolean)
  const dropParts = [text(dropoff?.drop_point_value), text(dropoff?.drop_point), text(dropoff?.text), text(dropoff?.drop_time) ? `time ${text(dropoff?.drop_time)}` : null].filter(Boolean)
  lines.push(pickupParts.length ? `Pickup in the booking: ${pickupParts.join(', ')}` : 'Pickup point and time: not set in the booking yet.')
  lines.push(dropParts.length ? `Drop-off in the booking: ${dropParts.join(', ')}` : 'Drop-off point and time: not set in the booking yet.')

  const total = rupiah(booking.financial?.invoice?.total)
  const paid = rupiah(booking.financial?.payment)
  const balance = rupiah(booking.financial?.balance)
  if (total || paid || balance) lines.push(`Payment: invoice total ${total ?? '-'}; paid so far ${paid ?? '-'}; balance still to pay ${balance ?? '-'}`)

  const guides = names(booking.guides)
  const drivers = names(booking.drivers)
  lines.push(guides.length || drivers.length ? `Crew: ${[...guides.map((n) => `guide ${n}`), ...drivers.map((n) => `driver ${n}`)].join(', ')}` : 'Driver and guide: not assigned yet.')
  if (text(booking.tshirtSize)) lines.push(`T-shirt size: ${text(booking.tshirtSize)}`)
  if (opts.portalLink) lines.push(`Guest's own booking page: ${opts.portalLink}`)

  // Overrides the general screening text for this one channel (owner, 2026-08-06).
  if (String(booking.orderChannel ?? '').toUpperCase() === 'KLOOK')
    lines.push('KLOOK booking: the Ijen health screening is NOT included for this guest. They pay Rp 35.000 per person for it at their hotel, examined by a licensed medical officer, and a JVTO crew member accompanies them.')

  for (const leg of opts.routeLegFacts ?? []) lines.push(`Travel time (approximate): ${leg}`)
  return lines.join('\n')
}
