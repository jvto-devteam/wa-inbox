// Jalur yang boleh dibuka sidik jari. Sesi "chatOnly" TIDAK boleh menjangkau apa pun di luar daftar ini.

const PUBLIC_EXACT = new Set(['/chat', '/chat/manifest.webmanifest', '/chat-icon-192.png', '/chat-icon-512.png'])

/** Tanpa sesi. `/chat` memeriksa sesinya sendiri; DELETE slot tetap lewat pemeriksaan sesi biasa. */
export function isChatPublicPath(pathname: string, method: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true
  return pathname.startsWith('/api/chat-auth/') && method !== 'DELETE'
}

/** API yang dipanggil komponen inbox (src/components/inbox, contacts, daily-summary). */
const CHAT_API_PREFIXES = [
  '/api/conversations', // daftar, thread, mode, draft, label, pipeline, tinjauan chat
  '/api/send', // balas & kirim template
  '/api/sse', // pembaruan langsung
  '/api/media',
  '/api/uploads', // lampiran
  '/api/labels',
  '/api/contacts', // panel kanan: catatan, pengingat, persetujuan
  '/api/inbox', // perbaiki jawaban & gap
  '/api/booking-actions',
  '/api/summary-items', // tab tinjauan: ingatkan / lepas
  '/api/outbound-jobs/retry',
  '/api/session',
  '/api/auth/logout',
]

/** Hanya dibaca oleh inbox; menulisnya tetap butuh login password. */
const CHAT_API_READONLY = ['/api/settings', '/api/templates', '/api/bot-control/decisions']

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(base + '/')

export function isChatAllowedPath(pathname: string, method: string): boolean {
  if (pathname === '/chat') return true
  if (CHAT_API_PREFIXES.some((p) => under(pathname, p))) return true
  return method === 'GET' && CHAT_API_READONLY.some((p) => under(pathname, p))
}
