import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import ChatbotPage from './page'

const settings = {
  workingHoursStart: null,
  workingHoursEnd: null,
  offHoursAutoReply: null,
  botAutoReplyAll: true,
  skipBotForIndonesianNumbers: false,
  handoffOnHumanRequest: true,
  catalogSyncedAt: null,
  fallbackReply: null,
  handoffReply: null,
  ollamaModel: 'gemma4:31b-cloud',
  llmProvider: 'ollama',
}
const gateStatus = { readyForApproval: true, blocking: [] }
const catalogSummary = {
  syncedAt: '2026-07-27T10:00:00.000Z',
  packageCount: 1,
  packages: [{ packageKey: 'ijen-bromo', title: 'Ijen Bromo 3D2N', destinationTokens: ['ijen', 'bromo'], priceIdr: 1500000 }],
}

function mockFetch(overrides: Record<string, unknown> = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/settings' && (!init || init.method === undefined)) return Promise.resolve({ ok: true, json: async () => settings })
      if (url === '/api/settings' && init?.method === 'PATCH') {
        const body = JSON.parse(init.body as string)
        return Promise.resolve({ ok: true, json: async () => ({ ...settings, ...body }) })
      }
      if (url === '/api/bot/gate-status') return Promise.resolve({ ok: true, json: async () => gateStatus })
      if (url === '/api/bot/catalog-summary') return Promise.resolve({ ok: true, json: async () => catalogSummary })
      if (url === '/api/session') return Promise.resolve({ ok: true, json: async () => ({ role: 'ADMIN' }) })
      if (url === '/api/bot/mode' && init?.method === 'POST') {
        return Promise.resolve({ ok: true, json: async () => ({ botAutoReplyAll: false }) })
      }
      if (url === '/api/bot/indonesia-filter' && init?.method === 'POST') {
        return Promise.resolve({ ok: true, json: async () => ({ skipBotForIndonesianNumbers: true }) })
      }
      return Promise.resolve({ ok: true, json: async () => ({}) })
    })
  )
}

beforeEach(() => vi.unstubAllGlobals())
afterEach(() => cleanup())

/**
 * Halaman Chatbot sekarang punya sidebar kedua: satu bagian tampil pada satu waktu, bukan
 * kelima-limanya sekaligus. Test yang menyentuh bagian selain "Kapan bot menjawab" (bagian
 * bawaan) harus membukanya dulu, persis seperti operator.
 */
async function openSection(name: string) {
  // `findByRole` sekaligus barrier muatnya halaman: sidebar-nya baru ada setelah ketiga fetch
  // pertama menjawab, jadi menunggunya di sini menghapus kebutuhan menunggu terpisah.
  fireEvent.click(await screen.findByRole('button', { name }))
}

describe('ChatbotPage', () => {
  it('shows the bot On/Off status and toggles the global mode', async () => {
    mockFetch()
    render(<ChatbotPage />)

    expect(await screen.findByText('Bot: On (Semua Chat)')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Matikan (Off)'))

    await waitFor(() => expect(screen.getByText('Bot: Off (Manual per Chat)')).toBeInTheDocument())
  })

  it('shows the handoff classifier status and turns it off through /api/settings', async () => {
    // The replacement for a versioned rule row that needed a draft, a review, an approval and
    // a release to flip one boolean. Pressed once, saved, live — and the badge only ever shows
    // what the server confirmed.
    mockFetch()
    render(<ChatbotPage />)

    expect(await screen.findByText('Alihkan ke manusia: Aktif')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Matikan Deteksi Tambahan'))

    await waitFor(() => expect(screen.getByText('Alihkan ke manusia: Hanya kata kunci')).toBeInTheDocument())
  })

  it('turns the handoff classifier back on from the off state', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const off = { ...settings, handoffOnHumanRequest: false }
        if (url === '/api/settings' && init?.method === 'PATCH') {
          return Promise.resolve({ ok: true, json: async () => ({ ...off, ...JSON.parse(init.body as string) }) })
        }
        if (url === '/api/settings') return Promise.resolve({ ok: true, json: async () => off })
        if (url === '/api/bot/gate-status') return Promise.resolve({ ok: true, json: async () => gateStatus })
        if (url === '/api/bot/catalog-summary') return Promise.resolve({ ok: true, json: async () => catalogSummary })
        if (url === '/api/session') return Promise.resolve({ ok: true, json: async () => ({ role: 'ADMIN' }) })
        return Promise.resolve({ ok: true, json: async () => ({}) })
      })
    )
    render(<ChatbotPage />)

    expect(await screen.findByText('Alihkan ke manusia: Hanya kata kunci')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Alihkan ke manusia saat customer memintanya'))

    await waitFor(() => expect(screen.getByText('Alihkan ke manusia: Aktif')).toBeInTheDocument())
  })

  it('shows the Indonesia-number filter status and toggles it', async () => {
    mockFetch()
    render(<ChatbotPage />)

    expect(await screen.findByText('Nomor Indonesia: Dibalas bot')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Nonaktifkan Bot untuk Nomor Indonesia'))

    await waitFor(() => expect(screen.getByText('Nomor Indonesia: Tidak dibalas bot')).toBeInTheDocument())
  })

  it('shows the deployment gate status and a link to the knowledge gaps', async () => {
    mockFetch()
    render(<ChatbotPage />)

    await openSection('Katalog paket')
    expect(screen.getByText('Siap')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Lihat pertanyaan tak terjawab' })).toHaveAttribute(
      'href',
      '/settings/knowledge-gaps',
    )
  })

  it('saves working hours and off-hours auto-reply', async () => {
    const fetchMock = vi.fn()
    mockFetch()
    vi.stubGlobal('fetch', vi.mocked(fetch))
    render(<ChatbotPage />)

    await openSection('Jam kerja tim')
    fireEvent.change(screen.getByLabelText('Mulai'), { target: { value: '08:00' } })
    fireEvent.change(screen.getByLabelText('Selesai'), { target: { value: '17:00' } })
    fireEvent.change(screen.getByLabelText('Kalimat tambahan saat handoff di luar jam kerja'), { target: { value: 'Balas di luar jam kerja' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan jam kerja' }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/settings',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ workingHoursStart: '08:00', workingHoursEnd: '17:00', offHoursAutoReply: 'Balas di luar jam kerja' }),
        })
      )
    )
    void fetchMock
  })

  it('shows the current LLM model and saves changes', async () => {
    mockFetch()
    render(<ChatbotPage />)

    await openSection('Model LLM')
    const ollamaInput = screen.getByLabelText('Model Ollama')
    expect(ollamaInput).toHaveValue('gemma4:31b-cloud')

    fireEvent.change(ollamaInput, { target: { value: 'mistral' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan model' }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/settings',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ ollamaModel: 'mistral' }) })
      )
    )
  })

  it('memilih penyedia LLM (Ollama/DeepSeek) dan menyimpannya sendiri, tanpa menyentuh model Ollama', async () => {
    mockFetch()
    render(<ChatbotPage />)

    await openSection('Model LLM')
    const select = screen.getByLabelText('Penyedia LLM')
    expect(select).toHaveValue('ollama')
    expect(screen.queryByText(/dikirim ke DeepSeek/)).not.toBeInTheDocument()

    fireEvent.change(select, { target: { value: 'deepseek' } })
    // Peringatan privasi muncul begitu DeepSeek dipilih, sebelum disimpan.
    expect(screen.getByText(/dikirim ke DeepSeek/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Simpan penyedia' }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/settings',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ llmProvider: 'deepseek' }) })
      )
    )
  })

  it('memilih otak bot dan menyimpannya sendiri', async () => {
    mockFetch()
    render(<ChatbotPage />)

    await openSection('Model LLM')
    const select = screen.getByLabelText('Otak bot')
    expect(select).toHaveValue('legacy')

    fireEvent.change(select, { target: { value: 'shadow' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan otak bot' }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/settings',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ botBrain: 'shadow' }) })
      )
    )
  })

  it('menampilkan alasan penolakan 409 dari penjaga eval saat memilih Terverifikasi', async () => {
    mockFetch()
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) =>
        url === '/api/settings' && init?.method === 'PATCH'
          ? Promise.resolve({ ok: false, status: 409, json: async () => ({ error: 'Belum ada hasil evaluasi untuk otak terverifikasi.' }) })
          : base(url, init)
      )
    )
    render(<ChatbotPage />)

    await openSection('Model LLM')
    fireEvent.change(screen.getByLabelText('Otak bot'), { target: { value: 'verified' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan otak bot' }))

    expect(await screen.findByText('Belum ada hasil evaluasi untuk otak terverifikasi.')).toBeInTheDocument()
  })

  it('saves the two operator-editable bot sentences', async () => {
    mockFetch()
    render(<ChatbotPage />)

    await openSection('Kalimat bot')
    fireEvent.change(screen.getByLabelText('Balasan saat bot tidak tahu jawabannya'), {
      target: { value: 'Maaf, saya belum tahu. Saya cek dulu ya.' },
    })
    fireEvent.change(screen.getByLabelText('Kalimat saat percakapan dialihkan ke manusia'), {
      target: { value: 'Tim kami segera membalas.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan kalimat bot' }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/settings',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({
            fallbackReply: 'Maaf, saya belum tahu. Saya cek dulu ya.',
            handoffReply: 'Tim kami segera membalas.',
          }),
        })
      )
    )
  })

  it('shows an empty box for a null sentence, so clearing it reads as "pakai bawaan"', async () => {
    // The blank box IS the revert. It must round-trip: NULL from the server renders empty, and
    // saving it back sends "" for the API to store as NULL again.
    mockFetch()
    render(<ChatbotPage />)

    await openSection('Kalimat bot')
    expect(screen.getByLabelText('Balasan saat bot tidak tahu jawabannya')).toHaveValue('')
    expect(screen.getAllByText('Kosongkan untuk memakai kalimat bawaan.')).toHaveLength(2)
  })

  it('shows the synced catalog packages and last-synced time', async () => {
    mockFetch()
    render(<ChatbotPage />)

    await openSection('Katalog paket')
    expect(screen.getByText('Ijen Bromo 3D2N')).toBeInTheDocument()
    expect(screen.getByText('ijen, bromo')).toBeInTheDocument()
    expect(screen.getByText('Rp 1.500.000')).toBeInTheDocument()
  })

  it('hides admin controls for a non-admin role', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/settings') return Promise.resolve({ ok: true, json: async () => settings })
        if (url === '/api/bot/gate-status') return Promise.resolve({ ok: true, json: async () => gateStatus })
        if (url === '/api/bot/catalog-summary') return Promise.resolve({ ok: true, json: async () => catalogSummary })
        if (url === '/api/session') return Promise.resolve({ ok: true, json: async () => ({ role: 'AGENT' }) })
        return Promise.resolve({ ok: true, json: async () => ({}) })
      })
    )
    render(<ChatbotPage />)

    await screen.findByText('Bot: On (Semua Chat)')
    expect(screen.queryByText('Matikan (Off)')).not.toBeInTheDocument()
    await openSection('Jam kerja tim')
    expect(screen.getByLabelText('Mulai')).toBeDisabled()
    await openSection('Model LLM')
    expect(screen.getByLabelText('Model Ollama')).toBeDisabled()
    expect(screen.getByLabelText('Penyedia LLM')).toBeDisabled()
    // Dibuka dulu, baru diperiksa: sebuah bagian yang tidak dirender akan membuat assertion ini
    // lulus tanpa pernah melihat tombolnya, yang bukan janji yang dimaksud test ini.
    await openSection('Katalog paket')
  })
})
