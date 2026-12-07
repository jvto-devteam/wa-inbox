/**
 * Eskalasi telepon ke admin (owner 2026-11-27). Konfigurasi dari env VPS -- nomor telepon pribadi tidak masuk repo/DB:
 * - `ESCALATION_CALL_PHONE`  nomor yang ditelepon (satu penerima), angka saja atau berformat; kosong = fitur mati.
 * - `ESCALATION_CALL_MODE`   `live` = menelepon; `dry` = hanya mencatat DRY_RUN; selain itu / kosong = mati.
 * - `TELEPON_URL`            bawaan `http://127.0.0.1:3030` (telepon-service di VPS yang sama).
 * - `TELEPON_TOKEN`          token telepon-service (Bearer); tidak pernah dicatat.
 */
export type EscalationConfig = { phone: string; url: string; token: string; mode: 'live' | 'dry' }

/** Tunggu sesudah notif HP terkirim sebelum menelepon (owner 2026-11-27: 15 menit). */
export const WAIT_MS = 15 * 60 * 1000

/**
 * Jam senyap (owner 2026-12-07): tidak menelepon pukul 00:00 sampai 04:59 WIB. Yang jatuh tempo di jendela ini ditahan;
 * sesudah 05:00 hanya yang terlambat <= STALE_AFTER_MS yang masih menelepon, sisanya basi (EXPIRED), bukan dibangunkan pagi-pagi.
 */
export const QUIET_END_HOUR_WIB = 5
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000
export function isQuietHour(now: Date): boolean {
  return new Date(now.getTime() + WIB_OFFSET_MS).getUTCHours() < QUIET_END_HOUR_WIB
}
/**
 * Telepon yang sudah lewat > ini dari waktu jatuh temponya tidak dilakukan lagi (layanan mati lama, atau fitur baru
 * dinyalakan): menelepon soal yang sudah basi lebih mengganggu daripada membantu.
 */
export const STALE_AFTER_MS = 60 * 60 * 1000

export function escalationConfig(env: Record<string, string | undefined> = process.env): EscalationConfig | null {
  const mode = env.ESCALATION_CALL_MODE
  if (mode !== 'live' && mode !== 'dry') return null
  const phone = (env.ESCALATION_CALL_PHONE ?? '').replace(/\D/g, '')
  const token = env.TELEPON_TOKEN ?? ''
  if (phone.length < 8 || !token) return null
  return { phone, url: (env.TELEPON_URL || 'http://127.0.0.1:3030').replace(/\/+$/, ''), token, mode }
}

/** Rekaman suara di telepon-service (`audio/<kunci>.wav`). */
export const AUDIO_BY_KIND = { REPLY: 'belum-dibalas', PROBLEM: 'komplain' } as const
