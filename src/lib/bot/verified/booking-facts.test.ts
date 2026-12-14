import { describe, expect, it } from 'vitest'
import type { BookingData } from '@/lib/booking/client'
import { extractRupiahAmounts } from '@/lib/bot/reply-verifier'
import { buildBookingFacts } from './booking-facts'

const JADE: BookingData = {
  id: 'JVTO-3992',
  guest: 'Jade Marie Banella',
  package: '3 Day Bromo & Ijen Volcano Discovery from Bali',
  duration: '3D 2N',
  orderChannel: 'JVTO',
  total_pax: 2,
  date: { start_ymd: '2027-04-16', end_ymd: '2027-04-18' },
  itinerary: [{ day: '1', date: '16 Apr 2027', itinerary: 'Bali to East Java' }],
  hotels: [{ day: '1', hotel: 'Joglo Kecombrang Bromo', checkIn: '16 Apr 2027', rooms: [{ roomName: 'Double', quantity: 1 }], meals: ['Breakfast'] }],
  pickup: {},
  dropoff: {},
  financial: { invoice: { total: 9000000, invoiceLink: ['https://legacy.jvto.me/backoffice/invoice/view-invoice/3992'] }, payment: 1800000, balance: 7200000, profit: 3827500 } as BookingData['financial'],
  guides: [],
  drivers: [],
  guestDetails: { email: 'jade@example.com', phone: '+33 612345678' },
}

describe('buildBookingFacts', () => {
  const text = buildBookingFacts(JADE, { portalLink: 'https://jvto.me/b/abc' })

  it('memuat paket, tanggal, jumlah tamu, hotel, dan tautan halaman booking tamu', () => {
    expect(text).toContain('Package: 3 Day Bromo & Ijen Volcano Discovery from Bali (3D 2N)')
    expect(text).toContain('Trip dates: 16 April 2027 to 18 April 2027')
    expect(text).toContain('Number of guests: 2')
    expect(text).toContain('Hotel, night 1 (check-in 16 Apr 2027): Joglo Kecombrang Bromo, 1 x Double, meals: Breakfast')
    expect(text).toContain('https://jvto.me/b/abc')
  })

  it('menulis rupiah sebagai angka yang dikenali pemeriksa jumlah', () => {
    expect(extractRupiahAmounts(text)).toEqual(expect.arrayContaining([9_000_000, 1_800_000, 7_200_000]))
  })

  it('menyatakan kolom kosong sebagai belum diisi, bukan membiarkan penulis menebak', () => {
    expect(text).toContain('Pickup point and time: not set in the booking yet.')
    expect(text).toContain('Drop-off point and time: not set in the booking yet.')
    expect(text).toContain('Driver and guide: not assigned yet.')
  })

  it('tidak membocorkan laba, tautan invoice, email, atau telepon', () => {
    expect(text).not.toMatch(/3827500|3\.827\.500|profit|invoice\/view|jade@example|612345678/i)
  })

  it('menyebut titik jemput dan awak bila terisi', () => {
    const t = buildBookingFacts({ ...JADE, pickup: { meeting_point_value: 'Hotel Santika Kuta', pickup_time: '07:00' }, drivers: [{ name: 'Budi' }] })
    expect(t).toContain('Pickup in the booking: Hotel Santika Kuta, time 07:00')
    expect(t).toContain('Crew: driver Budi')
  })

  it('booking Klook membawa pengecualian skrining kesehatan Ijen', () => {
    expect(buildBookingFacts({ ...JADE, orderChannel: 'KLOOK' })).toContain('Ijen health screening is NOT included')
    expect(text).not.toContain('KLOOK booking')
  })
})
