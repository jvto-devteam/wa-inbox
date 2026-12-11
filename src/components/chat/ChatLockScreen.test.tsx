import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { ChatLockScreen } from './ChatLockScreen'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@simplewebauthn/browser', () => ({ startRegistration: vi.fn(), startAuthentication: vi.fn() }))

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))
const slots = (inant: boolean) => ({
  anyFilled: true,
  slots: [{ key: 'david', name: 'David', filled: true }, { key: 'inant', name: 'Inant', filled: inant }, { key: 'sam', name: 'SAM', filled: true }],
})
function server({ inant = false, verify = 200 } = {}) {
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url.endsWith('/slots')) return json(slots(inant))
    if (url.endsWith('/verify')) return json(verify === 200 ? { ok: true } : { error: 'Slot sudah terisi' }, verify)
    return json({ challenge: 'c' })
  }))
}

beforeEach(() => {
  sessionStorage.clear()
  vi.clearAllMocks()
  vi.mocked(startRegistration).mockResolvedValue({ id: 'r' } as never)
  vi.mocked(startAuthentication).mockResolvedValue({ id: 'a' } as never)
})

describe('ChatLockScreen', () => {
  it('slot kosong bisa didaftarkan; yang terisi tidak muncul', async () => {
    server()
    render(<ChatLockScreen mode="first" />)
    expect(await screen.findByRole('button', { name: 'Daftarkan sidik jari Inant' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Daftarkan sidik jari David' })).not.toBeInTheDocument()
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('button', { name: /Buka dengan sidik jari/ })).not.toBeInTheDocument()
  })
  it('semua terisi: prompt sidik jari langsung dibuka', async () => {
    server({ inant: true })
    render(<ChatLockScreen mode="first" />)
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('button', { name: /Daftarkan/ })).not.toBeInTheDocument()
  })
  it('relock: tidak ada pendaftaran', async () => {
    server()
    render(<ChatLockScreen mode="relock" />)
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('button', { name: /Daftarkan/ })).not.toBeInTheDocument()
  })
  it('daftar sukses: ditandai terbuka dan halaman dimuat ulang', async () => {
    server()
    render(<ChatLockScreen mode="first" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Daftarkan sidik jari Inant' }))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(sessionStorage.getItem('jvto-chat-unlocked')).toBe('1')
  })
  it('slot keburu diisi: tampilkan alasannya', async () => {
    server({ verify: 409 })
    render(<ChatLockScreen mode="first" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Daftarkan sidik jari Inant' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Slot sudah terisi')
    expect(sessionStorage.getItem('jvto-chat-unlocked')).toBeNull()
  })
  it('verifikasi dibatalkan', async () => {
    server()
    vi.mocked(startAuthentication).mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' }))
    render(<ChatLockScreen mode="relock" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Verifikasi dibatalkan')
    expect(screen.getByRole('button', { name: 'Coba lagi dengan sidik jari' })).toBeInTheDocument()
  })
})
