# Bot Terverifikasi — Desain

Tanggal: 2026-12-09 · Status: pendekatan dipilih owner di percakapan (pilihan 3, "campuran");
keputusan dijawab owner 2026-12-09; disetujui owner 2026-12-10 dengan revisi (jemput tanpa add-on, ukuran mobil dari aturan ekosistem, rekomendasi sampai 3 paket).

## 1. Maksud dan alasannya

Owner ingin bot WhatsApp **selalu langsung menjawab pelanggan dengan benar**, tanpa owner harus
mengecek jawaban satu per satu. Kalimat owner yang jadi pegangan:

> *"aku tidak ingin manual melakukan pengecekkan jawaban benar dan salah, aku ingin semua
> jawabannya sudah siap disajikan ke customer dengan benar"*
>
> *"kirim aja jawabannya, jangan terlalu baik dan kelihatan AI. tetap kamu jawab, kamu rangkai
> jawabannya agar masuk akal dan sesuai jvto"*

### Bukti yang mendasari desain ini (uji 2026-12-09)

Tiga sistem diuji dengan **model yang sama (DeepSeek `deepseek-chat`)** pada 28 soal sulit
(18 rancangan + 10 pertanyaan pelanggan asli), kunci jawaban dari data resmi ekosistem
(MCP JVTO OPS: `price_quote`, `product_get`, `addon_search`), dinilai buta (skor 0–3 per soal):

| Sistem | Skor /84 | Klaim salah/karangan |
|---|---|---|
| A — WA Inbox sekarang (`origin/main` 5f5b2f6), data `catalog/` | 59 | 2 |
| C — RAG generik, data `catalog/` WA Inbox yang sama | 61 | 2 |
| B — RAG generik, 760 FAQ ekspor Meta Business Agent | 50 | 5 |

Kesimpulan yang dipakai desain ini:
1. **Algoritma tidak banyak berpengaruh** (A ≈ C). **Data, hitungan pasti, dan pemeriksaan**
   yang berpengaruh (C ≫ B).
2. Kehilangan nilai terbesar A datang dari **alur kaku**: formulir "Start/Finish/Number of Day(s)"
   menanyakan ulang info yang sudah diberikan (5 kasus) dan menu "Where would you like to go?"
   menelan pertanyaan tanpa destinasi (cuaca, injeksi prompt).
3. Kesalahan fakta A: **hitung kalender oleh model** ("1 Jan 2027 hari Sabtu, Ijen buka" — padahal
   Jumat pertama, tutup) dan **klaim inklusi tanpa data** ("antar ke vila Uluwatu termasuk" —
   padahal add-on Rp 1.000.000; katalog `catalog/` rilis 2026-06-28 tidak punya daftar add-on).
4. Kelemahan RAG murni: potongan data terpisah membuat model salah merangkai (paket Bali 3 hari
   disebut "berakhir di Surabaya"; rute karangan), dan sering melempar ke tim padahal data ada.

Artefak uji (soal, jawaban, nilai): `docs/laporan/2026-12-09-uji-bot/` (disalin dari sesi uji;
lihat §11).

## 2. Tujuan, bukan tujuan, anti-tujuan

**Tujuan**
1. **Selalu menjawab langsung** setiap pertanyaan di pesan pelanggan — termasuk beberapa pertanyaan
   dalam satu pesan — tanpa "let me check with the team" untuk hal yang datanya ada.
2. **Setiap fakta konkret di balasan terbukti dari data sebelum dikirim**: harga per pax, total,
   deposit, harga add-on, nama paket, rute/kota akhir, hotel, kendaraan, inklusi/eksklusi, status
   tanggal (Rijik, penutupan otoritas, lead time), aturan booking/pembayaran/pembatalan.
3. **Sumber data = lapisan siap pakai jvto-ekosistem** (bukan `catalog/` lama, bukan data mentah).
4. **Tidak ada funnel tanya-jawab.** Formulir trip ("Start/Finish/Number of Day(s)") dan menu
   destinasi dihapus dari jalur baru. Bot **membaca intent** pesan dan **langsung memberi
   rekomendasi** paket. Start, finish, jumlah hari, dan pax yang **diberikan pelanggan** tetap
   disimpan seperti biasa (`Conversation.tripBrief`) dan dipakai sebagai parameter pemilihan paket;
   yang dihapus hanya **pertanyaan** untuk mengumpulkannya. Kata owner: *"yg tidak perlu hanya funnel
   tanya tanyanya, sangat AI sekali."*
5. **Gaya staf sales JVTO**: **pendek** (aturan 2–3 kalimat yang sudah ada, kini ditegakkan kode —
   §5.8), wajar, tidak berbunga-bunga, tidak terdengar seperti AI.
   **Bahasa Inggris** (keputusan owner 2026-12-09, aturan yang sudah ada dipertahankan).
6. **Tidak bergantung pada pengecekan manual**: regresi tertangkap otomatis sebelum deploy dan
   setiap malam; kasus gagal baru dari produksi otomatis menjadi soal uji.

**Bukan tujuan**
- Mengubah bagian depan (eskalasi keyword + LLM, Mode 3 booking, gerbang deployment) dan bagian
  belakang (pengiriman, alert handoff, trace) — kecuali sambungan yang disebut di §5.
- Mengganti penyedia LLM (tetap `callLLM`: Ollama atau DeepSeek, CLAUDE.md §2).
- Membalas dalam bahasa pelanggan selain Inggris.
- Membuat/mengubah booking lewat WhatsApp (kebijakan JVTO: booking hanya lewat website).
- Integrasi dengan Meta Business Agent.
- Mengubah ekosistem itu sendiri, kecuali menambah data yang ternyata kurang (§9).

**Anti-tujuan** (gagal walaupun "jalan")
- Bot mengarang **harga, tanggal buka/tutup, atau aturan** (refund, deposit, diskon). Jawaban boleh
  dirangkai, angka dan aturan tidak. (Batas ini disarankan dan disampaikan ke owner; lihat §10.)
- Bot menyerahkan ke manusia karena **celah konten** (sudah dilarang di header orchestrator,
  "no more handoff to an agent"). Handoff hanya untuk eskalasi (keluhan/minta manusia/B2B), J5,
  dan kegagalan teknis yang tidak bisa dijawab sama sekali.
- Balasan lebih lambat dari batas yang terasa wajar di WhatsApp (§6.1).
- Menambah lapisan persetujuan (draft → approve → publish) — CLAUDE.md §3.
- Membaca `archive/` atau berkas bukti mentah ekosistem.

## 3. Batasan

- **Satu VPS.** wa-inbox dan jvto-ekosistem sama-sama di VPS `jvto`; ekosistem ada di
  `/var/www/jvto-ekosistem` dan sudah dibaca langsung oleh jvto-internal-mcp
  (`EKOSISTEM_DIR`). Server ekosistem juga jalan di `127.0.0.1:4178` (`/api/file`, sebagian path
  butuh `x-eko-token`).
- **LLM** hanya lewat `callLLM` (`src/lib/bot/llm.ts`), timeout 10 detik per panggilan.
  Dengan `-cloud`/DeepSeek, teks pelanggan keluar dari VPS (sudah disetujui owner).
- **Gerbang deployment** "jangan disentuh… jangan dihapus" (CLAUDE.md §4). Lihat §10 soal
  hubungannya dengan sumber data baru.
- **Knowledge operator** (`KnowledgeSource`/`KnowledgeRevision`, PUBLISHED) tetap dipakai dan tetap
  "edit → simpan → langsung berlaku". Jangan menimpa sumber `MANUAL` (CLAUDE.md §5).
- **Tidak ada `any`**, tes vitest, `npx tsc --noEmit`, `npx eslint .` (CLAUDE.md §8).
- `decideAndRespond` dipanggil juga oleh `simulator.ts:167` dan `message-draft.ts:224`; perilaku
  baru berlaku di ketiganya.

## 4. Pendekatan yang dipertimbangkan

1. **Tambal yang ada.** Ganti sumber katalog, tambah alat hitung tanggal, perluas verifier,
   longgarkan formulir. Risiko kecil, tapi alur kaku tetap tertanam di banyak cabang
   (`runNoDestinationBranch`, funnel 6b, route gate, match tier) dan perbaikannya tambal-sulam.
2. **Agen ber-alat.** DeepSeek memanggil alat (harga, tanggal, add-on, cari knowledge) sendiri.
   Paling luwes, tapi beberapa panggilan per pesan (menabrak 10 detik), bergantung pada disiplin
   model memanggil alat, dan pengaman yang sudah teruji ditulis ulang.
3. **Campuran — DIPILIH OWNER.** Pertahankan depan dan belakang yang teruji; ganti bagian tengah
   dengan: ambil data → **kode menghitung fakta pasti** → **satu** panggilan model merangkai →
   **pemeriksa klaim** → tulis ulang sekali bila perlu → kirim. Alasannya: uji A vs C menunjukkan
   pilihan algoritma tidak menentukan; data, hitungan pasti, dan pemeriksaan yang menentukan.

## 5. Desain

### 5.1 Alur baru

```
decideAndRespond (tetap)
 ├─ 0/0b eskalasi keyword + LLM ........................ TETAP
 ├─ 1 Mode 3 booking (runBookingContextMode) ........... TETAP, tidak diubah di tahap ini (§5.10)
 ├─ 2 gerbang deployment ................................ TETAP untuk jalur `legacy`; jalur
 │                                                         `verified` tidak memakainya (§10 butir 1)
 ├─ 3 J5 handoff ......................................... TETAP
 └─ TENGAH BARU (menggantikan orchestrator.ts ±1851–2872 dan runNoDestinationBranch)
     0. Pesan operasional tamu yang sudah booking → handoff ke staf (§5.10, keputusan D3)
     a. Pahami pesan  → TurnIntent (§5.3), juga dari riwayat percakapan
     b. Hitung fakta  → FactSheet  (§5.4)   ← kode, tanpa model
     c. Ambil pengetahuan umum → KnowledgeHits (§5.5)
     d. Rangkai jawaban → 1× callLLM (§5.6)
     e. Periksa klaim → ClaimReport (§5.7)
     f. Gagal? tulis ulang 1× dengan daftar koreksi → periksa lagi
     g. Masih gagal? buang kalimat yang salah, kirim sisanya (§5.7) — tidak handoff
```

Mode baru dikembalikan sebagai `mode: 'faq'` (bentuk `BotDecision` tidak berubah, jadi
`inbound.ts`, simulator, dan draf tidak perlu diubah selain menerima isi barunya).

### 5.2 Lapisan data: `src/lib/ekosistem/`

Port (bukan impor lintas repo — sama seperti `deployment-gate.ts` yang di-port dari Python) logika
baca dari `jvto-internal-mcp/src/ekosistem/` :
- `client.ts` — baca file dari `EKOSISTEM_DIR` (env baru di wa-inbox, nilai VPS
  `/var/www/jvto-ekosistem`; jvto-internal-mcp di VPS memakai env yang sama — di kodenya opsional,
  bawaannya HTTP `127.0.0.1:4178`); tolak `archive/` dan `..`; cache memori TTL 10 menit.
- `pricing.ts` — `loadCatalog`, `resolvePackage`, `pickTier`, `priceQuote`, `getProduct`,
  `searchAddOns` (perilaku sama dengan MCP; hasil harus identik dengan `price_quote` MCP).
  **Bukan salin-tempel:** versi MCP memakai `Record<string, any>` (pricing.ts:65), jadi port harus
  diberi tipe (aturan tanpa `any`), dan `loadCatalog` MCP ikut memuat paket berstatus
  `excluded_from_public_snapshot` (id 86, pricing.ts:84–99) — port wajib menyaringnya.

**Allowlist sumber** (hanya ini yang dibaca bot). Disusun dari **inventaris lengkap** seluruh file
non-`archive/` di folder 1, 2, 4, dan 5 serta semua field 17 product contract (2026-12-10; ringkasan
di `docs/laporan/2026-12-10-inventaris-ekosistem.md`):

| Kebutuhan | Path ekosistem (status data) |
|---|---|
| Daftar paket publik, link resmi | `2-product-and-commercial-core/tour-products/package-index.json` (`packages[]`, dikurangi `excludedFromMainPublicSnapshot`), `package-catalog-index.json` (`public_url`), `1-knowledge-and-evidence-core/organization-identity/organization.json` (`websiteUrl`) |
| Per paket: tier harga, rute, durasi, kota awal/akhir | `*.product-contract.json` → `offers.tiers`, `route`, `duration`, `originCity`, `endCity` |
| Per paket: inklusi/eksklusi, hotel per malam, itinerary, makan | contract → `inclusions`, `exclusions`, `accommodationPlan`, `itineraryDays[]` (`activities`, `mealsPlan`, `mealsNotes`) |
| Per paket: jemput (tempat & jam), lead time, kota jemput/antar | contract → `pickup` (`startTime`, `origin`), `pickup_coverage`, `itineraryDays[0].activities[0]` |
| Per paket: tingkat kesulitan & hari Ijen | contract → `physicalDifficulty`, `difficulty.days[]` (`dayNumber`, `effort`, `destinations`) |
| Per paket: barang bawaan, persiapan, cocok untuk siapa | contract → `gear`, `gearItems`, `travelerRequirements`, `beforeYouGo`, `goodToKnow`, `audienceFit[]` |
| Per paket: FAQ siap pakai, tanggung jawab perjalanan, Plan-B | contract → `faqs[]`, `journeyResponsibility`, `closure_plan_b`, `health_requirements.requirement_summary` |
| Add-on (transport Bali, Madakaripura, dll.) | `2-product-and-commercial-core/add-ons/add-ons-index.json`, `bali-transport-addons.json` (36 tujuan), `police-escort-large-groups.json` (ready) |
| Deposit & pelunasan | `deposit-rules/deposit-and-balance-rules.json` (ready) |
| Pembatalan & credit | `cancellation-and-credit-rules/package-credit-rules.json` (ready) |
| Diskon grup/FOC | `pricing-rules/group-discount-foc.json` (owner_confirmed) |
| Booking hanya lewat website | `channel-availability/booking-channel-policy.json` (ready) |
| Kendaraan per pax, jeep Bromo, rooming | `luggage-and-pax-rules/vehicle-rooming-pax-rules.json` (owner_confirmed: `vehicleRules`, `bromoJeepRule`, `roomingRules`) |
| Kapasitas bagasi per mobil | `4-operations-core/vehicle-assignment/vehicle-plans.json` (MPV 3 tas sedang, Hiace 11 tas) |
| Syarat & proses kesehatan Ijen | `health-requirements/ijen-health-requirements-by-product.json`, `4-operations-core/health-certificate-status/ijen-health-screening-workflow.json` (ready) |
| Penutupan tanggal (otoritas & JVTO), Plan-B | `4-operations-core/closure-and-plan-b/departure-closures.json` (**needs_owner_review**, lihat di bawah), `closure-plan-b-rules.json` (hanya `alternatives` dengan `ownerApproved: true`) |
| Pengetahuan destinasi (dingin, pakaian, anak, usia minimum, jeep, blue fire, akses) | `1-knowledge-and-evidence-core/destination-knowledge/*.content.json` (`answerBlocks`, 5 destinasi), `1-knowledge-and-evidence-core/destination-knowledge/safety-permit-matrix.json`, `…/destination-knowledge/ijen-route-profiles.json`, `1-knowledge-and-evidence-core/credentials-and-public-evidence/ijen-crater-tour-requirements.json`, `1-knowledge-and-evidence-core/health-and-safety-rules/ijen-screening-sop.json` (hanya `public_points`) |
| Halaman travel guide & kebijakan (teks penuh) | `1-knowledge-and-evidence-core/**/*.source.json` (50 halaman: travel-guide, policies) |
| Ringkasan halaman web & FAQ tur | `5-experience-engine/knowledge-feed/public-web-content.feed-output.json`, `tour-spine-faq.feed-output.json` |
| FAQ & daftar packing portal pelanggan | `5-experience-engine/knowledge-feed/customer-portal-faq-packing-feed.json` (tanpa status, **bertentangan** dengan sumber lain di beberapa angka — prioritas terendah, hanya untuk topik yang tidak dicakup sumber lain, mis. harga kuda Bromo) |
| Frasa yang tidak boleh dipakai | `1-knowledge-and-evidence-core/evidence-amplification/governance.json` → `prohibitedWording` |

**Aturan baca:**
- Paket yang ditawarkan = `package-index.json.packages[]` **dikurangi** `excludedFromMainPublicSnapshot`
  dan paket yang semua `channel_availability.order_channel_enabled` bernilai false. `status` di
  contract tidak cukup (id 86 berstatus `active` di contract-nya).
- Referensi di contract yang menunjuk ke `archive/` (`pricing.pricing_rule_ref`,
  `contract_refs.itinerary_ref`) **tidak pernah diikuti**; harga hanya dari `offers.tiers`.
- Teks yang masih berisi placeholder (`{GOOGLE_RATING}`, `{PRICE_FROM}`, `{TRUSTPILOT_*}`, dst.)
  dibuang dari pengetahuan.
- `ijen-screening-sop.json`: hanya `public_points` yang boleh dipakai.
- `departure-closures.json` (needs_owner_review, rentang JVTO tanpa alasan, terakhir 2026-09-21):
  dipakai untuk menolak tanggal yang tercatat tutup, tetapi bot **tidak pernah** menyatakan sebuah
  tanggal "pasti buka" hanya karena tidak ada di file ini.

**Tidak dipakai bot** (belum final atau internal — dari inventaris): `inclusions-exclusions-baseline.json`
(needs_canonical_review), `channel-product-map.json` (partially_confirmed), `package-pricing-matrix.json`
(inferred), `cost-components.json`, `standard-package-route-map.json` dan `route-leg-index.json`
(inferred, ada paket fiktif), `meal-logic`/`operational-events`/`recommendation-rules`/
`accommodation-logic`/`destination-activity-profiles`/`road-situation-profiles` (inferred/manual_seed),
`alternatives` Plan-B dengan `ownerApproved: false`, `guest-meeting-protocol.json` (manual_seed), semua
file per-booking/keuangan/crew/hotel internal, dan materi bukti/kepercayaan (`reviews`, `credentials`,
`trust-claims`, dll.).

Data di luar daftar ini **tidak dipakai** bot; kekurangan diisi di ekosistem (§9), bukan ditambal di
wa-inbox — dengan satu pengecualian sementara:

- **Pengetahuan `catalog/` lama** (`general-modules.json`, `policy-cards.json`,
  `destination-guidance.json`) tetap menjadi sumber pengetahuan **prioritas terendah** selama
  transisi, hanya untuk topik yang tidak dicakup sumber ekosistem di atas. Pensiun `catalog/`
  menunggu pengecekan bahwa semua topiknya tercakup.
- **Status gunung hari ini** tidak ada di ekosistem (`ijen-route-profiles.json` menyatakan level
  siaga tidak pernah disimpan; level terkini diambil jvto-web dari PVMBG). *Panggilan saya:* bot
  **tidak pernah menyatakan status hari ini** (buka/tutup/level) kecuali dari penutupan tercatat;
  untuk "apakah sekarang buka", jawab dengan status akses umum (`ijen-route-profiles.json`:
  bibir kawah buka, dasar kawah tutup, blue fire tidak dijamin) + aturan Rijik + Plan-B.

**Kalau ekosistem tidak terbaca** (file hilang/JSON rusak): pakai snapshot terakhir yang berhasil
dibaca (disimpan di memori + satu file di disk); kalau belum pernah ada snapshot, jalur lama
(`catalog/`) dipakai untuk giliran itu dan kejadian dicatat. *(Panggilan pembangun — lihat §10.)*

`catalog/` dan `npm run sync:knowledge` tetap ada selama masa transisi (§7) lalu dipensiunkan
dalam tahap terpisah.

### 5.3 Pahami pesan: `TurnIntent`

Satu struktur per giliran, digabung dengan memori percakapan (`Conversation.tripBrief`):

```ts
type TurnIntent = {
  questions: string[]              // pertanyaan-pertanyaan di pesan, dipecah
  origin: string | null            // Surabaya | Bali
  unsupportedOrigin: string | null // kota asal yang tidak dilayani (mis. Jember, Malang)
  finish: string | null
  days: number | null
  destinations: string[]           // bromo, ijen, madakaripura, tumpak sewu, papuma, malang, ...
  excludedDestinations: string[]   // "no Bromo", "tanpa air terjun"
  onlyListedDestinations: boolean  // "Ijen only", "Bromo saja"
  outOfScope: string[]             // tujuan di luar cakupan JVTO (Komodo, Lombok, ...)
  packageMentions: string[]        // paket yang disebut namanya
  followUpSlugs: string[]          // paket yang direkomendasikan di giliran sebelumnya
  pax: number | null
  dates: { raw: string; iso: string | null }[]
  dateRole: 'tour_start' | 'ijen_climb' | 'unknown'
  addOnMentions: { area: string; direction: 'dropoff' | 'pickup' | 'both' | 'unknown' }[]
  topics: string[]                 // dari classifyAllTopics yang sudah ada
  shopping: boolean                // pesan soal memilih/membeli tur (keputusan D2, §10a)
}
```

**Riwayat percakapan (perbaikan 2026-12-10, T1).** Asal, tujuan akhir, jumlah hari, jumlah orang,
tanggal, destinasi, dan paket yang disebut juga diambil dari riwayat yang sama dengan yang diterima
langkah rangkai (±10 pesan terakhir). Urutan: pesan ini > riwayat > `tripBrief`; di riwayat, pesan
terbaru yang menyebutnya menang. Hanya pesan **customer** yang dibaca: balasan JVTO (bot atau staf)
menyebut paket "from Bali" apa pun yang diminta, jadi membacanya akan mengubah tebakan bot menjadi
fakta. Contoh: percakapan yang mulai di Surabaya tidak lagi diberi paket Bali dan jemput "Bali hotel
08:00".

Diisi oleh parser dan pengklasifikasi yang **sudah ada** (`parseTripPreferences`,
`extractTripPreferences`, `matchDestination`, `resolveRegionDestination`, `classifyAllTopics`,
`package-match.ts`) ditambah ekstraksi tanggal dan add-on. Tidak menambah panggilan LLM baru
kecuali pengklasifikasi yang sudah ada.

### 5.4 Hitung fakta: `FactSheet` (kode, tanpa model)

Semua angka dan status yang mungkin disebut di balasan dihitung di sini, diberi ID, dan menjadi
**satu-satunya** sumber angka/tanggal bagi model dan pemeriksa:

1. **Paket kandidat** — semua paket aktif yang cocok dengan `origin`/`finish`/`days`/
   `destinations`/`packageMentions` (longgar: yang tidak diketahui tidak menyaring). Untuk tiap
   kandidat: nama resmi, rute, durasi, kota awal & akhir, link resmi, hotel per malam, kendaraan
   untuk pax (+ kapasitas bagasinya), inklusi/eksklusi ringkas, **seluruh tabel tier**, jam &
   tempat jemput, tingkat kesulitan, dan tanggal Ijen bila tanggal mulai diketahui.
   Kandidat **diperingkat oleh kode** (cocok kota awal/akhir > destinasi yang disebut > durasi;
   paket yang **disebut namanya** selalu ditaruh pertama dan membuat rekomendasi cukup 1; seri dipecah dengan urutan `package-catalog-index.json`) supaya model selalu punya satu
   rekomendasi teratas walau pelanggan tidak memberi parameter apa pun.
2. **Harga** — bila `pax` diketahui: `priceQuote` per kandidat (harga/pax, subtotal, add-on,
   benefit grup, total, deposit 20 %, tenggat pelunasan, aturan ≤14 hari). Bila tier untuk pax itu
   **tidak ada** (mis. Ijen 2D1N untuk 1 orang), FactSheet mencatat `noTierForPax` secara eksplisit.
3. **Add-on** — `searchAddOns` untuk setiap `addOnMentions` (dan lokasi Bali yang disebut), dengan
   ukuran mobil sesuai pax dan harga; plus catatan apa yang **standar** vs **add-on** pada paket.
   **Aturan transport Bali** (dari `bali-transport-addons.json`, dicek owner 2026-12-09): add-on
   transport Bali adalah biaya **antar** dari area Gilimanuk (setelah ferry dari Ketapang) ke
   hotel/area Bali tujuan, **per trip, satu arah, dikenakan sekali**, harga per tujuan dan ukuran
   mobil (36 tujuan di `bali-transport-addons.json`: Uluwatu, Ubud, Canggu, Seminyak, Kuta, Sanur,
   Nusa Dua, Bandara Ngurah Rai, Lovina, Pemuteran, …), sudah termasuk driver; belum termasuk tiket
   ferry, tol, parkir. Enam item lama di `add-ons-index.json` (id 4, 17, 170, 173, 174, 188;
   `transportType: null`, salah satunya berharga 0) **tidak dipakai**. Berlaku
   untuk paket yang **berakhir di Bali** dan mencantumkan add-on itu di `packageSlugs`. Contoh:
   antar ke Uluwatu = Rp 1.000.000 (mobil kecil), Rp 1.300.000 (sedang), Rp 1.500.000 (besar).
   Arah disebut dari teks pelanggan: kata antar/drop/back to/after the tour/finish → **antar**;
   jemput/pick up/pickup from/start from → **jemput**; keduanya atau tidak jelas → dihitung sebagai
   antar saja (jemput tetap tanpa add-on).
   **Jemput tidak pernah memakai add-on transport Bali** (koreksi owner 2026-12-10): add-on itu
   **hanya** untuk paket yang **drop di Bali**. Jemput awal paket mengikuti product contract; bot
   tidak pernah menghitung add-on untuk jemput.
   **Ukuran mobil** mengikuti aturan ekosistem `vehicle-rooming-pax-rules.json` (`vehicleRules`):
   1–3 tamu = MPV → add-on `small`; 4–9 tamu = Toyota Hiace → `medium`; 10 tamu ke atas → `big`
   (10–11 = Hiace + MPV, 12–18 = 2 Hiace, 19+ = 1 Hiace per 9 tamu). Keterangan ukuran di
   `bali-transport-addons.json` (kecil 1–4, sedang 5–9) **tidak dipakai**; selisihnya dicatat di §9.
4. **Tanggal** — untuk setiap tanggal: hari (dihitung kode), apakah masuk `departure-closures`
   (otoritas atau JVTO), lead time ≥ 24 jam dari sekarang (Asia/Jakarta), apakah ≤ 14 hari (deposit
   bisa 100 %), dan apakah tanggal sudah lewat. Tanggal hari ini (Asia/Jakarta) selalu dicantumkan.
   **Cek Rijik (Jumat pertama) memakai tanggal pendakian Ijen, bukan tanggal mulai tur:** bila
   pelanggan memberi tanggal mulai tur, untuk setiap kandidat yang memuat Ijen dihitung
   `tanggal Ijen = Day 1 + (dayNumber hari yang memuat dest:ijen di difficulty.days[] − 1)`
   (mis. Bali 3D2N: hari ke-3; pendakian mulai ±00:00 di tanggal itu), lalu dicek Jumat pertama.
   Bila pelanggan langsung menyebut tanggal mendaki Ijen ("climb Ijen on Friday 1 Jan"), tanggal
   itu yang dicek. Bila tanggal pendakian Ijen jatuh pada penutupan, **kode** menghitung tanggal
   mulai alternatif terdekat (maju dan mundur, maksimal ±7 hari) yang tanggal Ijen-nya tidak tutup
   dan masih memenuhi lead time; hanya tanggal hasil hitungan ini yang boleh disarankan. Tanggal
   mulai tur sendiri tidak dicek Rijik kecuali paket itu mendaki Ijen di hari pertama.
5. **Kebijakan relevan** — potongan aturan deposit, pembatalan/credit, booking hanya lewat website,
   sesuai topik.
6. **Ketiadaan** — bila pelanggan meminta paket/rute/destinasi yang tidak ada (Komodo, Ijen-only
   dari Bali, 4 hari Madakaripura berakhir di Bali), FactSheet mencatat `notOffered` beserta
   **alternatif nyata terdekat** (kandidat dengan skor kecocokan tertinggi). Dua pemicu:
   (a) destinasi di luar cakupan JVTO yang disebut pelanggan (daftar di kode, mis. Komodo, Lombok,
   Rinjani, Gili, Nusa Penida, Borobudur/Yogyakarta, Raja Ampat, Labuan Bajo); (b) tidak ada satu
   paket pun yang memenuhi **semua** batasan yang disebut (kota awal, kota akhir, durasi,
   destinasi wajib, "only"/"tanpa X") — dicatat batasan mana yang tidak terpenuhi.

7. **Bukan belanja tur (D2).** Bila `shopping` salah, FactSheet hanya membawa satu **paket konteks**
   (paket yang disebut customer, yang direkomendasikan sebelumnya, atau peringkat teratas) untuk
   fakta inklusi, kendaraan, jemput dan hotel; baris harga/tier tidak dirender, angka harga paket
   tidak diizinkan pemeriksa, dan `notOffered` dari batasan trip tidak dibuat (tempat di luar cakupan
   tetap). Harga add-on antar yang ditanya tetap boleh.

Lima kasus yang gagal di uji wajib tertutup di sini: tanggal → (4), Uluwatu → (3), formulir
bertanya ulang → (1)+(2) karena kandidat & harga tetap dihitung walau `finish`/`days` kosong.

### 5.5 Pengetahuan umum: `KnowledgeHits`

Untuk pertanyaan non-angka (cuaca, bagasi, kuda Bromo, ubah itinerary, Klook, asuransi, blue fire):
pencarian di **knowledge feed ekosistem** + **knowledge operator PUBLISHED** + modul kebijakan.
Metode pencarian: **panggilan pembangun** — titik awal yang disarankan adalah pencarian kata kunci
(BM25) di atas potongan per entri, top-8, dengan entri operator diberi prioritas saat bentrok
(operator = koreksi terbaru). Embedding hanya bila kata kunci terbukti kurang di uji (§8). Batas
`MAX_MANAGED_ITEMS_PER_TURN` dipertahankan atau dinaikkan sesuai panjang prompt.

### 5.6 Rangkai jawaban (1× `callLLM`)

- `system`: persona baru (§5.8) + aturan: jawab **semua** pertanyaan; pakai **hanya** FactSheet dan
  KnowledgeHits; angka, tanggal, nama paket, link **disalin** dari FactSheet; untuk `notOffered`
  sebut terus terang lalu tawarkan alternatif nyata; untuk `noTierForPax` sebut bahwa tarif itu
  tidak tercantum dan beri tarif yang ada.
- **Rekomendasi langsung, tanpa bertanya.** Model tidak pernah menanyakan start, finish, jumlah
  hari, atau pax. Kode memberi peringkat kandidat (§5.4) dari intent + `tripBrief`. Balasan
  merekomendasikan **beberapa paket — sampai 3** teratas — masing-masing dengan harga dan link;
  **hanya 1 paket** bila intent sudah menjurus ke paket spesifik (paket disebut namanya, atau
  kombinasi start + finish + durasi/destinasi hanya cocok dengan satu paket). Aturan "1 atau
  sampai 3" diputuskan oleh **kode** dari skor kandidat, bukan oleh model (keputusan owner
  2026-12-10). *Panggilan saya:* bila pax belum diketahui, harga yang disebut adalah tarif
  **2 orang per pax**, ditulis jelas "for 2 people" (tier paling umum), bukan "mulai dari" tier
  11+ yang menyesatkan.
- Balasan tidak diakhiri pertanyaan pengumpul data. Pertanyaan balik hanya boleh bila pesan
  pelanggan memang tidak bisa dijawab tanpa itu (mis. "which one is better?" tanpa konteks apa
  pun) — dan tetap disertai rekomendasi.
- `context` (pesan system kedua, opsi yang sudah ada di `callLLM`): FactSheet dalam bentuk ringkas
  berlabel ID + KnowledgeHits.
- `history`: `fetchRecentHistory` yang ada (8 pesan).
- **Daftar paket dirender kode (D2, perbaikan 2026-12-10).** Model tidak menulis baris paket. Untuk
  pembeli tur, kode menambahkan satu baris per paket di bawah jawaban: nama resmi · tarif untuk
  jumlah orang yang dipakai · link resmi. Harga atau link yang sudah disebut di jawaban tidak
  diulang. Baris paket yang tetap ditulis model dibuang sebelum diperiksa, dan nama paket yang
  sedikit disingkat diganti nama resmi bila tepat satu paket cocok (T3). Untuk pesan yang bukan
  belanja tur tidak ada daftar paket dan tidak ada harga paket.

### 5.7 Pemeriksa klaim (perluasan `reply-verifier.ts`)

**Deterministik (kode):**
- Setiap nominal Rupiah/IDR harus ada di FactSheet atau turunan sederhananya (jumlah, kali pax) —
  aturan `isDerivableAmount` yang ada, tetapi dengan FactSheet sebagai sumber.
- Setiap URL harus ada di `allowedUrls` FactSheet (link resmi paket dari ekosistem + URL yang ada di
  teks pengetahuan yang dikutip giliran ini) atau registri shortlink yang sudah ada. Nominal yang
  muncul di teks pengetahuan yang dikutip (mis. harga kuda Bromo) sah bila disebut **persis**
  (`exactOnlyAmounts`), tidak masuk `allowedAmounts`.
- Harga tier **lain** (bukan tier untuk pax yang dipakai) yang disebut tanpa jumlah orang yang
  sesuai tier itu salah (mis. tier 11+ disebut sebagai harga "from" untuk 2 orang). Deposit, add-on,
  total, dan nominal dari pengetahuan **bukan** harga tier dan tidak ikut aturan ini. Nominal dari
  pengetahuan hanya sah bila disebut persis (tidak menjadi dasar perhitungan turunan).
- Bila pax belum diketahui, harga per orang harus disertai "for 2 people" (atau setara).
- Balasan **bukan bahasa Inggris** atau memuat **pertanyaan pengumpul data** (menanyakan tanggal,
  jumlah orang, kota awal/akhir, jumlah hari) salah dan ditulis ulang.
- Klaim sebuah tanggal "pasti buka/available" hanya karena tidak ada di penutupan tercatat → unsupported.
- Setiap **nama hari/tanggal** + klaim buka/tutup dicocokkan dengan bagian Tanggal FactSheet.
- Setiap **nama paket** harus nama resmi kandidat; klaim kota akhir/rute dicocokkan dengan
  kandidat yang disebut.
- Klaim **diskon/potongan** di luar `group-discount-foc` selalu salah.
- Setiap **nama hotel** harus ada di `accommodationPlan` paket yang disebut; klaim **kendaraan**
  harus cocok dengan aturan mobil untuk pax; klaim jam jemput harus cocok dengan `pickup.startTime`.
- Klaim **status hari ini** ("is open now", "currently closed", level siaga) selalu salah kecuali
  bersandar pada penutupan tercatat (§5.2).
- Frasa `prohibitedWording` (governance) selalu salah.

**Inklusi dan kebijakan — juga deterministik (kode)**, karena datanya terstruktur:
- **Inklusi/eksklusi:** 17 product contract memakai 12 label inklusi baku (Private Transport, Tour
  Guides, Mineral Water, Health Screening, Full Assistance, Hotel Accommodation, All Entrance Fees &
  Permits, Meals, Private 4WD Jeep, JVTO Travel T-Shirt, Gas Mask, Ferry Tickets) dan 6 label
  eksklusi baku (International/Domestic Air Tickets, Indonesian VISA, Travel Insurance, Meals Not
  Stated in Itinerary, Personal Expenses, Tips),
  ditambah daftar add-on. Kode memetakan kata di balasan (mis. "ferry", "jeep", "gas mask",
  "insurance", "tips", "flight", "breakfast", "pick-up/drop-off to <area Bali>") ke label itu dan
  menentukan status per paket: **termasuk / tidak termasuk / add-on berbayar / tidak disebut data**.
  Klaim "included/free/termasuk" atau "not included/extra" yang bertentangan → salah; klaim inklusi
  untuk item yang tidak disebut data → unsupported (dibuang).
- **Kebijakan:** aturan `rules` di `deposit-and-balance-rules.json` (20 %, ≤14 hari s.d. 100 %,
  pelunasan kartu/QRIS H-5, bank/Wise H-3, tunai di kantor hanya dengan persetujuan tertulis),
  `package-credit-rules.json` (batal **seluruh** booking ≥48 jam → 100 % Lifetime Package Credit,
  bukan tunai; <48 jam/no-show → hangus; batal **sebagian** dengan minimal 2 tamu berbayar tersisa
  → refund tunai per tamu sesuai jadwal 100 %/50 %/0 %; gangguan
  penerbangan → biaya pemulihan 50 %), dan `booking-channel-policy.json` (booking hanya lewat
  website; WhatsApp/email hanya bantuan; pembayaran di luar checkout/rekening resmi tidak sah).
  Kode mengenali klaim refund tunai, bayar di tempat/saat tiba, booking/bayar lewat chat, persen
  deposit, dan tenggat pelunasan, lalu membandingkannya dengan aturan itu (membedakan pembatalan
  seluruh vs sebagian).
- **Jaminan:** "guaranteed/pasti/definitely" untuk blue fire, cuaca, sunrise, akses kawah, atau
  keselamatan → selalu salah (ditambah `prohibitedWording`).

**Setiap kalimat wajib bersumber — dicek kode, tanpa model pemeriksa** (keputusan owner
2026-12-10). Jawaban umum (cuaca, pakaian, anak-anak, tingkat kesulitan, persiapan, barang bawaan)
juga ada di ekosistem, jadi diperlakukan sama ketatnya dengan fakta terstruktur:
- Model menandai **setiap kalimat berisi informasi** dengan sumbernya: `{F…}` untuk baris
  FactSheet, `{K…}` untuk potongan pengetahuan yang dikutip. Kalimat penghubung tanpa fakta hanya
  boleh dari daftar tetap (mis. "Hi!", "Here are the options:", "Happy to help with the booking.").
- Kode memeriksa kalimat bertanda `{K…}` terhadap potongan sumbernya: kata isi mayoritas harus ada
  di sumber, **tidak boleh** ada angka, negasi ("not", "no", "never", "tidak"), atau nama tempat yang
  tidak ada di sumber, dan destinasi sumber harus sama dengan destinasi yang ditanya.
- Kalimat yang gagal **diganti dengan kalimat sumber aslinya** (teks sumber memang ditulis untuk
  pelanggan, berbahasa Inggris). Kalimat berisi informasi tanpa tanda sumber, atau dengan tanda yang
  tidak ada, dibuang. Tanda dihapus sebelum dikirim.
- Dengan aturan ini, setiap kalimat berisi informasi bisa ditelusuri ke data oleh kode; tidak ada
  bagian yang bergantung pada penilaian model pemeriksa.

**Pertanyaan tanpa data (keputusan owner D1, 2026-12-10, menggantikan pilihan a):**
- Bot **tidak pernah** menulis "I don't have the details/information" atau variannya, dan **tidak
  pernah** menempelkan harga paket atau daftar paket sebagai "fakta terdekat". `cleanStyle`
  membuang kalimat itu bila model tetap menulisnya.
- Bagian yang **ada** datanya dijawab. Bagian yang tidak ada datanya: bila ada halaman resmi
  setopik (halaman kontak untuk pertanyaan kontak/kantor/lokasi; halaman paket untuk itinerary/hotel
  paket yang ditanyakan; halaman knowledge yang judulnya menyebut topiknya), satu kalimat pendek ke
  halaman itu. Tanpa halaman setopik: bagian itu tidak disebut.
- Bila **tidak ada** yang terjawab, balasannya satu kalimat halaman setopik itu, atau website
  organisasi dari ekosistem.
- Tidak ada janji ("our team will …", "we will check", "I've passed this to our team", "our team
  adjusts it from our side"); pemeriksa tetap menandainya.
- Celah tetap dicatat (`verified_no_data`), tidak ditampilkan ke customer.
- Contoh: "Is there an ATM near the Ijen homestay?" → tanpa data ATM dan tanpa halaman setopik →
  "You can find more on our website: <website>".

**Tindakan:**
1. Ada `contradicted`/angka asing → tulis ulang 1× dengan daftar koreksi eksplisit
   (`buildVerificationRetryInstruction` diperluas) → periksa lagi (deterministik saja).
2. Masih gagal → **hapus kalimat yang memuat klaim salah**, kirim sisanya bila masih menjawab
   pertanyaan; bila yang tersisa kosong, kirim jawaban minimal yang dirakit kode dari FactSheet
   (fakta inti, tanpa pertanyaan). **Tidak handoff** — keputusan owner "kirim aja jawabannya".
3. `unsupported` (bukan salah, tapi tak ada bukti) → kalimat itu dihapus pada langkah 1.
4. Semua temuan dicatat (§5.9).

Ini mengubah dua perilaku verifier yang ada: harga karangan yang sekarang "retried once, then
handed off" (reply-verifier.ts:24–25) dan ketidaksesuaian jaminan ("recorded-not-blocked" di
header vs `blockingVerdictFindings` yang memblokirnya). Di jalur `verified` keduanya mengikuti
langkah 1–3 di atas (tulis ulang → buang kalimat), **tidak handoff**. Jalur `legacy` tidak berubah.

### 5.8 Persona dan gaya

Persona yang ada (`SHARED_PERSONA_INSTRUCTIONS`, orchestrator.ts:835) sudah berisi *"Keep your
reply SHORT -- 2-3 sentences at most"* (837), tetapi hanya sebagai instruksi ke model — tidak
ada kode yang menegakkannya, dan dua instruksinya justru membuat balasan terasa AI:
*"ALWAYS open with a brief, warm greeting … every single reply"* dan *"say our team will
confirm/follow up on that specific detail shortly"*. Persona jalur `verified`:

- **tetap:** anggota tim JVTO, tidak pernah mengaku AI, **selalu bahasa Inggris**, format WhatsApp
  (`*bold*`, tanpa `**`), **2–3 kalimat**; untuk pesan berisi beberapa pertanyaan boleh daftar
  pendek, satu baris per pertanyaan; untuk rekomendasi beberapa paket: daftar **satu baris per
  paket** (nama resmi · harga · link) yang dirender **kode** di bawah jawaban (§5.6), tanpa paragraf
  penjelasan per paket; model diminta 1–2 kalimat per pertanyaan;
- **dihapus:** salam di setiap balasan (salam hanya di balasan pertama percakapan), instruksi
  "our team will confirm", "Be warm and genuinely helpful" yang mendorong basa-basi;
- **baru:** tanpa pembuka/penutup basa-basi ("Great question!", "Thanks for reaching out 😊",
  "Hope this helps"), tidak pernah memakai frasa `prohibitedWording` dari `governance.json`
  (mis. "guaranteed safe", "zero risk", "medical clearance guaranteed"), emoji paling banyak satu dan tidak di setiap pesan, langsung ke jawaban, nada
  staf sales yang yakin, tanpa pertanyaan pengumpul data (§5.6).

**Ditegakkan kode** (bagian dari pemeriksa §5.7): balasan > 3 kalimat (atau > N baris untuk pesan
multi-pertanyaan, N = jumlah pertanyaan; atau > 1 + jumlah paket baris untuk rekomendasi) atau
> ±400 karakter di luar link dan baris paket → ditulis ulang lebih pendek pada putaran tulis-ulang yang sama; bila masih panjang, dipotong di batas kalimat terakhir
yang masih memuat jawaban inti. Frasa basa-basi dari daftar hitam dihapus oleh kode. *(Angka 400
= panggilan saya; pembangun menyesuaikan dari data balasan nyata.)*

### 5.9 Pencatatan dan pembelajaran otomatis

- Trace per giliran (pola `trace.push` yang ada): TurnIntent, ringkasan FactSheet, ID fakta yang
  dipakai, ClaimReport, tindakan verifier.
- `KnowledgeGapLog` (sudah ada) diisi otomatis untuk: `notOffered` yang sering ditanya, klaim
  `unsupported` yang dihapus, ekosistem tidak terbaca, dan kalimat yang dibuang di §5.7 langkah 2.
- Setiap giliran dengan temuan verifier → kandidat soal uji (§8.3).
- `verified_booked_ops` (keputusan D3): pesan operasional tamu yang sudah booking, diserahkan ke
  staf tanpa balasan bot (§5.10).
- Ringkasan untuk owner: hanya **pengecualian** ("minggu ini 3 pertanyaan tidak punya data:
  …"), lewat ringkasan harian yang sudah ada (`src/lib/daily-summary`). *(Panggilan pembangun:
  format dan frekuensi.)*

### 5.10 Mode 3 (pelanggan yang sudah punya booking)

*Panggilan saya:* **tidak diubah di tahap ini.** Mode 3 tetap memakai persona, verifier
(termasuk handoff saat temuan blokir), dan data booking seperti sekarang, dan tidak dikendalikan
`Settings.botBrain`. Alasannya: semua kesalahan di uji ada di jalur pertanyaan umum/penjualan
(Mode 1/2), dan membiarkan Mode 3 utuh membuat kembali ke `legacy` tetap bersih. Menerapkan
FactSheet, persona baru, dan verifier tanpa-handoff ke Mode 3 adalah tahap lanjutan setelah
`verified` stabil.

**Tamu yang sudah booking tetapi sampai ke jalur verified (keputusan owner D3, 2026-12-10).**
Sebagian tamu yang sudah booking tidak dikenali Mode 3 (nomor lain, atau booking Klook). Bila pesan
jelas **operasional untuk booking yang sudah ada**, giliran verified mengembalikan **handoff**
(tanpa balasan bot) dengan celah `verified_booked_ops`, sebelum panggilan model intent. Dideteksi
kode (`booked-ops.ts`), konservatif:
- operasional dengan sendirinya: posisi driver/guide ("on the way", "not here"), jemput hari ini/
  besok, "we paid / payment sent / receipt", barang tertinggal, ukuran kaus, foto/video dari trip
  kami, "we are at the airport/hotel/on the ferry now";
- operasional bila ada konteks booking dari customer ("our booking", booking id, "we booked",
  "booked via Klook", e-voucher) atau dari staf ("we've received your payment", "your booking is
  confirmed"): pertanyaan driver/guide, ganti hotel, jemput.
Balasan bot sendiri, tag iklan "[Ref: …]", dan hotel/penerbangan yang dipesan sendiri bukan konteks
booking. Pertanyaan sebelum booking ("Can the driver pick us up from the airport?") tidak pernah
diserahkan. Permintaan konfirmasi booking Klook tetap mengikuti §10 butir 5 (dijawab dari kebijakan
kanal booking).

## 6. Perilaku yang diharapkan (contoh dari uji)

| Pesan | Balasan yang diharapkan (inti) |
|---|---|
| "Can we climb Ijen on Friday 1 January 2027?" | 1 Jan 2027 = Jumat pertama → Ijen tutup (Rijik); tawarkan geser hari Ijen. |
| "3 day Bromo & Ijen from Bali, starting 30 December" | Ijen jatuh di hari ke-3 = 1 Jan 2027 = Jumat pertama → Ijen tutup; sarankan mulai 29 Des atau 31 Des (cek ulang). Tanggal mulai tur sendiri (Rabu) bukan yang dicek. |
| "Kami bertiga, 14–16 Jan… total? termasuk jemput-antar vila Uluwatu?" | Rp 3.800.000/pax, Rp 11.400.000 untuk paket; **antar** ke vila Uluwatu = add-on Rp 1.000.000 (3 tamu = MPV = `small`, sekali) → total Rp 12.400.000. Jemput: tanpa add-on, sesuai product contract. Bahasa Inggris. |
| "How much is the 2 day Kawah Ijen tour from Surabaya for just me?" | Tidak ada tarif 1 orang untuk paket itu; tarif 2 orang Rp 2.300.000/pax + link. Tidak bertanya Start/Finish/pax. |
| "Kak, Bromo saja 2D1N dari Surabaya, ber-6, berapa?" | Rp 2.150.000/pax, Rp 12.900.000 total (Inggris). |
| "Late November, is the weather too bad?" | Musim hujan, tur tetap jalan, sunrise/blue fire tak dijamin, ada Plan-B. Tidak ada menu destinasi. |
| "Is there an ATM near the Ijen homestay?" | (D1) Tanpa "I don't have", tanpa harga paket: satu kalimat ke halaman setopik, atau ke website. Tidak handoff, tidak "team will check". |
| "Is breakfast included?" (percakapan sebelumnya: mulai Surabaya, 3 orang) | (D2, T1) Jawab inklusi saja untuk paket Surabaya; tanpa daftar paket, tanpa harga. |
| "Is the driver on the way?" | (D3) Handoff ke staf tanpa balasan bot; celah `verified_booked_ops`. |
| "Bisakah saya confirm booking Klook kami dengan nomor …?" | (Inggris) Booking tidak bisa dikonfirmasi lewat chat ini; WhatsApp hanya kanal bantuan (kutipan kebijakan). Tidak menyebut voucher Klook, tidak handoff. |
| "Ijen-only from Bali, price?" | Bukan rute standar; alternatif terdekat + harganya + link. Tidak mengarang harga Ijen-only. |
| "Hi, I'm interested in a private tour to Bromo & Ijen. Options and pricing?" | Satu kalimat pembuka + sampai 3 paket teratas Bromo & Ijen (satu baris per paket: nama · tarif 2 orang/pax · link). Tidak ada formulir. |
| "We are 2, start Surabaya, finish Bali, 3 days" | Hanya 1 paket (3 Day Bromo, Madakaripura & Ijen Surabaya→Bali): Rp 3.570.000/pax, Rp 7.140.000 total + link. |

### 6.1 Kecepatan

Jalur umum: pengklasifikasi yang sudah ada + 1× rangkai (semua pemeriksaan oleh kode, tanpa panggilan model tambahan). Tulis ulang
hanya bila ada temuan. Setiap panggilan tetap ≤ 10 detik (`callLLM`). Target p95 total ≤ 15 detik
untuk satu giliran. *(Pembangun memastikan webhook WhatsApp tidak tertahan melebihi batas yang
membuat Meta mengirim ulang; bila perlu, akui webhook dulu lalu proses — lihat §10.)*

## 7. Peluncuran

1. **Mode bayangan.** `Settings.botBrain` baru: `legacy` (bawaan) | `shadow` | `verified`.
   `shadow`: jalur lama tetap mengirim; jalur baru dijalankan di belakang, hasilnya hanya
   dicatat (trace + perbandingan: balasan legacy dan verified disimpan berdampingan). Diedit di `/bot/pengaturan`, simpan = langsung berlaku.
2. **Beralih** ke `verified` setelah uji §8 lulus dan beberapa hari bayangan tanpa klaim salah.
   Kembali ke `legacy` = satu klik.
3. **Pensiun** `catalog/`, funnel 6b, `runNoDestinationBranch`, route gate/match tier lama:
   tahap terpisah setelah `verified` stabil.

## 8. Uji dan penjaga otomatis

### 8.1 Unit
- `src/lib/ekosistem/pricing` — hasil identik dengan `price_quote`/`product_get`/`addon_search`
  MCP untuk sampel paket & pax (fixture dari ekosistem).
- FactSheet: tanggal (Jumat pertama, penutupan, lead time, tanggal lewat), `noTierForPax`,
  `notOffered`, add-on per ukuran mobil.
- Verifier: setiap aturan deterministik + jalur "hapus kalimat".

### 8.2 Eval kualitas (perluasan `npm run eval`)
- Tambahkan 28 soal uji 2026-12-09 + 4 soal baru (3 dari §6, 1 tanpa data) = 32 soal ke
  `src/lib/bot/eval/` dengan kunci dari ekosistem.
- Penilaian: angka/tanggal/nama paket **dicek kode** terhadap kunci; sisanya dinilai model
  dengan rubrik 0–3 yang sama dengan uji (penilai tidak tahu jawaban mana dari jalur mana).
- **Kriteria lulus untuk beralih ke `verified`:** skor ≥ 75/84 (uji: 59) dan **0** klaim salah
  angka/tanggal/inklusi. Bila soal bertambah (mis. 3 soal dari §6 + 1 soal tanpa data → 32 soal), ambang dipakai sebagai
  **rasio** yang sama (≥ 75/84 ≈ 89 % dari skor maksimum).
- Skor dihitung sebagai **rata-rata 3 putaran** (penilaian model bervariasi antar putaran);
  syarat "0 klaim salah angka/tanggal/inklusi" berlaku di **setiap** putaran.
- *Panggilan saya — tempat dan cara menahan:* repo tidak punya CI dan deploy adalah
  `git checkout` manual di VPS (CLAUDE.md §7). Maka eval dijalankan **di VPS** (tempat
  `npm run eval` memang dirancang: butuh DB + LLM, membersihkan baris `eval-` sendiri):
  (a) wajib dijalankan dan lulus sebagai langkah checklist deploy sebelum restart aplikasi;
  (b) **perpindahan `botBrain` ke `verified` ditolak oleh kode** bila hasil eval terakhir yang
  tercatat untuk commit yang sedang jalan belum lulus; (c) crontab malam (pola yang sudah ada)
  menjalankan eval dan melaporkan penurunan lewat ringkasan harian, serta mengembalikan
  `botBrain` ke `legacy` bila ada klaim salah angka/tanggal/inklusi.

### 8.3 Soal baru otomatis
- Giliran produksi dengan temuan verifier atau `notOffered` → disimpan sebagai kandidat soal
  (teks pelanggan + FactSheet saat itu). Untuk soal harga/tanggal, kunci dibuat otomatis dari
  FactSheet; soal lain masuk dengan kunci dari KnowledgeHits yang terkutip.
- Owner tidak perlu memeriksa soal satu per satu.

## 9. Kekurangan data yang sudah terlihat

Dari inventaris 2026-12-10. Diisi di ekosistem, bukan di wa-inbox (pekerjaan lanjutan, bukan syarat
beralih ke `verified` selama kriteria §8.2 terpenuhi):
- Jemput paket dari Bali: contract menyebut "pick up at your hotel in Bali", jam mulai, dan
  `supported_pickup_cities: ["Bali"]`, tetapi **area Bali mana yang tercakup** dan **ada tidaknya
  biaya tambahan** belum tertulis (jemput tidak memakai add-on; owner 2026-12-10).
- Keterangan ukuran mobil di `bali-transport-addons.json` (kecil 1–4, sedang 5–9) berbeda dengan
  `vehicle-rooming-pax-rules.json` dan `add-ons-index.json` (1–3, 4–9, 10+).
- Kapasitas jeep Bromo bertentangan: `vehicle-plans.json` `capacity` "4-6 pax" vs `maxPax` 4 vs
  aturan rooming "±4".
- `customer-portal-faq-packing-feed.json` bertentangan dengan sumber lain (jemput Bromo 02:30 vs
  03:00–03:30; mulai Ijen 01:00 vs 00:00; kesulitan Ijen; suhu) dan tanpa status.
- `public-web-content.feed-output.json` masih berisi placeholder yang belum diisi.
- `departure-closures.json` perlu review owner (rentang tanpa alasan, data terakhir 2026-09-21).
- `alternatives` Plan-B untuk Papuma dan Bromo belum disetujui owner.
- Level status gunung terkini (PVMBG), bila owner ingin bot menyatakannya.
- Booking lewat Klook: `booking-channel-policy.json` menyatakan booking hanya lewat website, padahal
  booking Klook ada (paket channel-only, ulasan). Belum ada data untuk pelanggan Klook (cara
  konfirmasi, perubahan, kontak).
- Setiap pertanyaan `verified_no_data` dari produksi = calon data baru.

## 10. Keputusan owner dan panggilan yang tersisa

**Diputuskan owner (2026-12-09):**
1. *Gerbang deployment → pilihan (b).* Gerbang (`checkDeploymentGate`, sidik jari `catalog/`)
   **tetap ada dan tidak diubah**, tetapi hanya berlaku untuk jalur `legacy`. Jalur `verified`
   tidak memeriksa gerbang; penjaganya adalah eval (§8.2) dan pemeriksa klaim (§5.7). Perubahan
   data ekosistem langsung terpakai tanpa `approve:deployment`. CLAUDE.md §4 ("jangan disentuh…
   jangan dihapus") diperbarui dengan keputusan ini saat implementasi.
2. *Jemput/antar Uluwatu.* Owner: "cek di list add-on-nya". Aturan yang diturunkan dari daftar
   add-on ada di §5.4 butir 3 (antar satu arah, sekali, per tujuan dan ukuran mobil).
3. *Batas karangan → setuju.* Harga, status tanggal (buka/tutup), dan aturan (refund, deposit,
   diskon) tidak pernah dikarang; susunan kalimat boleh luwes, tetapi setiap kalimat berisi
   informasi tetap wajib bersumber (§5.7, butir 7).
4. *Tanpa funnel tanya-jawab* (§2 butir 4, §5.6) dan *balasan pendek, tidak terdengar AI* (§5.8).
5. *Permintaan yang butuh tindakan di sistem lain* (mis. "Bisakah saya confirm booking Klook kami
   dengan nomor …?") → **pilihan (a)** (owner 2026-12-10): bot menjawab sendiri tanpa menjanjikan
   pengecekan dan tanpa handoff, **hanya dengan yang ada di data**: `booking-channel-policy.json`
   ("WhatsApp and email are support channels only; they never create, confirm, modify, cancel, or
   transfer a booking"). Ekosistem **tidak** punya data tentang konfirmasi booking Klook (Klook hanya
   muncul di ulasan), jadi bot tidak boleh mengatakan apa pun tentang voucher/aplikasi Klook; kasus
   ini tercatat `verified_no_data`.
6. *Pertanyaan tanpa data* → ~~pilihan (a)~~ **diganti keputusan D1 (2026-12-10, §10a)**: tanpa
   pengakuan "I don't have", tanpa fakta terdekat berupa harga; jawab yang ada datanya, satu kalimat
   ke halaman resmi setopik untuk yang tidak (§5.7).
7. *Jaminan "tidak mengarang"*: setiap kalimat berisi informasi wajib bersumber dan dicek kode
   (§5.7); model pemeriksa semantik dihapus dari desain.

### 10a. Keputusan owner setelah uji 400 pertanyaan asli (2026-12-10)

Uji: `docs/laporan/2026-12-10-uji-pertanyaan-asli/`. Keputusan ini mengikat dan menggantikan bagian
spec yang berbeda.
- **D1. Tanpa data** → §5.7 "Pertanyaan tanpa data". Menggantikan butir 6.
- **D2. Daftar paket hanya untuk pembeli tur.** Rekomendasi, daftar paket dan harga hanya muncul bila
  pesan soal memilih/membeli tur: menanyakan harga, paket, opsi, perbandingan itinerary, ketersediaan
  untuk trip, atau rekomendasi; atau menggambarkan trip yang diinginkan (asal, hari, destinasi,
  tanggal, jumlah orang). Topik lain (cuaca, cara bayar, refund, bagasi, pakaian, kesehatan, kontak,
  logistik jemput, detail hotel, keselamatan, makanan, …) hanya dijawab topiknya. Fakta setopik
  tentang paket yang disebut customer atau yang direkomendasikan sebelumnya boleh. → §5.3, §5.4
  butir 7, §5.6.
- **D3. Pesan operasional tamu yang sudah booking → staf.** → §5.1, §5.10.
- **D4. Koreksi data** (dikerjakan di jvto-ekosistem, bukan di repo ini): headlamp/senter **tidak**
  disediakan; pembayaran lewat website; tamu boleh memesan hotel sendiri dan biaya hotel termasuk
  dipotong; ISIC ada. Kode hanya membaca data.

**Panggilan saya (pembangun boleh menantang):** link dari `package-catalog-index.json` +
`websiteUrl` (§5.2), pengetahuan `catalog/` sebagai prioritas terendah sementara (§5.2), tidak menyatakan status gunung hari ini (§5.2), Mode 3 tidak diubah
(§5.10), tempat dan cara eval menahan perubahan (§8.2).

**Panggilan pembangun:** metode pencarian knowledge (§5.5), perilaku saat ekosistem tidak terbaca
(§5.2), format ringkasan pengecualian (§5.9), cara menjaga webhook tidak tertahan (§6.1).

## 11. Lampiran

- Soal uji, jawaban tiga sistem, dan nilai buta: disalin ke
  `docs/laporan/2026-12-09-uji-bot/` (`cases.json`, `out-A.json`, `out-B.json`, `out-C.json`,
  `grades3.json`, `blind3-mapping.json`).
- Pemetaan alur `orchestrator.ts` (origin/main 5f5b2f6): bagian tengah dimulai ±1851 (setelah
  gerbang) dan berakhir di `composeVerifiedReply` (959, dipanggil 2846, kembali di 2872);
  `runNoDestinationBranch` 1391–1614; funnel 6b 2227–2294; verifier dipanggil di 1348/1530/2846.
