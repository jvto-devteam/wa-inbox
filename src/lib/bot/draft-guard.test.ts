import { describe, expect, it } from 'vitest'
import { findViolations, guardReply } from './draft-guard'

describe('guardReply', () => {
  it('membuang janji tindak lanjut dan "we can arrange"', () => {
    const text = 'Hi! The tour is private.\nLet me check the exact fit with our operations team and get back to you shortly!\nYes, we can arrange a stop in Malang.\nDetails: https://jvto.me/b/x'
    const r = guardReply(text, 'can we stop in Malang?')
    expect(r.text).toBe('Hi! The tour is private.\nDetails: https://jvto.me/b/x')
    expect(r.removed.map((v) => v.kind)).toEqual(['promise', 'promise'])
  })

  it('membuang jam yang tidak ditanya, mempertahankannya bila tamu bertanya atau menulis jam', () => {
    const reply = 'Hi Zoë! Pickup is at 12:00 in Surabaya. The tour is private.'
    expect(guardReply(reply, 'Is it a shared tour?').text).toBe('Hi Zoë! The tour is private.')
    expect(guardReply(reply, 'What time is pickup?').removed).toEqual([])
    expect(guardReply(reply, 'I land at 9am').removed).toEqual([])
  })

  it('membuang peringatan fisik yang tidak ditanya, tapi menjawabnya bila ditanya', () => {
    const reply = 'Hi! It is a private tour. The tour is rated strenuous.'
    expect(guardReply(reply, 'Is it private?').text).toBe('Hi! It is a private tour.')
    expect(guardReply(reply, 'How hard is it?').removed).toEqual([])
  })

  it('kalau semua kalimat isi kena, teks asli dipertahankan dan dicatat', () => {
    const text = 'Hi! Let me check that with our team and get back to you.'
    const r = guardReply(text, 'hello there')
    expect(r).toMatchObject({ text, keptOriginal: true })
    expect(r.removed).toHaveLength(1)
  })

  it('kalimat bersih dan tanda janji biasa tidak disentuh', () => {
    const text = 'Hi Tom! Got it, *Jalan Melati No.20* is noted as your pickup address 😊\nWe\'ll see you at the arrivals hall.'
    expect(guardReply(text, 'my address is Jalan Melati').text).toBe(text)
  })

  it('findViolations melaporkan tanpa mengubah teks', () => {
    expect(findViolations('Hi! We will get back to you.\nIt is 12:00 sharp.', 'hello').map((v) => v.kind)).toEqual(['promise', 'uninvited_time'])
  })
})
