import type { Metadata, Viewport } from 'next'
import { Figtree } from 'next/font/google'
import '../../(app)/new.css'

// /chat: PWA khusus chat. Sengaja tanpa NotificationListener (di luar daftar API sesi sidik jari).
const figtree = Figtree({
  variable: '--font-figtree',
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'JVTO Chat',
  manifest: '/chat/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'JVTO Chat', statusBarStyle: 'default' },
}

// Android: keyboard mengecilkan halaman (bukan menimpanya), supaya Chrome tidak menggeser layar untuk
// memperlihatkan kotak tulis -- tanpa ini bar nama tamu hilang dan muncul blok kosong di bawah chat.
export const viewport: Viewport = { interactiveWidget: 'resizes-content' }

export default function ChatLayout({ children }: { children: React.ReactNode }) {
  return <div className={figtree.variable}>{children}</div>
}
