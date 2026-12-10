// Label knowledge-gap yang dibagi antara MessageBubble (bubble balasan bot), FixAnswerPanel,
// dan MessageDraftCard (Task 5). Dipindah ke sini supaya ketiganya memakai kalimat yang SAMA
// PERSIS -- sebelumnya MessageBubble dan FixAnswerPanel masing-masing menyimpan salinannya
// sendiri, dan MessageDraftCard butuh salinan ketiga tanpa file ini akan jadi salinan keempat.
// Tanpa dependensi lain: aman diimpor dari komponen client mana pun.

export const KNOWLEDGE_GAP_LABEL: Record<string, string> = {
  no_facts_resolved: 'Tidak ada fakta knowledge untuk pertanyaan ini',
  verification_failed: 'Jawaban gagal diverifikasi terhadap knowledge',
  reply_unsourced: 'Ada jawaban yang tidak punya knowledge',
  reply_deferred_knowledge: 'Ada bagian jawaban yang belum punya knowledge',
  // Jalur verified (Task 11, spec §5.9).
  verified_not_offered: 'Ditanya tapi tidak ditawarkan',
  verified_claim_removed: 'Kalimat dibuang pemeriksa',
  verified_minimal_reply: 'Jawaban minimal terkirim',
  verified_no_data: 'Belum ada datanya',
  verified_booked_ops: 'Tamu sudah booking: pesan operasional diserahkan ke staf',
  eko_unavailable: 'Data ekosistem tidak terbaca',
  verified_error: 'Jalur verified gagal, dijawab jalur lama',
}

/** Versi pendek untuk daftar dan lencana; urutannya juga urutan opsi saringan. */
export const KNOWLEDGE_GAP_SHORT_LABEL: Record<string, string> = {
  no_facts_resolved: 'Tidak ada fakta',
  verification_failed: 'Gagal verifikasi',
  reply_unsourced: 'Jawaban tanpa sumber',
  reply_deferred_knowledge: 'Butuh knowledge tambahan',
  verified_not_offered: 'Tidak ditawarkan',
  verified_claim_removed: 'Kalimat dibuang',
  verified_minimal_reply: 'Jawaban minimal',
  verified_no_data: 'Tanpa data',
  verified_booked_ops: 'Operasional booking',
  eko_unavailable: 'Ekosistem gagal',
  verified_error: 'Verified gagal',
}

export function knowledgeGapLabel(reason: string): string {
  return KNOWLEDGE_GAP_LABEL[reason] ?? 'Ada gap knowledge pada jawaban ini'
}
