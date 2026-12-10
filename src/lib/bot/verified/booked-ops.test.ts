import { describe, expect, it } from 'vitest'
import { bookedOpsFamily } from './booked-ops'
import type { HistoryTurn } from './intent'

// Owner decision D3 (2026-12-10): an operational message about a booking that already exists goes to staff. The inputs
// are paraphrases of the real-question test, without names, numbers or places that identify a guest.

const BOOKED: HistoryTurn[] = [{ role: 'user', content: 'Hello, about our booking (ref ABC/000/00/00) for 5 people starting next week.' }]

describe('bookedOpsFamily: operational on its own', () => {
  it.each([
    ['Hi, I am at the airport now, where is my driver?', 'driver_status'],
    ['Is the driver on the way?', 'driver_status'],
    ['Our guide has not arrived yet.', 'driver_status'],
    ['We are on the ferry now. How do we know who meets us when we arrive?', 'on_trip_now'],
    ['We have landed and are staying near the airport tonight.', 'on_trip_now'],
    ['Please pick us up tomorrow at 17:00 from our hotel.', 'pickup_now'],
    ["What time is tomorrow's pick-up?", 'pickup_now'],
    ['We paid the deposit yesterday.', 'payment_sent'],
    ['Payment sent, here is the receipt.', 'payment_sent'],
    ['I left my jacket in the car.', 'lost_item'],
    ['We lost our camera on the tour.', 'lost_item'],
    ['For the T-shirts we need sizes M and XS.', 'tshirt_size'],
    ['Could you share the photos from our trip?', 'trip_media'],
    ['Hi, any update about the videos?', 'trip_media'],
    ['Tmrw when we arrive, someone will be waiting for us at the airport, right?', 'pickup_now'],
  ])('"%s" -> %s', (text, family) => {
    expect(bookedOpsFamily(text, [])).toBe(family)
  })

  it('a size answer to an earlier T-shirt question is operational', () => {
    const history: HistoryTurn[] = [{ role: 'assistant', content: 'Which T-shirt sizes do you need?' }]
    expect(bookedOpsFamily("Thanks! We'd need an M and an XS :)", history)).toBe('tshirt_size')
    expect(bookedOpsFamily("Thanks! We'd need an M and an XS :)", [])).toBeNull()
  })
})

describe('bookedOpsFamily: operational with a booking in the conversation', () => {
  it.each([
    ['What time will the driver come?', 'driver_guide'],
    ['Can we change our hotel to a bigger one?', 'hotel_change'],
    ['Can the pick-up be at 10 instead?', 'pickup'],
  ])('"%s" after "our booking ..." -> %s', (text, family) => {
    expect(bookedOpsFamily(text, BOOKED)).toBe(family)
    expect(bookedOpsFamily(text, [])).toBeNull()
  })

  it('the booking can be stated in the message itself', () => {
    expect(bookedOpsFamily('We already booked the 3 day tour. Will the driver speak English?', [])).toBe('driver_guide')
  })

  it('a staff reply that received the payment or confirmed the booking is a booking; then a size request is operational', () => {
    const history: HistoryTurn[] = [{ role: 'assistant', content: "Hello, we've received your payment." }]
    expect(bookedOpsFamily('Can I get a M please', history)).toBe('tshirt_size')
    expect(bookedOpsFamily('Can I get a M please', [])).toBeNull()
  })

  it('a JVTO reply that mentions a Booking ID is not a booking of the customer', () => {
    const history: HistoryTurn[] = [{ role: 'assistant', content: 'Bookings run only through the website under a valid JVTO Booking ID.' }]
    expect(bookedOpsFamily('Will the driver speak English?', history)).toBeNull()
  })
})

describe('bookedOpsFamily: questions before booking are never handed off', () => {
  it.each([
    'Can the driver pick us up from the airport?',
    'Will the guide wait for us at the crater?',
    'Do you provide T-shirts?',
    'Can we pay the driver in cash?',
    'How long is the drive from the airport to the hotel?',
    'We will arrive at the airport on 5 May, can you pick us up?',
    'Is the hotel near the airport?',
    'Can we take photos at the crater?',
    'Is the ferry ticket included?',
    'What time is pick-up?',
    'Can we change the hotel to a better one?',
    'We are in Bali now and want to visit Ijen.',
    "I'm here to ask about the 3 day tour.",
    'How much is the tour for 2 people?',
    'Is there a student discount?',
    'Since we paid quite a lot for our flights, we want to see as much as possible.',
    'We arrive tomorrow, can we still book a tour for the day after?',
    'Can you send me photos of the hotel rooms?',
  ])('"%s" is not operational', (text) => {
    expect(bookedOpsFamily(text, [])).toBeNull()
  })

  it('an ad referral tag ("[Ref: ...]") or a booked hotel stay is not a booking with JVTO', () => {
    const ad: HistoryTurn[] = [{ role: 'user', content: 'Hi JVTO, I have a question about your private tours. [Ref: AbC-123]' }]
    expect(bookedOpsFamily('Pick up at the airport at 13:00, then straight to Bromo.', ad)).toBeNull()
    expect(bookedOpsFamily('We have booked our stay in Surabaya. What pick-up time would you suggest?', [])).toBeNull()
  })
})
