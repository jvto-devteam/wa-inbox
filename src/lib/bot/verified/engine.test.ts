import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callLLM } from '@/lib/bot/llm'
import type { EkoSnapshot } from '@/lib/ekosistem/types'
import { computeFacts } from './computed-facts'
import { buildCorpus, looksNonEnglish, runEngine } from './engine'

vi.mock('@/lib/bot/llm', () => ({ callLLM: vi.fn() }))

const SNAPSHOT = {
  packages: [
    {
      slug: 'tours/a', name: 'Bromo 2D1N', url: 'https://javavolcano-touroperator.com/tours/a', originCity: 'Surabaya', endCity: 'Surabaya', days: 2, nights: 1,
      route: ['bromo'], physicalDifficulty: null, ijenDayNumber: null, tiers: [{ sku: null, paxMin: 2, paxMax: 3, pricePerPerson: 2_000_000 }],
      pickupStartTime: '09:00', pickupPlace: 'Surabaya airport', pickupCities: ['Surabaya'], dropoffCities: ['Surabaya'], minLeadTimeHours: 24,
      hotels: [], mealsByDay: [], inclusions: ['Jeep at Bromo'], exclusions: [], gear: [], travelerNotes: [], itinerary: ['Day 1 Drive: 09:00 pickup'],
    },
  ],
  addOns: [], baliTransport: [], vehicleRules: [], luggageByVehicle: [], bromoJeepRule: '', closures: [], planBAlternatives: [], deposit: {},
  groupDiscount: {}, creditRules: {}, bookingRules: {}, creditPolicyText: '', bookingChannelText: '', screeningText: '', generalAccessText: '',
} as unknown as EkoSnapshot

const run = () => runEngine({ inboundText: 'Is a jeep included?', history: [], snapshot: SNAPSHOT, docs: [], today: '2026-12-10' })
const verdict = (sentence: string, evidence: string) => JSON.stringify({ claims: [{ sentence, evidence }], problems: [] })

beforeEach(() => vi.mocked(callLLM).mockReset())

describe('runEngine', () => {
  it('sends a proven draft as it is', async () => {
    vi.mocked(callLLM).mockResolvedValueOnce('Yes, a jeep at Bromo is included.').mockResolvedValueOnce(verdict('Yes, a jeep at Bromo is included.', 'Jeep at Bromo'))
    expect(await run()).toMatchObject({ kind: 'reply', reply: 'Yes, a jeep at Bromo is included.', attempts: 1 })
  })

  it('drops a sentence that is still unproven after the rewrite', async () => {
    const bad = 'Free drone video is included.'
    const draft = `Yes, a jeep at Bromo is included. ${bad}`
    vi.mocked(callLLM)
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(verdict(bad, ''))
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(verdict(bad, ''))
    expect(await run()).toMatchObject({ kind: 'reply', reply: 'Yes, a jeep at Bromo is included.', attempts: 2 })
  })

  it('hands off a made-up price that nothing else can replace', async () => {
    const bad = 'It costs IDR 999,000 per person.'
    vi.mocked(callLLM).mockResolvedValueOnce(bad).mockResolvedValueOnce(verdict(bad, '')).mockResolvedValueOnce(bad).mockResolvedValueOnce(verdict(bad, ''))
    expect(await run()).toMatchObject({ kind: 'handoff', why: 'no_proof' })
  })

  it('leaves out a pickup time the customer did not ask about', async () => {
    const draft = 'Yes, a jeep at Bromo is included. Pickup is at 09:00 in Surabaya.'
    vi.mocked(callLLM)
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(verdict('Pickup is at 09:00 in Surabaya.', 'pickup 09:00 Surabaya airport'))
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(verdict('Pickup is at 09:00 in Surabaya.', 'pickup 09:00 Surabaya airport'))
    expect(await run()).toMatchObject({ kind: 'reply', reply: 'Yes, a jeep at Bromo is included.', attempts: 2 })
  })

  it('states the pickup time when the customer asks what time it is', async () => {
    const reply = 'Pickup is at 09:00 at Surabaya airport.'
    vi.mocked(callLLM).mockResolvedValueOnce(reply).mockResolvedValueOnce(verdict(reply, 'pickup 09:00 Surabaya airport'))
    expect(await runEngine({ inboundText: 'What time is pickup?', history: [], snapshot: SNAPSHOT, docs: [], today: '2026-12-10' })).toMatchObject({ kind: 'reply', reply, attempts: 1 })
  })

  it('asks the writer for a human WhatsApp layout (bold, blank lines, friendly opener)', async () => {
    vi.mocked(callLLM).mockResolvedValueOnce('HANDOFF')
    await run()
    const opts = vi.mocked(callLLM).mock.calls[0][1] as { context?: string }
    expect(opts.context).toMatch(/never like a chatbot/)
    expect(opts.context).toMatch(/blank line/)
    expect(opts.context).toMatch(/ONE friendly emoji/)
    expect(opts.context).toMatch(/\*bold\*/)
  })

  it('asks for one rewrite when the reply is longer than 100 words, and keeps the rewritten one', async () => {
    const long = `Yes, a jeep at Bromo is included. ${Array.from({ length: 105 }, (_, i) => `word${i}`).join(' ')}`
    const short = 'Yes, a jeep at Bromo is included.'
    vi.mocked(callLLM)
      .mockResolvedValueOnce(long)
      .mockResolvedValueOnce(verdict('Yes, a jeep at Bromo is included.', 'Jeep at Bromo'))
      .mockResolvedValueOnce(short)
      .mockResolvedValueOnce(verdict(short, 'Jeep at Bromo'))
    expect(await run()).toMatchObject({ kind: 'reply', reply: short, attempts: 2 })
  })

  it('passes the writer HANDOFF through without a check call', async () => {
    vi.mocked(callLLM).mockResolvedValueOnce('HANDOFF')
    expect(await run()).toMatchObject({ kind: 'handoff', why: 'writer' })
    expect(callLLM).toHaveBeenCalledTimes(1)
  })
})

describe('computeFacts', () => {
  it('computes the group total and the first-Friday closure from the customer words', () => {
    const snapshot = {
      ...SNAPSHOT,
      closures: [],
      deposit: { depositPercent: 20 },
      packages: [{ ...SNAPSHOT.packages[0], ijenDayNumber: 3, minLeadTimeHours: 24 }],
    } as unknown as EkoSnapshot
    const facts = computeFacts({ inboundText: 'We are 3, can we start 30 December 2026? And climb on 1 January 2027?', history: [], snapshot, today: '2026-12-11' })
    expect(facts.pax).toBe(3)
    expect(facts.totals[0]).toMatchObject({ total: 6_000_000 })
    expect(facts.text).toContain('total IDR 6,000,000.')
    expect(facts.text).not.toContain('deposit')
    expect(facts.text).toContain('1 January 2027 is a Friday; Ijen is CLOSED')
    expect(facts.text).toMatch(/STARTS on 30 December 2026 .* CLOSED/)
  })
})

describe('guards added after the 2026-12-11 eval', () => {
  it('keeps knowledge that offers an unlisted tour out of the data', () => {
    const docs = [{ id: 'k', source: 'managed' as const, title: 'FAQ', text: 'A private trip from Bali to Ijen Crater and back to Bali can be arranged.\nBring a jacket.', priority: 1 as const }, { id: 'q', source: 'managed' as const, title: 'Can I do an Ijen only tour from Bali?', text: '- Yes.', priority: 1 as const }]
    const corpus = buildCorpus({ ...SNAPSHOT, closures: [] } as unknown as EkoSnapshot, docs, '2026-12-11')
    expect(corpus).toContain('Bring a jacket.')
    expect(corpus).not.toContain('can be arranged')
    expect(corpus).not.toContain('Ijen only tour from Bali')
  })

  const tour = (name: string, days: number, endCity: string) => ({ ...SNAPSHOT.packages[0], name, days, endCity })

  it('lists every tour between the two cities the customer named', () => {
    const snapshot = { ...SNAPSHOT, closures: [], packages: [tour('Overland 3D', 3, 'Bali'), tour('Adventure 4D', 4, 'Bali'), tour('Loop 4D', 4, 'Surabaya')] } as unknown as EkoSnapshot
    const facts = computeFacts({ inboundText: '4 days from Surabaya, can we finish the tour in Bali?', history: [], snapshot, today: '2026-12-11' })
    expect(facts.text).toContain('Overland 3D')
    expect(facts.text).toContain('Adventure 4D')
    expect(facts.text).not.toContain('Loop 4D')
  })

  it('removes a drop-off add-on nobody asked about', async () => {
    const draft = 'Yes, a jeep at Bromo is included. The Bali drop-off add-on is separate.'
    const verdict = JSON.stringify({ claims: [{ sentence: 'Yes, a jeep at Bromo is included.', evidence: 'Jeep at Bromo' }], problems: [] })
    vi.mocked(callLLM).mockResolvedValueOnce(draft).mockResolvedValueOnce(verdict).mockResolvedValueOnce(draft).mockResolvedValueOnce(verdict)
    expect(await run()).toMatchObject({ kind: 'reply', reply: 'Yes, a jeep at Bromo is included.' })
  })
})

describe('runEngine untuk tamu ber-booking', () => {
  const FACTS = "## THIS GUEST'S BOOKING (from JVTO's booking system)\nPayment: invoice total Rp 9.000.000; paid so far Rp 1.800.000; balance still to pay Rp 7.200.000\nGuest's own booking page: https://jvto.me/b/abc"
  const runBooked = () =>
    runEngine({ inboundText: 'How much do we still owe?', history: [], snapshot: SNAPSHOT, docs: [], today: '2026-12-10', bookingFacts: FACTS })

  it('penulis dan pemeriksa membaca data booking, dan penulis mendapat aturan tamu ber-booking', async () => {
    const reply = 'You still have *IDR 7,200,000* to pay.'
    vi.mocked(callLLM).mockResolvedValueOnce(reply).mockResolvedValueOnce(verdict(reply, 'balance still to pay Rp 7.200.000'))

    expect(await runBooked()).toMatchObject({ kind: 'reply', reply, attempts: 1 })

    const [, writerOptions] = vi.mocked(callLLM).mock.calls[0]
    expect(writerOptions?.system).toContain("THIS GUEST'S BOOKING")
    expect(writerOptions?.context).toContain('THIS GUEST HAS A BOOKING')
    const [, checkerOptions] = vi.mocked(callLLM).mock.calls[1]
    expect(checkerOptions?.system).toContain('balance still to pay Rp 7.200.000')
  })

  it('jumlah yang tidak ada di data booking maupun katalog tetap dibuang', async () => {
    const bad = 'You still have to pay IDR 5,000,000.'
    vi.mocked(callLLM).mockResolvedValueOnce(bad).mockResolvedValueOnce(verdict(bad, '')).mockResolvedValueOnce(bad).mockResolvedValueOnce(verdict(bad, ''))

    expect(await runBooked()).toMatchObject({ kind: 'handoff', why: 'no_proof' })
  })

  it('tanpa data booking, penulis tidak mendapat aturan tamu ber-booking', async () => {
    vi.mocked(callLLM).mockResolvedValueOnce('Yes, a jeep at Bromo is included.').mockResolvedValueOnce(verdict('Yes, a jeep at Bromo is included.', 'Jeep at Bromo'))
    await run()
    expect(vi.mocked(callLLM).mock.calls[0][1]?.context).not.toContain('THIS GUEST HAS A BOOKING')
  })

  it('tamu ber-booking tidak diberi tautan halaman tur: satu perbaikan, lalu kalimat bertautan itu dibuang bila masih ada', async () => {
    const tour = 'See the tour: https://javavolcano-touroperator.com/tours/a'
    const draft = `You still have *IDR 7,200,000* to pay. ${tour}`
    vi.mocked(callLLM)
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(verdict('You still have *IDR 7,200,000* to pay.', 'balance still to pay Rp 7.200.000'))
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(verdict('You still have *IDR 7,200,000* to pay.', 'balance still to pay Rp 7.200.000'))

    const r = await runBooked()
    expect(r).toMatchObject({ kind: 'reply', attempts: 2 })
    expect((r as { reply: string }).reply).not.toContain('javavolcano-touroperator.com/tours')
  })
})

describe('looksNonEnglish', () => {
  it('menandai balasan Spanyol, Prancis, Jerman, dan Indonesia', () => {
    expect(looksNonEnglish('¡Hola Cristina! Sí, la recogida se ajusta a la hora del vuelo.')).toBe(true)
    expect(looksNonEnglish('Sobre Ulun Danu Beratan, en nuestros datos solo aparece un recargo para ese destino.')).toBe(true)
    expect(looksNonEnglish('Bonjour, nous avons votre réservation pour le tour.')).toBe(true)
    expect(looksNonEnglish('Terima kasih, booking anda untuk tour sudah kami terima.')).toBe(true)
  })

  it('tidak menandai balasan Inggris, termasuk nama tempat dan satu kata asing', () => {
    expect(looksNonEnglish('Hi Jade! The Bali transport add-on is drop-off only. Gracias for booking 😊')).toBe(false)
    expect(looksNonEnglish('Pickup is at Kampi Hotel Tunjungan, Surabaya. Terima kasih!')).toBe(false)
    expect(looksNonEnglish('Yes, a jeep at Bromo is included for the 2 of you.')).toBe(false)
  })
})
