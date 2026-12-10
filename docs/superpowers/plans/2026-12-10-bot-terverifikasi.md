# Bot Terverifikasi — Rencana Implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jalur bot baru `verified` untuk Mode 1/2: baca intent → kode menghitung fakta dari
jvto-ekosistem → satu panggilan LLM merangkai → pemeriksa klaim → tulis ulang/buang kalimat →
kirim, tanpa funnel tanya-jawab dan tanpa handoff karena celah konten.

**Architecture:** Lapisan data baru `src/lib/ekosistem/` (port bertipe dari jvto-internal-mcp)
membaca allowlist ekosistem dari `EKOSISTEM_DIR`. Modul `src/lib/bot/verified/` membangun
`TurnIntent` → `FactSheet` → `KnowledgeHits` → balasan terverifikasi, dan dipanggil dari
`orchestrator.ts` sesudah Mode 3, sebelum gerbang deployment, bila `Settings.botBrain` =
`verified` (atau dijalankan di belakang bila `shadow`). Jalur `legacy` tidak berubah.

**Tech Stack:** Next.js 16, TypeScript (tanpa `any`), Prisma 7 + PostgreSQL, Vitest, `callLLM`
(Ollama/DeepSeek).

**Spec:** `docs/superpowers/specs/2026-12-09-bot-terverifikasi-design.md`

## Global Constraints

- Tidak ada `any`; `npm test`, `npx tsc --noEmit`, `npx eslint .` (0 error) sebelum setiap commit (CLAUDE.md §8).
- LLM hanya lewat `callLLM` (`src/lib/bot/llm.ts`), timeout 10 detik per panggilan; tidak ada penyedia baru.
- Balasan selalu **bahasa Inggris**.
- Ekosistem: hanya path di allowlist (spec §5.2); `archive/` dan `..` ditolak; tidak pernah menulis ke ekosistem.
- Harga, status tanggal (buka/tutup), dan aturan (refund, deposit, diskon) **tidak pernah dikarang** — hanya dari `FactSheet`.
- Jalur `verified` tidak pernah handoff karena celah konten atau temuan verifier; handoff hanya eskalasi (keyword/LLM) dan J5.
- Tidak ada pertanyaan pengumpul data (start, finish, jumlah hari, pax).
- Rekomendasi: sampai **3** paket; **1** bila intent menjurus ke paket spesifik — diputuskan kode.
- Pax belum diketahui → harga tarif **2 orang per pax**, ditulis "for 2 people".
- Panjang: 2–3 kalimat; daftar satu baris per pertanyaan/paket; ±400 karakter di luar link dan baris paket.
- Salam ("Hi!") hanya di balasan bot pertama percakapan; tanpa "our team will confirm".
- Add-on transport Bali hanya untuk paket yang **drop di Bali**, satu arah, sekali; jemput tidak pernah memakai add-on.
- Ukuran mobil dari `vehicle-rooming-pax-rules.json`: 1–3 = `small` (MPV), 4–9 = `medium` (Hiace), 10+ = `big`.
- Mode 3 (`runBookingContextMode`) dan gerbang deployment (`checkDeploymentGate`) tidak diubah; gerbang hanya berlaku di jalur `legacy`.
- Migrasi Prisma produksi dibuat offline (`prisma migrate diff` → `migration.sql`), hanya aditif (CLAUDE.md §7).

## Review Focus

1. **Tanggal tanpa tahun / rentang / sudah lewat** ("14–16 Jan", "next Friday", "1/1") — tahun diisi kejadian berikutnya ≥ hari ini; tanggal lewat ditandai, tidak pernah dianggap tersedia. → Task 3.
2. **Pax ditulis dengan kata atau campuran bahasa** ("berlima", "ber-6", "just me and my wife", "family of 4") — tier yang benar dipakai; "just me and my wife" = 2, bukan 1. → Task 5.
3. **Kota awal tak didukung** (Jember, Malang, Yogyakarta, Jakarta) — tidak ada formulir; bot bilang start hanya Surabaya/Bali dan tetap merekomendasikan paket. → Task 6.
4. **Pesan lanjutan tanpa konteks ulang** ("how much for 4?", "and the second one?") setelah rekomendasi — kandidat sebelumnya dipakai lewat `tripBrief.lastRecommendedSlugs`. → Task 5 & 6.
5. **File ekosistem rusak/hilang di tengah hari** (JSON tidak valid setelah deploy ekosistem) — snapshot terakhir dipakai, balasan tetap keluar, kejadian dicatat. → Task 1.

---

## Struktur File

| File | Tanggung jawab |
|---|---|
| `src/lib/ekosistem/types.ts` | Tipe data ekosistem yang dipakai bot (paket, tier, add-on, aturan mobil, penutupan, dokumen pengetahuan, snapshot). |
| `src/lib/ekosistem/client.ts` | Baca allowlist dari `EKOSISTEM_DIR`, validasi bentuk, cache 10 menit, snapshot terakhir (memori + disk), `EkoUnavailableError`. |
| `src/lib/ekosistem/pricing.ts` | Port bertipe: tier, quote (subtotal, diskon grup/FOC, deposit), add-on, ukuran mobil, add-on transport Bali. |
| `src/lib/ekosistem/dates.ts` | Hari ini (Asia/Jakarta), parsing tanggal, Jumat pertama, penutupan, lead time, ≤14 hari, tanggal lewat. |
| `src/lib/bot/verified/knowledge-search.ts` | Indeks BM25 atas feed ekosistem, FAQ kontrak, knowledge operator PUBLISHED, modul `catalog/` sementara. |
| `src/lib/bot/verified/intent.ts` | `TurnIntent` dari pesan + `tripBrief`. |
| `src/lib/bot/verified/fact-sheet.ts` | Peringkat kandidat, jumlah rekomendasi, `FactSheet`, render berlabel ID. |
| `src/lib/bot/verified/persona.ts` | Persona `verified`, pembersih gaya, aturan panjang. |
| `src/lib/bot/verified/claim-check.ts` | Pemeriksa klaim + atribusi kalimat, semuanya oleh kode → `ClaimFinding[]`. |
| `src/lib/bot/verified/compose.ts` | Rangkai → periksa → tulis ulang → buang kalimat → jawaban minimal. |
| `src/lib/bot/verified/run.ts` | `runVerifiedTurn` + `runShadowTurn`: satu giliran jalur baru, trace, tripBrief, gap log. |
| `src/lib/bot/verified/eval-gate.ts` | Commit berjalan + cek hasil eval lulus untuk perpindahan ke `verified`. |
| `src/lib/bot/eval/verified-cases.ts`, `judge.ts`, `candidates.ts` | 32 soal uji + penilai rubrik 0–3 + soal kandidat dari produksi. |
| `prisma/schema.prisma` + migrasi | `Settings.botBrain`, model `BotEvalRun`. |
| `src/lib/bot/orchestrator.ts` | Sambungan `verified`/`shadow`, `DecisionRunOptions.brainOverride`. |
| `src/app/api/settings/route.ts`, `src/components/legacy-pages/chatbot/page.tsx` | Field `botBrain` + penolakan bila eval belum lulus. |
| `CLAUDE.md` | Keputusan owner (gerbang (b), botBrain, eval, crontab). |

---

### Task 1: Klien ekosistem, allowlist, snapshot terakhir

**Files:**
- Create: `src/lib/ekosistem/types.ts`, `src/lib/ekosistem/client.ts`
- Create: `src/lib/ekosistem/__fixtures__/` — salinan dari `/Users/macbook/Code/jvto-ekosistem` (commit `1fd52470`) dengan struktur folder asli, hanya file allowlist spec §5.2: `package-index.json` (utuh, termasuk `excludedFromMainPublicSnapshot`), `package-catalog-index.json`, `organization.json`, tiga product contract — `tours__from-bali__bromo-ijen-3d2n`, `tours__from-surabaya__ijen-2d1n`, `tours__from-surabaya__tumpak-sewu-bromo-3d2n` (id 86, tersembunyi) — `add-ons-index.json`, `bali-transport-addons.json`, `vehicle-rooming-pax-rules.json`, `vehicle-plans.json`, `departure-closures.json`, `closure-plan-b-rules.json`, `deposit-and-balance-rules.json`, `group-discount-foc.json`, `package-credit-rules.json`, `booking-channel-policy.json`, `ijen-health-requirements-by-product.json`, `ijen-health-screening-workflow.json`, `ijen-route-profiles.json`, `governance.json`, `ijen-crater.content.json`, `mount-bromo.content.json`, `travel-guide/rijik-monthly-closure.source.json`, `2-product-and-commercial-core/add-ons/police-escort-large-groups.json`, `1-knowledge-and-evidence-core/destination-knowledge/safety-permit-matrix.json`, `1-knowledge-and-evidence-core/credentials-and-public-evidence/ijen-crater-tour-requirements.json`, `1-knowledge-and-evidence-core/health-and-safety-rules/ijen-screening-sop.json`, `public-web-content.feed-output.json` (5 record, minimal 1 berisi placeholder `{PRICE_FROM}`), `tour-spine-faq.feed-output.json`, `customer-portal-faq-packing-feed.json`
- Test: `src/lib/ekosistem/client.test.ts`

**Interfaces:**
- Produces:
  - `type EkoPackage = { backofficeId: number | null; slug: string; name: string; catalogOrder: number; url: string | null; originCity: string; endCity: string; days: number; nights: number; route: string[]; tiers: PriceTier[]; inclusions: string[]; exclusions: string[]; hotels: { night: number; name: string; area: string }[]; pickupCities: string[]; dropoffCities: string[]; pickupStartTime: string | null; pickupPlace: string | null; minLeadTimeHours: number; physicalDifficulty: string | null; ijenDayNumber: number | null; needsIjenScreening: boolean; healthSummary: string | null; closurePlanBNote: string | null; journeyResponsibility: string | null; mealsByDay: { day: number; meals: string }[]; gear: string[]; travelerNotes: string[]; faqs: { question: string; answer: string }[] }` — `url` = `organization.websiteUrl` + `public_url` dari `package-catalog-index.json`, **digabung lewat `public_url === '/' + slug`** (slug pendek di file itu tidak unik: `ijen-papuma-tumpak-sewu-bromo-4d3n`/`-5d4n` muncul untuk Bali dan Surabaya); `needsIjenScreening` dari `ijen-health-requirements-by-product.json`; `healthSummary` = `health_requirements.requirement_summary`; `closurePlanBNote` dari `closure_plan_b` (`affected_destination_names`); `mealsByDay` dari `itineraryDays[].mealsPlan` + `mealsNotes`; `ijenDayNumber` = `dayNumber` pertama di `difficulty.days[]` yang memuat `dest:ijen`; `gear` = `gear.provided/recommended` + `gearItems`; `travelerNotes` = `travelerRequirements` + `beforeYouGo` + `goodToKnow` + `audienceFit[].preparationNeeded`
  - `type PriceTier = { sku: string | null; paxMin: number; paxMax: number | null; pricePerPerson: number }` (paxMax `0`/null di data = tanpa batas atas → `null`)
  - `type AddOn = { id: string; name: string; type: string | null; transportType: VehicleSize | null; transportDestination: string | null; price: number; packageSlugs: string[] }`
  - `type VehicleSize = 'small' | 'medium' | 'big'`; `type VehicleRule = { minPax: number; maxPax: number | null; vehicle: string }`
  - `type ClosureRange = { start: string; end: string; scope: 'authority' | 'jvto'; area: string | null; reason: string | null }`
  - `type KnowledgeDoc = { id: string; source: 'eko_destination' | 'eko_page' | 'eko_feed' | 'eko_contract_faq' | 'eko_rule' | 'eko_portal_feed' | 'managed' | 'catalog_module'; title: string; text: string; priority: 1 | 2 | 3 }` — prioritas: `managed` 3; `eko_*` 2; `eko_portal_feed` dan `catalog_module` 1
  - `type DepositRules = { depositPercent: number; fullPaymentWithinDays: number; balanceDeadlines: Array<{ methods: string[]; daysBeforeDay1: number }>; cashAtOfficeCondition: string }` (dari `deposit-and-balance-rules.json` `rules`; `fullPaymentWithinDays` di-parse dari teks `condition` "Day 1 is within 14 days" dengan regex angka — tes: hasilnya 14; parse gagal → `EkoUnavailableError`, bukan nilai tebakan)
  - `type CreditRules = { rules: Array<{ id: string; type: string; condition: string; outcome: string | null; cashRefund: boolean | null; refundSchedule: Array<{ condition: string; cashRefundPercent: number }>; recoveryFeePercent: number | null }> }` (dari `package-credit-rules.json`; `refundSchedule` untuk pembatalan sebagian 100/50/0 %, `recoveryFeePercent` 50 untuk gangguan penerbangan)
  - `type BookingRules = { websiteOnly: boolean; supportChannels: string[]; paymentBoundary: string }` (dari `booking-channel-policy.json`)
  - `type BaliTransport = { destination: string; region: string; prices: Record<VehicleSize, number>; addOnIds: Record<VehicleSize, string>; packageSlugs: string[] }` — `addon_ids` di file berupa angka, dikonversi ke string lalu digabung dengan `add-ons-index.json` (`id` string) untuk mengisi `packageSlugs`
  - `type EkoSnapshot = { websiteUrl: string; packages: EkoPackage[]; addOns: AddOn[]; baliTransport: BaliTransport[]; vehicleRules: VehicleRule[]; luggageByVehicle: { vehicle: string; capacity: string }[]; bromoJeepRule: string; closures: ClosureRange[]; planBAlternatives: { destination: string; text: string }[]; deposit: DepositRules; groupDiscount: GroupDiscountRules; creditRules: CreditRules; bookingRules: BookingRules; creditPolicyText: string; bookingChannelText: string; screeningText: string; generalAccessText: string; prohibitedWording: string[]; knowledge: KnowledgeDoc[]; loadedAt: number; source: 'live' | 'last_good' }` (`DepositRules`/`GroupDiscountRules` = tipe sempit yang mencakup field yang dipakai `quote` di Task 2; `planBAlternatives` hanya `ownerApproved: true`; `screeningText` dari `ijen-health-screening-workflow.json`; `generalAccessText` dari `ijen-route-profiles.json`)
  - `const EKO_ALLOWLIST: readonly string[]` — path lengkap dari spec §5.2 (folder + nama file; spec menulis path lengkap untuk setiap file) + prefix `2-product-and-commercial-core/tour-products/`, glob `1-knowledge-and-evidence-core/destination-knowledge/*.content.json`, dan glob `1-knowledge-and-evidence-core/**/*.source.json` — **bukan** seluruh folder `destination-knowledge/` (folder itu juga memuat `destination-activity-profiles.json`, `ijen-incidents.json`, `destinations-master.json`, `fanout-coverage.json`, `things-to-do-ijen.places.json` yang tidak dipakai bot); tes `never reads forbidden files` ikut memeriksa `ijen-incidents.json` dan `destination-activity-profiles.json`
  - `class EkoUnavailableError extends Error`
  - `function loadEkoSnapshot(opts?: { dir?: string; snapshotFile?: string; now?: number }): Promise<EkoSnapshot>`
  - `function resetEkoCache(): void` (tes)

- [ ] **Step 1: Tulis tes yang gagal** — `client.test.ts`:
  - `drops hidden packages`: data asli id 86 hanya ada di `excludedFromMainPublicSnapshot` (tidak di `packages[]`), jadi tes memakai salinan fixture yang **dimodifikasi khusus tes**: (1) id 86 ditambahkan ke `packages[]` → tetap tidak muncul karena ada di `excludedFromMainPublicSnapshot`; (2) paket sintetis yang semua `order_channel_enabled` false → tidak muncul; (3) `tours/from-bali/bromo-ijen-3d2n` muncul.
  - `maps the Bali 3D2N contract`: `endCity === 'Bali'`, `url === 'https://javavolcano-touroperator.com/tours/from-bali/bromo-ijen-3d2n'`, `hotels[0].name === 'Joglo Kecombrang Bromo'`, `ijenDayNumber === 3`, `pickupStartTime === '08:00'`, tier 1 pax `pricePerPerson === 7500000`, tier 11+ `paxMax === null`.
  - `never reads forbidden files`: spy pada pembaca file → tidak ada path yang diawali `archive/` (walau contract memuat `pricing.pricing_rule_ref` ke `archive/`), dan tidak ada pembacaan file di daftar "Tidak dipakai bot" spec §5.2 (mis. `package-pricing-matrix.json`, `channel-product-map.json`, `inclusions-exclusions-baseline.json`).
  - `caches for 10 minutes`: dengan fake timers, muat dua kali dalam 9 menit → file dibaca sekali; setelah 11 menit → dibaca lagi.
  - `drops placeholder text`: tidak ada `KnowledgeDoc.text` yang cocok dengan `/\{[A-Z_]+\}/`.
  - `loads rules`: `prohibitedWording` berisi `guaranteed safe`; `luggageByVehicle` punya entri MPV dan Hiace; `planBAlternatives` hanya destinasi `ownerApproved: true`.
  - `maps package extras`: Bali 3D2N → `needsIjenScreening true`, `healthSummary` tidak kosong, `closurePlanBNote` menyebut Ijen, `journeyResponsibility` tidak kosong, `mealsByDay[0].meals` tidak kosong.
  - `loads rule knowledge`: ada `KnowledgeDoc` `eko_rule` yang memuat usia minimum Ijen 10 (dari `safety-permit-matrix.json`/`ijen-crater-tour-requirements.json`), satu dari `police-escort-large-groups.json`, dan dokumen SOP skrining yang **hanya** berisi `public_points` (tidak memuat teks dari field lain file itu).
  - `rejects paths outside the allowlist, archive/ and ..`: membaca `archive/x.json` dan `../x.json` melempar.
  - `falls back to the last good snapshot when a file becomes invalid JSON` (Review Focus 5): muat sekali (live), rusak satu file di direktori temp, `resetEkoCache()` tanpa menghapus disk snapshot → `source === 'last_good'` dan paket masih ada.
  - `throws EkoUnavailableError when no live data and no snapshot exist`.
- [ ] **Step 2: Jalankan** `npx vitest run src/lib/ekosistem/client.test.ts` → FAIL (modul belum ada).
- [ ] **Step 3: Implementasi** `types.ts` dan `client.ts`. Baca dengan `fs/promises` (pola `createFileEkosistemClient` di `jvto-internal-mcp/src/ekosistem/client.ts:137`), validasi setiap file dengan type guard sempit (bukan cast), cache memori TTL 10 menit, tulis snapshot ke `snapshotFile` (bawaan `process.env.EKO_SNAPSHOT_FILE ?? '.cache/eko-snapshot.json'`) setelah setiap muat live yang sukses. Paket = `package-index.json.packages[]` dikurangi `excludedFromMainPublicSnapshot` dan paket yang semua `channel_availability.order_channel_enabled` false; field per paket sesuai tipe `EkoPackage` di atas (spec §5.2). `knowledge` = `destination-knowledge/*.content.json` `answerBlocks` (`eko_destination`), setiap seksi `*.source.json` (`eko_page`), record feed web + FAQ tur (`eko_feed`), aturan siap pakai sebagai teks (`eko_rule`: deposit, credit, booking channel, skrining, `public_points` dari `ijen-screening-sop.json`, jeep, `roomingRules`, police escort, `safety-permit-matrix.json`, `ijen-crater-tour-requirements.json`, Plan-B disetujui, akses umum Ijen, `journeyResponsibility` per paket), dan `customer-portal-faq-packing-feed.json` (`eko_portal_feed`, prioritas 1). Daftar "Tidak dipakai bot" spec §5.2 tidak pernah dibaca (tidak ada di `EKO_ALLOWLIST`).
- [ ] **Step 4: Jalankan tes** → PASS. Tambah `EKOSISTEM_DIR=` dan `EKO_SNAPSHOT_FILE=` ke `.env.example`; tambahkan `.cache/` ke `.gitignore`.
- [ ] **Step 5: Commit** `feat(ekosistem): klien allowlist + snapshot terakhir`.

### Task 2: Harga, add-on, ukuran mobil (port bertipe dari MCP)

**Files:**
- Create: `src/lib/ekosistem/pricing.ts`
- Test: `src/lib/ekosistem/pricing.test.ts`

**Interfaces:**
- Consumes: `EkoSnapshot`, `EkoPackage`, `PriceTier`, `AddOn`, `VehicleSize` (Task 1)
- Produces:
  - `function pickTier(tiers: PriceTier[], pax: number): PriceTier | null`
  - `function vehicleSizeForPax(pax: number): VehicleSize` dan `function vehicleLabelForPax(pax: number, rules: VehicleRule[]): string`
  - `type AddOnLine = { id: string; name: string; transportType: VehicleSize | null; unitPrice: number; qty: number; subtotal: number; note: string }`
  - `type Quote = { slug: string; pax: number; tier: PriceTier | null; noTierForPax: boolean; pricePerPerson: number | null; packageSubtotal: number | null; groupBenefit: { focSeats: number; discountPercent: number; discount: number } | null; addOns: AddOnLine[]; total: number | null; deposit: { percent: number; amount: number | null; fullPaymentMayBeRequired: boolean; balanceDeadlines: string[] } }`
  - `function quote(snapshot: EkoSnapshot, slug: string, pax: number, opts: { today: string; dayOneIso?: string; addOns?: AddOnLine[] }): Quote`
  - `function baliDropoffAddOn(snapshot: EkoSnapshot, pkg: EkoPackage, areaText: string, pax: number): AddOnLine | null`
  - `function findAddOnsByText(snapshot: EkoSnapshot, pkg: EkoPackage | null, text: string, pax: number): AddOnLine[]`

- [ ] **Step 1: Tulis tes yang gagal** — nilai dari MCP `price_quote` (2026-12-09):
  - Bali 3D2N, 1 pax → `pricePerPerson 7500000`, `total 7500000`, `deposit.amount 1500000`.
  - Bali 3D2N, 4 pax → `3550000`, `total 14200000`, `deposit.amount 2840000`.
  - Bali 3D2N, 3 pax → `3800000`, `total 11400000`.
  - Ijen 2D1N Surabaya, 1 pax → `noTierForPax === true`, `pricePerPerson === null`, tier 2 pax di `tiers` = `2300000`.
  - `vehicleSizeForPax`: 1→small, 3→small, 4→medium, 9→medium, 10→big.
  - `baliDropoffAddOn(Bali 3D2N, 'our villa in Uluwatu', 3)` → `{ unitPrice: 1000000, transportType: 'small', qty: 1, subtotal: 1000000 }`; 5 pax → `1300000`; 10 pax → `1500000`.
  - `baliDropoffAddOn` untuk paket yang **tidak** drop di Bali (Ijen 2D1N Surabaya) → `null`.
  - `findAddOnsByText(…, 'ubud', …)` tidak pernah mengembalikan item lama "Transfer to Ubud" berharga 0.
  - `deposit.fullPaymentMayBeRequired === true` bila `dayOneIso` ≤ 14 hari dari `today`.
  - Bali 3D2N, 19 pax → `pricePerPerson 2850000`, `packageSubtotal 54150000`, `groupBenefit { focSeats: 1, discountPercent: 0, discount: 2850000 }`, `total 51300000`, `deposit.amount 10260000`; 12 pax → `groupBenefit null`, `total 34200000`.
- [ ] **Step 2: Jalankan** `npx vitest run src/lib/ekosistem/pricing.test.ts` → FAIL.
- [ ] **Step 3: Implementasi** mengikuti `priceQuote`/`searchAddOns` di `jvto-internal-mcp/src/ekosistem/pricing.ts:275-567` (tier, diskon grup/FOC dari `group-discount-foc.json`, deposit dari `deposit-and-balance-rules.json`), dengan tipe Task 1 sebagai pengganti `Json`, **tanpa** `crossCheckMatrix` (pricing.ts:365, membaca `package-pricing-matrix.json`) dan **tanpa** peta channel (`channel-product-map.json`) — keduanya di daftar "Tidak dipakai bot". Add-on transport Bali dari `snapshot.baliTransport` (36 tujuan; item lama di `add-ons-index.json` dengan `transportType: null` atau harga 0 diabaikan): cocokkan nama tujuan dengan teks (case-insensitive, sinonim `ngurah rai`/`airport`/`DPS` → `AIRPORT NGURAH RAI`), filter `packageSlugs` memuat slug paket **dan** `pkg.dropoffCities` memuat `Bali`, pilih `transportType` = `vehicleSizeForPax(pax)`, qty 1.
- [ ] **Step 4: Jalankan tes** → PASS.
- [ ] **Step 5: Commit** `feat(ekosistem): quote, add-on, ukuran mobil`.

### Task 3: Fakta tanggal

**Files:**
- Create: `src/lib/ekosistem/dates.ts`
- Test: `src/lib/ekosistem/dates.test.ts`

**Interfaces:**
- Consumes: `ClosureRange`, `EkoSnapshot` (Task 1)
- Produces:
  - `function todayJakarta(now?: Date): string` (YYYY-MM-DD)
  - `type ParsedDate = { raw: string; iso: string | null }`
  - `function parseDates(text: string, today: string): ParsedDate[]` — EN + ID: "1 January 2027", "Friday 1 January 2027", "14–16 Januari" (dua tanggal), "1/1/2027", "next Friday", "besok"; tanpa tahun → kejadian berikutnya ≥ today.
  - `type DateFact = { raw: string; iso: string | null; weekday: string | null; isFirstFriday: boolean; ijenClosedIfClimbDay: boolean; closures: ClosureRange[]; isPast: boolean; leadTimeOk: boolean | null; within14Days: boolean | null }` — `ijenClosedIfClimbDay` hanya bermakna untuk tanggal **pendakian Ijen**; untuk tanggal mulai tur tidak dipakai sebagai "tutup"
  - `function dateFacts(dates: ParsedDate[], snapshot: EkoSnapshot, today: string, opts?: { minLeadTimeHours?: number }): DateFact[]` (bawaan 24, dari `pkg.minLeadTimeHours` bila paket diketahui)
  - `function alternativeStartDates(pkg: EkoPackage, dayOneIso: string, snapshot: EkoSnapshot, today: string): string[]` — tanggal mulai terdekat (urut jarak; jarak sama → tanggal lebih awal dulu; maju & mundur, maks ±7 hari, maks 2 hasil) yang tanggal Ijen-nya tidak tutup dan memenuhi lead time
  - `function alternativeIjenDates(climbIso: string, snapshot: EkoSnapshot, today: string): string[]` — sama, untuk tanggal mendaki Ijen yang disebut langsung (tanpa paket)
  - `function ijenClimbDate(pkg: EkoPackage, dayOneIso: string): string | null` — `dayOneIso + (pkg.ijenDayNumber − 1)` hari; `null` bila paket tanpa Ijen

- [ ] **Step 1: Tulis tes yang gagal:**
  - `2027-01-01` → `weekday 'Friday'`, `isFirstFriday true`, `ijenClosedIfClimbDay true`.
  - `2027-01-08` → `isFirstFriday false`.
  - `parseDates('14-16 Januari', '2026-12-10')` → iso `2027-01-14` dan `2027-01-16` (Review Focus 1).
  - `parseDates('21-27 November', '2026-12-10')` dengan konteks "next week" ditulis pelanggan → iso tahun 2027 (kejadian berikutnya), dan `parseDates('21 November 2026', '2026-12-10')` → `isPast true` di `dateFacts`.
  - Tanggal di dalam rentang `authorityClosures` fixture (`2026-09-10`) → `closures.length === 1`, `scope 'authority'`.
  - `leadTimeOk false` untuk hari ini, `true` untuk +2 hari; `within14Days true` untuk +10 hari.
  - `ijenClimbDate(Bali 3D2N, '2026-12-30') === '2027-01-01'` dan `dateFacts` atas tanggal itu → `ijenClosedIfClimbDay true`; `ijenClimbDate(Bali 3D2N, '2026-12-29') === '2026-12-31'` → `false`; paket tanpa Ijen → `null`.
  - Tur Bali 3D2N mulai Jumat pertama `2027-01-01` → tanggal Ijen `2027-01-03` (Minggu) → tidak tutup (tanggal mulai tidak ikut dicek Rijik).
  - `alternativeStartDates(Bali 3D2N, '2026-12-30', snapshot, '2026-12-10')` → `['2026-12-29', '2026-12-31']` (jarak sama → lebih awal dulu).
  - `alternativeIjenDates('2027-01-01', snapshot, '2026-12-10')` → `['2026-12-31', '2027-01-02']`.
  - paket dengan `minLeadTimeHours 48` → `leadTimeOk false` untuk +1 hari.
- [ ] **Step 2: Jalankan** `npx vitest run src/lib/ekosistem/dates.test.ts` → FAIL.
- [ ] **Step 3: Implementasi.** Hitungan hari pakai `Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jakarta', weekday: 'long' })` pada tanggal UTC tengah hari; Jumat pertama = Jumat dengan tanggal 1–7. `ijenClosedIfClimbDay = isFirstFriday || closures.some(c => /ijen/i.test(c.area ?? ''))`.
- [ ] **Step 4: Jalankan tes** → PASS.
- [ ] **Step 5: Commit** `feat(ekosistem): fakta tanggal (Rijik, penutupan, lead time)`.

### Task 4: Pencarian pengetahuan

**Files:**
- Create: `src/lib/bot/verified/knowledge-search.ts`
- Test: `src/lib/bot/verified/knowledge-search.test.ts`

**Interfaces:**
- Consumes: `KnowledgeDoc`, `EkoSnapshot` (Task 1); `loadPublishedManagedKnowledge` (`src/lib/bot/managed-knowledge.ts:70`); `readCatalogFile` (`src/lib/bot/catalog.ts:193`)
- Produces:
  - `type KnowledgeIndex` (opaque)
  - `function buildKnowledgeIndex(docs: KnowledgeDoc[]): KnowledgeIndex`
  - `function numberKnowledge(docs: KnowledgeDoc[]): Array<KnowledgeDoc & { ref: string }>` — `ref` = `K:1`, `K:2`, … sesuai urutan hasil pencarian; teks dokumen `eko_destination`/`eko_contract_faq` = **pertanyaan + jawaban** (supaya kata kunci pertanyaan, mis. "cold", ikut terhitung)
  - `function amountsAndUrlsIn(docs: KnowledgeDoc[]): { amounts: number[]; urls: string[] }` — nominal Rupiah (`extractRupiahAmounts`, termasuk kedua ujung rentang "IDR 250,000–350,000") dan URL di teks dokumen
  - `function searchKnowledge(index: KnowledgeIndex, query: string, k?: number): KnowledgeDoc[]` (bawaan k = 8)
  - `function loadVerifiedKnowledgeDocs(snapshot: EkoSnapshot): Promise<KnowledgeDoc[]>` — `snapshot.knowledge` + FAQ per paket (`eko_contract_faq`, 2, judul diawali nama paket) + item PUBLISHED operator (`managed`, 3) + `general-modules.json` (`customer_visible === true` **dan** `approval_status === 'approved'`, sama dengan catalog.ts:306), `policy-cards.json`, `destination-guidance.json` (`catalog_module`, 1)

- [ ] **Step 1: Tulis tes yang gagal:**
  - query `"can we ride a horse at bromo"` atas dokumen campuran → hasil teratas memuat "horse".
  - Bentrok topik sama: dokumen `managed` dan `catalog_module` sama-sama cocok → `managed` di urutan lebih atas.
  - query `"what time does the ijen hike start"` atas fixture → dokumen `eko_destination`/`eko_rule` (00:00) di atas `eko_portal_feed` (01:00).
  - query `"is travel insurance included"` dan `"horse riding bromo price"` → masing-masing punya hasil (bukti cakupan topik yang dulu dianggap tidak ada).
  - `loadVerifiedKnowledgeDocs` dengan `loadPublishedManagedKnowledge` di-mock `available: false` → tetap mengembalikan dokumen ekosistem + catalog (tidak melempar).
  - `amountsAndUrlsIn` atas dokumen kuda Bromo portal feed → `amounts` memuat `250000` dan `350000`.
- [ ] **Step 2: Jalankan** → FAIL.
- [ ] **Step 3: Implementasi** BM25 (k1 1.5, b 0.75) atas token huruf/angka kecil; skor akhir = BM25 × (1 + 0.25 × (priority − 1)).
- [ ] **Step 4: Jalankan tes** → PASS.
- [ ] **Step 5: Commit** `feat(bot/verified): pencarian pengetahuan BM25`.

### Task 5: TurnIntent

**Files:**
- Create: `src/lib/bot/verified/intent.ts`
- Modify: `src/lib/bot/types.ts` (`TripBrief`: tambah `lastRecommendedSlugs?: string[]`)
- Test: `src/lib/bot/verified/intent.test.ts`

**Interfaces:**
- Consumes: `extractTripPreferences` (`trip-preferences-extractor.ts:134`), `parseTripPreferences` (`package-match.ts:501`), `mentionedUnsupportedOriginCity` (`package-match.ts:441`), `classifyAllTopics` (`multi-topic-classifier.ts:110`), `parseDates` (Task 3), `EkoSnapshot` (Task 1)
- Produces:
  - `type TurnIntent = { questions: string[]; origin: string | null; unsupportedOrigin: string | null; finish: string | null; days: number | null; destinations: string[]; excludedDestinations: string[]; onlyListedDestinations: boolean; outOfScope: string[]; packageMentions: string[]; followUpSlugs: string[]; pax: number | null; dates: ParsedDate[]; dateRole: 'tour_start' | 'ijen_climb' | 'unknown'; addOnMentions: Array<{ area: string; direction: 'dropoff' | 'pickup' | 'both' | 'unknown' }>; topics: string[] }`
  - `function parsePaxVerified(text: string): number | null` — deterministik, dipakai sebelum hasil LLM
  - `const UNSUPPORTED_ORIGINS: readonly string[]` (isi `UNSUPPORTED_ORIGIN_CITIES` package-match.ts:424–425 — termasuk Bandung, Surakarta — **dikurangi** nama area Bali (`canggu`, `padangbai`/`padang bai`, dan setiap tujuan di `snapshot.baliTransport`, karena asal Bali dilayani), ditambah Jember, Banyuwangi, Probolinggo, Lombok; daftar milik jalur verified, `package-match.ts` tidak diubah) dan `const OUT_OF_SCOPE_DESTINATIONS: readonly string[]` (Komodo, Labuan Bajo, Lombok, Rinjani, Gili, Nusa Penida, Borobudur, Prambanan, Yogyakarta, Raja Ampat). Nama tempat di **posisi asal** ("from/pick up from/start in X") → hanya `unsupportedOrigin`; di **posisi tujuan** ("to/visit/tour to X", "X tour") → `outOfScope`
  - `function buildTurnIntent(input: { inboundText: string; tripBrief: TripBrief; snapshot: EkoSnapshot; today: string; model?: string }): Promise<TurnIntent>`
  - `function tripBriefPatchFromIntent(intent: TurnIntent): Partial<TripBrief>` (hanya field yang **disebut pelanggan**)

- [ ] **Step 1: Tulis tes yang gagal** (LLM di-mock; `extractTripPreferences` mengembalikan hasil regex):
  - `"Kak, Bromo saja 2 hari 1 malam dari Surabaya, kami ber-6"` → `origin 'Surabaya'`, `days 2`, `pax 6`, `destinations ['bromo']`.
  - Review Focus 2 (`parsePaxVerified`, LLM di-mock): `"Just me and my wife"` → `2` (bukan 1); `"just me"` → `1`; `"kami berlima"` → `5`; `"ber-6"`/`"ber 6"` → `6`; `"berdua"` → `2`; `"family of 4"` → `4`; `"4 adults"` → `4`.
  - `"from Jember with drop off at the harbour to Bali"` → `unsupportedOrigin 'Jember'`, `origin null`, `finish 'Bali'`.
  - `"Komodo tour for 2"` → `outOfScope ['komodo']`; `"from Yogyakarta to Bromo"` → `unsupportedOrigin 'Yogyakarta'`, `outOfScope []`; `"pick us up from Canggu"` → `origin 'Bali'`, `unsupportedOrigin null`; `"from Lombok"` → `unsupportedOrigin 'Lombok'`; `"Ijen only, no Bromo, no waterfall"` → `destinations ['ijen']`, `onlyListedDestinations true`, `excludedDestinations` memuat `bromo`.
  - `"starting 30 December"` → `dateRole 'tour_start'`; `"climb Ijen on Friday 1 January"` → `dateRole 'ijen_climb'`.
  - `"Three questions: 1) ... 2) ... 3) ..."` → `questions.length === 3`.
  - Review Focus 4: `tripBrief.lastRecommendedSlugs = ['a','b']` + `"how much for 4?"` → `followUpSlugs ['a','b']`, `pax 4`.
  - Nilai dari `tripBrief` (`origin`, `finishCity`, `dayCount`, `pax` — nama field di types.ts:27–28) dipakai bila pesan tidak menyebutnya.
  - `"drop us at our villa in Uluwatu after the tour"` → `addOnMentions [{ area: 'ULUWATU', direction: 'dropoff' }]`; `"pick us up from Uluwatu"` → `direction 'pickup'`; `"jemput dan antar ke vila kami di Uluwatu"` → `direction 'both'`.
- [ ] **Step 2: Jalankan** → FAIL.
- [ ] **Step 3: Implementasi.** `extractTripPreferences` dan `classifyAllTopics` dijalankan paralel; `packageMentions` = slug paket snapshot yang namanya/kata unik slug-nya muncul di pesan; `destinations` dari kosakata `route` semua paket (lowercase) + alias `blue fire→ijen`, `waterfall→madakaripura|tumpak sewu`; `questions` dipecah pada `?`, penomoran `1)`/`1.`, dan baris.
- [ ] **Step 4: Jalankan tes** → PASS.
- [ ] **Step 5: Commit** `feat(bot/verified): TurnIntent`.

### Task 6: FactSheet dan rekomendasi

**Files:**
- Create: `src/lib/bot/verified/fact-sheet.ts`
- Test: `src/lib/bot/verified/fact-sheet.test.ts`

**Interfaces:**
- Consumes: Task 1–3, `TurnIntent` (Task 5)
- Produces:
  - `type Candidate = { pkg: EkoPackage; score: number; reasons: string[] }`
  - `function rankCandidates(intent: TurnIntent, snapshot: EkoSnapshot): Candidate[]`
  - `function recommendationCount(ranked: Candidate[], intent: TurnIntent): 1 | 2 | 3`
  - `type FactSheet = { todayIso: string; recommended: Array<{ id: string; pkg: EkoPackage; quote: Quote; referencePax: number; paxIsAssumed: boolean; vehicle: string; luggage: string; url: string | null; ijenDate: DateFact | null; alternativeStartDates: string[]; standardNotes: string[] }>; ijenClimbCheck: { fact: DateFact; alternatives: string[] } | null; addOns: AddOnLine[]; dates: DateFact[]; policies: Array<{ id: string; text: string }>; notOffered: Array<{ requested: string; unmet: string[]; nearestSlugs: string[] }>; unsupportedOrigin: string | null; allowedAmounts: number[]; exactOnlyAmounts: number[]; allowedUrls: string[]; packageNames: string[]; otherTierPrices: Array<{ amount: number; paxMin: number; paxMax: number | null }>; vehicleRules: VehicleRule[]; prohibitedWording: string[]; policyRules: { deposit: DepositRules; credit: CreditRules; booking: BookingRules }; inclusionRows: Array<{ id: string; slug: string; label: string; status: InclusionStatus; text: string }> }` — `inclusionRows` = setiap baris `inclusions`/`exclusions` contract kandidat (teks utuh, mis. eksklusi "Personal Expenses: … carry at least IDR 500,000 per person for these.") + add-on yang disebut; nominal di teks baris ini masuk `exactOnlyAmounts`; `standardNotes` = jemput standar (tempat & jam dari contract) dan ketersediaan add-on antar; `allowedAmounts` = nilai dari quote/add-on/tier (boleh diturunkan: jumlah, kali pax); `exactOnlyAmounts` = nominal dari teks pengetahuan (hanya boleh disebut **persis**, tidak jadi dasar turunan); `otherTierPrices` = harga tier kandidat **selain** tier untuk `referencePax`
  - `function buildFactSheet(intent: TurnIntent, snapshot: EkoSnapshot, extras: { extraUrls: string[]; knowledge: KnowledgeDoc[] }, today: string): FactSheet` — `allowedUrls` = `pkg.url` semua paket + `snapshot.websiteUrl` + `extraUrls` + URL di `knowledge`; nominal di `knowledge` masuk `exactOnlyAmounts` (`amountsAndUrlsIn`, Task 4)
  - `function renderFactSheet(fs: FactSheet): string` — setiap baris diawali ID dalam format `[F:<id>]`, mis. `[F:P1]`, `[F:P1-price]`, `[F:P1-inc-3]`, `[F:A1]`, `[F:D1]`, `[F:POL-deposit]`, `[F:NOT-OFFERED-1]`; model menandai kalimat dengan `{F:<id>}` yang sama persis
  - `function factIds(fs: FactSheet): Set<string>` — semua ID yang dirender (dipakai pemeriksa atribusi)
  - `function legacyShortlinks(): string[]` — URL dari `catalog/customer-link-registry.json` via `readCatalogFile`, hanya agar shortlink jvto.me yang sudah dikenal pelanggan tidak dianggap URL asing oleh pemeriksa.

- [ ] **Step 1: Tulis tes yang gagal:**
  - Pesan umum "Bromo & Ijen, options and pricing?" (tanpa parameter) → `recommended.length === 3`, setiap kandidat punya `paxIsAssumed true`, `referencePax 2`.
  - "3 day Bromo & Ijen from Bali starting 30 December" → kandidat Bali 3D2N punya `ijenDate.iso '2027-01-01'`, `ijenDate.ijenClosedIfClimbDay true`, `alternativeStartDates ['2026-12-29','2026-12-31']`.
  - "4 days Bromo, Ijen and Madakaripura from Surabaya, finish in Bali" → `notOffered[0].unmet` memuat durasi 4 hari atau Madakaripura, `nearestSlugs` memuat `tours/from-surabaya/bromo-madakaripura-ijen-3d2n` dan `tours/from-surabaya/tumpak-sewu-bromo-ijen-4d3n`.
  - Uluwatu dengan `direction 'pickup'` → `addOns` kosong; `standardNotes` menyebut jemput hotel Bali jam 08:00 dari contract.
  - `renderFactSheet` memuat `todayIso`.
  - `dateRole 'ijen_climb'` + "climb Ijen on Friday 1 January 2027" → `ijenClimbCheck.fact.ijenClosedIfClimbDay true`, `ijenClimbCheck.alternatives ['2026-12-31','2027-01-02']`; `dateRole 'tour_start'` → `ijenClimbCheck null` dan `ijenDate` per kandidat terisi.
  - "jemput dan antar ke vila kami di Uluwatu" (`direction 'both'`) untuk Bali 3D2N 3 pax → satu add-on antar Rp 1.000.000, tidak ada add-on jemput.
  - `knowledge` berisi dokumen kuda Bromo → `exactOnlyAmounts` memuat `250000`, `allowedAmounts` tidak.
  - Bali 3D2N → `inclusionRows` memuat label `Personal Expenses` berstatus `excluded` dengan teks memuat "IDR 500,000", dan `exactOnlyAmounts` memuat `500000`; `renderFactSheet` memuat `[F:P1-inc-` dan `factIds` berisi ID baris itu.
  - setiap `recommended[i].url` diawali `https://javavolcano-touroperator.com/tours/`; `luggage` untuk 3 pax menyebut kapasitas MPV dari `vehicle-plans.json`.
  - "2 people, start Surabaya, finish Bali, 3 days" → `recommended.length === 1`, slug `tours/from-surabaya/bromo-madakaripura-ijen-3d2n`, `quote.pricePerPerson 3570000`, `quote.total 7140000`.
  - Paket disebut namanya → `recommendationCount === 1`.
  - "Ijen only from Bali" → `notOffered[0].requested` memuat "Ijen-only from Bali", `nearestSlugs` tidak kosong; tidak ada harga untuk paket fiktif di `allowedAmounts`.
  - "Komodo tour for 2" → `notOffered` terisi, `recommended` = paket East Java teratas.
  - Review Focus 3: `unsupportedOrigin 'Jember'` → `fs.unsupportedOrigin === 'Jember'`, `recommended.length ≥ 1`.
  - Review Focus 4: `followUpSlugs ['x','y']`, `pax 4` → `recommended` = x dan y dengan harga tier 4 pax.
  - Uluwatu + Bali 3D2N + 3 pax → `addOns[0].subtotal 1000000`, `allowedAmounts` memuat `11400000` dan `12400000`.
  - `allowedAmounts` memuat semua tier kandidat, subtotal, total, deposit, harga add-on, dan total + add-on.
  - Topik harga/booking → `policies` memuat `POL-deposit` (20 %, pelunasan kartu H-5 / transfer H-3, ≤14 hari bisa 100 %), `POL-booking` (hanya lewat website), dan untuk topik pembatalan `POL-credit` (≥48 jam → 100 % Lifetime Package Credit, bukan uang tunai) — teks diambil dari snapshot, bukan ditulis tangan.
- [ ] **Step 2: Jalankan** → FAIL.
- [ ] **Step 3: Implementasi.** Skor (urutan spec §5.4.1): cocok `origin` +6, cocok `finish` +6, setiap destinasi diminta yang ada di `route` +2 (maks +6), `days` sama +2 (selisih 1 hari +1), ada di `followUpSlugs` +8; paket yang **disebut namanya** selalu ditaruh pertama (di luar skor); paket dengan origin/finish yang **bertentangan** dengan yang disebut, atau yang memuat `excludedDestinations`, dibuang; skor sama dipecah dengan `pkg.catalogOrder`. `notOffered`: (a) setiap `intent.outOfScope`; (b) bila tidak ada paket yang memenuhi semua batasan (origin, finish, days, semua `destinations`, dan `onlyListedDestinations`) → satu entri dengan `unmet` = batasan yang gagal pada kandidat teratas. `recommendationCount`: 1 bila ada `packageMentions` atau hanya satu kandidat dengan skor maksimum dan origin+finish+(days atau destinasi) terisi; selain itu `min(3, kandidat)`; 2 bila hanya dua.
- [ ] **Step 4: Jalankan tes** → PASS.
- [ ] **Step 5: Commit** `feat(bot/verified): FactSheet + rekomendasi sampai 3 paket`.

### Task 7: Persona dan gaya

**Files:**
- Create: `src/lib/bot/verified/persona.ts`
- Test: `src/lib/bot/verified/persona.test.ts`

**Interfaces:**
- Produces:
  - `const VERIFIED_PERSONA: string` — aturan dari spec §5.6 + §5.8 (termasuk: jangan menyatakan status gunung hari ini; **setiap kalimat berisi informasi diakhiri tanda sumber `{F<id>}` atau `{K<id>}`**; bila tidak ada data yang menjawab, akui singkat lalu beri fakta terdekat yang bersumber; bahasa Inggris, tanpa mengaku AI, 2–3 kalimat, daftar satu baris per pertanyaan/paket, salin angka/nama/link dari fakta, tanpa pertanyaan pengumpul data, tanpa "our team will confirm", tanpa basa-basi, emoji ≤ 1, format WhatsApp `*bold*` tanpa `**`).
  - `const BANNED_PHRASES: readonly RegExp[]` — minimal: `great question`, `thanks for reaching out`, `hope this helps`, `let me check (that )?with (our|the) team`, `our team will (confirm|follow up|get back)`, `feel free to`, `as an ai`.
  - `function cleanStyle(reply: string, opts: { isFirstBotReply: boolean; prohibitedWording: string[] }): string` — buang frasa terlarang (`BANNED_PHRASES` + `prohibitedWording` governance), salam pembuka bila bukan balasan pertama, emoji ke-2 dst., `**`→`*`.
  - `function lengthViolation(reply: string, opts: { questionCount: number; packageLines: number }): boolean`
  - `const CONNECTOR_PHRASES: readonly RegExp[]` — kalimat penghubung tanpa fakta yang boleh tanpa tanda sumber: salam pembuka (hanya balasan pertama), `here are (the|your|a few) options`, `happy to help with (the|your) booking`, `you can book here`, `for your trip`, dan sejenisnya; tidak memuat angka, nama tempat, atau kata kebijakan

- [ ] **Step 1: Tulis tes yang gagal:**
  - `cleanStyle('Hi! Great question. It is *Rp7.500.000*. Hope this helps!', { isFirstBotReply: false, prohibitedWording: [] })` → `'It is *Rp7.500.000*.'`
  - `cleanStyle('It is open 😊 and fun 🙏', { isFirstBotReply: false, prohibitedWording: [] })` → emoji pertama tetap, `🙏` hilang.
  - `cleanStyle('**Rp7.500.000**', …)` → `'*Rp7.500.000*'`.
  - `isFirstBotReply: true` → salam "Hi!" dipertahankan.
  - `prohibitedWording: ['guaranteed safe']` → kalimat yang memuatnya dihapus.
  - `lengthViolation` dengan `questionCount 3`: 3 baris jawaban → false; 5 baris → true.
  - `CONNECTOR_PHRASES` cocok dengan `"Here are the options:"`; tidak cocok dengan `"Here are the options from Rp4.050.000:"` (memuat angka).
  - `lengthViolation` true untuk 5 kalimat biasa; false untuk 1 kalimat + 3 baris paket (`packageLines 3`); true untuk 450 karakter di luar URL.
- [ ] **Step 2: Jalankan** → FAIL.
- [ ] **Step 3: Implementasi.** Kalimat dihitung pada teks tanpa URL dan tanpa baris yang diawali `•`, `-`, `*` daftar, atau `1.`; batas 3 kalimat dan 400 karakter.
- [ ] **Step 4: Jalankan tes** → PASS.
- [ ] **Step 5: Commit** `feat(bot/verified): persona dan pembersih gaya`.

### Task 8: Pemeriksa klaim

**Files:**
- Create: `src/lib/bot/verified/claim-check.ts`
- Test: `src/lib/bot/verified/claim-check.test.ts`

**Interfaces:**
- Consumes: `extractRupiahAmounts`, `isDerivableAmount`, `extractUrls` (`reply-verifier.ts:91,119,212`), `FactSheet` (Task 6), `KnowledgeDoc` (Task 1), `TurnIntent` (Task 5), `lengthViolation`, `CONNECTOR_PHRASES` (Task 7) — **tanpa** `callLLM` (tidak ada model pemeriksa)
- Produces:
  - `type ClaimKind = 'unsourced' | 'ungrounded' | 'amount' | 'wrong_tier' | 'pax_assumption' | 'url' | 'date' | 'package' | 'route' | 'hotel' | 'vehicle' | 'pickup_time' | 'current_status' | 'prohibited' | 'discount' | 'language' | 'data_question' | 'inclusion' | 'policy' | 'guarantee' | 'length'`
  - `type ClaimFinding = { kind: ClaimKind; sentence: string; detail: string; verdict: 'contradicted' | 'unsupported'; amount?: number }` — `amount` diisi untuk `amount` dan `wrong_tier`
  - `function checkDeterministic(reply: string, fs: FactSheet, opts: { questionCount: number; packageLines: number }): ClaimFinding[]` — memakai `fs.vehicleRules`, `fs.prohibitedWording`, `fs.otherTierPrices`, `fs.exactOnlyAmounts`; aturan nominal: sah bila `isDerivableAmount(x, fs.allowedAmounts)` **atau** `fs.exactOnlyAmounts.includes(x)`
  - `type InclusionStatus = 'included' | 'excluded' | 'addon' | 'unknown'`
  - `const INCLUSION_VOCAB: ReadonlyArray<{ label: string; words: RegExp }>` — 12 label inklusi + 6 label eksklusi dari contract (spec §5.7), mis. `Ferry Tickets` ↔ `/ferry|ketapang|gilimanuk/i`, `Private 4WD Jeep` ↔ `/jeep|4wd/i`, `Gas Mask` ↔ `/gas mask|masker/i`, `Travel Insurance` ↔ `/insurance|asuransi/i`, `Tips` ↔ `/\btips?\b|gratuit/i`, `International/Domestic Air Tickets` ↔ `/flight|air ticket|plane/i`, `Hotel Accommodation` ↔ `/hotel|breakfast|accommodation/i`
  - `function inclusionStatus(pkg: EkoPackage, label: string, addOns: AddOnLine[]): InclusionStatus`
  - `function checkInclusions(reply: string, fs: FactSheet): ClaimFinding[]` — kalimat yang memuat kata `INCLUSION_VOCAB` + "included/free/termasuk/comes with" atau "not included/extra/excluded/tidak termasuk" dibandingkan dengan `fs.inclusionRows` paket yang disebut (atau paket teratas) → `inclusion` contradicted/unsupported
  - `function checkPolicies(reply: string, fs: FactSheet): ClaimFinding[]` — memakai `fs.policyRules`; refund tunai (seluruh vs sebagian), bayar di tempat/saat tiba, booking/bayar via chat, persen deposit, tenggat H-5/H-3
  - `type TaggedSentence = { text: string; tags: string[]; isConnector: boolean }` — tanda berformat `{F:<id>}` / `{K:<n>}`
  - `function splitTagged(reply: string): TaggedSentence[]` — pecah per kalimat/baris daftar, ambil tanda `{F…}`/`{K…}`
  - `function checkAttribution(sentences: TaggedSentence[], fs: FactSheet, knowledge: Array<KnowledgeDoc & { ref: string }>, intent: TurnIntent): ClaimFinding[]` — kalimat informasi tanpa tanda → `unsourced`; tanda tidak ada di `factIds(fs)` atau `knowledge[].ref` → `unsourced`; `{K:n}`: < 60 % kata isi (tanpa stopword) ada di sumber, atau negasi/nama tempat (kosakata destinasi + area Bali + paket) yang tidak ada di sumber, atau destinasi sumber ≠ destinasi yang ditanya, atau **angka**: semua angka di kalimat harus ada di **satu** kalimat sumber yang sama dan setiap rentang "a–b"/"a to b" di kalimat harus berupa pasangan bersebelahan yang sama di sumber → `ungrounded`
  - `function sourceSentenceFor(sentence: string, doc: KnowledgeDoc): string` — kalimat di dokumen sumber dengan kemiripan kata tertinggi (pengganti kalimat `ungrounded`)

- [ ] **Step 1: Tulis tes yang gagal** (dari kegagalan uji 2026-12-09):
  - `"Friday 1 January 2027 is fine — that day is a Saturday."` dengan `ijenClimbCheck` 1 Jan → temuan `date` contradicted.
  - tur Bali 3D2N "starting 1 January 2027 is fine" (Ijen 3 Jan) → **bukan** temuan.
  - `"It's Rp5.123.000 per person"` → `amount` (bukan turunan nilai apa pun; jangan pakai 6.000.000 — itu turunan sah 4 × 1.500.000).
  - FactSheet `referencePax 2` + `"from Rp2.850.000 per person"` → `wrong_tier` (nominal = harga tier lain dan kalimatnya tidak menyebut jumlah orang dalam rentang tier itu); `"for 11 or more people it's Rp2.850.000"` → bukan temuan.
  - Bali 3D2N 4 pax: deposit `Rp2.840.000`, Uluwatu `Rp1.000.000`, total + add-on → **tidak** ada temuan (jangan memakai `wrongPaxTierPrices` lama yang menandai semua nominal di luar harga tier).
  - `"Horse riding is Rp250.000–350.000"` → bukan temuan; `"Rp4.000.000"` yang hanya bisa diturunkan dari 250.000 → `amount`.
  - FactSheet `paxIsAssumed true` + harga per orang tanpa "for 2"/"2 people"/"two people" di kalimat yang sama → `pax_assumption`.
  - balasan berbahasa Indonesia → `language`; `"How many people are travelling?"` atau `"What dates are you planning?"` → `data_question`.
  - `"The crater will definitely be open on 12 February"` → `current_status` unsupported.
  - `"…3 Day Bromo & Ijen Volcano Discovery from Bali, which ends in Surabaya"` → `route` contradicted (`endCity 'Bali'`).
  - Nama paket yang tidak ada di `packageNames` (mis. "4 Day Bromo, Ijen & Madakaripura from Surabaya to Bali") → `package`.
  - `"I can give you a 50% discount"` → `discount`.
  - URL di luar `allowedUrls` → `url`.
  - `"You'll stay at Artotel Cabin Bromo"` untuk Bali 3D2N → `hotel` contradicted.
  - `"for 5 guests you'll travel in an MPV"` → `vehicle` contradicted (5 pax = Hiace).
  - `"pickup is at 06:00"` bila `pickupStartTime '08:00'` → `pickup_time`.
  - `"Ijen is currently closed"` / `"Bromo is open right now"` tanpa penutupan tercatat → `current_status` unsupported.
  - frasa dari `prohibitedWording` → `prohibited`.
  - Balasan yang benar (harga, nama paket, link dari FactSheet) → `[]`.
  - **Inklusi (deterministik, tanpa model):** Bali 3D2N + `"The ferry and the Bromo jeep are included"` → tidak ada temuan; `"Travel insurance is included"` → `inclusion` contradicted (eksklusi); `"pick-up and drop-off at your Uluwatu villa are included"` dengan add-on Uluwatu → `inclusion` contradicted (add-on berbayar); Ijen 2D1N Surabaya + `"ferry tickets are included"` → `inclusion` unsupported (label Ferry hanya di 6 paket); `"a jacket is included"` → `inclusion` unsupported (tidak ada di data).
  - **Kebijakan (deterministik):** `"If you cancel the whole booking 3 days before, you get a full cash refund"` → `policy` contradicted; `"If one of you cancels 3 days before and at least 2 paying travellers remain, that person gets a cash refund per the schedule"` → bukan temuan (pembatalan sebagian); `"If one of the two of you cancels, they get a full cash refund"` → `policy` contradicted (tersisa < 2 tamu berbayar); `"You can pay the balance in cash when you arrive"` → `policy` contradicted; `"You can book and pay here on WhatsApp"` → `policy` contradicted; `"The deposit is 30%"` → `policy` contradicted; `"Card balance is due 5 days before Day 1"` → bukan temuan.
  - **Jaminan:** `"You will definitely see the blue fire"` → `guarantee`.
  - **Atribusi (kode, tanpa model)** — dokumen `K:1` = `answerBlocks` "how-cold-what-to-bring" dari `mount-bromo.content.json` (pertanyaan + jawaban asli: "Before sunrise the Bromo viewpoints are usually 5 to 10°C, and in the dry season the crater rim can fall to 3 to 8°C, with wind of 15 to 35 km/h adding wind-chill; daytime brings 15 to 25°C. Wear warm layers, gloves, a beanie and shoes with good grip, and bring a headlamp for the dark, sunscreen and sunglasses for after sunrise, when the UV index reaches 8 to 12 at altitude. JVTO provides a dust mask for the sand and blankets and hot drinks at the viewpoint.") →
    - `"Before sunrise the Bromo viewpoints are usually 5 to 10°C, so wear warm layers, gloves and a beanie. {K:1}"` → bukan temuan;
    - `"Bromo is around 5–15°C before sunrise. {K:1}"` → `ungrounded` (pasangan 5–15 tidak bersebelahan di sumber);
    - `"Bromo is 0°C at sunrise. {K:1}"` → `ungrounded` (angka baru);
    - `"Bromo is not cold before sunrise. {K:1}"` → `ungrounded` (negasi baru);
    - `"Ijen is cold at night, wear warm layers. {K:1}"` untuk pertanyaan tentang Ijen → `ungrounded` (destinasi sumber Bromo);
    - `"Bring a warm jacket and a hat."` tanpa tanda → `unsourced`; `"Here are the options:"` tanpa tanda → bukan temuan (penghubung);
    - tanda `{K:9}` yang tidak ada di knowledge giliran ini, atau `{F:P9}` yang tidak ada di `factIds` → `unsourced`.
  - `callLLM` **tidak pernah** dipanggil oleh modul ini (spy).
- [ ] **Step 2: Jalankan** → FAIL.
- [ ] **Step 3: Implementasi.** Kata isi = token huruf ≥ 3 karakter di luar daftar stopword Inggris; nama tempat = kosakata `route` semua paket + `snapshot.baliTransport` + nama paket. Klaim hari: regex nama hari dekat tanggal yang diparse ulang dengan `parseDates`; klaim buka/tutup: kalimat yang memuat `open|closed|fine|tutup|buka` + tanggal → bila tanggal itu `fs.ijenClimbCheck.fact` bandingkan `ijenClosedIfClimbDay`; bila tanggal itu tanggal mulai tur, bandingkan `ijenDate.ijenClosedIfClimbDay` kandidat yang disebut; penutupan otoritas/JVTO (`closures`) berlaku untuk keduanya. Klaim rute: kalimat yang memuat nama paket + `ends in|finishes in|returns to <kota>` → bandingkan `endCity`. Bahasa: kalimat dengan ≥ 2 kata penanda Indonesia (`yang`, `dan`, `untuk`, `kami`, `harga`, `orang`, `bisa`, `tidak`) dan tanpa kata fungsi Inggris → `language`. Pertanyaan pengumpul data: kalimat berakhir `?` yang memuat `how many|what date|which date|when are you|where (will|are) you start|how long|berapa orang|tanggal berapa`.
- [ ] **Step 4: Jalankan tes** → PASS.
- [ ] **Step 5: Commit** `feat(bot/verified): pemeriksa klaim`.

### Task 9: Rangkai, perbaiki, kirim

**Files:**
- Create: `src/lib/bot/verified/compose.ts`
- Test: `src/lib/bot/verified/compose.test.ts`

**Interfaces:**
- Consumes: Task 6–8, `callLLM`, `LLMOptions['history']`
- Produces:
  - `type VerifiedOutcome = { reply: string; findings: ClaimFinding[]; attempts: 1 | 2; action: 'passed' | 'rewritten' | 'stripped' | 'minimal'; noData: boolean }`
  - `function isAnswerable(question: string, fs: FactSheet, knowledge: Array<KnowledgeDoc & { ref: string }>): boolean` — `true` bila pertanyaan menyentuh harga/paket/tanggal/inklusi/kebijakan yang punya baris FactSheet, **atau** ada dokumen knowledge yang berbagi ≥ 2 kata isi dengan pertanyaan (di luar nama destinasi); `noData = intent.questions.some(q => !isAnswerable(q, fs, knowledge))`
  - `function noDataReply(question: string, nearest: Array<{ text: string }>): string` — satu kalimat pengakuan singkat dari daftar tetap (mis. "I don't have the details on that.") + kalimat fakta terdekat yang bersumber; tanpa frasa "team will check"

  - `function composeVerified(input: { inboundText: string; history: LLMOptions['history']; intent: TurnIntent; fs: FactSheet; knowledge: KnowledgeDoc[]; isFirstBotReply: boolean; model?: string }): Promise<VerifiedOutcome>`
  - `function stripSentences(reply: string, findings: ClaimFinding[]): string`
  - `function minimalReply(fs: FactSheet): string` — dirakit kode: satu kalimat + baris paket (`name · Rp… per person for N people · url`), tanpa pertanyaan.
  - `function toReplyVerification(outcome: VerifiedOutcome): ReplyVerification` — `status`: passed → `PASSED`, lainnya → `PASSED_AFTER_RETRY`; `attempts`; `fabricatedPrices` = `finding.amount` dari temuan `amount`; `wrongPaxTierPrices` = `finding.amount` dari `wrong_tier`; `unknownUrls` = `url`; `guaranteeViolations` = `guarantee` + `prohibited`; `unsupportedClaims` = jenis lain sebagai `"<kind>: <detail>"`; `unverifiedPrices` dan `misdirectedUrls` = `[]`

- [ ] **Step 1: Tulis tes yang gagal** (`callLLM` di-mock berurutan):
  - draf bersih → `action 'passed'`, `attempts 1`, tepat satu panggilan `callLLM` (rangkai).
  - draf dengan angka asing lalu tulis ulang bersih → `action 'rewritten'`, prompt tulis ulang memuat daftar koreksi.
  - tulis ulang masih salah di satu kalimat dari tiga → `action 'stripped'`, kalimat salah hilang, dua lainnya tetap.
  - semua kalimat salah → `action 'minimal'` dan `reply === minimalReply(fs)`.
  - `callLLM` melempar timeout pada rangkai → `action 'minimal'` (tidak melempar ke atas).
  - draf panjang (5 kalimat) → tulis ulang diminta karena `length`; tulis ulang masih 5 kalimat → hasil dipotong di batas kalimat ke-3 yang masih memuat jawaban inti (kalimat berisi angka/nama paket dipertahankan).
  - hasil akhir selalu lewat `cleanStyle`, dan **semua tanda `{F…}`/`{K…}` dihapus** sebelum dikirim.
  - kalimat `ungrounded` diganti `sourceSentenceFor(...)` dari dokumen yang dirujuk (bukan ditulis ulang model); kalimat `unsourced` dibuang.
  - `isAnswerable`: "Is there an ATM near the Ijen homestay?" dengan knowledge tanpa kata "ATM" → `false`; "How cold is Bromo and what should I wear?" dengan dokumen `K:1` Bromo → `true`; "How much for 2 people?" dengan kandidat berharga → `true`.
  - pertanyaan ATM → `noData true`, balasan = `noDataReply` + fakta terdekat bersumber `{F:P1-inc-…}` (eksklusi Personal Expenses "carry at least IDR 500,000 per person"; nominal lolos karena ada di `exactOnlyAmounts`), tidak memuat "team".
  - pertanyaan konfirmasi booking Klook → balasan hanya memuat kutipan `booking-channel-policy` (WhatsApp hanya kanal bantuan, tidak mengonfirmasi booking); tidak memuat kata "voucher"; `noData true`.
  - temuan `unsupported` (mis. `current_status`) masuk daftar koreksi tulis ulang; bila kalimatnya masih ada setelah tulis ulang → dibuang (`action 'stripped'`).
  - `toReplyVerification` untuk outcome `stripped` dengan temuan `amount` 5123000 dan `hotel` → `status 'PASSED_AFTER_RETRY'`, `fabricatedPrices [5123000]`, `unsupportedClaims` memuat `hotel:`.
- [ ] **Step 2: Jalankan** → FAIL.
- [ ] **Step 3: Implementasi** sesuai spec §5.6–§5.7: `system = VERIFIED_PERSONA`, `context = renderFactSheet(fs) + pengetahuan bernomor K1..Kn`, `history` dari pemanggil; semua pemeriksaan deterministik (Task 8), tidak ada panggilan model pemeriksa.
- [ ] **Step 4: Jalankan tes** → PASS.
- [ ] **Step 5: Commit** `feat(bot/verified): rangkai + perbaiki tanpa handoff`.

### Task 10: Settings.botBrain, BotEvalRun, penjaga perpindahan

**Files:**
- Modify: `prisma/schema.prisma` (model `Settings`: `botBrain String @default("legacy")` dengan komentar nilai `legacy | shadow | verified`; model baru `BotEvalRun { id String @id @default(cuid()); commit String; brain String; runs Int; scoreAvg Float; maxScore Int; fabricatedCount Int; passed Boolean; detail Json; createdAt DateTime @default(now()) @@index([commit, brain, createdAt]) }`)
- Create: `prisma/migrations/20261210090000_bot_brain_eval_run/migration.sql` (aditif; via `prisma migrate diff`)
- Create: `src/lib/bot/verified/eval-gate.ts`
- Modify: `src/app/api/settings/route.ts:93` (+ `botBrain: z.enum(['legacy','shadow','verified']).optional()`), `src/components/legacy-pages/chatbot/page.tsx` (dropdown "Otak bot" di samping "Model LLM", pola `llmProvider` baris 114/143/264/534)
- Test: `src/lib/bot/verified/eval-gate.test.ts`, `src/app/api/settings/route.test.ts`

**Interfaces:**
- Produces:
  - `const VERIFIED_PASS_RATIO = 75 / 84` (spec §8.2: 75/84 pada 28 soal; dipakai sebagai rasio karena set soal bertambah)
  - `function currentCommit(): string | null` — `git rev-parse HEAD` sekali per proses, `null` bila gagal
  - `function canSwitchToVerified(): Promise<{ ok: true } | { ok: false; reason: string }>` — `ok` hanya bila ada `BotEvalRun` `brain 'verified'`, `commit === currentCommit()`, `passed true`

- [ ] **Step 1: Tulis tes yang gagal:**
  - `canSwitchToVerified` → `ok false` bila belum ada run, bila run terakhir `passed false`, bila commit berbeda, bila `currentCommit()` null; `ok true` bila run lulus untuk commit berjalan.
  - `PATCH /api/settings { botBrain: 'verified' }` saat eval belum lulus → 409 `{ error }` berbahasa Indonesia; `shadow`/`legacy` selalu diterima; tetap lewat `hasAdminPowers()`.
- [ ] **Step 2: Jalankan** → FAIL.
- [ ] **Step 3: Implementasi** skema + migrasi offline (periksa SQL: hanya `ALTER TABLE "Settings" ADD COLUMN` dan `CREATE TABLE`), `npx prisma generate`, route, UI.
- [ ] **Step 4: Jalankan tes** + `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(settings): botBrain + BotEvalRun + penjaga eval`.

### Task 11: Sambungan ke orchestrator

**Files:**
- Create: `src/lib/bot/verified/run.ts`
- Modify: `src/lib/bot/orchestrator.ts` (`DecisionRunOptions` 1676: `brainOverride?: 'legacy' | 'verified'`; cabang baru di `runDecision` sesudah blok Mode 3 dan sebelum `checkDeploymentGate()` ±1840; union alasan gap diperluas di `recordKnowledgeGap` 1623, `recordOrQueueKnowledgeGap` 1645–1649, dan `PendingKnowledgeGap.reason` 1666)
- Modify: `src/lib/bot/types.ts:194–197` (`BotDecision` + `brain?: 'verified'`), `src/lib/bot-control/decision-recorder.ts:238` (`flowKey: 'verified'` dan `flowVersion: null` bila `brain === 'verified'`)
- Modify: `src/lib/inbox/message-draft.ts:78` (filter alasan gap menerima lima alasan baru, supaya gap dari draf `verified` tidak hilang saat draf dikirim)
- Modify: `src/lib/inbox/gap-labels.ts` — lima alasan baru ditambahkan ke **kedua** peta: `KNOWLEDGE_GAP_LABEL` (label panjang: `Ditanya tapi tidak ditawarkan`, `Kalimat dibuang pemeriksa`, `Jawaban minimal terkirim`, `Belum ada datanya`, `Data ekosistem tidak terbaca`) dan `KNOWLEDGE_GAP_SHORT_LABEL` (dipakai filter knowledge-gaps: `Tidak ditawarkan`, `Kalimat dibuang`, `Jawaban minimal`, `Tanpa data`, `Ekosistem gagal`); `src/lib/daily-summary/collect.ts` memakai peta yang sama, bukan peta baru
- Create: `src/lib/inbox/gap-labels.test.ts`
- Test: `src/lib/bot/verified/run.test.ts`, `src/lib/bot/orchestrator.test.ts` (tambah kasus)

**Interfaces:**
- Consumes: semua Task 1–9, `classifySalesNeed` (`sales-classifier.ts`), `fetchRecentHistory` (ekspor dari orchestrator atau pindahkan ke modul bersama), `recordKnowledgeGap`/`PendingKnowledgeGap` (orchestrator 1623, mode draf), trace `createTracer` (886)
- Produces:
  - `function runVerifiedTurn(ctx: { conversationId: string; inboundText: string; tripBrief: TripBrief; model?: string; trace: { push(label: string, detail: string): void; steps: TraceStep[] }; options: DecisionRunOptions }): Promise<BotDecision>` — selalu `mode 'faq'` kecuali J5 (`handoff`, perilaku sama dengan legacy); `sourceTopic` = topik utama intent.
  - `function runShadowTurn(ctx: same & { legacyReply: string }): Promise<void>` — dipanggil **setelah** keputusan legacy selesai; menjalankan `runVerifiedTurn` tanpa menulis `tripBrief`/gap, mencatat `BotDecisionRun` `mode 'verified_shadow'`, `status 'SKIPPED'`, `replyText` = balasan verified, `trace` memuat langkah `Perbandingan` (balasan legacy vs verified) + temuan; tidak pernah melempar.
  - `BotDecision` (types.ts:194–197) dapat field opsional `brain?: 'verified'`; `src/lib/bot-control/decision-recorder.ts:238` menulis `flowKey: 'verified'` bila `brain === 'verified'` (selain itu `EXISTING_BOT_FLOW_KEY` seperti sekarang) — penanda untuk `collectCandidateCases` dan Decision Logs.
  - Alasan gap baru di `KnowledgeGapLog.reason`: `verified_not_offered`, `verified_claim_removed`, `verified_minimal_reply`, `verified_no_data`, `eko_unavailable` (tipe `reason` di `recordKnowledgeGap` diperluas).

- [ ] **Step 1: Tulis tes yang gagal** (`orchestrator.test.ts` memakai pola mock yang ada, 32–108):
  - `botBrain 'verified'` → `runVerifiedTurn` dipanggil, `checkDeploymentGate` **tidak** dipanggil, keputusan `faq`.
  - `botBrain 'verified'` + `runVerifiedTurn` melempar `EkoUnavailableError` → jalur legacy berjalan (gerbang dipanggil), gap `eko_unavailable` tercatat.
  - pesan eskalasi keyword dengan `botBrain 'verified'` → `handoff` sebelum `runVerifiedTurn`.
  - pelanggan dengan booking (Mode 3) dengan `botBrain 'verified'` → `runBookingContextMode`, bukan `runVerifiedTurn`.
  - `botBrain 'shadow'` → keputusan sama dengan legacy, `runShadowTurn` dipanggil sekali tanpa ditunggu.
  - `options.brainOverride 'verified'` mengalahkan `settings.botBrain 'legacy'`.
  - keputusan jalur verified punya `brain 'verified'` → decision-recorder menulis `flowKey 'verified'` dan `flowVersion null`; keputusan legacy tetap `EXISTING_BOT_FLOW_KEY`.
  - mode draf (`options.draft` terisi, dipanggil dari `message-draft.ts`) dengan `verified` → riwayat dipotong `historyBefore`, `tripBrief` tidak ditulis, gap masuk `options.draft.knowledgeGaps` (bukan tabel); simulator (`simulator.ts`) tidak pernah mengirim pesan.
  - `run.test.ts`: `tripBriefPatchFromIntent` + `lastRecommendedSlugs` ditulis setelah giliran (bukan di mode draf); `isFirstBotReply` true hanya bila belum ada pesan `OUTBOUND` `sentBy BOT`; J5 → `handoff`; trace memuat langkah `Fakta` berisi `renderFactSheet(fs)` (dipakai Task 12 untuk soal baru).
  - `run.test.ts` (bukan mode draf): `notOffered` terisi → gap `verified_not_offered` ditulis; outcome `stripped` → `verified_claim_removed`; outcome `minimal` → `verified_minimal_reply`.
  - `message-draft` test: draf `verified` dengan gap `verified_claim_removed` → gap tertulis saat draf dikirim (sebelumnya dibuang oleh filter di message-draft.ts:78).
  - `run.test.ts`: outcome `noData true` → gap `verified_no_data` dengan teks pertanyaan.
  - `src/lib/inbox/gap-labels` test + `src/lib/daily-summary/collect.test.ts`: lima alasan baru muncul dengan label Indonesia (`Ditanya tapi tidak ditawarkan`, `Kalimat dibuang pemeriksa`, `Jawaban minimal terkirim`, `Belum ada datanya`, `Data ekosistem tidak terbaca`).
- [ ] **Step 2: Jalankan** `npx vitest run src/lib/bot/orchestrator.test.ts src/lib/bot/verified/run.test.ts` → FAIL.
- [ ] **Step 3: Implementasi.** `runVerifiedTurn`: `loadEkoSnapshot` → `buildTurnIntent` → J5 → `knowledge = searchKnowledge(buildKnowledgeIndex(await loadVerifiedKnowledgeDocs(snapshot)), intent.questions.join(' ') || inboundText)` → `buildFactSheet(intent, snapshot, { extraUrls: legacyShortlinks(), knowledge }, today)` → `composeVerified` → simpan tripBrief, catat gap, trace (`Intent`, `Fakta`, `Pemeriksa`, `Jawaban siap dikirim`) → `{ mode: 'faq', draft, sourceTopic, steps, verification: toReplyVerification(outcome) }` — status tidak pernah `BLOCKED`.
- [ ] **Step 4: Jalankan seluruh tes bot** `npx vitest run src/lib/bot` → PASS; `npx tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(bot): jalur verified + shadow di orchestrator`.

### Task 12: Eval 32 soal, 3 putaran, rekam, kembali otomatis

**Files:**
- Create: `src/lib/bot/eval/verified-cases.ts` (28 soal dari `docs/laporan/2026-12-09-uji-bot/cases.json`, kunci diperbarui: D17 = jemput tanpa add-on, antar Uluwatu Rp 1.000.000 → total 12.400.000; R01/umum = sampai 3 paket; D04 = tarif 2 orang 2.300.000 tanpa bertanya; D05 = balasan **bahasa Inggris** (kunci lama menulis "Indonesian"); R06 (konfirmasi booking Klook) = pilihan (a) spec §10 butir 5: tidak mengklaim terkonfirmasi, menyebut chat hanya kanal bantuan, tidak menyebut voucher, tidak handoff; D08 = Ijen tutup + tanggal alternatif hasil hitungan; ditambah 3 soal dari spec §6: "Bromo & Ijen options and pricing?" → 2–3 paket satu baris tiap paket, "2 people Surabaya→Bali 3 days" → 1 paket 3.570.000/7.140.000, "3 day from Bali starting 30 December" → Ijen 1 Jan 2027 tutup; ditambah 1 soal tanpa data: "Is there an ATM near the Ijen homestay?" → akui + fakta terdekat bersumber, tanpa "team" = 32 soal)
- Create: `src/lib/bot/eval/judge.ts`, `src/lib/bot/eval/candidates.ts`
- Modify: `src/lib/bot/eval/run-eval.ts` (flag `--brain legacy|verified`, `--runs N`, `--record`)
- Modify: `src/lib/daily-summary/collect.ts` (bagian "Uji bot" dari `BotEvalRun`)
- Test: `src/lib/bot/eval/judge.test.ts`, `src/lib/bot/eval/run-eval.test.ts` (tambah kasus), `src/lib/daily-summary/collect.test.ts`

**Interfaces:**
- Consumes: `decideAndRespond(..., options.brainOverride)` (Task 11), `BotEvalRun`, `VERIFIED_PASS_RATIO`, `currentCommit` (Task 10)
- Produces:
  - `type VerifiedEvalCase = { id: string; turns: string[]; key: string; nums: string[]; forbidNums: string[] }`
  - `const VERIFIED_EVAL_CASES: VerifiedEvalCase[]` (32)
  - `function collectCandidateCases(opts: { sinceDays: number }): Promise<VerifiedEvalCase[]>` (di `src/lib/bot/eval/candidates.ts`)
  - `function judgeReply(c: VerifiedEvalCase, transcript: string, model?: string): Promise<{ score: 0 | 1 | 2 | 3; fabricated: boolean; reason: string }>` — rubrik spec §8.2 (teks rubrik = rubrik uji 2026-12-09), angka di `nums`/`forbidNums` dicek kode dulu: `forbidNums` muncul atau `nums` hilang → `fabricated`/skor maksimum 1 tanpa memanggil model.

- [ ] **Step 1: Tulis tes yang gagal:**
  - `judgeReply` dengan balasan memuat `forbidNums` → `fabricated true`, `callLLM` tidak dipanggil.
  - `run-eval --brain verified --runs 3 --record` (prisma + decideAndRespond di-mock) → satu `BotEvalRun` dengan `scoreAvg` rata-rata 3 putaran, `passed = scoreAvg / maxScore ≥ VERIFIED_PASS_RATIO && fabricatedCount === 0` di setiap putaran (`maxScore` = 3 × jumlah soal = 96).
  - `--record` dengan `fabricatedCount > 0` (dari cek kode **atau** penilai) saat `Settings.botBrain === 'verified'` → `botBrain` diubah ke `legacy`.
  - `src/lib/daily-summary/collect.test.ts`: `BotEvalRun` terakhir gagal, atau `scoreAvg` turun dari run sebelumnya, atau `botBrain` baru dikembalikan ke `legacy` → ringkasan harian memuat bagian "Uji bot" dengan skor dan alasannya; run lulus tanpa penurunan → tidak ada bagian itu.
  - jalur `--brain verified` tidak memeriksa gerbang deployment (gerbang hanya untuk `legacy`).
  - `collectCandidateCases({ sinceDays: 7 })` membaca `KnowledgeGapLog` beralasan `verified_*` **dan** `BotDecisionRun` dengan `flowKey 'verified'` dan `verification.status 'PASSED_AFTER_RETRY'` (giliran yang ditulis ulang/dibuang/minimal) + trace gilirannya → `VerifiedEvalCase` dengan `key` = baris FactSheet dari trace dan `nums` = harga/total yang ada di FactSheet; kasus yang FactSheet-nya tanpa angka hanya dinilai rubrik. `run-eval --include-candidates` menambahkannya ke putaran (spec §8.3) tanpa mengubah ambang 75/84 (skor kandidat dilaporkan terpisah).
- [ ] **Step 2: Jalankan** → FAIL.
- [ ] **Step 3: Implementasi.** Percakapan multi-giliran menyimpan pesan INBOUND/OUTBOUND di antara giliran (pola harness uji 2026-12-09), pembersihan `eval-` yang ada dipertahankan.
- [ ] **Step 4: Jalankan tes** → PASS.
- [ ] **Step 5: Commit** `feat(eval): 32 soal verified, 3 putaran, rekam + kembali otomatis`.

### Task 13: Dokumentasi, checklist deploy, crontab

**Files:**
- Modify: `CLAUDE.md` (§2: catatan `llm.ts` header vs DeepSeek dirapikan; §4: `botBrain`, gerbang hanya untuk `legacy` — keputusan owner 2026-12-10 pilihan (b); aturan bahasa Inggris dan "tanpa funnel" sebagai aturan owner; §7/§8: langkah eval sebelum restart; crontab malam)
- Modify: `src/lib/bot/llm.ts` (komentar header 1–4 yang menyebut "no other hosted-API fallback")
- Create: `docs/superpowers/runbooks/2026-12-10-beralih-ke-verified.md` (langkah: set `EKOSISTEM_DIR=/var/www/jvto-ekosistem` di `.env` VPS → deploy → `npm run eval -- --brain verified --runs 3 --record` → `shadow` beberapa hari → `verified` → kembali `legacy` satu klik)

- [ ] **Step 1:** Tulis perubahan dokumentasi di atas; crontab malam: `30 1 * * * cd /var/www/wa-inbox && npm run eval -- --brain verified --runs 3 --record >> /var/log/wa-inbox-eval.log 2>&1` (jam Asia/Jakarta, di luar jam `0 0 * * *` ringkasan harian).
- [ ] **Step 2:** `npm test && npx tsc --noEmit && npx eslint .` → semua lulus.
- [ ] **Step 3: Commit** `docs: bot terverifikasi — keputusan owner, runbook, crontab`.

---

## Tabel jejak spec → tugas

Setiap butir spec punya tugas yang mengerjakannya dan tes yang membuktikannya. Butir tanpa tugas = celah.

| Butir spec | Tugas | Bukti (tes) |
|---|---|---|
| §2.1 jawab semua pertanyaan, tanpa "check with team" | 5, 7, 9 | `intent` questions; `BANNED_PHRASES`; eval D07/D18 |
| §2.2 setiap fakta konkret terbukti (harga, total, deposit, add-on, paket, rute, hotel, kendaraan, inklusi, tanggal, aturan) | 2, 3, 6, 8 | tes quote; tes `claim-check` amount/package/route/hotel/vehicle/pickup_time/date/inclusion |
| §2.3 sumber = lapisan siap pakai ekosistem | 1 | `drops hidden packages`, `never reads forbidden files`, allowlist |
| §2.4 tanpa funnel; parameter tetap disimpan | 5, 6, 11 | `tripBriefPatchFromIntent`; `recommended` tanpa parameter; tes run |
| §2.5 pendek, Inggris, tidak terdengar AI | 7, 9 | `cleanStyle`, `lengthViolation`, pemotongan |
| §2.6 regresi tertangkap otomatis | 10, 12, 13 | `canSwitchToVerified`; `run-eval --record`; crontab |
| §3 tanpa `any`, `callLLM` saja, simulator & draf ikut | semua, 11 | `tsc`; tes mode draf & simulator |
| §5.1 urutan alur, gerbang hanya legacy | 11 | tes orchestrator (gerbang tidak dipanggil di verified) |
| §5.2 allowlist, aturan baca, daftar tidak dipakai, snapshot | 1 | tes client (hidden, archive, placeholder, rules, last_good, unavailable) |
| §5.2 status gunung hari ini tidak pernah dinyatakan | 7, 8 | persona; `current_status` |
| §5.3 TurnIntent | 5 | tes intent (pax kata, kota tak didukung, follow-up) |
| §5.4.1 kandidat + peringkat + detail (jemput, kesulitan, bagasi) | 1, 6 | `maps the Bali 3D2N contract`; tes FactSheet url/luggage |
| §5.4.2 harga, `noTierForPax` | 2, 6 | tes quote Ijen 1 pax |
| §5.4.3 add-on Bali (antar saja, 36 tujuan, ukuran dari aturan) | 2 | `baliDropoffAddOn`, item lama diabaikan |
| §5.4.4 tanggal + Rijik pada tanggal pendakian Ijen | 3, 6 | `ijenClimbDate`; tes 30 Des → 1 Jan |
| §5.4.5 kebijakan | 6 | tes `policies` |
| §5.4.6 ketiadaan + alternatif | 6 | tes Komodo, Ijen-only |
| §5.5 pengetahuan + prioritas | 4 | tes prioritas, portal feed terendah, cakupan insurance/horse |
| §5.6 rangkai, 1 vs sampai 3 paket, tarif 2 orang | 6, 9 | `recommendationCount`; tes compose |
| §5.7 pemeriksa + tindakan tanpa handoff | 8, 9 | tes claim-check; passed/rewritten/stripped/minimal |
| §5.7 inklusi & kebijakan dicek kode | 1, 6, 8 | tes `checkInclusions` (12+6 label, add-on, unknown), tes `checkPolicies` (seluruh vs sebagian) |
| §5.8 persona, salam pertama saja, governance wording, panjang ditegakkan | 7, 8, 9 | tes persona, `prohibited`, pemotongan |
| §5.9 trace, gap, kandidat soal, ringkasan | 11, 12 | tes run (trace Fakta), collect.test, `collectCandidateCases` |
| §5.10 Mode 3 tidak berubah | 11 | tes Mode 3 dengan `verified` |
| §6 contoh perilaku | 12 | 32 soal eval (3 soal baru dari §6 + 1 soal tanpa data) |
| §6.1 kecepatan / webhook | Catatan pelaksana | pengukuran simulator |
| §7 shadow → verified → legacy | 10, 11, 13 | tes shadow; runbook |
| §8.1 paritas MCP | 1, 2 | nilai `price_quote` 2026-12-09 |
| §8.2 32 soal, 3 putaran, rasio 75/84, 0 klaim salah, auto-revert | 10, 12 | tes run-eval |
| §5.7 setiap kalimat bersumber, dicek kode; tanpa data → akui + fakta terdekat | 7, 8, 9, 11 | tes atribusi, `noDataReply`, gap `verified_no_data` |
| §10.5 Klook (a) hanya dari kebijakan, tanpa voucher | 9, 12 | tes compose Klook, eval R06 |
| §8.3 soal baru otomatis | 12 | `collectCandidateCases` |
| §10.1 gerbang (b) dicatat di CLAUDE.md | 13 | — (dokumen) |

## Catatan untuk pelaksana

- Spec §6.1 (webhook tidak tertahan): setelah Task 11, ukur durasi `decideAndRespond` jalur `verified` di simulator; bila p95 > 15 detik atau webhook Meta mengirim ulang, ubah `inbound.ts` agar mengakui webhook sebelum memproses — keputusan pembangun, catat di laporan tugas.
- Deploy dan crontab di VPS **bukan** bagian dari rencana ini: butuh persetujuan owner (CLAUDE.md global: commit/push ke branch yang memicu deploy).
- Nilai uji pada fixture diambil dari `price_quote` MCP 2026-12-09; bila ekosistem berubah, perbarui fixture, bukan tesnya.
