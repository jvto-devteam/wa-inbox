'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { fetchJson } from '@/lib/fetch-json'
import { FormSection } from './section'

type Slot = { key: string; name: string; filled: boolean }

/** Slot sidik jari /chat: kosongkan bila HP hilang atau ganti HP. */
export function ChatSlotsPanel() {
  const [slots, setSlots] = useState<Slot[] | null>(null)
  const [asking, setAsking] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    () =>
      fetchJson<{ slots: Slot[] }>('/api/chat-auth/slots')
        .then((data) => setSlots(data.slots))
        .catch(() => setError('Gagal memuat slot')),
    []
  )
  useEffect(() => {
    void load()
  }, [load])

  async function clear(key: string) {
    setError(null)
    setAsking(null)
    try {
      await fetchJson(`/api/chat-auth/slots/${key}`, { method: 'DELETE' })
      await load()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Gagal mengosongkan slot')
    }
  }

  return (
    <FormSection title="Slot sidik jari" description="Pemakai JVTO Chat (inbox.jvto.me/chat). Mengosongkan slot mengeluarkan HP-nya; slot bisa didaftarkan ulang.">
      <ul className="space-y-2">
        {slots?.map((slot) => (
          <li key={slot.key} className="flex flex-wrap items-center gap-3">
            <span className="w-20 font-medium">{slot.name}</span>
            <span className="text-sm text-ink-muted">{slot.filled ? 'Terisi' : 'Kosong'}</span>
            {slot.filled &&
              (asking === slot.key ? (
                <>
                  <Button type="button" size="sm" onClick={() => void clear(slot.key)}>{`Ya, kosongkan ${slot.name}`}</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => setAsking(null)}>Batal</Button>
                </>
              ) : (
                <Button type="button" size="sm" variant="outline" onClick={() => setAsking(slot.key)}>{`Kosongkan ${slot.name}`}</Button>
              ))}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </FormSection>
  )
}
