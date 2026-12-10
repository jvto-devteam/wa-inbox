# Runbook: beralih ke bot terverifikasi (`Settings.botBrain`)

Tanggal: 2026-12-10 · Spec: `docs/superpowers/specs/2026-12-09-bot-terverifikasi-design.md` (§7, §8.2) · Aturan repo: `CLAUDE.md`
("Bot terverifikasi", §7, §8).

Dokumen ini hanya **langkah**. Tidak ada yang di sini dijalankan oleh pembangun: deploy, migrasi produksi, crontab, dan
perubahan `botBrain` di produksi menunggu persetujuan owner (CLAUDE.md global: commit/push ke branch yang memicu deploy).

## Yang harus beres dulu

Semua temuan "sebelum digabung" dan "sebelum `shadow`" dari tinjauan akhir sudah diperbaiki di branch ini (gelombang
perbaikan 2026-12-10: pemeriksa per klausa dan janji yang lebih luas, baris `verified_shadow` dikecualikan dari metrik
operator, label celah dan Uji bot tampil di Ringkasan, `EKO_SNAPSHOT_FILE` kosong, batas bawah jumlah paket, basa-basi,
jatuh ke legacy saat galat, gerbang eval 3 putaran penuh). Yang tersisa adalah aturan pemakaian di bawah ini.

- [ ] **Pemeriksa kini memeriksa setiap klausa.** Kalimat yang kepalanya bersumber tetapi ekornya tidak (", and children
  travel free", ", payable later") dibuang atau dipotong. Akibatnya lebih banyak kalimat dibuang dan lebih sering balasan
  minimal. Setelah digabung, jalankan eval (langkah 4) dan lihat celah `verified_claim_removed`/`verified_minimal_reply`
  di Ringkasan sebelum beralih.
- [ ] **Perbaikan setelah uji 400 pertanyaan asli (keputusan owner D1–D3, spec §10a).** Bot tidak lagi menulis "I don't
  have the details" dan tidak menempelkan harga paket; daftar paket hanya untuk pembeli tur dan dirender kode; pesan
  operasional tamu yang sudah booking diserahkan ke staf. Di `shadow` dan di Ringkasan, celah baru
  `verified_booked_ops` ("Operasional booking") muncul: itu percakapan yang **harus dijawab staf**, bukan kekurangan
  data. Sebelum beralih, uji ulang pertanyaan asli (pengendali) harus tidak lagi menunjukkan pola di laporan uji.
- [ ] **Batasi lama `shadow`.** Mode bayangan kira-kira menggandakan panggilan model pada setiap giliran Mode 1/2 (dua
  panggilan intent dan satu sampai dua panggilan rangkai tambahan), dan teks pelanggan terkirim **dua kali** ke penyedia
  model (DeepSeek atau tag `-cloud`). Jalankan `shadow` hanya beberapa hari yang memang dipakai untuk membandingkan, lalu
  kembali ke `legacy` atau lanjut ke `verified`.
- [ ] **Jangan pernah menaruh `--include-candidates` di cron.** Flag itu mencetak balasan bot dan alasan penilai untuk soal
  yang berasal dari percakapan produksi ke `/var/log/wa-inbox-eval.log`. Pakai hanya saat dijalankan manual.
- [ ] **Selama `verified` menyala, setiap redeploy wajib eval yang lulus untuk commit baru** (langkah 4) sebelum restart.
  Gerbang kode hanya diperiksa saat **beralih** ke `verified`; sesudah itu commit baru langsung melayani pelanggan. Eval
  malam hanya mengembalikan ke `legacy` bila ada **klaim salah**; hasil "tidak lulus" atau "tak terjudge" membiarkan
  `verified` tetap menyala (hanya dilaporkan di Ringkasan). Bila eval untuk commit baru tidak lulus, kembalikan ke "Lama".

Catatan kecil (tidak menghalangi): `PENDING_GAP_REASONS` ganda di `message-draft.ts`; soal D01 `forbidNums`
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
   Lulus bila rata-rata skor/102 (34 soal × 3) ≥ 75/84 **dan** 0 klaim salah **dan** 0 kasus tak terjudge di setiap
   putaran; keluar kode 0 dan mencetak `PASSED ... recorded`. Kode 1 = tidak lulus **atau** eval berhenti karena galat
   (baca lognya), kode 2 = argumen salah. Baris `eval-` dibersihkan sendiri. Gerbang beralih hanya menerima rekaman
   `--runs 3` (atau lebih) atas semua soal.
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

## Data ekosistem tertahan di salinan lama

Data live ekosistem ditolak bila tidak punya paket, atau jumlah paketnya kurang dari 80 % salinan terakhir
(`.cache/eko-snapshot.json`). Penjaga ini mencegah bot menyangkal tur yang sebenarnya dijual saat sebuah commit ekosistem
merusak kontrak. Efek sampingnya: bila owner **sengaja** menarik 20 % paket atau lebih, data baru juga ditolak, terus,
juga setelah restart (salinan di disk tetap jadi pembanding).

- **Gejala:** log aplikasi berulang kali berisi `ekosistem: serving the last good snapshot; snapshot floor: ...`, dan bot
  masih menawarkan paket yang sudah ditarik, dengan harga lamanya.
- **Jalan keluar** (hanya setelah memastikan pengurangan paket itu memang disengaja, bukan kontrak yang rusak): hapus
  `.cache/eko-snapshot.json` di folder aplikasi VPS (atau berkas yang ditunjuk `EKO_SNAPSHOT_FILE`), lalu restart
  aplikasi. Muatan berikutnya tidak punya pembanding, jadi data live diterima dan menjadi salinan terakhir yang baru.
  Smoke test sesudahnya: `curl -sI <url produksi>`.
