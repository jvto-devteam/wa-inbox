import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { stubReportFetch } from './__fixtures__/report'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NewShell } from './Shell'
import { viewFromPath } from './store'
import { AgentView } from './views/AgentView'
import { AntreanView } from './views/AntreanView'
import { BotView } from './views/BotView'
import { HubView } from './views/HubView'
import { LaporanView } from './views/LaporanView'
import { RingkasanView } from './views/RingkasanView'

let path = '/dashboard'
const push = vi.fn()
vi.mock('next/navigation', () => ({ usePathname: () => path, useRouter: () => ({ push }) }))

beforeEach(() => {
  push.mockClear()
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

function at(p: string, el: React.ReactNode) {
  path = p
  return render(<NewShell>{el}</NewShell>)
}

describe('/', () => {
  it('memetakan URL ke tampilan', () => {
    expect(viewFromPath('/dashboard')).toBe('hub')
    expect(viewFromPath('/agent')).toBe('agent')
    expect(viewFromPath('/')).toBe('hub')
  })

  it.each([
    ['/dashboard', <HubView key="h" />, 'Perlu perhatian'],
    ['/antrean', <AntreanView key="a" />, 'Janji Admin'],
    ['/ringkasan', <RingkasanView key="r" />, 'Per percakapan'],
    ['/agent', <AgentView key="g" />, 'Semua status'],
    ['/laporan', <LaporanView key="l" />, 'Belum booking: alasan & follow-up'],
  ])('%s tergambar dengan data contoh', (p, el, text) => {
    at(p, el)
    expect(document.body.textContent + Array.from(document.querySelectorAll('textarea')).map((t) => t.placeholder).join(' ')).toContain(text)
    expect(screen.queryByText('Data contoh')).toBeNull()
  })

  it('menu sidebar berpindah lewat router, bukan hash', () => {
    at('/dashboard', <HubView />)
    fireEvent.click(screen.getByTitle('Kontak'))
    expect(push).toHaveBeenCalledWith('/kontak')
  })

  it('Kantor AI dan Pengaturan tidak tampil di menu (owner 2026-11-26), halamannya tetap bisa dibuka lewat alamat', () => {
    at('/dashboard', <HubView />)
    expect(screen.queryByTitle('Kantor AI')).toBeNull()
    expect(screen.queryByTitle('Pengaturan')).toBeNull()
    expect(viewFromPath('/settings')).toBe('pengaturan')
  })

  it('tab Bot → Agent menampilkan tugas reminder tamu, crew, vendor', () => {
    at('/bot', <BotView />)
    fireEvent.click(screen.getByText('Agent', { selector: '#b-tabs button' }))
    for (const t of ['Pelunasan · H-7 · 15:00', 'Info trip · H-2 · 20:00', 'Trip selesai · Hari terakhir · 15:00', 'Reminder crew · H-1 · 10:00', 'Vendor transport Bali · H-1 · 15:15']) {
      expect(screen.getByText(t)).toBeInTheDocument()
    }
  })

  it('Dashboard: KPI, tren, alasan belum booking dari API laporan asli', async () => {
    const fetchMock = stubReportFetch()
    at('/dashboard', <HubView />)
    await waitFor(() => expect(screen.getByText(/lead menunggu balasan kita/)).toBeInTheDocument())
    expect(fetchMock.mock.calls.some((c) => String(c[0]).startsWith('/api/new/report?from='))).toBe(true)
    expect(screen.getByText('Inquiry vs booking · 8 minggu')).toBeInTheDocument()
    expect(screen.getByText('Kenapa belum booking')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /^Inquiry dan booking 8 minggu/ })).toBeInTheDocument()
    vi.unstubAllGlobals()
  })
  it('Dashboard: hover kolom tren menampilkan tooltip angka minggu itu', async () => {
    stubReportFetch()
    at('/dashboard', <HubView />)
    await waitFor(() => expect(document.querySelectorAll('.db-col')).toHaveLength(8))
    const cols = document.querySelectorAll('.db-col')
    expect(cols).toHaveLength(8)
    fireEvent.mouseEnter(cols[0])
    expect(document.querySelector('.db-tip')?.textContent).toMatch(/inquiry · \d+ booking \(\d+%\)/)
    fireEvent.mouseLeave(cols[0])
    expect(document.querySelector('.db-tip')).toBeNull()
  })

})

describe('shell khusus chat', () => {
  it('tanpa menu, tanpa pindah halaman, tautan /inbox tetap di /chat', async () => {
    path = '/chat'
    stubReportFetch()
    const { container } = render(
      <NewShell chatOnly>
        <a href="/inbox?conversation=c1">buka chat</a>
      </NewShell>
    )
    await screen.findByText('buka chat')
    expect(container.querySelector('aside.side')).toBeNull()
    expect(container.querySelector('nav.mtab')).toBeNull()
    expect(container.querySelector('.top')).toBeNull()
    expect(push).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('buka chat'))
    expect(push).toHaveBeenCalledWith('/chat?conversation=c1')
    expect(viewFromPath('/chat')).toBe('inbox')
  })

  it('tidak menyisakan ruang tab bar bawah pada daftar /chat mobile', () => {
    const css = readFileSync(join(process.cwd(), 'src/app/(app)/new.css'), 'utf8')
    expect(css).toContain('.nwa:not(.chat-only) #v-inbox:not(.m-chat) .inbox .col:nth-child(1){padding-bottom:calc(56px + env(safe-area-inset-bottom,0px))}')
    expect(css).not.toContain('.nwa #v-inbox:not(.m-chat) .inbox .col:nth-child(1){padding-bottom:calc(56px + env(safe-area-inset-bottom,0px))}')
  })
})

describe('/chat di ponsel', () => {
  it('menempel pada viewport dan mengikuti tinggi layar saat keyboard terbuka', () => {
    const css = readFileSync(join(process.cwd(), 'src/app/(app)/new.css'), 'utf8')
    expect(css).toContain('.nwa.chat-only{position:fixed;inset:0;min-height:0;overflow:hidden}')
    const layout = readFileSync(join(process.cwd(), 'src/app/(chat)/chat/layout.tsx'), 'utf8')
    expect(layout).toContain("interactiveWidget: 'resizes-content'")
  })
})
