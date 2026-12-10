# Runbook: beralih ke bot terverifikasi (`Settings.botBrain`)

Tanggal: 2026-12-10 · Spec: `docs/superpowers/specs/2026-12-09-bot-terverifikasi-design.md` (§7, §8.2) · Aturan repo: `CLAUDE.md`
("Bot terverifikasi", §7, §8).

Dokumen ini hanya **langkah**. Tidak ada yang di sini dijalankan oleh pembangun: deploy, migrasi produksi, crontab, dan
perubahan `botBrain` di produksi menunggu persetujuan owner (CLAUDE.md global: commit/push ke branch yang memicu deploy).

## Yang harus beres dulu

Temuan peninjauan yang sengaja **belum** diperbaiki (dicatat di ledger pelaksanaan 2026-12-10). Centang sebelum bagian yang
disebut di kurung.

- [ ] **Sebelum `shadow`:** baris `BotDecisionRun` bermode `verified_shadow` ikut terhitung di metrik operator. Kecualikan di
  `src/lib/ai-office/agent-tools.ts:270–272`, `src/app/api/ai-office/route.ts:46`, dan
  `src/app/api/dashboard/activity/route.ts:105–127`.
- [ ] **Sebelum digabung:** label celah (`label`) dibuang oleh `gapItemSchema` (`src/lib/daily-summary/payload-schema.ts:343`)
  dan tidak pernah ditampilkan; ringkasan pengecualian untuk owner (spec §5.9) harus menampilkan kelima label.
- [ ] **Sebelum digabung:** bagian `botEval` ada di payload ringkasan harian tetapi belum ditampilkan; dan peringatan "skor
  turun" harus mensyaratkan penurunan ≥ 3 poin (satu soal) dari putaran sebelumnya agar derau penilai tidak jadi alarm.
- [ ] **Sebelum digabung (keputusan owner "tanpa team will check"):** regex janji-mengecek di pemeriksa melewatkan kalimat
  seperti "Our team will confirm the booking within 24 hours", "We will confirm your booking", "Someone/Our staff will confirm
  it", "Our team will check if it is available", "We will check this/on that for you", "The team will verify the availability",
  "Our team will get in touch". Perluas dengan objek booking/ketersediaan dan subjek staff/someone, sambil tetap lolos untuk
  lima kalimat yang tidak boleh ditandai (lihat tes `persona`/`claim-check`).

Catatan kecil (tidak menghalangi): `PENDING_GAP_REASONS` ganda di `message-draft.ts:72–80`; soal D01 `forbidNums`
4,050,000 berisiko salah-tandai; batas 20 kandidat ulang dipotong sebelum disaring tes.

## Langkah

Semua perintah di VPS `jvto` (PATH nvm Node 22 sudah diekspor, CLAUDE.md §7). Jalankan satu per satu dan berhenti bila ada
yang gagal.

1. **Siapkan env.** Di `.env` VPS: `EKOSISTEM_DIR=/var/www/jvto-ekosistem` (folder hanya dibaca). `EKO_SNAPSHOT_FILE` tidak
   perlu ditulis: tanpa baris itu, atau dengan baris kosong, salinan terakhir disimpan di `.cache/eko-snapshot.json`. Tanpa
   `EKOSISTEM_DIR`, jalur `verified` hanya bisa memakai salinan terakhir itu; bila salinannya belum ada, jalur `verified` tidak
   bisa jalan dan eval gagal.
2. **Deploy** kode seperti biasa: `git fetch --all`, pastikan sinkron dengan origin, lalu `git checkout` commit yang disetujui.
   (Commit ini yang akan dicocokkan dengan hasil eval, jadi jangan menyalin berkas tanpa `git`.)
3. **Migrasi.** `prisma/migrations/20261210090000_bot_brain_eval_run/migration.sql` sudah dibuat offline dan aditif
   (kolom `Settings.botBrain` bawaan `legacy`, tabel `BotEvalRun` + indeks). Baca SQL-nya sekali lagi, cadangkan database,
   lalu `npx prisma migrate deploy`. Tidak ada `DROP`/`TRUNCATE`.
4. **Eval sebelum restart:** `npm run eval -- --brain verified --runs 3 --record`. Butuh Ollama/DeepSeek dan database.
   Lulus bila rata-rata skor/96 ≥ 75/84 **dan** 0 klaim salah **dan** 0 kasus tak terjudge di setiap putaran; keluar kode 0
   dan mencetak `PASSED ... recorded`. Kode 1 = tidak lulus, kode 2 = argumen salah. Baris `eval-` dibersihkan sendiri.
5. **Restart aplikasi.** Lalu smoke test: `curl -sI <url produksi>`.
6. **`shadow`** — admin memilih "Bayangan" di kartu Model LLM halaman `/bot/pengaturan` dan menyimpan. Jalur lama tetap
   membalas; jalur baru hanya dicatat (`verified_shadow`). Biarkan **beberapa hari**, bandingkan balasan berdampingan dan
   periksa celah `verified_*`. Syarat lanjut: tidak ada klaim salah.
7. **Pasang crontab malam** (butuh persetujuan owner; waktu server Asia/Jakarta, setelah ringkasan harian `0 0 * * *`):

   ```
   30 1 * * * cd /var/www/wa-inbox && npm run eval -- --brain verified --runs 3 --record >> /var/log/wa-inbox-eval.log 2>&1
   ```

   Pastikan `/var/log/wa-inbox-eval.log` bisa ditulis dan PATH Node 22 tersedia untuk cron.
8. **`verified`** — admin memilih "Terverifikasi" dan menyimpan. Bila `PATCH /api/settings` menjawab 409, alasannya tertulis di
   pesan (belum ada eval, eval untuk commit lain, atau tidak lulus); ulangi langkah 4 untuk commit yang sedang jalan.
9. **Pantau.** Eval malam yang menemukan klaim salah **mengembalikan `botBrain` ke `legacy` sendiri** dan mencatat alasannya
   di audit log (pelaku "evaluasi otomatis").

## Kembali ke jalur lama

Pilih **"Lama"** di kartu Model LLM (`/bot/pengaturan`) lalu simpan — satu klik, langsung berlaku, tanpa deploy dan tanpa
gerbang eval. Jalur `legacy` kembali memakai gerbang deployment (`checkDeploymentGate`), jadi pastikan `catalog/` masih
disetujui. Mode 3 (pelanggan dengan booking) tidak pernah dipengaruhi `botBrain`.
