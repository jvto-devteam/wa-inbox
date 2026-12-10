import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ChatSlotsPanel } from './ChatSlotsPanel'

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))
function server(deleteStatus = 200) {
  let sam = true
  const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      if (deleteStatus === 200) sam = false
      return json(deleteStatus === 200 ? { ok: true } : { error: 'Gagal' }, deleteStatus)
    }
    return json({ anyFilled: true, slots: [{ key: 'david', name: 'David', filled: false }, { key: 'sam', name: 'SAM', filled: sam }] })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('ChatSlotsPanel', () => {
  it('status per slot; Kosongkan hanya untuk yang terisi, dengan konfirmasi', async () => {
    const fetchMock = server()
    render(<ChatSlotsPanel />)
    expect(await screen.findByText('Terisi')).toBeInTheDocument()
    expect(screen.getByText('Kosong')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Kosongkan/ })).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Kosongkan SAM' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Ya, kosongkan SAM' }))

    await waitFor(() => expect(screen.getAllByText('Kosong')).toHaveLength(2))
    expect(fetchMock).toHaveBeenCalledWith('/api/chat-auth/slots/sam', { method: 'DELETE' })
  })
  it('gagal: pesan error', async () => {
    server(500)
    render(<ChatSlotsPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Kosongkan SAM' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ya, kosongkan SAM' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Gagal')
  })
})
