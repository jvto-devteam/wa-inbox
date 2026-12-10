# Inventaris data jvto-ekosistem untuk bot (2026-12-10)

Dibuat karena spec awal disusun dari sampel data (keluaran MCP `product_get` dan grep), sehingga
field penting (`pickup_coverage`, `faqs`, link resmi, pengetahuan destinasi) baru ditemukan saat
menulis rencana. Inventaris ini membaca **semua** file non-`archive/` di folder 1, 2, 4, dan
5/knowledge-feed (±175 file) dan **semua field** 17 product contract. Ekosistem commit `1fd52470`.

Hasilnya dipakai langsung di spec §5.2 (allowlist, aturan baca, daftar "tidak dipakai") dan §9.

## Ringkasan klasifikasi
- **Dipakai bot**: lihat tabel allowlist spec §5.2.
- **Tidak final, tidak dipakai**: lihat daftar "Tidak dipakai bot" spec §5.2.
- **Internal / bukan untuk jawaban pelanggan**: data per-booking, keuangan, crew, tarif hotel/transport
  internal, geo/peta, materi bukti/kepercayaan, `fact-registry`, `timezone-rules`, README.

## Koreksi terhadap spec versi sebelumnya
1. Link resmi paket ADA (`package-catalog-index.json` `public_url` + `organization.json` `websiteUrl`).
2. Pengetahuan umum tidak "0 hasil": kuda Bromo & asuransi ada di `customer-portal-faq-packing-feed.json`
   dan eksklusi contract; teks penuh halaman ada di `*.source.json`; Q&A destinasi di
   `destination-knowledge/*.content.json`.
3. Bagasi ada di `vehicle-plans.json`, bukan `vehicle-rooming-pax-rules.json`.
4. Proses skrining Ijen ada di `ijen-health-screening-workflow.json`.
5. Transport Bali = 36 tujuan (`bali-transport-addons.json`); 6 item lama di `add-ons-index.json` diabaikan.
6. Paket tersembunyi ditandai di `package-index.json.excludedFromMainPublicSnapshot`, bukan di contract.
7. `pricing.pricing_rule_ref` dan `contract_refs.itinerary_ref` menunjuk ke `archive/` — tidak diikuti.
8. Jemput Bali: tempat ("hotel in Bali") dan jam ada; yang kurang hanya cakupan area & biaya.
9. Rijik dicek pada tanggal pendakian Ijen (Day 1 + offset `difficulty.days[]`), bukan tanggal mulai.
10. 3 dari 4 paket asal Bali berakhir di Surabaya.
