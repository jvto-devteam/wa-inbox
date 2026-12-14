import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { PIPELINE_STAGE_RANK } from '@/lib/pipeline'
import { broadcast } from '@/lib/realtime'
import { reevaluateBookingActions } from '@/lib/booking-actions/store'

// Ported from chatbot-web's src/bookingApiClient.js (lookupByPhone) — the
// proven, currently-live booking-lookup client for the JVTO booking API.
//
// Important: the real bookingApiClient.js does NOT map/flatten the API
// response into a curated set of fields — it returns the raw JSON object
// straight through (see `data` in its return value). Downstream chatbot-web
// code (components/BookingDetailModal.tsx, src/chatbot.js, src/faqPrompt.js,
// app/api/conversations/route.ts) reads fields like `guest`, `package`,
// `date.{start,end,start_ymd,end_ymd,days}`, `orderChannel`,
// `customer_portal`, `total_pax`, `duration`, `financial.{payment,balance}`,
// `guestDetails.{email,country,phone,trip_media}`, `pickup`, `dropoff`,
// `itinerary`, `hotels`, `guides`, `drivers` directly off that raw object —
// there is no `booking_id`/`destination`/`pax`/`amount_paid`/`amount_due`/
// `status` shape anywhere in the real system. BookingData below documents
// the fields actually observed in use, but keeps an index signature since
// the upstream API is not formally specified and can carry more fields
// depending on channel (JVTO vs KLOOK, etc).

export type BookingDate = {
  start?: string
  end?: string
  start_ymd?: string
  end_ymd?: string
  days?: string | number
}

export type BookingItineraryDay = {
  day?: string
  date?: string
  itinerary?: string
  activity?: string
  destination?: string
  [key: string]: unknown
}

export type BookingPoint = {
  text?: string
  // Field jemput (`pickup`) dan antar (`dropoff`) dari ScheduleController; semuanya bisa kosong.
  meeting_point?: string | null
  meeting_point_arrival?: string | null
  meeting_point_value?: string | null
  pickup_time?: string | null
  drop_point?: string | null
  drop_point_arrival?: string | null
  drop_point_value?: string | null
  drop_time?: string | null
  [key: string]: unknown
}

export type BookingHotelStay = {
  day?: string
  checkIn?: string
  hotel?: string
  rooms?: Array<{ roomId?: number; roomName?: string; quantity?: string | number }>
  meals?: string[]
  [key: string]: unknown
}

export type BookingData = {
  id?: string
  guest?: string
  booking_number?: string
  package?: string
  date?: BookingDate
  orderChannel?: string
  customer_portal?: string
  total_pax?: number
  tshirtSize?: string | null
  duration?: string
  booking_date?: string
  financial?: {
    payment?: number
    balance?: number
    invoice?: { total?: number; invoiceLink?: string[] }
  }
  guestDetails?: { email?: string; country?: string; phone?: string; trip_media?: string }
  pickup?: BookingPoint
  dropoff?: BookingPoint
  itinerary?: BookingItineraryDay[]
  hotels?: BookingHotelStay[]
  guides?: Array<Record<string, unknown>>
  drivers?: Array<Record<string, unknown>>
  [key: string]: unknown
}

// Strip everything except digits and '+' (spaces, dashes, parens) — matches
// bookingApiClient.js's normalization exactly.
function normalizePhone(phone: string): string {
  return String(phone ?? '').replace(/[^\d+]/g, '')
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

// Date range: from the 1st of last month onwards (the real API has no upper
// bound, so a far-future date is used). Built from local calendar date
// components, not `toISOString()` (which applies a UTC offset and could
// shift the day near local midnight, and wouldn't force day "01") — matches
// bookingApiClient.js exactly.
function buildDateRange(): string {
  const now = new Date()
  const from = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  return `${from.getFullYear()}-${pad(from.getMonth() + 1)}-01_2099-12-31`
}

// Pick the booking with the most recent `date.start_ymd` (string comparison,
// same as the real source — YYYY-MM-DD sorts correctly lexicographically).
// Missing/malformed `date` fields are tolerated rather than throwing.
function pickLatest(bookings: BookingData[]): BookingData | null {
  if (bookings.length === 0) return null
  const sorted = [...bookings].sort((a, b) => {
    const aDate = a?.date?.start_ymd || ''
    const bDate = b?.date?.start_ymd || ''
    return bDate.localeCompare(aDate)
  })
  return sorted[0]
}

/**
 * Hasil satu pencarian booking. "Tidak ditemukan" dan "gagal" SENGAJA dibedakan: hanya jawaban
 * sah dari API ("tidak ada booking untuk nomor ini") yang boleh menghapus `bookingData` yang
 * tersimpan. Timeout, status non-OK, body rusak, atau API yang belum dikonfigurasi bukan bukti
 * apa pun tentang booking pelanggan -- dulu semuanya terbaca `null` dan penyegaran berkala
 * menimpa data booking yang benar dengan NULL setiap kali API booking tersendat.
 */
export type BookingLookup = { status: 'found'; data: BookingData } | { status: 'not_found' } | { status: 'error' }

/**
 * Looks up booking data for a phone number via the configured booking API.
 * Returns the raw booking object (most recent by start date, if multiple
 * bookings exist), `not_found` only for a successful empty answer, and `error`
 * when not configured or on any failure -- never throws.
 */
export async function lookupBookingResult(phone: string): Promise<BookingLookup> {
  const first = await fetchBookingByPhone(normalizePhone(phone))
  if (first.status !== 'not_found') return first

  // Backoffice mencari `phone_no` sebagai potongan teks mentah yang tersimpan, dan tamu mengetik nomornya
  // bebas: "+33 6xxxxxxxx" (spasi setelah kode negara) tidak cocok dengan "336xxxxxxxx" dari WhatsApp
  // (Jade Banella, 2026-12-14: bookingnya ada, nomornya sama, tapi dianggap "tanpa booking"). Coba sekali lagi
  // dengan 9 digit terakhir, lalu TERIMA hanya booking yang nomor tersimpannya benar-benar berakhir dengan
  // digit itu -- supaya tidak pernah menempelkan booking tamu lain ke percakapan ini.
  const tail = phoneTail(phone)
  if (!tail) return first
  return fetchBookingByPhone(tail, tail)
}

/** 9 digit terakhir nomor (tanpa kode negara), atau null bila nomornya terlalu pendek untuk dicocokkan aman. */
function phoneTail(phone: string): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '')
  return digits.length >= 9 ? digits.slice(-9) : null
}

async function fetchBookingByPhone(phoneParam: string, mustEndWith?: string): Promise<BookingLookup> {
  const url = process.env.BOOKING_API_URL
  if (!url) return { status: 'error' }

  const key = process.env.BOOKING_API_KEY
  const headers: Record<string, string> = {}
  if (key) {
    headers.Authorization = `Bearer ${key}`
    // new-backoffice (`internal.token`) hanya membaca X-Internal-Token (atau ?token=), bukan Bearer: tanpa header ini
    // pencarian booking dijawab 403 sejak endpoint itu fail-closed (2026-11-06).
    headers['X-Internal-Token'] = key
  }

  try {
    // Keep '+' as a literal character — encodeURIComponent turns it into
    // %2B, which the JVTO server doesn't match.
    const encodedPhone = encodeURIComponent(phoneParam).replace(/%2B/g, '+')
    const dateRange = buildDateRange()
    const separator = url.includes('?') ? '&' : '?'

    const res = await fetch(`${url}${separator}filter_type=range&date_range=${dateRange}&phone_no=${encodedPhone}`, {
      headers,
      signal: AbortSignal.timeout(10000),
    })

    if (!res.ok) return { status: 'error' }

    // Dengan `phone_no` backoffice menjawab `$data['booking']->first()` (ScheduleController.php): tanpa booking yang
    // cocok hasilnya null, yang terkirim sebagai 200 dengan body KOSONG. Itu jawaban sah "tanpa booking" (mis. booking
    // dihapus, 2026-10-21), bukan galat; body tak terbaca selain itu tetap galat.
    const raw = await res.text()
    if (raw.trim() === '' || raw.trim() === 'null') return { status: 'not_found' }
    const body: unknown = JSON.parse(raw)

    if (Array.isArray(body)) {
      const latest = pickLatest(body.filter((b) => endsWithTail(b as BookingData, mustEndWith)) as BookingData[])
      return latest ? { status: 'found', data: latest } : { status: 'not_found' }
    }

    if (!body || typeof body !== 'object' || Object.keys(body).length === 0) {
      return { status: 'not_found' }
    }

    return endsWithTail(body as BookingData, mustEndWith)
      ? { status: 'found', data: body as BookingData }
      : { status: 'not_found' }
  } catch {
    return { status: 'error' }
  }
}

// Tanpa `tail` (pencarian nomor utuh) semua hasil diterima seperti sebelumnya.
function endsWithTail(booking: BookingData, tail?: string): boolean {
  if (!tail) return true
  const stored = String(booking?.guestDetails?.phone ?? '').replace(/\D/g, '')
  return stored.endsWith(tail)
}

/** Bentuk lama: data booking, atau `null` untuk tidak ditemukan maupun gagal. Never throws. */
export async function lookupBooking(phone: string): Promise<BookingData | null> {
  const result = await lookupBookingResult(phone)
  return result.status === 'found' ? result.data : null
}

// How long a fetched (or confirmed-absent) booking lookup is trusted before re-checking the
// live API. Matches the window the orchestrator already used for this before the cache logic
// moved here, and the one enrichContactAvatar (src/lib/inbound.ts) uses for the same reason:
// one consistent "re-check external data daily" cadence across the codebase.
const BOOKING_CACHE_MS = 24 * 60 * 60 * 1000

/** Waktu maksimal `refreshStaleBookingData` per pemanggilan (lihat batas di loop-nya). */
export const REFRESH_BUDGET_MS = 60_000

/** Berapa percakapan basi terlama yang diacak `refreshStaleBookingData` sebelum memilih `limit`. */
export const REFRESH_POOL_SIZE = 100

function todayYmd(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

// What the pipeline stage should be given a just-fetched, real booking -- 'selesai' once the
// trip's own end date has passed, 'lunas' once the outstanding balance hits zero, otherwise
// just 'booked' (a real booking exists, but isn't paid off or over yet). YYYY-MM-DD strings
// compare correctly with plain `<`, same trick lookupBooking's own date-range builder relies on.
function deriveStageFromBooking(bookingData: BookingData): string {
  const endYmd = bookingData.date?.end_ymd
  if (endYmd && endYmd < todayYmd()) return 'selesai'
  const balance = bookingData.financial?.balance
  if (balance != null && balance <= 0) return 'lunas'
  return 'booked'
}

/**
 * Returns this conversation's booking data, refreshing it from the live API first if the
 * cached value is stale or was never fetched. Shared by two callers that need it on
 * independent triggers: the bot orchestrator (as part of answering a message) and the
 * conversation-detail API route (so ContactPanel shows real booking data on open, regardless
 * of whether the bot ever actually ran for this conversation -- e.g. while the kill switch is
 * on, which stops the bot but has no bearing on whether a customer has a real booking).
 *
 * Also auto-advances Conversation.pipelineStage from what the booking data implies
 * (booked / lunas / selesai) -- never backward past whatever an agent already set by hand
 * (see PIPELINE_STAGE_RANK). Dinilai pada SETIAP pemanggilan, bukan hanya saat cache miss:
 * jawabannya sebagian bergantung waktu, jadi ia bisa berubah walau datanya tidak.
 * Penulisan tetap hanya terjadi kalau hasilnya benar-benar berbeda.
 *
 * Takes an already-fetched conversation (not just an id) so a caller that already has one on
 * hand for other reasons doesn't pay for a second query.
 */
export async function ensureFreshBookingData(conversation: {
  id: string
  bookingData: unknown
  bookingCheckedAt: Date | null
  pipelineStage: string
  orderChannel?: string | null
  isTest?: boolean
  contact: { phone: string | null }
}): Promise<BookingData | null> {
  // The sandbox conversation's sentinel phone (src/lib/test-conversation.ts) has no digits at
  // all, so normalizePhone() below reduces it to '' -- an empty phone_no filter that some
  // booking APIs answer with the most recent booking for ANYONE instead of erroring, which
  // would leak a real customer's booking into what is supposed to be an isolated test room.
  // Test conversations simply never have a booking, full stop.
  if (conversation.isTest) return null

  let bookingData = conversation.bookingData as BookingData | null
  let stale =
    !conversation.bookingCheckedAt || Date.now() - conversation.bookingCheckedAt.getTime() > BOOKING_CACHE_MS
  // Booking lookup is keyed by phone number (the JVTO booking API has no other identity to
  // search by). A null phone -- a contact born on a channel without one (IG/FB/email, Task 9)
  // -- structurally cannot have a booking looked up, so it's treated the same as "API not
  // configured": no lookup, cached data (if any) simply stands.
  if (stale && conversation.contact.phone) {
    const lookup = await lookupBookingResult(conversation.contact.phone)
    if (lookup.status === 'error') {
      // API gagal: data tersimpan tetap berlaku dan `bookingCheckedAt` TIDAK distempel, supaya
      // percakapan ini dicoba lagi di penyegaran berikutnya alih-alih dianggap "tanpa booking"
      // selama 24 jam. Tahap masih dinilai dari data lama di bawah.
      stale = false
    } else {
      bookingData = lookup.status === 'found' ? lookup.data : null
    }
  }

  // Tahap diturunkan dari SETIAP pemanggilan, bukan hanya saat cache miss.
  //
  // Dulu blok ini ada di dalam `if (stale)`, dan itu bug: `deriveStageFromBooking` sebagian
  // bergantung waktu (`end_ymd < hari ini` => selesai), jadi jawabannya berubah walau data
  // bookingnya tidak. Percakapan yang datanya masih segar tidak pernah dinilai ulang, dan
  // sebuah audit menemukan 33 dari 35 percakapan ber-booking tertinggal tahapnya --
  // trip yang sudah lewat masih berdiri di `booked`/`lunas`.
  //
  // Menurunkannya di sini gratis: tidak ada panggilan API, dan penulisan hanya terjadi saat
  // hasilnya benar-benar berbeda. Arahnya tetap satu arah lewat PIPELINE_STAGE_RANK --
  // tidak pernah mundur melewati yang sudah disetel agen dengan tangan.
  let pipelineStage: string | undefined
  if (bookingData) {
    const derived = deriveStageFromBooking(bookingData)
    const currentRank = PIPELINE_STAGE_RANK[conversation.pipelineStage] ?? -1
    if (PIPELINE_STAGE_RANK[derived] > currentRank) pipelineStage = derived
  }

  // Snapshotted once and never overwritten afterward -- see the column comment in
  // schema.prisma. `conversation.orderChannel` already being set (from a previous refresh)
  // wins even if a later API response's orderChannel ever came back different/missing.
  const orderChannel =
    !conversation.orderChannel && bookingData?.orderChannel ? bookingData.orderChannel : undefined

  if (stale || pipelineStage || orderChannel) {
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        // Hanya ditulis saat benar-benar di-refresh. Pada pemanggilan cache-hit yang hanya
        // menaikkan tahap, `bookingData`/`bookingCheckedAt` sengaja tidak disentuh -- menulis
        // ulang stempel waktunya akan memperpanjang cache tanpa pernah memanggil API.
        ...(stale
          ? {
              // `Conversation.bookingData` is `Json?`. Prisma requires the explicit
              // `Prisma.DbNull` sentinel to write SQL NULL to a nullable Json column -- plain
              // JS `null` is rejected at runtime. See the orchestrator's original comment (git
              // history) for the incident this caused when that was missed: it silently
              // disabled Modes 1/2 for every not-yet-booked customer's first message. Do not
              // reintroduce `as never` here.
              bookingData:
                bookingData === null ? Prisma.DbNull : (bookingData as Prisma.InputJsonValue),
              bookingCheckedAt: new Date(),
            }
          : {}),
        ...(pipelineStage ? { pipelineStage } : {}),
        ...(orderChannel ? { orderChannel } : {}),
      },
    })

    // Daftar percakapan yang sedang terbuka memegang salinannya sendiri dan tidak punya cara
    // tahu tahap/kanal baru saja berubah di sini -- sebelum ini, badge-nya baru benar setelah
    // seluruh halaman dimuat ulang. Disiarkan hanya kalau memang ada yang berubah.
    if (pipelineStage || orderChannel) {
      broadcast({ type: 'conversation.updated', conversationId: conversation.id })
    }

    // Data booking baru ditulis: bandingkan ulang aksi booking terbuka terhadapnya (tanpa LLM).
    // Tidak ditunggu dan galatnya hanya di-log -- penyegaran booking tidak boleh terganggu.
    if (stale) {
      reevaluateBookingActions(conversation.id).catch((error: unknown) => {
        console.error('reevaluateBookingActions gagal', {
          conversationId: conversation.id,
          error: error instanceof Error ? error.message : 'unknown',
        })
      })
    }
  }
  return bookingData
}

/**
 * Menaikkan tahap pipeline setiap percakapan yang datanya sudah menyiratkan tahap lebih maju,
 * tanpa memanggil API booking sama sekali.
 *
 * Kenapa ini perlu ada terpisah dari `ensureFreshBookingData`: fungsi itu hanya berjalan saat
 * ada yang MEMBUKA percakapan atau bot membalasnya. Sementara `deriveStageFromBooking`
 * sebagian bergantung waktu -- sebuah trip menjadi `selesai` karena tanggalnya lewat, bukan
 * karena ada yang mengetik. Sebuah audit menemukan 33 dari 35 percakapan ber-booking
 * tertinggal tahapnya justru karena tidak ada yang membukanya lagi setelah tripnya berakhir.
 *
 * Murni membaca kolom `bookingData` yang sudah tersimpan, jadi aman dijalankan sesering cron
 * antrean outbound. Idempoten: percakapan yang sudah benar tidak ditulis ulang. Arahnya tetap
 * satu arah lewat PIPELINE_STAGE_RANK -- tidak pernah mundur melewati setelan tangan agen.
 *
 * Menelan errornya sendiri dengan alasan yang sama seperti `recoverStuckOutboundJobs`:
 * pekerjaan kebersihan tidak boleh menjatuhkan pekerjaan yang menampunginya.
 */
export async function advancePipelineStagesFromBooking(): Promise<{ diperbarui: number }> {
  try {
    const rows = await prisma.conversation.findMany({
      where: { bookingData: { not: Prisma.DbNull }, isTest: false },
      select: { id: true, pipelineStage: true, bookingData: true },
    })

    let diperbarui = 0
    for (const row of rows) {
      const bookingData = row.bookingData as BookingData | null
      if (!bookingData) continue
      const derived = deriveStageFromBooking(bookingData)
      const currentRank = PIPELINE_STAGE_RANK[row.pipelineStage] ?? -1
      if ((PIPELINE_STAGE_RANK[derived] ?? -1) <= currentRank) continue

      await prisma.conversation.update({ where: { id: row.id }, data: { pipelineStage: derived } })
      broadcast({ type: 'conversation.updated', conversationId: row.id })
      diperbarui += 1
    }

    if (diperbarui > 0) console.info('advancePipelineStagesFromBooking', { diperbarui })
    return { diperbarui }
  } catch (error) {
    console.error('advancePipelineStagesFromBooking gagal', { error })
    return { diperbarui: 0 }
  }
}

/**
 * Mengambil data booking untuk sejumlah percakapan yang BELUM PERNAH dicek atau cache-nya
 * sudah basi, lalu menaikkan tahapnya lewat `ensureFreshBookingData`.
 *
 * Kenapa ini terpisah dari `advancePipelineStagesFromBooking`: fungsi itu hanya menilai ulang
 * percakapan yang SUDAH punya `bookingData` tersimpan. Percakapan yang datanya belum pernah
 * diambil sama sekali tidak tertolong olehnya -- dan sebuah audit menemukan 269 dari 340
 * percakapan ada di keadaan itu, semuanya berlencana "Baru" terlepas dari apakah pelanggannya
 * benar-benar punya booking. Operator tidak seharusnya menemukan itu dengan mengklik satu per
 * satu.
 *
 * DIBATASI JUMLAHNYA per pemanggilan karena setiap percakapan berarti satu panggilan HTTP ke
 * API booking. Cron antrean outbound berjalan sering; menyapu 340 percakapan tiap tick akan
 * membanjiri API itu tanpa alasan. Dengan batas kecil, tumpukan lama terkejar dalam beberapa
 * tick dan sesudahnya hampir selalu tidak ada pekerjaan.
 *
 * Urutan: diambil `poolSize` percakapan yang paling lama tidak dicek (NULL lebih dulu), DIACAK,
 * lalu dikerjakan paling banyak `limit` di antaranya. Tanpa acakan, percakapan yang API-nya terus
 * gagal (yang gagal sengaja tidak distempel, lihat `ensureFreshBookingData`) akan selalu jadi 25
 * terlama dan memakan setiap tick selamanya -- yang di belakangnya tidak pernah tersentuh. Kolam
 * yang lebih besar dari `limit` + acakan membuat setiap baris di kolam punya peluang tiap tick,
 * tanpa kolom baru di skema. Berurutan, bukan paralel: mengalirkan puluhan permintaan serentak
 * ke API pihak ketiga adalah cara membuatnya membatasi kita.
 *
 * `random` hanya celah test supaya acakan deterministik; produksi memakai `Math.random`.
 */
export async function refreshStaleBookingData(
  limit = 25,
  budgetMs = REFRESH_BUDGET_MS,
  { poolSize = REFRESH_POOL_SIZE, random = Math.random }: { poolSize?: number; random?: () => number } = {}
): Promise<{ diperiksa: number }> {
  const deadline = Date.now() + budgetMs
  try {
    const kandidat = await prisma.conversation.findMany({
      where: {
        isTest: false,
        OR: [
          { bookingCheckedAt: null },
          { bookingCheckedAt: { lt: new Date(Date.now() - BOOKING_CACHE_MS) } },
        ],
      },
      select: {
        id: true,
        bookingData: true,
        bookingCheckedAt: true,
        pipelineStage: true,
        orderChannel: true,
        isTest: true,
        contact: { select: { phone: true } },
      },
      orderBy: { bookingCheckedAt: { sort: 'asc', nulls: 'first' } },
      take: Math.max(poolSize, limit),
    })

    let diperiksa = 0
    for (const conversation of shuffle(kandidat, random).slice(0, limit)) {
      // Batas waktu per tick: tiap panggilan bisa makan timeout 10 s, dan tick antrean tidak
      // boleh tertahan lebih dari ~1 menit oleh API booking yang lambat. Sisanya tick berikutnya.
      if (Date.now() >= deadline) break
      diperiksa++
      // `ensureFreshBookingData` sudah menelan errornya sendiri lewat `lookupBooking`, tapi
      // penulisan Prisma-nya tidak -- satu baris bermasalah tidak boleh menghentikan sisanya.
      await ensureFreshBookingData(conversation).catch((error: unknown) => {
        console.error('refreshStaleBookingData: satu percakapan gagal', { id: conversation.id, error })
      })
    }

    if (diperiksa > 0) console.info('refreshStaleBookingData', { diperiksa, kandidat: kandidat.length })
    return { diperiksa }
  } catch (error) {
    console.error('refreshStaleBookingData gagal', { error })
    return { diperiksa: 0 }
  }
}

/** Umur data booking maksimal untuk percakapan yang punya kartu aksi booking terbuka (lihat di bawah). */
export const OPEN_ACTION_REFRESH_MS = 30 * 60 * 1000
/** Batas per tick untuk penyegaran percakapan berkartu terbuka -- bagian dari anggaran 60 s tick yang sama. */
export const OPEN_ACTION_REFRESH_LIMIT = 10

/**
 * Percakapan dengan kartu CHANGE/TASK/MISMATCH yang masih OPEN disegarkan jauh lebih sering dari 24 jam
 * (`OPEN_ACTION_REFRESH_MS`, 30 menit): kartu "sudah sesuai di backoffice" harus tertutup tanpa menunggu sehari,
 * dan peringatan MISMATCH harus mencerminkan booking yang sekarang (final review Critical 1). Hanya percakapan
 * berkartu terbuka -- sisanya tetap ritme 24 jam `refreshStaleBookingData`. Dibatasi `limit` dan `budgetMs`
 * (pemanggil membagi anggaran 60 s tick), terlama dulu. Lookup gagal tidak menstempel apa pun
 * (`ensureFreshBookingData`), jadi dicoba lagi tick berikutnya. Tidak pernah melempar.
 */
export async function refreshBookingDataForOpenActions(
  limit = OPEN_ACTION_REFRESH_LIMIT,
  budgetMs = REFRESH_BUDGET_MS,
  now: Date = new Date()
): Promise<{ diperiksa: number }> {
  const deadline = Date.now() + budgetMs
  try {
    const kandidat = await prisma.conversation.findMany({
      where: {
        isTest: false,
        bookingData: { not: Prisma.DbNull },
        bookingActions: { some: { state: 'OPEN', type: { in: ['CHANGE', 'TASK', 'MISMATCH'] } } },
        OR: [
          { bookingCheckedAt: null },
          { bookingCheckedAt: { lt: new Date(now.getTime() - OPEN_ACTION_REFRESH_MS) } },
        ],
      },
      select: {
        id: true,
        bookingData: true,
        bookingCheckedAt: true,
        pipelineStage: true,
        orderChannel: true,
        isTest: true,
        contact: { select: { phone: true } },
      },
      orderBy: { bookingCheckedAt: { sort: 'asc', nulls: 'first' } },
      take: limit,
    })
    let diperiksa = 0
    for (const conversation of kandidat ?? []) {
      if (Date.now() >= deadline) break
      diperiksa++
      // bookingCheckedAt null memaksa ensureFreshBookingData mencari ulang walau umurnya < 24 jam.
      await ensureFreshBookingData({ ...conversation, bookingCheckedAt: null }).catch((error: unknown) => {
        console.error('refreshBookingDataForOpenActions: satu percakapan gagal', {
          id: conversation.id,
          error: error instanceof Error ? error.name : 'unknown',
        })
      })
    }
    if (diperiksa > 0) console.info('refreshBookingDataForOpenActions', { diperiksa })
    return { diperiksa }
  } catch (error) {
    console.error('refreshBookingDataForOpenActions gagal', { error: error instanceof Error ? error.name : 'unknown' })
    return { diperiksa: 0 }
  }
}

/** Fisher-Yates pada salinan; `random` mengembalikan [0, 1) seperti `Math.random`. */
function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(random() * (i + 1)))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}
