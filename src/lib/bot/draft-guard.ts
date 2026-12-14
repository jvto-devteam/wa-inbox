/**
 * Penjaga terakhir untuk teks draf (Suggest), semua jalur (verified, booking_context, FAQ lama).
 * Murni kode, tanpa model: membuang KALIMAT yang melanggar aturan pasti, sebelum draf tampil.
 * Aturan yang dijaga:
 *  - janji tindak lanjut / "yes we can" tanpa data ("let me check", "get back to you", "pass to our team", "we can arrange")
 *  - jam yang tidak ditanya dan tidak ditulis tamu (jam jemput/antar adalah preferensi tamu)
 *  - peringatan kesulitan fisik yang tidak ditanya
 * Kalau semua kalimat isi kena, teks asli dipertahankan (staf tetap yang memutuskan) dan itu dicatat.
 */

export type GuardKind = 'promise' | 'uninvited_time' | 'uninvited_warning'
export type Violation = { kind: GuardKind; sentence: string }
export type GuardResult = { text: string; removed: Violation[]; keptOriginal: boolean }

const PROMISE = [
  /\b(?:let me|i(?:'|’)ll|i will|we(?:'|’)ll|we will|our team will|the team will)\s+(?:\w+\s+){0,2}?(?:check|confirm|get back|follow up|pass|arrang\w*|updat\w*|look into|find out|ask|forward|inform|notify|come back|reach out)\b/i,
  /\bwe(?:'|’)ll take care of (?:it|that|this)\b/i,
  /\b(?:is|are|be|will be)\s+arranged\s+(?:with|by)\s+(?:our|the)\s+team\b/i,
  /\bget(?:ting)? back to you\b/i,
  /\bpass(?:ed)?\s+(?:this|that|it|the \w+)[^.!?\n]*\bto (?:our|the) team\b/i,
  /\b(?:yes,?\s+)?we can (?:arrange|organi[sz]e)\b/i,
]
const TIME = /\b\d{1,2}[:.]\d{2}\b(?![.,]\d)/
const TIME_ASKED = /pick.?up|drop.?off|early|earlier|late|later|morning|afternoon|evening|reschedul|what time|which time|how early|how late|\btimes?\b|\bjam\b|schedule|itinerary|day.?by.?day|timetable|depart|\bplan\b|\b\d{1,2}\s*(?:am|pm)\b|\b\d{1,2}[:.]\d{2}\b/i
const WARNING = /\b(?:strenuous|challenging|physically demanding|difficult)\b/i
const WARNING_ASKED = /\b(?:hard|difficult|strenuous|challenging|fit|fitness|physical|health|age|old|elderly|kids?|children|safe|steep|tough)\b/i
const GREETING = /^(?:hi|hello|hey)\b[^!.\n]*!(?:\s*\p{Extended_Pictographic}️?)?\s*/iu

/** Pelanggaran di satu kalimat, atau null. `inbound` menentukan apakah jam/peringatan boleh disebut. */
export function violationOf(sentence: string, inbound: string): GuardKind | null {
  if (PROMISE.some((re) => re.test(sentence))) return 'promise'
  if (TIME.test(sentence) && !TIME_ASKED.test(inbound)) return 'uninvited_time'
  if (WARNING.test(sentence) && !WARNING_ASKED.test(inbound)) return 'uninvited_warning'
  return null
}

function splitSentences(line: string): string[] {
  return line.split(/(?<=[.!?])\s+(?=[A-Z*_0-9👉])/u).filter((s) => s.length > 0)
}

/** Semua pelanggaran di teks (untuk pemeriksa/skrip uji), tanpa mengubah teks. */
export function findViolations(text: string, inbound: string): Violation[] {
  const out: Violation[] = []
  for (const line of text.split('\n')) {
    for (const sentence of splitSentences(line)) {
      const kind = violationOf(sentence, inbound)
      if (kind) out.push({ kind, sentence })
    }
  }
  return out
}

const isSubstantive = (sentence: string): boolean => {
  const bare = sentence.replace(GREETING, '').replace(/https?:\/\/\S+/g, '').replace(/[\p{Extended_Pictographic}️\s.!?:]/gu, '')
  return bare.length >= 8
}

export function guardReply(text: string, inbound: string): GuardResult {
  const removed: Violation[] = []
  const lines: string[] = []
  for (const line of text.split('\n')) {
    const keptSentences = splitSentences(line).filter((sentence) => {
      const kind = violationOf(sentence, inbound)
      if (kind) removed.push({ kind, sentence })
      return kind === null
    })
    // Baris yang habis karena pembuangan ikut hilang; baris kosong asli (batas paragraf) tetap.
    if (keptSentences.length > 0 || line.trim() === '') lines.push(keptSentences.join(' '))
  }
  if (removed.length === 0) return { text, removed, keptOriginal: false }
  const kept = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  // Sapaan "Hi!" yang tinggal sendirian ikut kalimat berikutnya, tidak berdiri sebagai balasan.
  const remaining = splitSentences(kept.replace(/\n/g, ' ')).filter(isSubstantive)
  if (remaining.length === 0) return { text, removed, keptOriginal: true }
  // Kalau yang terbuang adalah jawaban langsung (kalimat isi pertama), sisa teks tidak lagi menjawab: biarkan utuh untuk staf.
  const firstSubstantive = splitSentences(text.replace(/\n/g, ' ')).find(isSubstantive)
  if (firstSubstantive && removed.some((v) => v.sentence === firstSubstantive)) return { text, removed, keptOriginal: true }
  return { text: kept, removed, keptOriginal: false }
}
