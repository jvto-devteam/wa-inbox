'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { markUnlocked } from './ChatGate'

type Slots = { anyFilled: boolean; slots: { key: string; name: string; filled: boolean }[] }

async function post<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null
  if (!res.ok || !data) throw new Error(data?.error ?? 'Gagal, coba lagi')
  return data
}

export function ChatLockScreen({ mode }: { mode: 'first' | 'relock' }) {
  const router = useRouter()
  const [slots, setSlots] = useState<Slots | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const autoLoginStarted = useRef(false)
  const openRef = useRef<() => void>(() => {})

  useEffect(() => {
    fetch('/api/chat-auth/slots')
      .then(async (res) => {
        if (!res.ok) throw new Error()
        setSlots((await res.json()) as Slots)
      })
      .catch(() => setError('Tidak bisa memuat, periksa koneksi lalu buka lagi'))
  }, [])

  async function run(work: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await work()
      markUnlocked()
      router.refresh()
    } catch (err) {
      const cancelled = err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'AbortError')
      setError(cancelled ? 'Verifikasi dibatalkan' : err instanceof Error ? err.message : 'Gagal, coba lagi')
    } finally {
      setBusy(false)
    }
  }

  const register = (slot: string) =>
    run(async () => {
      const optionsJSON = await post<Parameters<typeof startRegistration>[0]['optionsJSON']>('/api/chat-auth/register/options', { slot })
      await post('/api/chat-auth/register/verify', { slot, response: await startRegistration({ optionsJSON }) })
    })

  const open = () =>
    run(async () => {
      const optionsJSON = await post<Parameters<typeof startAuthentication>[0]['optionsJSON']>('/api/chat-auth/login/options')
      await post('/api/chat-auth/login/verify', { response: await startAuthentication({ optionsJSON }) })
    })

  openRef.current = open
  useEffect(() => {
    if (!slots?.anyFilled || autoLoginStarted.current) return
    autoLoginStarted.current = true
    openRef.current()
  }, [slots?.anyFilled])

  const empty = mode === 'first' ? (slots?.slots.filter((s) => !s.filled) ?? []) : []

  return (
    <main style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
      <h1 style={{ fontSize: 22, fontWeight: 700 }}>JVTO Chat</h1>
      {slots?.anyFilled && error && (
        <button type="button" className="btn pri" disabled={busy} onClick={() => void open()}>
          Coba lagi dengan sidik jari
        </button>
      )}
      {empty.length > 0 && <p className="mut sm">Belum punya? Pilih nama sendiri:</p>}
      {empty.map((s) => (
        <button key={s.key} type="button" className="btn" disabled={busy} onClick={() => void register(s.key)}>
          Daftarkan sidik jari {s.name}
        </button>
      ))}
      {error && (
        <p role="alert" style={{ color: 'var(--bad)' }}>
          {error}
        </p>
      )}
    </main>
  )
}
