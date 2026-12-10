import { describe, expect, it } from 'vitest'
import { KNOWLEDGE_GAP_LABEL, KNOWLEDGE_GAP_SHORT_LABEL, knowledgeGapLabel } from './gap-labels'

// Task 11: the five reasons the verified path writes to KnowledgeGapLog.
const VERIFIED_REASONS: Array<[reason: string, long: string, short: string]> = [
  ['verified_not_offered', 'Ditanya tapi tidak ditawarkan', 'Tidak ditawarkan'],
  ['verified_claim_removed', 'Kalimat dibuang pemeriksa', 'Kalimat dibuang'],
  ['verified_minimal_reply', 'Jawaban minimal terkirim', 'Jawaban minimal'],
  ['verified_no_data', 'Belum ada datanya', 'Tanpa data'],
  ['eko_unavailable', 'Data ekosistem tidak terbaca', 'Ekosistem gagal'],
  ['verified_error', 'Jalur verified gagal, dijawab jalur lama', 'Verified gagal'],
]

describe('gap labels for the verified path', () => {
  it.each(VERIFIED_REASONS)('%s has its Indonesian label in both maps', (reason, long, short) => {
    expect(KNOWLEDGE_GAP_LABEL[reason]).toBe(long)
    expect(knowledgeGapLabel(reason)).toBe(long)
    expect(KNOWLEDGE_GAP_SHORT_LABEL[reason]).toBe(short)
  })

  it('both maps carry exactly the same reasons', () => {
    expect(Object.keys(KNOWLEDGE_GAP_SHORT_LABEL).sort()).toEqual(Object.keys(KNOWLEDGE_GAP_LABEL).sort())
  })
})
