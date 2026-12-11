import { describe, expect, it } from 'vitest'
import { enforceCustomerShortLinks, enforceDecisionShortLinks } from './customer-short-links'

describe('customer short links', () => {
  it('mengganti URL website panjang dengan short link dari daftar redirect', () => {
    expect(
      enforceCustomerShortLinks(
        'Detail: https://javavolcano-touroperator.com/tours/from-surabaya/bromo-madakaripura-ijen-3d2n.'
      )
    ).toBe('Detail: https://jvto.me/sub/bromo-ijen-3d2n.')
  })

  it('menormalkan jvto.me dan membuang URL eksternal yang tidak ada di daftar', () => {
    expect(enforceCustomerShortLinks('A http://www.jvto.me/booking B https://evil.example/path')).toBe(
      'A https://jvto.me/booking B '
    )
  })

  it('mempertahankan short link booking dinamis dan anchor', () => {
    expect(
      enforceCustomerShortLinks(
        'https://jvto.me/b/Ab3dE5fG7h dan https://javavolcano-touroperator.com/travel-guide/faq#price'
      )
    ).toBe('https://jvto.me/b/Ab3dE5fG7h dan https://jvto.me/faq#price')
  })

  it('berlaku pada jawaban AUTO dan draft SUGGEST', () => {
    const long = 'Lihat https://javavolcano-touroperator.com/travel-guide/booking-information'
    expect(enforceDecisionShortLinks({ mode: 'faq', draft: long, sourceTopic: 'booking' })).toMatchObject({
      draft: 'Lihat https://jvto.me/booking',
    })
    expect(enforceDecisionShortLinks({ mode: 'clarify', reply: long })).toMatchObject({
      reply: 'Lihat https://jvto.me/booking',
    })
  })

  it('mengganti em dash dan en dash dengan tanda minus biasa', () => {
    expect(enforceCustomerShortLinks('Private tour — no sharing. Harga Rp1–2 juta.')).toBe(
      'Private tour - no sharing. Harga Rp1 - 2 juta.'
    )
  })
})

