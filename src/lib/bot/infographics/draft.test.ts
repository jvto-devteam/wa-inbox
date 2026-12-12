/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { bookingForInfographics, chooseInfographicForDraft, draftInfographicView, readStoredInfographic } from './draft'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

beforeEach(() => {
  mockReset(mockPrisma)
  vi.unstubAllEnvs()
})

describe('bookingForInfographics', () => {
  it('tanpa booking dan tanpa saluran = calon tamu (null)', () => {
    expect(bookingForInfographics({ orderChannel: null, bookingData: null })).toBeNull()
  })
  it('membaca saluran, jumlah tamu, dan hotel dari booking', () => {
    expect(
      bookingForInfographics({
        orderChannel: null,
        bookingData: { orderChannel: 'KLOOK', total_pax: 4, hotels: [{ hotel: 'Baratha Hotel' }, { night: 2 }] },
      })
    ).toEqual({ orderChannel: 'KLOOK', totalPax: 4, hotels: ['Baratha Hotel'] })
  })
  it('kolom orderChannel percakapan didahulukan dari isi booking', () => {
    expect(bookingForInfographics({ orderChannel: 'JVTO', bookingData: { orderChannel: 'KLOOK' } })?.orderChannel).toBe('JVTO')
  })
})

describe('readStoredInfographic', () => {
  it('membaca pilihan yang tersimpan', () => {
    expect(readStoredInfographic({ mode: 'faq', infographic: { id: 'a', reason: 'b', dismissed: true } })).toEqual({ id: 'a', reason: 'b', dismissed: true })
  })
  it.each([null, {}, { infographic: 'x' }, { infographic: { id: 1, reason: 'b' } }])('bentuk tak valid -> null: %j', (value) => {
    expect(readStoredInfographic(value)).toBeNull()
  })
})

describe('draftInfographicView', () => {
  it('id yang tidak ada di pustaka -> null', () => expect(draftInfographicView({ id: 'tidak-ada', reason: 'x' })).toBeNull())
  it('membangun tampilan lengkap dengan alamat gambar', () => {
    vi.stubEnv('APP_BASE_URL', 'https://inbox.example')
    expect(draftInfographicView({ id: 'destination-ijen-jvto', reason: 'cocok jelas' })).toMatchObject({
      id: 'destination-ijen-jvto',
      url: 'https://inbox.example/infografik/destination-ijen-jvto.jpg',
      dismissed: false,
    })
  })
})

describe('chooseInfographicForDraft', () => {
  it('saklar mati: tidak menyentuh DB sama sekali', async () => {
    expect(await chooseInfographicForDraft('c1', 'How high is Ijen?')).toBeNull()
    expect(mockPrisma.conversation.findUnique).not.toHaveBeenCalled()
  })
})
