import { describe, expect, it } from 'vitest'
import { loadInfographics } from './library'
import { selectInfographic, type InfographicBooking } from './select'

const entries = loadInfographics()
const pick = (text: string, booking: InfographicBooking = null) => selectInfographic(text, booking, entries)
const id = (text: string, booking: InfographicBooking = null) => pick(text, booking).pick?.id ?? null

const klook: InfographicBooking = { orderChannel: 'KLOOK' }
const jvto: InfographicBooking = { orderChannel: 'JVTO' }

describe('pustaka infografik', () => {
  it('memuat seluruh manifest dan semuanya lolos skema', () => {
    expect(entries).toHaveLength(25)
    expect(entries.every((e) => e.status === 'siap')).toBe(true)
  })

  describe('gerbang pesan', () => {
    it.each([
      'Hello, thanks a lot!',
      'ok',
      'I am very disappointed, the driver was late and I want a refund',
      'Can you give a discount for the Ijen tour?',
      'I already paid the deposit, how high is Ijen?',
    ])('tanpa gambar: %s', (text) => {
      expect(id(text, jvto)).toBeNull()
    })
  })

  describe('saluran', () => {
    it('Klook mendapat gambar Ijen versi Klook', () => expect(id('How high is Ijen?', klook)).toBe('destination-ijen-klook'))
    it('JVTO mendapat gambar Ijen versi JVTO', () => expect(id('How high is Ijen?', jvto)).toBe('destination-ijen-jvto'))
    it('tanpa booking = calon tamu JVTO', () => expect(id('How high is Ijen?')).toBe('destination-ijen-jvto'))
    it('ada booking tetapi saluran tak dikenal: hanya gambar SEMUA', () => {
      expect(id('How high is Ijen?', { orderChannel: null, totalPax: 2 })).toBeNull()
      expect(id('How cold is it at Bromo sunrise?', { orderChannel: null })).toBe('destination-bromo-sunrise-semua')
    })
    it('gambar SEMUA tetap boleh untuk calon tamu', () => expect(id('How cold is it at Bromo sunrise?')).toBe('destination-bromo-sunrise-semua'))
    it('kaos dan cara booking tidak pernah ke Klook', () => {
      expect(id('What T-shirt size should I choose?', klook)).toBeNull()
      expect(id('How do I book a tour?', klook)).toBeNull()
    })
    it('cara booking hanya untuk yang belum booking', () => {
      expect(id('How do I book a tour?', null)).toBe('how-to-book-jvto') // calon tamu
      expect(id('How do I book a tour?', jvto)).toBeNull() // sudah punya booking
    })
  })

  describe('topik', () => {
    it('surat sehat Ijen untuk tamu JVTO memakai gambar medical check', () => {
      expect(id('Do I need a health check for Ijen?', jvto)).toBe('ijen-health-check-jvto')
    })
    it('surat sehat Ijen untuk tamu Klook memakai gambar Ijen Klook', () => {
      expect(id('Do I need a health certificate for Ijen?', klook)).toBe('destination-ijen-klook')
    })
    it('apa yang dipakai/dibawa -> gambar bawaan, bukan gambar destinasi', () => {
      expect(id('What should I wear for Bromo? It is cold', jvto)).toBe('what-to-bring-semua')
    })
    it('jeep Bromo', () => expect(id('Is the Bromo jeep private?', jvto)).toBe('vehicle-jeep-bromo-semua'))
    it('cara menemukan sopir -> penjemputan, bukan kendaraan', () => {
      expect(id('How will we find the driver at the airport?', jvto)).toBe('pickup-jemputan-semua')
    })
  })

  describe('lebih dari satu maksud = tanpa gambar', () => {
    it('Ijen sulit + bawa apa', () => expect(id('How hard is Ijen and what should I pack?', jvto)).toBeNull())
    it('mobil + hotel', () => {
      const b: InfographicBooking = { orderChannel: 'JVTO', hotels: ['Riverside Homestay'] }
      expect(id('What car will we get and where do we stay in Bondowoso?', b)).toBeNull()
    })
  })

  describe('kendaraan menurut jumlah tamu', () => {
    it('belum booking -> ringkasan', () => expect(id('What car will we get?')).toBe('vehicles-overview-semua'))
    it.each([
      [2, 'vehicle-mpv-semua'],
      [3, 'vehicle-mpv-semua'],
      [4, 'vehicle-hiace-semua'],
      [9, 'vehicle-hiace-semua'],
      [10, 'vehicles-overview-semua'],
      [11, 'vehicles-overview-semua'],
      [14, 'vehicle-hiace-semua'],
      [20, 'vehicles-overview-semua'],
    ])('%i tamu -> %s', (totalPax, expected) => {
      expect(id('What vehicle will we use?', { orderChannel: 'JVTO', totalPax })).toBe(expected)
    })
  })

  describe('hotel hanya dari booking', () => {
    const b: InfographicBooking = { orderChannel: 'JVTO', hotels: ['Riverside Homestay', 'Joglo Kecombrang Bromo'] }
    it('menyebut lokasi -> hotel di lokasi itu', () => {
      expect(id('Where do we stay in Bondowoso?', b)).toBe('hotel-riverside-jvto')
      expect(id('Where do we stay near Bromo?', b)).toBe('hotel-joglo-kecombrang-semua')
    })
    it('tanpa lokasi dan hotel lebih dari satu -> tanpa gambar', () => expect(id('Where will we stay?', b)).toBeNull())
    it('tanpa lokasi dan satu hotel -> hotel itu', () => {
      expect(id('Where will we stay?', { orderChannel: 'JVTO', hotels: ['Doho Homestay'] })).toBe('hotel-doho-semua')
    })
    it('hotel tidak ada di booking -> tanpa gambar', () => expect(id('Where do we stay in Malang?', b)).toBeNull())
    it('belum booking -> tanpa gambar hotel', () => expect(id('Where do we stay in Bondowoso?')).toBeNull())
    it('add-on transport Bali: gambar add-on, bukan ringkasan kendaraan', () => {
      const jade =
        'Hi, ok perfect thank you! We are doing the booking now for 16th to 18th April but I cannot see where I can add the private transport option from our hotel to the port and from the port to our hotel. So I clicked on Transport to Kuta as our hotel is located in Kuta. Is that ok ?'
      expect(id(jade, { orderChannel: 'JVTO', hotels: [] })).toBe('bali-transport-addon-semua')
      expect(id('Can I add transport to my hotel in Bali after the tour?', null)).toBe('bali-transport-addon-semua')
      expect(id('What vehicles do you have?', null)).toBe('vehicles-overview-semua')
    })
    it('tamu ber-booking dengan hotel Bromo/Ijen: pertanyaan transport Bali tetap mendapat gambar add-on (bukan ambigu dengan gambar hotel)', () => {
      const jade =
        'I cannot see where I can add the private transport option from our hotel to the port and from the port to our hotel. So I clicked on Transport to Kuta as our hotel is located in Kuta. Is that ok ?'
      const booked: InfographicBooking = { orderChannel: 'JVTO', totalPax: 2, hotels: ['Joglo Kecombrang Bromo', 'Riverside Homestay'] }
      expect(id(jade, booked)).toBe('bali-transport-addon-semua')
      expect(id('Where will we stay?', booked)).toBeNull() // tetap ambigu: dua hotel
    })
    it('add-on transport: pertanyaan harga tidak diberi gambar yang tanpa harga', () => {
      expect(id('How much is the transport add-on to Kuta?', null)).toBeNull()
    })
    it('pesan dengan dua pertanyaan atau lebih tidak diberi gambar (satu gambar hanya satu poin)', () => {
      expect(id('Any spa you recommend? And do you rent water shoes for Tumpak Sewu waterfall?', null)).toBeNull()
    })
    it('Riverside tidak pernah ke Klook, Baratha hanya untuk Klook', () => {
      const bk: InfographicBooking = { orderChannel: 'KLOOK', hotels: ['Riverside Homestay', 'Baratha Hotel'] }
      expect(id('Where do we stay in Bondowoso?', bk)).toBe('hotel-baratha-klook')
    })
  })
})
