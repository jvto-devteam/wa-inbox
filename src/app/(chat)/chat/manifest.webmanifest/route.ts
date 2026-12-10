// Manifest kedua, khusus /chat: PWA "JVTO Chat" terpisah dari wa-inbox (src/app/manifest.ts).
export function GET() {
  return new Response(
    JSON.stringify({
      id: '/chat',
      name: 'JVTO Chat',
      short_name: 'JVTO Chat',
      start_url: '/chat',
      scope: '/chat',
      display: 'standalone',
      background_color: '#f6f8fa',
      theme_color: '#0b1b3d',
      icons: [
        { src: '/chat-icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/chat-icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    }),
    { headers: { 'Content-Type': 'application/manifest+json' } }
  )
}
