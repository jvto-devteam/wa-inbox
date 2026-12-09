# /chat — PWA khusus chat dengan kunci sidik jari, plus 3 mode balasan

Tanggal: 2026-12-09 · Status: menunggu persetujuan owner · Branch: `feat/chat-pwa-sidik-jari`

## Maksud dan alasannya

Owner ingin membalas chat WhatsApp JVTO dari HP dengan fokus ke chat saja, tanpa menu wa-inbox
yang lain. Bentuknya PWA tersendiri ("JVTO Chat") di `inbox.jvto.me/chat`: proyek dan server tetap
wa-inbox, yang berbeda hanya alamat dan ikonnya. Karena isinya chat pelanggan dan HP mudah berpindah
tangan, /chat harus dibuka dengan sidik jari / Face ID.

Sekaligus, cara AI membantu dirapikan jadi tiga mode per chat: **Otomatis**, **Suggest** (3 usulan),
dan **Manual**. Mode ini fitur inbox bersama, jadi berlaku di desktop `/inbox` dan di `/chat`.

Pemakai: tiga orang, **David, Inant, SAM**. Mereka belum punya akun wa-inbox dan tidak akan memakai
password: masuk ke /chat hanya dengan sidik jari / Face ID lewat tiga slot bernama. Kebanyakan
memakai iPhone. Aplikasi ini internal.

## Tujuan

1. `inbox.jvto.me/chat` menampilkan inbox yang sama dengan `/inbox` (komponen yang sama, sudah
   responsif lewat `Shell.tsx`/`new.css`), tanpa navigasi ke halaman lain.
2. /chat bisa dipasang sebagai PWA tersendiri bernama "JVTO Chat" dengan ikon sendiri, yang terbuka
   langsung di /chat.
3. /chat hanya bisa dilihat setelah verifikasi sidik jari / Face ID (passkey) — setiap kali app
   dibuka dari keadaan tertutup. Berpindah ke app lain lalu kembali tidak meminta ulang.
4. Tiap percakapan punya mode Otomatis / Suggest / Manual, bisa diganti dari desktop dan /chat.
5. Mode Suggest membuat 3 usulan balasan otomatis saat pesan masuk; tidak pernah mengirim sendiri.

## Bukan tujuan (versi ini)

- Tampilan HP terpisah untuk /chat. Owner memutuskan /chat memakai inbox yang sama persis.
- Kunci sidik jari untuk desktop `/inbox`: tetap login password seperti sekarang.
- Push notifikasi untuk setiap pesan masuk di /chat (push yang ada sekarang hanya untuk aksi booking).
- Mengubah telepon eskalasi / push / alert handoff. Owner: "biarkan seperti sebelumnya, fokus ke
  inbox" — chat `SUGGEST` tidak memicu telepon atau push baru.
- Akun berpassword untuk David, Inant, SAM.
- Keyboard JVTO / aplikasi native (repo `wa-mobile`): ditunda.

## Anti-tujuan (gagal walau "jalan")

- Inbox desktop yang sudah dipakai tim jadi rusak atau berubah perilakunya di luar mode & 3 usulan.
- Mode Suggest atau Manual ternyata tetap mengirim balasan bot ke pelanggan.
- Seseorang yang membuka /chat bisa membaca chat tanpa verifikasi sidik jari pada slot yang sudah
  terisi, atau bisa menimpa/menambah sidik jari pada slot yang sudah terisi.
- Peralihan ke 3 mode mengubah perilaku bot di percakapan yang sudah ada tanpa disadari.

## Batasan (dari CLAUDE.md dan .claude/rules repo ini)

- Tanpa `any`. Migrasi produksi lewat `prisma migrate diff` + `migrate deploy`, bukan `migrate dev`.
- Mutasi: getSession → hasAdminPowers (bila perlu) → Zod → audit log.
- Setiap keputusan bot dicatat dengan `recordBotDecisionRun` (simulated untuk draft/usulan).
- Simulator tidak boleh memanggil `sendMessage`. Tes tidak boleh memakai nomor pelanggan sungguhan.
- Deploy manual dari `origin/main` di VPS (pm2); push/deploy hanya setelah persetujuan owner.

## Pendekatan yang dipertimbangkan

| Pendekatan | Untung-rugi | Keputusan |
|---|---|---|
| **B. /chat memakai inbox yang sama** (+ manifest sendiri, kunci passkey, fitur mode/usulan masuk ke inbox bersama) | Satu tampilan untuk dirawat; desktop ikut mendapat 3 mode & 3 usulan | **Dipilih owner** — inbox sudah responsif |
| A. Tampilan HP baru khusus /chat | Desktop tak tersentuh, tapi dua tampilan inbox dirawat | Ditolak: tidak perlu, inbox sudah responsif |
| C. Aplikasi terpisah di luar wa-inbox | Deploy & auth terpisah | Ditolak: owner ingin satu proyek |

## Desain

### 1. Rute /chat dan PWA "JVTO Chat"

- Rute `/chat` merender inbox yang sama dengan `/inbox` (`InboxView`) dalam shell khusus chat: tanpa
  rail/menu ke halaman lain. Navigasi dalam inbox (daftar ↔ percakapan) tetap seperti di `/inbox`.
- Manifest kedua untuk /chat: `name: "JVTO Chat"`, `start_url: "/chat"`, `scope: "/chat"`,
  ikon sendiri. Halaman /chat menaut manifest ini, bukan manifest root (yang tetap untuk wa-inbox).
- Catatan iPhone: web app di layar utama memakai penyimpanan cookie terpisah dari Safari. Karena itu
  registrasi dan buka kunci dilakukan sepenuhnya di dalam PWA "JVTO Chat".

### 2. Tiga slot sidik jari (passkey / WebAuthn), tanpa password

**Slot tetap:** David, Inant, SAM. Di belakang layar tiap slot adalah satu `Account` wa-inbox
tanpa password yang bisa dipakai (hash acak), role `AGENT`, bertanda "khusus chat". Akun ini perlu
supaya riwayat tetap mencatat siapa yang membalas (sentBy AGENT, audit log). Tiga akun ini dibuat
oleh migrasi/seed, bukan lewat UI.

**Data:** tabel baru `PasskeyCredential` (accountId, credentialId unik, publicKey, counter,
transports, nama perangkat, createdAt, lastUsedAt). rpID = `inbox.jvto.me`.

**Layar pertama /chat:**

- Selama masih ada slot kosong: tampil daftar slot yang **masih kosong** + tombol
  "Buka dengan sidik jari" untuk yang sudah terdaftar.
- Pilih nama → Face ID / sidik jari → passkey disimpan ke slot itu → langsung masuk.
- Slot yang sudah terisi tidak bisa dipilih lagi (tidak bisa ditimpa atau ditambah dari /chat).
- Setelah ketiga slot terisi: daftar nama tidak tampil lagi; layar hanya berisi
  "Buka dengan sidik jari". Passkey yang dipakai menentukan siapa yang masuk.

**Risiko yang diterima owner:** /chat dapat dibuka siapa pun di internet. Selama slot masih kosong,
orang luar yang menemukan alamatnya bisa mengisi slot itu dan membaca chat. Owner memilih tanpa kode
pendaftaran karena aplikasinya internal dan slot akan segera diisi. Pembangun tidak menambah kode.

**Masuk / buka kunci:** verifikasi passkey membuat sesi `wa_inbox_session` bertanda "khusus chat"
plus bukti buka kunci. Dikunci lagi hanya saat app dibuka dari keadaan tertutup (peluncuran baru),
bukan saat berpindah app. Server tetap menolak isi /chat tanpa bukti buka kunci yang masih berlaku;
masa berlaku bukti itu diserahkan ke pembangun.

**Cakupan sesi "khusus chat":** hanya diterima untuk halaman /chat dan API yang dipakai inbox
(dengan bukti buka kunci). Membuka `/inbox` atau halaman lain dengan sesi ini diarahkan ke login
password. Alasannya: di Android, PWA berbagi cookie dengan Chrome; tanpa batas ini sidik jari di
/chat akan ikut membuka seluruh wa-inbox di browser.

**Izin di dalam inbox:** sama dengan akun `AGENT` sekarang. Siapa pun yang sekarang boleh
menyalakan/mematikan bot per chat juga boleh mengganti mode (keputusan pembangun).

**Kosongkan slot (HP hilang / ganti HP):** akun OWNER di desktop wa-inbox (halaman pengaturan)
bisa mengosongkan slot David, Inant, atau SAM: passkey-nya dihapus dan sesinya dicabut
(`tokenVersion` dinaikkan). Slot itu lalu muncul lagi di /chat untuk diisi ulang. Dicatat di audit
log.

**Yang dialami pemakai:**

1. Di HP masing-masing, buka `inbox.jvto.me/chat` di Safari (iPhone) atau Chrome (Android).
2. Pasang ke layar utama: iPhone → Bagikan → "Tambah ke Layar Utama"; Android → "Instal aplikasi".
3. Buka ikon **JVTO Chat** → pilih nama sendiri → Face ID / sidik jari. Langsung masuk.
4. Seterusnya: buka JVTO Chat → Face ID / sidik jari → chat.

### 3. Tiga mode balasan per percakapan

- Ganti `Conversation.botEnabled` (Boolean) menjadi mode tiga nilai: `AUTO` / `SUGGEST` / `MANUAL`.
  Migrasi data: `botEnabled = true` → `AUTO`, `false` → `MANUAL`. Perilaku percakapan yang ada
  tidak berubah sampai ada yang mengganti modenya.
- Semua yang sekarang mematikan bot (handoff ke manusia, toggle manual, eskalasi) menjadi `MANUAL`.
  Semua yang menyalakan bot menjadi `AUTO`. Default percakapan baru mengikuti setelan global yang
  sudah ada (`Settings.botAutoReplyAll`, `botEnabled*` per platform, `skipBotForIndonesianNumbers`):
  bot nyala → `AUTO`, mati → `MANUAL`.
- Perilaku saat pesan masuk (jalur `scheduleBotRun` → `flushBurst` → `runBotForConversation`):
  - `AUTO`: seperti bot sekarang.
  - `SUGGEST`: tidak mengirim apa pun; membuat 3 usulan untuk pesan terakhir (setelah jeda burst
    yang sama dengan bot), dicatat `recordBotDecisionRun` simulated.
  - `MANUAL`: tidak ada panggilan AI otomatis. Tombol "Minta usulan" tetap tersedia.
- UI: tombol bot nyala/mati di thread diganti pilihan tiga mode, di desktop dan /chat. Daftar
  percakapan menandai mode tiap chat.
- Telepon eskalasi, push, dan alert handoff **tidak berubah** (keputusan owner): tetap dipicu oleh
  hal yang sama seperti sekarang (`MANUAL` / handoff). Chat `SUGGEST` tidak memicunya. Kalau di mode
  Suggest pelanggan minta bicara dengan orang, chat dipindah ke `MANUAL` dan jalur handoff yang ada
  berjalan seperti biasa.
- Tampilan daftar dan statistik (bukan pemicu notifikasi) memperlakukan `SUGGEST` seperti
  "menunggu manusia", karena bot tidak membalasnya (keputusan pembangun).
- Tombol massal yang sudah ada (bot global `api/bot/mode`, per platform `channel-toggle`, filter
  nomor Indonesia, tool AI-office) — keputusan owner "seperti sekarang", dengan aturan aman:
  "matikan" mengubah semua chat yang tercakup jadi `MANUAL` (termasuk `SUGGEST`); "nyalakan" hanya
  mengubah `MANUAL` → `AUTO` dan tidak menyentuh chat `SUGGEST`. Suggest tidak ditawarkan sebagai
  default global; chat baru tetap mengikuti aturan sekarang (bot nyala → `AUTO`).
- Batas panggilan AI di mode Suggest memakai jeda burst dan batas per-chat yang sudah dipakai bot;
  tidak ada batas baru. Chat uji (`isTest`) tetap mendapat usulan supaya fitur bisa dites
  (keputusan pembangun).

### 4. Tiga usulan (menggantikan 1 draft)

- Tetap satu baris `MessageDraft` per pesan sumber, ditambah daftar 3 teks usulan. `text` tetap
  berarti teks yang sedang disunting/akan dikirim.
- Ketiga usulan harus berdasar keputusan dan pengetahuan yang sama dengan draft sekarang
  (`decideAndRespond` mode draft), bukan teks bebas tanpa knowledge.
- UI (`MessageDraftCard`): tampilkan 3 usulan; ketuk satu → masuk ke penyunting → edit → kirim
  lewat `sendDraft` yang sudah ada. Revisi dengan prompt (`reviseDraftWithPrompt`) tetap ada.
- "Minta usulan" (mode Manual, atau minta ulang) memakai jalur generate yang sama.

## Kriteria berhasil

- Di iPhone dan Android: pasang "JVTO Chat", pilih nama, daftar Face ID / sidik jari, lalu setiap
  kali app dibuka dari tertutup hanya perlu Face ID / sidik jari.
- Setelah ketiga slot terisi, daftar nama tidak tampil lagi; slot terisi tidak bisa ditimpa.
- Tanpa verifikasi passkey, halaman /chat tidak menampilkan isi chat, dan sesi "khusus chat" tidak
  bisa membuka `/inbox` atau halaman wa-inbox lain.
- OWNER bisa mengosongkan satu slot dari desktop; sesi orang itu langsung tidak berlaku.
- Telepon eskalasi dan push berperilaku sama seperti sebelum perubahan.
- `/inbox` desktop tetap bekerja; satu-satunya perubahan yang terlihat: pilihan 3 mode dan 3 usulan.
- Percakapan lama: yang bot-nya nyala berperilaku `AUTO`, yang mati `MANUAL`, tanpa perubahan.
- Mode Suggest tidak pernah mengirim ke pelanggan (dibuktikan tes).
- `npm test`, `npx tsc --noEmit`, `npx eslint .` lulus.

## Risiko yang harus diuji

- WebAuthn di PWA layar-utama iPhone (mode standalone) harus diuji di iPhone sungguhan.
- Cloudflare di depan inbox.jvto.me tidak boleh meng-cache halaman /chat atau respons WebAuthn.
- Biaya LLM naik di mode Suggest (3 usulan per pesan masuk).

## Diserahkan ke pembangun

- Pustaka WebAuthn (mis. `@simplewebauthn/server` + `/browser`) dan detail challenge/penyimpanannya.
- Cara menghasilkan 3 usulan (satu panggilan yang meminta 3 variasi atau beberapa panggilan), selama
  memenuhi syarat "berdasar knowledge yang sama" dan tercatat.
- Bentuk kolom mode (enum Prisma baru) dan apakah `botEnabled` dihapus atau dibiarkan sementara.
- Cara menyembunyikan rail di /chat dan cara menaut manifest kedua di Next.js.
- Ikon "JVTO Chat".
