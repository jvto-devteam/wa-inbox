# /chat PWA Sidik Jari + 3 Mode Balasan — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `inbox.jvto.me/chat` menjadi PWA "JVTO Chat" yang dibuka dengan sidik jari / Face ID lewat 3 slot (David, Inant, SAM), dan setiap percakapan punya mode balasan Otomatis / Suggest (3 usulan) / Manual — di desktop maupun /chat.

**Architecture:** `Conversation.botEnabled` digantikan enum `replyMode`; semua penulis/pembaca bot berpindah ke helper `reply-mode.ts`. Mode Suggest memakai jalur burst bot yang sama tetapi memanggil `generateDraft` (sekarang menghasilkan 3 usulan) alih-alih mengirim. /chat adalah route group baru yang memakai `InboxView` yang sama di `NewShell` mode `chatOnly`, dijaga passkey (WebAuthn) dengan sesi bertanda `chatOnly` plus cookie buka kunci.

**Tech Stack:** Next.js 16.3 App Router, React 19.2, Prisma 7 + PostgreSQL, Zod 4, jose 6, Vitest 4 + vitest-mock-extended + Testing Library, `@simplewebauthn/server` & `@simplewebauthn/browser` (baru, versi 13.x).

**Spec:** `docs/superpowers/specs/2026-12-09-chat-pwa-sidik-jari-design.md`

## Global Constraints

- Tanpa `any`. Gaya kode dan komentar mengikuti file di sekitarnya (komentar berbahasa Indonesia).
- `DATABASE_URL` lokal menunjuk ke **database produksi**: jangan pernah menjalankan `prisma migrate dev`, `migrate deploy`, `db push`, atau seed. Migrasi dibuat dengan `prisma migrate diff` sesuai `.claude/rules/prisma-schema.md`, nama folder `YYYYMMDDHHMMSS_snake_name`.
- Mutasi: getSession → (izin) → Zod → audit (`writeBotAuditLog` di `src/lib/bot-control/audit.ts`).
- Setiap keputusan bot/usulan dicatat `recordBotDecisionRun` (usulan: `simulated: true`).
- Tes tidak memakai nomor pelanggan sungguhan; simulator tidak memanggil `sendMessage`.
- Mode Suggest dan Manual **tidak pernah** mengirim balasan bot ke pelanggan.
- Telepon eskalasi, push, dan `handoff.alert` tidak diubah perilakunya.
- Slot tetap: `David`, `Inant`, `SAM`. Tanpa kode pendaftaran (risiko diterima owner).
- Kunci ulang hanya saat app dibuka dari tertutup, bukan saat berpindah app.
- Jangan commit ke `main`, jangan push, jangan deploy — owner menyetujui itu terpisah.
- Setiap tugas selesai dengan: `npm test` lulus, `npx tsc --noEmit` bersih, `npx eslint .` bersih.

## Review Focus

1. Dua HP memilih slot kosong yang sama bersamaan → hanya satu yang tersimpan, yang lain mendapat 409 "Slot sudah terisi". (Tes di Task 7.)
2. Mode diganti dari `AUTO` ke `SUGGEST`/`MANUAL` selama jeda burst atau saat model sedang berpikir → tidak ada pesan bot terkirim. (Tes di Task 2.)
3. PWA dibuka dari tertutup dengan cookie masih berlaku tetapi tanpa penanda sesi di `sessionStorage` → layar kunci tampil, inbox tidak dirender. (Tes di Task 8.)
4. Sesi `chatOnly` membuka `/inbox`, `/settings`, atau `/api/bot/mode` → diarahkan ke `/login` / 403, bukan data. (Tes di Task 6.)
5. Tombol massal "nyalakan" dengan chat `SUGGEST` di cakupannya → chat itu tetap `SUGGEST`. (Tes di Task 3.)

---

## File Structure

| File | Tanggung jawab |
|---|---|
| `prisma/schema.prisma` | enum `ReplyMode`, `Conversation.replyMode`, `MessageDraft.suggestions`, model `PasskeyCredential` |
| `src/lib/inbox/reply-mode.ts` (baru) | tipe `ReplyMode`, `botSends`, `defaultReplyMode`, aturan tombol massal |
| `src/lib/inbox/suggestions.ts` (baru) | `suggestionVariants`, `generateSuggestionsForLatest` |
| `src/lib/inbox/message-draft.ts`, `message-draft-view.ts` | `suggestions` di draft + `accountId: string \| null` |
| `src/app/api/conversations/[id]/reply-mode/route.ts` (baru) | PUT mode per chat (menggantikan `toggle-bot`) |
| `src/lib/chat-auth/slots.ts` (baru) | definisi slot, status terisi |
| `src/lib/chat-auth/cookies.ts` (baru) | cookie buka kunci & challenge (JWT HS256) |
| `src/lib/chat-auth/webauthn.ts` (baru) | pembungkus `@simplewebauthn/server` |
| `src/app/api/chat-auth/**` (baru) | slots, register, login, reset slot |
| `src/middleware.ts`, `src/lib/auth/session.ts` | klaim `chatOnly`, allow-list, cek buka kunci |
| `src/app/(chat)/chat/**` (baru) | layout, page, manifest /chat |
| `src/components/chat/ChatGate.tsx`, `ChatLockScreen.tsx` (baru) | kunci di klien & UI slot |
| `src/components/new/Shell.tsx`, `store.tsx`, `views/InboxView.tsx` | prop `chatOnly`, alias `/chat`, prop `basePath` |
| `src/components/inbox/ThreadView.tsx`, `ConversationListItem.tsx`, `MessageDraftCard.tsx`, `MessageBubble.tsx` | UI mode & usulan |
| `src/app/(app)/settings/**` | panel OWNER "Slot sidik jari" |

---

### Task 1: Enum `ReplyMode`, migrasi data, dan helper

**Files:**
- Modify: `prisma/schema.prisma` (Conversation ±164)
- Create: `prisma/migrations/20261210090000_conversation_reply_mode/migration.sql`
- Create: `src/lib/inbox/reply-mode.ts`
- Test: `src/lib/inbox/reply-mode.test.ts`

**Interfaces:**
- Produces:
  - `export type ReplyMode = 'AUTO' | 'SUGGEST' | 'MANUAL'` (sama dengan enum Prisma `ReplyMode`)
  - `export function botSends(mode: ReplyMode): boolean`
  - `export function botRunsOnInbound(mode: ReplyMode): boolean` — true untuk `AUTO` dan `SUGGEST`
  - `export async function defaultReplyMode(input: { platform: Platform; phone: string | null }): Promise<ReplyMode>` — menggantikan `defaultBotEnabled` di `src/lib/inbound.ts:101` (logika sama: `true`→`AUTO`, `false`→`MANUAL`)
  - `export function bulkModeUpdate(turnOn: boolean): { where: Prisma.ConversationWhereInput; data: { replyMode: ReplyMode } }` — `turnOn` → `{ where: { replyMode: 'MANUAL' }, data: { replyMode: 'AUTO' } }`; `!turnOn` → `{ where: {}, data: { replyMode: 'MANUAL' } }`. Pemanggil menggabungkan `where` dengan cakupannya sendiri.

- [ ] **Step 1: Tulis tes gagal** di `reply-mode.test.ts`:
  - `botSends('AUTO') === true`, `botSends('SUGGEST') === false`, `botSends('MANUAL') === false`
  - `botRunsOnInbound('SUGGEST') === true`, `botRunsOnInbound('MANUAL') === false`
  - `bulkModeUpdate(true)` sama dengan `{ where: { replyMode: 'MANUAL' }, data: { replyMode: 'AUTO' } }`; `bulkModeUpdate(false).data.replyMode === 'MANUAL'` dan `where` kosong
  - `defaultReplyMode`: pindahkan kasus dari tes `defaultBotEnabled` yang ada (cari di `src/lib/inbound.test.ts`), ganti ekspektasi `true/false` → `'AUTO'/'MANUAL'`.
- [ ] **Step 2: Jalankan** `npx vitest run src/lib/inbox/reply-mode.test.ts` → FAIL (modul tidak ada).
- [ ] **Step 3: Schema.** Tambah `enum ReplyMode { AUTO SUGGEST MANUAL }` dan `replyMode ReplyMode @default(AUTO)` di `Conversation`. **Biarkan** `botEnabled` di schema dengan komentar `// USANG: digantikan replyMode, dihapus di migrasi berikutnya — jangan dibaca/ditulis.` (kolom lama tetap ada selama satu rilis supaya proses lama yang masih jalan saat deploy tidak error).
- [ ] **Step 4: Migrasi.** Buat SQL dengan `prisma migrate diff`, lalu sisipkan backfill tepat setelah `ADD COLUMN`:
  ```sql
  UPDATE "Conversation" SET "replyMode" = CASE WHEN "botEnabled" THEN 'AUTO' ELSE 'MANUAL' END::"ReplyMode";
  ```
  Jalankan `npx prisma generate` saja (bukan migrate).
- [ ] **Step 5: Implementasi** `reply-mode.ts`; pindahkan isi `defaultBotEnabled` ke `defaultReplyMode` dan hapus `defaultBotEnabled` dari `inbound.ts` (pemanggilnya diperbarui di Task 2).
- [ ] **Step 6: Jalankan** tes file itu → PASS.
- [ ] **Step 7: Commit** `feat(inbox): enum ReplyMode + migrasi dari botEnabled`.

---

### Task 2: Jalur pesan masuk & penjaga keamanan memakai `replyMode`

**Files:**
- Modify: `src/lib/inbound.ts` (:393-396 flushBurst, :491-495 re-read, :564 handoff, :635 & :793 pembuatan, :708 gerbang), `src/lib/inbound-messenger.ts:124`, `src/lib/system-templates/send.ts:175,194`, `src/lib/gmail/ingest.ts:189`, `src/lib/bot/eval/run-eval.ts:75,83`, `src/app/api/conversations/[id]/clear/route.ts:22`, `src/app/api/conversations/[id]/test-message/route.ts:59`, `src/lib/outbound/safety-guard.ts:144-151`, `src/app/api/bot-control/pipeline/funnel/route.ts:47,54`, `src/app/api/conversations/route.ts:102`, `src/app/api/conversations/[id]/route.ts:23`
- Test: `src/lib/inbound.test.ts`, `src/lib/outbound/safety-guard.test.ts`, tes route yang menyebut `botEnabled`

**Interfaces:**
- Consumes: Task 1 (`ReplyMode`, `botSends`, `botRunsOnInbound`, `defaultReplyMode`).
- Produces: `flushBurst` memanggil `generateSuggestionsForLatest(conversationId)` bila mode `SUGGEST` — fungsi itu dibuat di Task 4; di task ini **stub** di `src/lib/inbox/suggestions.ts`: `export async function generateSuggestionsForLatest(conversationId: string): Promise<void>` yang belum melakukan apa-apa. Respons API percakapan memuat `replyMode: ReplyMode` (bukan `botEnabled`).

- [ ] **Step 1: Tes gagal** di `inbound.test.ts` (ubah kasus `botEnabled` yang ada ke `replyMode`, tambah):
  - `replyMode: 'AUTO'` → `scheduleBotRun` dijadwalkan dan pesan terkirim (perilaku lama).
  - `replyMode: 'MANUAL'` → tidak dijadwalkan, `decideAndRespond` tidak dipanggil.
  - `replyMode: 'SUGGEST'` → setelah burst, `generateSuggestionsForLatest('conv_1')` dipanggil dan `sendMessage` **tidak** dipanggil.
  - Review Focus 2: re-read di flushBurst mengembalikan `'MANUAL'` padahal saat dijadwalkan `'AUTO'` → tidak ada `decideAndRespond`; re-read sesudah `decideAndRespond` mengembalikan `'SUGGEST'` → `sendMessage` tidak dipanggil.
  - Handoff di `runBotForConversation` menulis `replyMode: 'MANUAL'` dan tetap mem-broadcast `handoff.alert`.
  - `safety-guard.test.ts`: `BOT_REPLY` diblokir untuk `'SUGGEST'` dan `'MANUAL'`, lolos untuk `'AUTO'`.
- [ ] **Step 2: Jalankan** `npx vitest run src/lib/inbound.test.ts src/lib/outbound/safety-guard.test.ts` → FAIL.
- [ ] **Step 3: Implementasi.** Gerbang :708 dan test-message :59 → `botRunsOnInbound(mode)`. flushBurst: baca `replyMode`; `AUTO` → `runBotForConversation`, `SUGGEST` → `generateSuggestionsForLatest`, lainnya berhenti. Re-read :491 → kirim hanya jika `botSends(mode)`. Handoff :564 → `'MANUAL'`. Pembuatan → `defaultReplyMode(...)` / `'MANUAL'` (gmail) / `'AUTO'` (eval, clear). Funnel: `handedOff: replyMode !== 'AUTO'`. Serialisasi API: `replyMode`.
- [ ] **Step 4: Pastikan** `git grep -n "botEnabled" -- src` hanya tersisa di komentar dan file Task 3/5 (route massal, agent-tools, ThreadView, ConversationListItem).
- [ ] **Step 5: Jalankan** `npm test` → seluruhnya PASS. (Kolom `botEnabled` masih ada di schema, jadi route massal dan UI yang belum dipindah di Task 3/5 tetap terkompilasi; mereka sementara menulis kolom usang yang tidak lagi dibaca.)
- [ ] **Step 6: Commit** `feat(bot): jalur masuk & safety-guard memakai replyMode`.

---

### Task 3: Tombol massal & tool AI-office

**Files:**
- Modify: `src/app/api/bot/mode/route.ts` (:52, :63, :66), `src/app/api/bot/channel-toggle/route.ts` (:61, :65, :70), `src/app/api/bot/indonesia-filter/route.ts:21-24`, `src/lib/ai-office/agent-tools.ts` (:141, :159, :338-345)
- Test: `route.test.ts` masing-masing, `agent-tools.test.ts` (bila ada; kalau tidak, buat untuk `botToggle`)

**Interfaces:**
- Consumes: `bulkModeUpdate(turnOn)` dari Task 1.

- [ ] **Step 1: Tes gagal** (Review Focus 5) untuk `api/bot/mode` ON: `updateMany` untuk cakupan aktif dipanggil dengan `where` yang memuat `replyMode: 'MANUAL'` dan `data: { replyMode: 'AUTO' }`; untuk komplemen dengan `data: { replyMode: 'MANUAL' }`. OFF: satu `updateMany` dengan `data: { replyMode: 'MANUAL' }` tanpa filter mode. Pola yang sama untuk `channel-toggle` (per platform, termasuk pemisahan +62) dan `indonesia-filter` (filter nyala → `MANUAL`; filter mati & `botAutoReplyAll` → hanya `MANUAL`→`AUTO`; filter mati & bot mati → `MANUAL`).
- [ ] **Step 2: Tes gagal** `agent-tools`: `nyalakan_bot` → `replyMode: 'AUTO'`, `matikan_bot` → `'MANUAL'` (perintah eksplisit per chat, boleh menimpa SUGGEST); daftar menampilkan `bot: 'aktif' | 'suggest' | 'mati'`.
- [ ] **Step 3: Jalankan** tes-tes itu → FAIL.
- [ ] **Step 4: Implementasi** memakai `bulkModeUpdate`, menggabungkan `where` cakupan dengan `AND`.
- [ ] **Step 5: Jalankan** → PASS. **Step 6: Commit** `feat(bot): tombol massal tidak menyentuh chat Suggest`.

---

### Task 4: Tiga usulan di draft + pembuatan otomatis mode Suggest

**Files:**
- Modify: `prisma/schema.prisma` (MessageDraft :372) + migrasi `20261210091000_message_draft_suggestions`
- Modify: `src/lib/inbox/message-draft.ts` (:205-290 generateDraft, `buildView`), `src/lib/inbox/message-draft-view.ts:7`
- Modify: `src/lib/inbox/suggestions.ts` (stub dari Task 2)
- Test: `src/lib/inbox/suggestions.test.ts`, `src/lib/inbox/message-draft.test.ts`

**Interfaces:**
- Consumes: `decideAndRespond` (`src/lib/bot/orchestrator.ts:1724`), `replyFromDecision` (`src/lib/bot-control/simulator.ts:97`), `callLLM(prompt, opts)` (`src/lib/bot/llm.ts:164`), broadcast yang dipakai `handoff.alert` di `inbound.ts:565`.
- Produces:
  - Schema: `suggestions String[] @default([])` di `MessageDraft`.
  - `MessageDraftView.suggestions: string[]`.
  - `generateDraft(input: { conversationId: string; messageId: string; accountId: string | null; ifAbsent?: boolean }): Promise<MessageDraftView>` — `accountId: null` = dibuat otomatis (`generatedById` null).
  - `export async function suggestionVariants(baseReply: string, inboundText: string): Promise<string[]>` — selalu mengembalikan 1–3 teks; elemen pertama **selalu** `baseReply`.
  - `export async function generateSuggestionsForLatest(conversationId: string): Promise<void>`
  - Event SSE baru `draft.ready` dengan payload `{ conversationId: string; messageId: string }`.

- [ ] **Step 1: Tes gagal** `suggestions.test.ts` (mock `callLLM`):
  - LLM mengembalikan ```` ```json\n["B","C"]\n``` ```` → hasil `['A','B','C']` untuk `baseReply 'A'`.
  - LLM mengembalikan teks rusak / melempar error → hasil `['A']`.
  - LLM mengembalikan 5 item / item kosong / duplikat `A` → dipotong jadi maksimal 3, tanpa kosong, tanpa duplikat.
  - Prompt yang dikirim memuat `baseReply` dan instruksi "jangan mengubah fakta, angka, harga, jam" (cek dengan `expect.stringContaining`).
- [ ] **Step 2: Tes gagal** `generateSuggestionsForLatest`:
  - Mengambil pesan INBOUND terakhir dan memanggil `generateDraft({ conversationId, messageId, accountId: null, ifAbsent: true })`, lalu broadcast `draft.ready`.
  - Bila keputusan draft `mode === 'handoff'`: menulis `replyMode: 'MANUAL'` dan broadcast `handoff.alert` dengan payload yang sama seperti `inbound.ts:565`; tidak broadcast `draft.ready`.
  - Tidak pernah memanggil `sendMessage`.
- [ ] **Step 3: Tes gagal** `message-draft.test.ts`: `generateDraft` menyimpan `suggestions` = hasil `suggestionVariants(generatedText, sourceContent)`; keputusan handoff → `suggestions: []`; `buildView` mengembalikan `suggestions`.
- [ ] **Step 4: Jalankan** → FAIL.
- [ ] **Step 5: Implementasi.** Schema + migrasi (diff), `prisma generate`. `suggestionVariants` memakai `callLLM` + pola `stripCodeFence` + `JSON.parse` seperti `src/lib/bot/template-suggester.ts:41,64` (salin pola, jangan membuat helper bersama baru). `generateSuggestionsForLatest` membaca keputusan dari draft (`decision.mode`).
- [ ] **Step 6: Jalankan** → PASS. **Step 7: Commit** `feat(inbox): 3 usulan balasan + pembuatan otomatis mode Suggest`.

---

### Task 5: UI mode per chat dan usulan (desktop & /chat)

**Files:**
- Create: `src/app/api/conversations/[id]/reply-mode/route.ts` + `route.test.ts`
- Delete: `src/app/api/conversations/[id]/toggle-bot/route.ts` + `route.test.ts`
- Modify: `src/components/inbox/ThreadView.tsx` (:148, :192, :260-271, :333, :405-413), `src/components/inbox/ConversationListItem.tsx:31`, `src/components/inbox/MessageDraftCard.tsx`, `src/components/inbox/MessageBubble.tsx` (:343, :496, :514-522)
- Test: `ThreadView.test.tsx`, `ConversationList.test.tsx`, `MessageDraftCard.test.tsx` (buat bila belum ada)

**Interfaces:**
- Consumes: `ReplyMode` (Task 1), `MessageDraftView.suggestions` & event `draft.ready` (Task 4), `editDraft` via PATCH `.../draft` yang sudah ada.
- Produces: `PUT /api/conversations/[id]/reply-mode` body `{ mode: 'AUTO' | 'SUGGEST' | 'MANUAL' }` (Zod strict) → `{ replyMode }`; 401 tanpa sesi; audit `writeBotAuditLog({ action: 'UPDATE', entityType: 'CONVERSATION_REPLY_MODE', entityId: id, entityKey: mode, actorId, actorName })`.

- [ ] **Step 1: Tes gagal route:** tanpa cookie → 401; body `{ mode: 'X' }` → 400; `{ mode: 'SUGGEST' }` → `conversation.update` dengan `data: { replyMode: 'SUGGEST' }`, respons `{ replyMode: 'SUGGEST' }`, `writeBotAuditLog` dipanggil.
- [ ] **Step 2: Tes gagal ThreadView:**
  - `getByRole('radiogroup', { name: 'Mode balasan' })` berisi radio `Otomatis`, `Suggest`, `Manual`; yang tercentang sesuai `replyMode` dari GET.
  - Klik `Suggest` → `fetch` PUT `.../reply-mode` dengan `{ mode: 'SUGGEST' }`; gagal → teks "Gagal mengganti mode balasan" dan pilihan kembali.
  - SSE `handoff.alert` → `Manual` tercentang; `conversation.cleared` → `Otomatis`.
  - SSE `draft.ready` untuk percakapan ini → draft dimuat ulang (fetch GET percakapan dipanggil lagi).
  - Radiogroup tidak tampil untuk percakapan email (sama seperti checkbox lama).
- [ ] **Step 3: Tes gagal list:** item dengan `replyMode: 'SUGGEST'` menampilkan badge "Suggest", `'MANUAL'` → "Manual", `'AUTO'` tanpa badge.
- [ ] **Step 4: Tes gagal MessageDraftCard:** dengan `suggestions: ['A','B','C']` tampil 3 tombol usulan; klik `B` → PATCH `.../draft` `{ text: 'B' }` lalu `onDraftChange` dipanggil dengan view baru; tombol Kirim memakai alur `send` yang ada (tidak berubah). `suggestions: []` → tampilan lama (satu teks).
- [ ] **Step 5:** Label menu "Generate draft" di `MessageBubble.tsx:496` → "Minta usulan".
- [ ] **Step 6: Jalankan** → FAIL; **implementasi**; jalankan → PASS.
- [ ] **Step 7: Commit** `feat(inbox): pilihan 3 mode per chat dan tombol usulan`.

---

### Task 6: Sesi `chatOnly`, cookie buka kunci, middleware

**Files:**
- Modify: `src/lib/auth/session.ts` (tipe + `verifySessionToken` :43-47), `src/middleware.ts` (:20-38, setelah :103)
- Create: `src/lib/chat-auth/cookies.ts`, `src/lib/chat-auth/allowlist.ts`, `src/lib/chat-auth/slots.ts` (konstanta saja; fungsi DB ditambah di Task 7)
- Test: `src/lib/chat-auth/cookies.test.ts`, `src/middleware.test.ts`

**Interfaces:**
- Produces:
  - Di `slots.ts`: `export type SlotKey = 'david' | 'inant' | 'sam'` dan `export const CHAT_SLOTS: readonly { key: SlotKey; name: string; email: string }[]` = `david`/`David`/`david@chat.jvto.internal`, `inant`/`Inant`/`inant@chat.jvto.internal`, `sam`/`SAM`/`sam@chat.jvto.internal`.
  - `SessionPayload` + `chatOnly?: true` (dipertahankan oleh `verifySessionToken`).
  - `export const CHAT_UNLOCK_COOKIE = 'wa_chat_unlock'`, `export const CHAT_CHALLENGE_COOKIE = 'wa_chat_challenge'`
  - `export async function createUnlockToken(input: { accountId: string; tokenVersion: number }): Promise<string>` — HS256 (`SESSION_SECRET`), kedaluwarsa **12 jam**
  - `export async function verifyUnlockToken(token: string): Promise<{ accountId: string; tokenVersion: number } | null>`
  - `export async function createChallengeToken(input: { challenge: string; purpose: 'register' | 'login'; slot?: SlotKey }): Promise<string>` — kedaluwarsa **5 menit**; `verifyChallengeToken(token)` pasangannya.
  - `export function isChatPublicPath(pathname: string): boolean` — `true` untuk `pathname === '/chat'`, `/chat/manifest.webmanifest`, `/chat-icon-192.png`, `/chat-icon-512.png`, dan awalan `/api/chat-auth/`. Middleware meloloskan jalur ini tanpa sesi; route `DELETE /api/chat-auth/slots/[key]` memeriksa sesi OWNER sendiri (Task 7).
  - `export function isChatAllowedPath(pathname: string): boolean` — untuk sesi `chatOnly`: `/chat`, `/api/chat-auth/`, dan `CHAT_API_PREFIXES`.
  - Opsi cookie sama dengan login (`httpOnly`, `sameSite: 'lax'`, `secure` di produksi, `path: '/'`); cookie sesi `chatOnly` tetap `maxAge` 30 hari, cookie buka kunci `maxAge` 12 jam.

- [ ] **Step 1: Tentukan `CHAT_API_PREFIXES`:** kumpulkan semua URL `fetch(`/`EventSource(` di `InboxScreen`, `ThreadView`, `ConversationList*`, `MessageBubble`, `MessageDraftCard`, `ComposeBox`, dan bagian `NewShell` yang tetap jalan saat `chatOnly` (Task 8). Tulis sebagai konstanta berurutan di `allowlist.ts` dengan komentar asal tiap awalan. Jangan masukkan `/api/bot`, `/api/settings`, `/api/bot-control`.
- [ ] **Step 2: Tes gagal** `cookies.test.ts`: token buka kunci bolak-balik; token kedaluwarsa (pakai `vi.setSystemTime` +13 jam) → `null`; token challenge +6 menit → `null`; token yang ditandatangani rahasia lain → `null`.
- [ ] **Step 3: Tes gagal** `middleware.test.ts` (Review Focus 4):
  - Tanpa sesi: `/chat` dan `/api/chat-auth/slots` lolos; `/chatbot` **tidak** dianggap publik.
  - Sesi `chatOnly` + cookie buka kunci valid (accountId & tokenVersion cocok): `/chat` dan awalan di `CHAT_API_PREFIXES` lolos; `/inbox` → redirect `/login`; `/api/bot/mode` → 403 JSON.
  - Sesi `chatOnly` tanpa / dengan cookie buka kunci milik akun lain / `tokenVersion` lama: API di allow-list → 401 JSON.
  - Sesi biasa (tanpa `chatOnly`): perilaku lama tidak berubah untuk `/inbox` dan API.
- [ ] **Step 4: Jalankan** → FAIL; **implementasi**; jalankan → PASS.
- [ ] **Step 5: Commit** `feat(auth): sesi khusus chat dan cookie buka kunci`.

---

### Task 7: Slot sidik jari & WebAuthn API

**Files:**
- Modify: `prisma/schema.prisma` + migrasi `20261210092000_passkey_credential`, `.env.example`, `package.json`
- Create: `src/lib/chat-auth/slots.ts`, `src/lib/chat-auth/webauthn.ts`
- Create: `src/app/api/chat-auth/slots/route.ts` (GET), `src/app/api/chat-auth/slots/[key]/route.ts` (DELETE), `src/app/api/chat-auth/register/options/route.ts`, `src/app/api/chat-auth/register/verify/route.ts`, `src/app/api/chat-auth/login/options/route.ts`, `src/app/api/chat-auth/login/verify/route.ts` — masing-masing dengan `route.test.ts`

**Interfaces:**
- Consumes: Task 6 (cookie & token helpers), `createSessionCookie` (`session.ts`), `writeBotAuditLog`.
- Produces:
  - Model `PasskeyCredential { id String @id @default(cuid()); accountId String; account Account @relation(..., onDelete: Cascade); credentialId String @unique; publicKey Bytes; counter Int; transports String[]; deviceName String?; createdAt DateTime @default(now()); lastUsedAt DateTime? }` + relasi `passkeys PasskeyCredential[]` di `Account`.
  - Di `slots.ts` (menambah file dari Task 6): `export async function slotStatus(): Promise<{ key: SlotKey; name: string; filled: boolean }[]>` — terisi = akun slot ada **dan** punya ≥1 passkey.
  - `export async function ensureSlotAccount(key: SlotKey, tx: Prisma.TransactionClient): Promise<{ id: string; tokenVersion: number }>` — `upsert` berdasarkan email; `role: 'AGENT'`, `name` dari slot, `passwordHash` = bcrypt dari 32 byte acak (tidak pernah ditampilkan).
  - Env: `WEBAUTHN_RP_ID` (default `inbox.jvto.me`), `WEBAUTHN_ORIGIN` (default `https://inbox.jvto.me`), `WEBAUTHN_RP_NAME` (default `JVTO Chat`).
  - API:
    - `GET /api/chat-auth/slots` → `{ slots: { key; name; filled }[]; anyFilled: boolean }`
    - `POST /api/chat-auth/register/options` `{ slot: SlotKey }` → opsi pendaftaran (`residentKey: 'required'`, `userVerification: 'required'`) + set cookie challenge; slot terisi → 409 `{ error: 'Slot sudah terisi' }`
    - `POST /api/chat-auth/register/verify` `{ slot: SlotKey; response: RegistrationResponseJSON }` → dalam **satu transaksi**: cek ulang slot masih kosong (409 bila tidak), `ensureSlotAccount`, simpan credential; set cookie sesi (`chatOnly: true`) + cookie buka kunci; audit `ENABLE`/`CHAT_PASSKEY`; respons `{ ok: true, name }`
    - `POST /api/chat-auth/login/options` → opsi autentikasi tanpa `allowCredentials`, `userVerification: 'required'`
    - `POST /api/chat-auth/login/verify` `{ response: AuthenticationResponseJSON }` → cari credential, verifikasi, perbarui `counter` & `lastUsedAt`, set kedua cookie; credential tak dikenal → 401
    - `DELETE /api/chat-auth/slots/[key]` → hanya sesi biasa dengan `role === 'OWNER'` (lainnya 403): hapus passkey akun slot, `tokenVersion: { increment: 1 }`, audit `DISABLE`/`CHAT_PASSKEY`; respons `{ ok: true }`

- [ ] **Step 1:** `npm i @simplewebauthn/server@^13 @simplewebauthn/browser@^13`. Schema + migrasi (diff) + `prisma generate`. Tambah tiga env ke `.env.example`.
- [ ] **Step 2: Tes gagal** (mock `@simplewebauthn/server` dan prisma):
  - `slots` GET: tidak ada akun → semua `filled: false`, `anyFilled: false`; akun `david` dengan 1 passkey → hanya david terisi.
  - `register/options` untuk slot terisi → 409.
  - Review Focus 1: `register/verify` di mana transaksi menemukan slot sudah punya passkey (diisi orang lain sejak options) → 409, tidak ada `passkeyCredential.create`.
  - `register/verify` dengan challenge cookie kedaluwarsa / purpose `login` / slot berbeda → 400.
  - `register/verify` sukses → `Set-Cookie` memuat `wa_inbox_session` (payload `chatOnly: true`) dan `wa_chat_unlock`; audit dipanggil.
  - `login/verify` credential tidak dikenal → 401; verifikasi gagal → 401; sukses → counter diperbarui dan kedua cookie di-set.
  - `DELETE slots/[key]`: tanpa sesi → 401; `ADMIN` → 403; sesi `chatOnly` → 403; `OWNER` → passkey dihapus, `tokenVersion` naik, audit dipanggil; key tak dikenal → 404.
- [ ] **Step 3: Jalankan** → FAIL; **implementasi**; jalankan → PASS.
- [ ] **Step 4: Commit** `feat(chat-auth): tiga slot passkey dan API WebAuthn`.

---

### Task 8: Route /chat, PWA "JVTO Chat", shell khusus chat, layar kunci

**Files:**
- Create: `src/app/(chat)/chat/layout.tsx`, `src/app/(chat)/chat/page.tsx`, `src/app/(chat)/chat/manifest.webmanifest/route.ts`
- Create: `src/components/chat/ChatGate.tsx`, `src/components/chat/ChatLockScreen.tsx` + tes
- Create: `public/chat-icon-192.png`, `public/chat-icon-512.png` (salin ikon wa-inbox untuk sekarang; ikon khusus menyusul)
- Modify: `src/components/new/Shell.tsx` (:49, :99, :147-177, :234, :249, :313), `src/components/new/store.tsx` (ALIASES), `src/components/new/views/InboxView.tsx`
- Test: `Shell.test.tsx`, `InboxView.test.tsx`, `ChatGate.test.tsx`, `ChatLockScreen.test.tsx`, `manifest.webmanifest/route.test.ts`

**Interfaces:**
- Consumes: Task 6 (`verifyUnlockToken`, `CHAT_UNLOCK_COOKIE`), Task 7 API.
- Produces:
  - `NewShell({ children, chatOnly = false }: { children: React.ReactNode; chatOnly?: boolean })` — `chatOnly` menyembunyikan `aside.side`, top bar, dan `nav.mtab`, tidak memanggil `router.push(ROUTES[...])`, dan hanya mengambil data yang ada di `CHAT_API_PREFIXES`.
  - ALIASES + `['/chat', 'inbox']`.
  - `InboxView({ basePath = '/inbox' }: { basePath?: '/inbox' | '/chat' })` → diteruskan ke `InboxScreen basePath`.
  - `ChatGate({ children }: { children: React.ReactNode })` — klien; render `children` hanya jika `sessionStorage['jvto-chat-unlocked'] === '1'`, selain itu `<ChatLockScreen mode="relock" />`.
  - `ChatLockScreen({ mode }: { mode: 'first' | 'relock' })` — mengambil `GET /api/chat-auth/slots`; tampilkan tombol slot kosong ("Daftarkan sidik jari {name}") bila ada slot kosong dan `mode === 'first'`; tombol "Buka dengan sidik jari" bila `anyFilled`; sukses → set `sessionStorage['jvto-chat-unlocked'] = '1'` lalu `router.refresh()`. Error ditampilkan sebagai teks: 409 → "Slot sudah terisi", dibatalkan → "Verifikasi dibatalkan".
  - Page `/chat` (server): sesi valid **dan** `wa_chat_unlock` valid untuk akun yang sama → `<NewShell chatOnly><ChatGate><InboxView basePath="/chat" /></ChatGate></NewShell>`; selain itu `<ChatLockScreen mode="first" />` (tanpa memuat data inbox).
  - Layout `/chat`: font & `new.css` sama dengan `(app)/layout.tsx`, `metadata = { title: 'JVTO Chat', manifest: '/chat/manifest.webmanifest', appleWebApp: { capable: true, title: 'JVTO Chat', statusBarStyle: 'default' } }`, `NotificationListener` tidak dipasang. Halaman dan route di bawah /chat: `export const dynamic = 'force-dynamic'` dan header `Cache-Control: no-store` (Cloudflare).
  - Manifest: `{ id: '/chat', name: 'JVTO Chat', short_name: 'JVTO Chat', start_url: '/chat', scope: '/chat', display: 'standalone', background_color: '#f6f8fa', theme_color: '#0b1b3d', icons: [192, 512 dari /chat-icon-*.png] }`, `Content-Type: application/manifest+json`.

- [ ] **Step 1: Tes gagal** `ChatGate` (Review Focus 3): `sessionStorage` kosong → layar kunci tampil dan `children` tidak dirender; `'1'` → `children` dirender.
- [ ] **Step 2: Tes gagal** `ChatLockScreen` (mock `@simplewebauthn/browser` + `fetch`): slot `inant` kosong & `anyFilled: true` → tombol "Daftarkan sidik jari Inant" dan "Buka dengan sidik jari"; semua terisi → hanya "Buka dengan sidik jari"; `mode="relock"` → tidak ada tombol slot; register sukses → `sessionStorage` di-set dan `router.refresh` dipanggil; respons 409 → teks "Slot sudah terisi".
- [ ] **Step 3: Tes gagal** `Shell`: `chatOnly` → tidak ada `aside.side` maupun `nav.mtab`, dan pathname `/chat` tidak memicu `router.push`. `InboxView basePath="/chat"` → `InboxScreen` menerima `basePath="/chat"`. Manifest route → JSON dengan `start_url: '/chat'` dan `scope: '/chat'`.
- [ ] **Step 4: Jalankan** → FAIL; **implementasi**; jalankan → PASS.
- [ ] **Step 5: Verifikasi manual** dengan `npm run dev` (pakai `.env` lokal; **jangan** membuat data sungguhan — cukup buka halaman): `curl -s localhost:3000/chat | grep -o 'chat/manifest.webmanifest'` muncul dan `'"/manifest.webmanifest"'` tidak; `curl -sI localhost:3000/chat` → `200` dan `cache-control: no-store`; `/chatbot` tetap diarahkan ke login.
- [ ] **Step 6: Commit** `feat(chat): route /chat sebagai PWA JVTO Chat dengan layar kunci`.

---

### Task 9: Panel OWNER "Slot sidik jari" di pengaturan

**Files:**
- Modify: `src/app/(app)/settings/page.tsx` (:35, :47, :60, :181-185, :320-323)
- Create: `src/components/settings/ChatSlotsPanel.tsx` + tes

**Interfaces:**
- Consumes: `GET /api/chat-auth/slots`, `DELETE /api/chat-auth/slots/[key]` (Task 7), `/api/session` (role).
- Produces: section id `'chat-slots'`, label "Slot sidik jari", hanya tampil untuk `role === 'OWNER'` (perluas tipe lokal `Role` menjadi `'OWNER' | 'ADMIN' | 'AGENT' | null`; filter `adminOnly` yang ada tidak diubah).

- [ ] **Step 1: Tes gagal:** panel menampilkan David/Inant/SAM dengan status "Terisi"/"Kosong"; tombol "Kosongkan" hanya pada slot terisi; klik → dialog konfirmasi di dalam halaman (bukan `window.confirm`) → DELETE → daftar dimuat ulang; gagal → pesan error. Halaman pengaturan: role `ADMIN` tidak melihat section ini, `OWNER` melihatnya.
- [ ] **Step 2: Jalankan** → FAIL; **implementasi**; jalankan → PASS.
- [ ] **Step 3: Commit** `feat(settings): OWNER dapat mengosongkan slot sidik jari`.

---

### Task 10: Pemeriksaan akhir branch

- [ ] **Step 1:** `npm test`, `npx tsc --noEmit`, `npx eslint .` → semua bersih. `npm run eval` → 13 golden case lulus (jalur bot `AUTO` tidak berubah).
- [ ] **Step 2:** `git grep -n "botEnabled" -- src` → hanya komentar USANG di schema / tidak ada pemakaian kode.
- [ ] **Step 3:** Periksa tiga file migrasi: urutan nama benar, backfill `replyMode` ada sebelum kolom dipakai, tidak ada `DROP COLUMN "botEnabled"`.
- [ ] **Step 4:** Tulis catatan serah-terima singkat di deskripsi commit terakhir / PR nanti: langkah deploy (migrate deploy di VPS → build → pm2 restart), env baru (`WEBAUTHN_*`), dan **uji wajib di iPhone & Android sungguhan** setelah deploy: pasang PWA dari /chat, daftar slot, tutup-buka app (harus minta Face ID), pindah ke WA lalu kembali (tidak minta), sesi chat tidak bisa membuka `/inbox` di Chrome Android. Lalu isi ketiga slot segera.
- [ ] **Step 5:** Berhenti. Push, PR, dan deploy menunggu persetujuan owner.
