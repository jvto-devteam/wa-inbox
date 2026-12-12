# Pustaka infografik tamu: rancangan sambungan ke bot

Status 2026-12-12: pustaka (24 gambar + manifest) dan pemilih gambar (`src/lib/bot/infographics/`) sudah ada dan lulus tes. **Belum ada yang tersambung ke bot atau terkirim ke tamu.**

## Prinsip
1. Gambar pendamping balasan teks, bukan pengganti. Maksimal 1 gambar; nol itu normal.
2. Ragu = tanpa gambar. Pesan dengan lebih dari satu maksud = tanpa gambar.
3. Hanya entri `status: siap`; saluran (JVTO / KLOOK / SEMUA) harus cocok dengan `orderChannel`; saluran belum diketahui = hanya SEMUA.
4. Hotel hanya dari `bookingData.hotels`; kendaraan menurut `bookingData.total_pax`.
5. Mulai di mode Suggest: staf melihat gambar + alasannya dan boleh membuangnya.

## Sudah dibangun
- `library.ts`: baca + validasi manifest, gagal terbuka (manifest rusak = pustaka kosong).
- `select.ts`: gerbang pesan (sapaan, komplain, tawar harga, kabar bayar), saring saluran/status/booking, cocokkan pemicu, aturan kendaraan, "tepat satu kandidat atau tidak sama sekali".
- `select.test.ts`: 34 tes (saluran, topik, multi-maksud, kendaraan per jumlah tamu, hotel dari booking).

## Sisa sambungan (urut)
| # | Langkah | Menyentuh produksi? |
|---|---|---|
| 1 | Hosting gambar: unggah 24 berkas ke website di `/assets/agent-cards/` (host sudah di `ALLOWED_IMAGE_HOSTS`); isi `url` di `customer-media-registry.json` | Ya: deploy repo website |
| 2 | Tempat menyimpan pilihan pada draft: kolom `attachments` di `MessageDraft` (migrasi) ATAU di `decision` JSON (tanpa migrasi) | Migrasi = ya |
| 3 | `generateDraft`: panggil `selectInfographic` dengan konteks booking, simpan hasil + alasan | Tidak (di belakang saklar) |
| 4 | UI kartu Suggest: pratinjau gambar + tombol buang | Tidak |
| 5 | `sendDraft`: kirim teks lalu gambar (`OutboundMedia`), jangan ulang gambar yang sama di chat yang sama | Tidak |
| 6 | Saklar `Settings` (mati bawaan) + catat diterima/dibuang staf | Migrasi kecil |
| 7 | Uji dengan pesan tamu asli (folder uji privat, bukan di repo) sebelum saklar dinyalakan | Tidak |
| 8 | (Opsional) pemeriksa AI kedua: "apakah gambar ini menjawab inti pesan?" hanya boleh MEMBATALKAN pilihan, tidak menambah | Tidak |

## Keputusan yang dibutuhkan dari owner
- Saluran belum diketahui (tamu belum punya booking): sekarang hanya gambar SEMUA. Apakah tamu tanpa booking boleh dianggap JVTO (gambar Ijen versi JVTO)?
- Kolom baru di `MessageDraft` (migrasi produksi) atau simpan di `decision` JSON?
- Deploy gambar ke website: kapan dan oleh siapa.
- Data bot kaos masih XXS–XXL; gambar sampai 3XL.
