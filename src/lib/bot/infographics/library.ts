/**
 * Pustaka infografik untuk tamu: kartu keterangan tiap gambar di `catalog/infografik/manifest.json`.
 *
 * Gagal terbuka: manifest hilang atau rusak = pustaka kosong, bot tetap membalas teks. Hanya entri
 * berstatus `siap` yang boleh dipilih (lihat select.ts). Berkas ini tidak mengirim apa pun.
 */
import { z } from 'zod'
import { readCatalogFile } from '@/lib/bot/catalog'

export const infographicTriggerSchema = z
  .object({
    /** Semua pola harus cocok. */
    wajib: z.array(z.string()).default([]),
    /** Minimal satu cocok; kosong = tidak disyaratkan. */
    salah_satu: z.array(z.string()).default([]),
    /** Satu saja cocok = gambar gugur. */
    tolak: z.array(z.string()).default([]),
    hanya_tanpa_booking: z.boolean().optional(),
    /** Gambar ringkasan kendaraan: boleh diganti MPV/Hiace menurut jumlah tamu di booking. */
    kendaraan: z.boolean().optional(),
    /** Gambar satu kendaraan: hanya dipilih lewat aturan jumlah tamu, tidak lewat kata kunci. */
    kendaraan_pilih: z.boolean().optional(),
    kunci_hotel: z.string().optional(),
    kata_lokasi: z.array(z.string()).optional(),
  })
  .strict()

export const infographicEntrySchema = z
  .object({
    id: z.string().min(1),
    file: z.string().min(1),
    judul: z.string(),
    saluran: z.enum(['JVTO', 'KLOOK', 'SEMUA']),
    jenis: z.string(),
    status: z.enum(['siap', 'revisi', 'tahan']),
    pemicu: infographicTriggerSchema,
  })
  .passthrough()

export type InfographicEntry = z.infer<typeof infographicEntrySchema>

const manifestSchema = z.object({ gambar: z.array(z.unknown()) }).passthrough()

export function loadInfographics(): InfographicEntry[] {
  const parsed = manifestSchema.safeParse(readCatalogFile('infografik/manifest.json'))
  if (!parsed.success) return []
  return parsed.data.gambar.flatMap((raw) => {
    const entry = infographicEntrySchema.safeParse(raw)
    return entry.success ? [entry.data] : []
  })
}

/** Alamat publik gambar: wa-inbox menyajikannya sendiri dari public/infografik. Meta dan wa-coexist mengunduh dari sini. */
export function infographicUrl(entry: InfographicEntry): string {
  return `${process.env.APP_BASE_URL ?? ''}/${entry.file}`
}
