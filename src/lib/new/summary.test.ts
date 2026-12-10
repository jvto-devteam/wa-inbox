import { describe, expect, it } from 'vitest'
import { sampleSummary } from '@/components/new/__fixtures__/summary'
import { chatHref, summaryDay } from './summary'

describe('summaryDay', () => {
  it('poin per jenis (komplain dulu), satu review per percakapan; jumlah janji = antrean live (AR-04)', () => {
    const D = summaryDay(sampleSummary())!
    expect(D.points.map((p) => [p.kind, p.name, p.text])).toEqual([
      ['komplain', 'Lukas B.', 'Sopir telat 1 jam di hotel'],
      ['jemput', 'Emma R.', 'Jemput di Ketapang jam 06.00'],
      [null, 'Emma R.', 'Poin lama tanpa jenis'],
    ])
    expect(D.points[0]).toMatchObject({ conversationId: 'c2', messageId: 'm7' })
    // Review hari itu memuat 1 janji belum ditepati, tetapi angkanya mengikuti tab Janji Admin di Antrean.
    expect(D.openPromises).toBe(3)
  })

  it('status per percakapan: item antrean live menang atas review hari itu; tanpa review tidak tampil', () => {
    const D = summaryDay(sampleSummary())!
    // Emma ada di payload.conversations (aktif hari itu); Lukas hanya kandidat belum dibalas (menggantung)
    expect(D.chats.map((c) => [c.name, c.open, c.active])).toEqual([['Emma R.', true, true], ['Lukas B.', true, false]])
    const lukas = D.chats.find((c) => c.conversationId === 'c2')!
    expect(lukas.lines).toEqual(['❓ Kapan sopir datang?'])
    expect(lukas).toMatchObject({ saran: 'Minta maaf dan tawarkan jemput ulang', item: null })
    const emma = D.chats.find((c) => c.conversationId === 'c1')!
    expect(emma.lines).toEqual(['⏳ Kirim invoice'])
    // langkahBerikut kosong → rekomendasi follow-up lead
    expect(emma).toMatchObject({ saran: 'Kirim invoice hari ini', item: { id: 'i1', state: 'OPEN' } })

    const res = sampleSummary()
    res.items = { c1: { ...res.items.c1, state: 'DONE' } }
    // percakapan yang sudah selesai tidak membawa saran lama
    expect(summaryDay(res)!.chats.find((c) => c.conversationId === 'c1')!).toMatchObject({ open: false, saran: null })
  })

  it('tanpa ringkasan = null; payload rusak = tanpa poin', () => {
    expect(summaryDay({ dates: [], summary: null, items: {}, hidden: {}, openPromises: 0 })).toBeNull()
    const res = sampleSummary()
    res.summary = { ...res.summary!, payload: null, error: 'Format ringkasan tersimpan tidak dikenali. Buat ulang ringkasan ini.' }
    expect(summaryDay(res)).toMatchObject({ points: [], chats: [], error: expect.stringContaining('Buat ulang') })
  })

  it('AR-03: poin yang dinilai AI tidak penting tidak tampil; tanpa penilaian tetap tampil', () => {
    const res = sampleSummary()
    const emma = res.summary!.payload!.conversations[0]!.review!
    emma.poinPenting = [
      { teks: 'Paket Ijen 2D1N, 2 orang', jenis: 'trip', penting: false },
      { teks: 'Vegetarian, tanpa telur', jenis: 'kebutuhan', penting: true },
      'Poin lama tanpa penilaian',
    ]
    expect(summaryDay(res)!.points.filter((p) => p.name === 'Emma R.').map((p) => p.text)).toEqual(['Vegetarian, tanpa telur', 'Poin lama tanpa penilaian'])
  })

  it('AR-01/AR-02: percakapan tersaring (hidden) tidak tampil di poin maupun daftar', () => {
    const res = sampleSummary()
    res.hidden = { c2: 'NOMOR_INDONESIA' }
    const D = summaryDay(res)!
    expect(D.points.some((p) => p.conversationId === 'c2')).toBe(false)
    expect(D.chats.map((c) => c.conversationId)).toEqual(['c1'])
  })

  it('chatHref menyorot pesan bila ada', () => {
    expect(chatHref('c1')).toBe('/inbox?conversation=c1')
    expect(chatHref('c1', 'm7')).toBe('/inbox?conversation=c1&message=m7')
  })

  it('I3/I4: celah data bot dengan labelnya dan bagian Uji bot ikut ke halaman Ringkasan; yang tersaring tidak', () => {
    const res = sampleSummary()
    const p = res.summary!.payload!
    p.gaps.items = [
      { id: 'g1', conversationId: 'c1', messageId: 'm1', contactName: 'Emma R.', topic: 'ijen', reason: 'verified_no_data', label: 'Belum ada datanya', messageText: 'Is there an ATM near the homestay?' },
      // payload lama tanpa label: label dari kode alasannya
      { id: 'g2', conversationId: 'c1', messageId: null, contactName: 'Emma R.', topic: 'harga', reason: 'eko_unavailable', messageText: 'How much?' },
      { id: 'g3', conversationId: 'c2', messageId: null, contactName: 'Lukas B.', topic: 'x', reason: 'verified_no_data', label: 'Belum ada datanya', messageText: 'y' },
    ]
    p.botEval = { brain: 'verified', at: '', scoreAvg: 80, maxScore: 96, previousScoreAvg: null, passed: false, fabricatedCount: 0, revertedToLegacy: false, reasons: ['Evaluasi tidak lulus.'] }
    res.hidden = { c2: 'NOMOR_INDONESIA' }
    const D = summaryDay(res)!
    expect(D.gaps).toEqual([
      { label: 'Belum ada datanya', name: 'Emma R.', text: 'Is there an ATM near the homestay?', conversationId: 'c1', messageId: 'm1' },
      { label: 'Data ekosistem tidak terbaca', name: 'Emma R.', text: 'How much?', conversationId: 'c1', messageId: null },
    ])
    expect(D.botEval?.reasons).toEqual(['Evaluasi tidak lulus.'])
    expect(summaryDay(sampleSummary())).toMatchObject({ gaps: [], botEval: null })
  })
})
