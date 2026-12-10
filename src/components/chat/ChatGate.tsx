'use client'

import { useSyncExternalStore } from 'react'
import { ChatLockScreen } from './ChatLockScreen'

// sessionStorage hilang saat app ditutup, tetapi bertahan saat pindah app -- persis "kunci lagi hanya kalau ditutup".
const KEY = 'jvto-chat-unlocked'
const EVENT = 'jvto-chat-unlocked'

export function markUnlocked() {
  sessionStorage.setItem(KEY, '1')
  window.dispatchEvent(new Event(EVENT))
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb)
  return () => window.removeEventListener(EVENT, cb)
}

export function ChatGate({ children }: { children: React.ReactNode }) {
  // null di server: belum tahu, jadi tidak menggambar apa pun (bukan inbox, bukan kedipan layar kunci).
  const open = useSyncExternalStore<boolean | null>(subscribe, () => sessionStorage.getItem(KEY) === '1', () => null)
  if (open === null) return <div className="nwa" />
  if (open) return <>{children}</>
  return (
    <div className="nwa">
      <ChatLockScreen mode="relock" />
    </div>
  )
}
