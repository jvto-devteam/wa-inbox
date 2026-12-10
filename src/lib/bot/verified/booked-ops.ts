// Operational messages from guests who already booked (owner decision D3, 2026-12-10). Mode 3 answers a guest whose phone
// matches a booking; a booked guest on another number, or with a Klook booking, still reaches the verified path. When the
// message is clearly about running a booking that exists (the driver, tomorrow's pick-up, a payment sent, a lost item,
// T-shirt sizes, trip photos, "we are at the airport now"), the verified turn hands it to staff instead of answering.
// Code only, and conservative: a question asked before booking must never be handed off.

import type { HistoryTurn } from './intent'

const WHEN_NOW = String.raw`(?:tomorrow|tmrw|tmr|tomorow|today|tonight|this (?:morning|afternoon|evening))`
const PLACE_NOW = String.raw`(?:airport|hotel|lobby|homestay|ferry|harbou?r|port|station|meeting point)`
const DATE_AHEAD = String.raw`(?:on|in)\s+(?:\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)`

/** Families that are about an existing booking by themselves: nobody asks them before booking. */
const ON_THEIR_OWN: ReadonlyArray<[string, RegExp]> = [
  [
    'driver_status',
    /\bwhere(?:['’]s|\s+is)\s+(?:the|our|my)\s+(?:driver|guide)\b|\bfind\s+(?:my|our)\s+driver\b|\b(?:driver|guide)\b[^.?!\n]{0,30}\b(?:on\s+(?:the|his|her)\s+way|here\s+yet|not\s+here|has(?:n['’]t|\s+not)\s+(?:arrived|come)|is\s+late|running\s+late)\b/i,
  ],
  [
    'pickup_now',
    new RegExp(
      String.raw`\bpick(?:ing)?[\s-]?(?:(?:us|me)\s+)?up\b[^.?!\n]{0,40}\b${WHEN_NOW}\b|\b${WHEN_NOW}(?:['’]s)?\b[^.?!\n]{0,30}\bpick[\s-]?up\b|\b${WHEN_NOW}\b[^.?!\n]{0,60}\b(?:waiting for (?:us|me)|wait for (?:us|me)|meet(?:s|ing)? (?:us|me))\b`,
      'i',
    ),
  ],
  [
    'payment_sent',
    // "we paid the deposit", "I've already paid", never "we paid a lot for our flights".
    /\b(?:i|we)(?:['’]ve|\s+have)?\s+(?:just|already)\s+(?:paid|transferred)\b|\b(?:i|we)(?:['’]ve|\s+have)?\s+(?:paid|transferred)\s+(?:the\s+|our\s+|my\s+)?(?:deposit|balance|full|in\s+full|invoice|booking|tour|it|already|yesterday|today|via|by|with|through)\b|\b(?:i|we)(?:['’]ve|\s+have)?\s+(?:just\s+|already\s+)?sent\s+(?:you\s+)?(?:the\s+)?(?:payment|money|deposit|balance|transfer)\b|\bpayment\s+(?:is\s+|has\s+been\s+)?(?:sent|done|made|completed|transferred)\b|\b(?:receipt|proof\s+of\s+(?:payment|transfer)|transfer\s+slip)\b/i,
  ],
  [
    'lost_item',
    /\b(?:lost|left|forgot(?:ten)?)\b[^.?!\n]{0,40}\b(?:in|at)\s+(?:the|your)\s+(?:car|vehicle|van|jeep|bus|hotel|homestay)\b|\blost\s+(?:my|our)\s+(?:phone|bag|wallet|passport|jacket|camera|glasses|sunglasses|hat|charger|keys?)\b/i,
  ],
  ['tshirt_size', /\bt-?shirts?\b[^.?!\n]{0,40}\bsizes?\b|\bsizes?\b[^.?!\n]{0,20}\bt-?shirts?\b|\bt-?shirts?\b[^.?!\n]{0,40}\b(?:XXS|XS|XL|XXL)\b/i],
  [
    'trip_media',
    /\b(?:photos?|pictures?|pics|videos?|footage)\b[^.?!\n]{0,30}\b(?:from|of)\s+(?:our|my)\s+(?:trip|tour|hike|climb|day)\b|\b(?:update|news)\b[^.?!\n]{0,20}\b(?:the|our|my)\s+(?:photos?|pictures?|videos?|footage)\b/i,
  ],
  [
    'on_trip_now',
    new RegExp(
      String.raw`\b(?:we(?:['’]re|\s+are)|i(?:['’]m|\s+am))\s+(?:now\s+|already\s+|just\s+)?(?:at|in|on)\s+(?:the\s+)?${PLACE_NOW}\b(?![^.?!\n]{0,30}\b${DATE_AHEAD})|\b(?:we|i)\s+(?:have\s+|just\s+)?landed\b`,
      'i',
    ),
  ],
]

/** Families that are operational only once a booking exists ("what time will the driver come?"). */
const WITH_A_BOOKING: ReadonlyArray<[string, RegExp]> = [
  // "Can I get a M please": a T-shirt size, case-sensitive so "a m" in a sentence is not one.
  ['tshirt_size', /\b(?:get|need|want|take|have)\s+(?:an?\s+|size\s+)?(?:XXS|XS|S|M|L|XL|XXL)\b/],
  ['driver_guide', /\b(?:driver|guide)\b/i],
  ['hotel_change', /\b(?:change|switch|move|upgrade)\b[^.?!\n]{0,25}\bhotels?\b|\bhotels?\b[^.?!\n]{0,20}\b(?:change|switch)\b/i],
  ['pickup', /\bpick[\s-]?up\b|\bpick\s+(?:us|me)\s+up\b/i],
]

// The customer's own words that a booking exists. A JVTO reply never counts ("a valid JVTO Booking ID" is policy text), nor
// an ad referral tag ("[Ref: ...]"), nor a hotel or flight the customer booked themselves.
const BOOKING_CONTEXT =
  /\b(?:our|my)\s+(?:booking|reservation)\b|\bbooking\s+(?:id|number|no\.?|code|ref\w*)\b|\b(?:we|i)(?:['’]ve|\s+have)?\s+(?:already\s+)?booked\b(?!\s+(?:(?:our|my|a|the)\s+)?(?:own\s+)?(?:stay|hotels?|flights?|rooms?|accommodation|trains?|tickets?))|\bbooked\s+(?:on|via|through|with)\b|\be-?voucher\b/i

// A JVTO staff reply that says a booking exists. Never the bot's own wording: it states no payment or confirmation.
const STAFF_BOOKING_CONTEXT =
  /\bwe(?:['’]ve|\s+have)\s+received\s+your\s+(?:payment|deposit|balance|transfer)\b|\byour\s+booking\s+(?:is|has\s+been)\s+confirmed\b|\byour\s+e-?voucher\b/i

const SIZE_ANSWER = /\b(?:XXS|XS|XL|XXL|S|M|L)\b/

/**
 * The family of an operational message about an existing booking, or null. `history` is the recent conversation: a
 * booking exists when the customer says so, or a staff reply received the payment or confirmed the booking; a JVTO
 * question about T-shirt sizes makes a bare size answer ("an M and an XS") operational.
 */
export function bookedOpsFamily(text: string, history: HistoryTurn[]): string | null {
  for (const [family, re] of ON_THEIR_OWN) if (re.test(text)) return family
  if (SIZE_ANSWER.test(text) && history.slice(-4).some((h) => /\bt-?shirts?\b/i.test(h.content) && /\bsizes?\b/i.test(h.content))) return 'tshirt_size'
  const booked =
    BOOKING_CONTEXT.test(text) ||
    history.some((h) => (h.role === 'user' ? BOOKING_CONTEXT : STAFF_BOOKING_CONTEXT).test(h.content))
  if (!booked) return null
  for (const [family, re] of WITH_A_BOOKING) if (re.test(text)) return family
  return null
}
