import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MessageDraftCard } from './MessageDraftCard'
import type { MessageDraftView } from '@/lib/inbox/message-draft-view'

vi.mock('./BotTracePopover', () => ({
  BotTracePopover: ({ onClose }: { onClose: () => void }) => (
    <div>
      alasan bot popover
      <button type="button" onClick={onClose}>
        tutup popover
      </button>
    </div>
  ),
}))

function baseDraft(overrides: Partial<MessageDraftView> = {}): MessageDraftView {
  return {
    id: 'draft_1',
    sourceMessageId: 'm_in',
    text: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.',
    generatedText: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.',
    suggestions: [],
    mode: 'faq',
    handoffReason: null,
    decision: { mode: 'faq', draft: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.', sourceTopic: 'price' },
    knowledgeGaps: [],
    generatedAt: '2026-09-15T01:00:00.000Z',
    generatedByName: null,
    editedAt: null,
    editedByName: null,
    sentAt: null,
    sentByName: null,
    sentMessageId: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('MessageDraftCard', () => {
  it('bisa ditutup tanpa mengubah atau menghapus draft', () => {
    const onDismiss = vi.fn()
    render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" onDismiss={onDismiss} />)

    fireEvent.click(screen.getByRole('button', { name: 'Tutup usulan' }))

    expect(onDismiss).toHaveBeenCalledOnce()
  })

  it('menampilkan judul, teks draft, dan status belum terkirim', () => {
    render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" />)

    expect(screen.getByText('Draft jawaban bot')).toBeInTheDocument()
    expect(screen.getByText('Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.')).toBeInTheDocument()
    expect(screen.getByText('Belum terkirim')).toBeInTheDocument()
  })

  it('tidak menampilkan alert pemeriksa atau knowledge gap pada draft', () => {
    const { container } = render(
      <MessageDraftCard
        draft={baseDraft({
          knowledgeGaps: [
            { reason: 'reply_deferred_knowledge', missingQuestion: 'Apakah ada diskon rombongan?' },
            { reason: 'no_facts_resolved', missingQuestion: null },
          ],
        })}
        conversationId="conv_1"
        messageId="m_in"
      />
    )

    expect(screen.queryByText(/Ada bagian jawaban yang belum punya knowledge/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Apakah ada diskon rombongan/)).not.toBeInTheDocument()
    expect(screen.queryByText('Tidak ada fakta knowledge untuk pertanyaan ini')).not.toBeInTheDocument()
    expect(container.querySelector('.border-warning')).not.toBeInTheDocument()
  })

  it('menampilkan kalimat handoff saat teks kosong dan mode handoff', () => {
    render(
      <MessageDraftCard
        draft={baseDraft({ text: null, mode: 'handoff', handoffReason: 'Pelanggan minta bicara dengan manusia' })}
        conversationId="conv_1"
        messageId="m_in"
      />
    )

    expect(
      screen.getByText('Bot memilih menyerahkan ke agen: Pelanggan minta bicara dengan manusia. Tulis jawabannya lewat Edit draft.')
    ).toBeInTheDocument()
  })

  it('edit draft: Edit draft membuka pilihan edit manual dan edit dengan prompt', () => {
    render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }))

    expect(screen.getByRole('menuitem', { name: 'Edit manual' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Edit dengan prompt' })).toBeInTheDocument()
  })

  it('edit draft manual: Edit manual membuka Textarea, Simpan mem-PATCH lalu memanggil onDraftChange', async () => {
    const updated = baseDraft({ text: 'Teks yang sudah diedit.', editedAt: '2026-09-15T02:00:00.000Z', editedByName: 'Agen Dewi' })
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => updated } as Response)
    const onDraftChange = vi.fn()

    render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" onDraftChange={onDraftChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit manual' }))
    const textarea = screen.getByLabelText('Edit draft')
    fireEvent.change(textarea, { target: { value: 'Teks yang sudah diedit.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))

    await waitFor(() => expect(onDraftChange).toHaveBeenCalledWith('m_in', updated))
    const [url, init] = vi.mocked(fetch).mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/conversations/conv_1/messages/m_in/draft')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body as string)).toEqual({ text: 'Teks yang sudah diedit.' })
  })

  it('edit dengan prompt: mengirim prompt revisi ke .../draft/revise lalu memanggil onDraftChange', async () => {
    const updated = baseDraft({ text: 'Versi revisi dari prompt.', editedAt: '2026-09-15T02:00:00.000Z', editedByName: 'Agen Dewi' })
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => updated } as Response)
    const onDraftChange = vi.fn()

    render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" onDraftChange={onDraftChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit dengan prompt' }))
    fireEvent.change(screen.getByLabelText('Prompt revisi draft'), { target: { value: 'Buat lebih singkat dan sebutkan pickup Surabaya.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Revisi draft' }))

    await waitFor(() => expect(onDraftChange).toHaveBeenCalledWith('m_in', updated))
    const [url, init] = vi.mocked(fetch).mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/conversations/conv_1/messages/m_in/draft/revise')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ prompt: 'Buat lebih singkat dan sebutkan pickup Surabaya.' })
  })

  it('Batal menutup mode edit tanpa memanggil fetch', () => {
    render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit manual' }))
    expect(screen.getByLabelText('Edit draft')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Batal' }))
    expect(screen.queryByLabelText('Edit draft')).not.toBeInTheDocument()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('kirim: Kirim pesan mem-POST ke .../draft/send lalu memanggil onDraftSent', async () => {
    const sentDraft = baseDraft({ sentAt: '2026-09-15T03:00:00.000Z', sentByName: 'Agen Dewi' })
    const sentMessage = {
      id: 'm_out',
      direction: 'OUTBOUND' as const,
      content: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.',
      channel: 'OFFICIAL',
      sentBy: 'AGENT',
      deliveryStatus: 'PENDING',
      createdAt: '2026-09-15T03:00:00.000Z',
      botTrace: null,
      fromDraft: false,
    }
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ draft: sentDraft, message: sentMessage }) } as Response)
    const onDraftSent = vi.fn()

    render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" onDraftSent={onDraftSent} />)

    fireEvent.click(screen.getByRole('button', { name: 'Kirim pesan' }))

    await waitFor(() => expect(onDraftSent).toHaveBeenCalledWith('m_in', sentDraft, sentMessage))
    const [url, init] = vi.mocked(fetch).mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/conversations/conv_1/messages/m_in/draft/send')
    expect(init.method).toBe('POST')
  })

  it('Kirim pesan nonaktif saat teks draft kosong', () => {
    render(<MessageDraftCard draft={baseDraft({ text: '', mode: 'handoff', handoffReason: 'x' })} conversationId="conv_1" messageId="m_in" />)
    expect(screen.getByRole('button', { name: 'Kirim pesan' })).toBeDisabled()
  })

  it('tidak menampilkan alert ketika generate ulang gagal', async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'Gagal membuat ulang draft' }) } as Response)

    render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" />)
    fireEvent.click(screen.getByRole('button', { name: 'Generate ulang' }))

    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Gagal membuat ulang draft')).not.toBeInTheDocument()
  })

  it('terkirim: badge Terkirim ke pelanggan dengan nama dan jam, tanpa tombol aksi apa pun', () => {
    render(
      <MessageDraftCard
        draft={baseDraft({ sentAt: '2026-09-15T03:45:00.000Z', sentByName: 'Agen Dewi' })}
        conversationId="conv_1"
        messageId="m_in"
      />
    )

    expect(screen.getByText('Terkirim ke pelanggan')).toBeInTheDocument()
    expect(screen.getByText(/oleh Agen Dewi/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Generate ulang' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit draft' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Kirim pesan' })).not.toBeInTheDocument()
  })

  it('tombol Lihat alasan bot membuka BotTracePopover', () => {
    render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" />)

    expect(screen.queryByText('alasan bot popover')).not.toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Lihat alasan bot'))
    expect(screen.getByText('alasan bot popover')).toBeInTheDocument()
  })
})

describe('MessageDraftCard — 3 usulan', () => {
  it('klik usulan menyimpannya sebagai teks draft', async () => {
    const updated = baseDraft({ text: 'B', suggestions: ['A', 'B', 'C'] })
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: () => Promise.resolve(updated) } as Response)
    const onDraftChange = vi.fn()
    render(<MessageDraftCard draft={baseDraft({ text: 'A', suggestions: ['A', 'B', 'C'] })} conversationId="c1" messageId="m_in" onDraftChange={onDraftChange} />)

    expect(screen.getAllByRole('button', { name: /^Usulan \d/ })).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: /^Usulan 2/ }))

    await waitFor(() => expect(onDraftChange).toHaveBeenCalledWith('m_in', updated))
    expect(fetch).toHaveBeenCalledWith('/api/conversations/c1/messages/m_in/draft', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ text: 'B' }) }))
  })

  it('tanpa usulan: tampilan satu teks seperti biasa', () => {
    render(<MessageDraftCard draft={baseDraft()} conversationId="c1" messageId="m_in" />)
    expect(screen.queryByRole('button', { name: /^Usulan/ })).not.toBeInTheDocument()
  })

  describe('gambar pendamping', () => {
    const image = { id: 'destination-ijen-jvto', judul: 'Kawah Ijen (versi JVTO)', url: 'https://inbox.example/infografik/destination-ijen-jvto.jpg', reason: 'cocok jelas', dismissed: false }

    it('menampilkan pratinjau, judul, dan alasan pemilihan', () => {
      render(<MessageDraftCard draft={baseDraft({ infographic: image })} conversationId="conv_1" messageId="m_in" />)

      expect(screen.getByText('Gambar akan ikut terkirim: Kawah Ijen (versi JVTO)')).toBeInTheDocument()
      expect(screen.getByText('Dipilih karena: cocok jelas')).toBeInTheDocument()
      expect(screen.getByAltText('Kawah Ijen (versi JVTO)')).toHaveAttribute('src', image.url)
    })

    it('tanpa gambar: tidak ada blok gambar', () => {
      render(<MessageDraftCard draft={baseDraft()} conversationId="conv_1" messageId="m_in" />)
      expect(screen.queryByTestId('draft-infographic')).toBeNull()
    })

    it('gambar yang sudah dibuang tidak ditampilkan', () => {
      render(<MessageDraftCard draft={baseDraft({ infographic: { ...image, dismissed: true } })} conversationId="conv_1" messageId="m_in" />)
      expect(screen.queryByTestId('draft-infographic')).toBeNull()
    })

    it('Buang gambar memanggil DELETE .../draft/infographic lalu onDraftChange', async () => {
      const updated = baseDraft({ infographic: { ...image, dismissed: true } })
      vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => updated } as Response)
      const onDraftChange = vi.fn()
      render(<MessageDraftCard draft={baseDraft({ infographic: image })} conversationId="conv_1" messageId="m_in" onDraftChange={onDraftChange} />)

      fireEvent.click(screen.getByRole('button', { name: 'Buang gambar' }))

      await waitFor(() => expect(onDraftChange).toHaveBeenCalledWith('m_in', updated))
      const [url, init] = vi.mocked(fetch).mock.calls[0] as unknown as [string, RequestInit]
      expect(url).toBe('/api/conversations/conv_1/messages/m_in/draft/infographic')
      expect(init.method).toBe('DELETE')
    })

    it('draft terkirim: keterangan "ikut terkirim", tanpa tombol buang', () => {
      render(<MessageDraftCard draft={baseDraft({ infographic: image, sentAt: '2026-09-15T02:00:00.000Z' })} conversationId="conv_1" messageId="m_in" />)

      expect(screen.getByText('Gambar ikut terkirim: Kawah Ijen (versi JVTO)')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Buang gambar' })).toBeNull()
    })
  })
})
