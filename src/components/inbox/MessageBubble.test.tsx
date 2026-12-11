import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MessageBubble } from './MessageBubble'
import type { TopicLabels } from '@/lib/inbox/topic-labels-schema'

vi.mock('./FixAnswerPanel', () => ({
  FixAnswerPanel: ({ messageId, onClose }: { messageId: string; onClose: () => void }) => (
    <div>
      {`panel perbaikan ${messageId}`}
      <button type="button" onClick={onClose}>
        tutup panel
      </button>
    </div>
  ),
}))

// Aksi pesan kini ada di menu panah ("Aksi pesan"), bukan tombol ikon di bawah gelembung.
function openMenu() {
  const chevron = screen.getByRole('button', { name: 'Aksi pesan' })
  if (chevron.getAttribute('aria-expanded') !== 'true') fireEvent.click(chevron)
}
function menuItem(name: string) {
  openMenu()
  return screen.getByRole('menuitem', { name })
}
function queryMenuItem(name: string) {
  openMenu()
  return screen.queryByRole('menuitem', { name })
}
// Baris meta gelembung: "Bot · 10.30 · Official · Terkirim" dalam satu <small>.
function metaText() {
  return document.querySelector('.m > small')?.textContent ?? ''
}

describe('MessageBubble', () => {
  it('shows bot-sent messages with a Bot badge', () => {
    render(<MessageBubble message={{ id: 'm1', direction: 'OUTBOUND', content: 'Info paket Ijen...', channel: 'OFFICIAL', sentBy: 'BOT', deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: { mode: 'faq', draft: 'Info paket Ijen...', sourceTopic: 'inclusions' } }} />)
    expect(screen.getByText('Info paket Ijen...')).toBeInTheDocument()
    expect(metaText().split(' · ')[0]).toBe('Bot')
  })

  it('membuat teks balasan bot bisa diblok dan disalin', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    render(<MessageBubble message={{ id: 'm1b', direction: 'OUTBOUND', content: 'Info paket Ijen bisa disalin.', channel: 'OFFICIAL', sentBy: 'BOT', deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: { mode: 'faq', draft: 'Info paket Ijen bisa disalin.', sourceTopic: 'inclusions' } }} />)

    expect(screen.getByText('Info paket Ijen bisa disalin.').closest('.mtext')).toBeInTheDocument()
    fireEvent.click(menuItem('Salin balasan bot'))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Info paket Ijen bisa disalin.'))
  })

  it('shows a retry button for failed messages', () => {
    render(<MessageBubble message={{ id: 'm2', direction: 'OUTBOUND', content: 'Halo', channel: 'OFFICIAL', sentBy: 'AGENT', deliveryStatus: 'FAILED', createdAt: new Date().toISOString(), botTrace: null }} />)
    expect(screen.getByRole('button', { name: /kirim ulang/i })).toBeInTheDocument()
  })

  it('toggles the bot trace popover open and closed via the message menu, not the message text', () => {
    render(
      <MessageBubble
        message={{
          id: 'm3',
          direction: 'OUTBOUND',
          content: 'Info paket Ijen...',
          channel: 'OFFICIAL',
          sentBy: 'BOT',
          deliveryStatus: 'SENT',
          createdAt: new Date().toISOString(),
          botTrace: { mode: 'faq', draft: 'Info paket Ijen...', sourceTopic: 'inclusions' },
        }}
      />
    )
    expect(screen.queryByText(/sumber topik/i)).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Info paket Ijen...'))
    expect(screen.queryByText(/sumber topik/i)).not.toBeInTheDocument()

    fireEvent.click(menuItem('Lihat alasan bot'))
    expect(screen.getByText(/sumber topik/i)).toBeInTheDocument()

    fireEvent.click(menuItem('Sembunyikan alasan bot'))
    expect(screen.queryByText(/sumber topik/i)).not.toBeInTheDocument()
  })

  // Behaviour deliberately changed in Phase 3 (guidebook §12): the trigger now appears on
  // EVERY bot message, including one with no stored trace. A bot reply nobody can explain is
  // exactly the case an agent most needs to ask about, and hiding the button there left them
  // with no way to ask at all. The popover answers honestly instead of not existing.
  it('shows the trace trigger for a bot message with no botTrace, and says the trace is missing', () => {
    render(
      <MessageBubble
        message={{
          id: 'm4',
          direction: 'OUTBOUND',
          content: 'Halo dari bot',
          channel: 'OFFICIAL',
          sentBy: 'BOT',
          deliveryStatus: 'SENT',
          createdAt: new Date().toISOString(),
          botTrace: null,
        }}
      />
    )

    fireEvent.click(menuItem('Lihat alasan bot'))
    expect(screen.getByText('Trace tidak tersedia untuk pesan ini')).toBeInTheDocument()
  })

  it('does not offer the bot trace on a non-bot message even if botTrace were somehow set', () => {
    render(
      <MessageBubble
        message={{
          id: 'm4b',
          direction: 'OUTBOUND',
          content: 'Halo dari agen',
          channel: 'OFFICIAL',
          sentBy: 'AGENT',
          deliveryStatus: 'SENT',
          createdAt: new Date().toISOString(),
          botTrace: null,
        }}
      />
    )
    expect(queryMenuItem('Lihat alasan bot')).not.toBeInTheDocument()
  })

  it('shows a clear handoff placeholder instead of a blank bubble for a logged handoff decision', () => {
    // Task 34 logs a handoff decision as a Message row with content: null, sentBy: 'BOT'. Without
    // a placeholder, the bubble would render empty, reading as a broken bot reply instead of a
    // silent handoff to a human agent.
    render(
      <MessageBubble
        message={{
          id: 'm6',
          direction: 'OUTBOUND',
          content: null,
          channel: 'OFFICIAL',
          sentBy: 'BOT',
          deliveryStatus: 'SENT',
          createdAt: new Date().toISOString(),
          botTrace: { mode: 'handoff', reason: 'Kata kunci eskalasi terdeteksi' },
        }}
      />
    )
    expect(screen.getByText('Bot menyerahkan ke agen')).toBeInTheDocument()
  })

  it('renders a handoff placeholder as a plain centered divider, not a chat bubble with badge/time/reply', () => {
    render(
      <MessageBubble
        message={{
          id: 'm6b', direction: 'OUTBOUND', content: null, channel: 'OFFICIAL', sentBy: 'BOT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(),
          botTrace: { mode: 'handoff', reason: 'Kata kunci eskalasi terdeteksi' },
        }}
        onReply={() => {}}
      />
    )
    expect(screen.queryByText('Bot')).not.toBeInTheDocument()
    expect(screen.queryByText('Official')).not.toBeInTheDocument()
    expect(screen.queryByText('Unofficial')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aksi pesan' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Balas pesan ini' })).not.toBeInTheDocument()
    // No formatted time string rendered anywhere for this row.
    expect(screen.queryByText(/^\d{2}\.\d{2}$/)).not.toBeInTheDocument()
  })

  it('opens the reasoning popover with the handoff reason when the divider is clicked', () => {
    render(
      <MessageBubble
        message={{
          id: 'm6c', direction: 'OUTBOUND', content: null, channel: 'OFFICIAL', sentBy: 'BOT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(),
          botTrace: { mode: 'handoff', reason: 'Gerbang persetujuan belum terbuka: catalog belum pernah disinkron' },
        }}
      />
    )
    expect(screen.getByText('Bot menyerahkan ke agen').closest('button')).toBeInTheDocument()
    expect(screen.queryByText(/Gerbang persetujuan/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Bot menyerahkan ke agen'))
    expect(screen.getByText(/Gerbang persetujuan/)).toBeInTheDocument()
  })

  it('clicking the divider is a no-op when the row has no trace to show', () => {
    render(
      <MessageBubble
        message={{
          id: 'm6d', direction: 'OUTBOUND', content: null, channel: 'OFFICIAL', sentBy: 'BOT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(),
          botTrace: null,
        }}
      />
    )
    fireEvent.click(screen.getByText('Bot menyerahkan ke agen'))
    expect(screen.getByText('Bot menyerahkan ke agen')).toBeInTheDocument()
  })

  it('shows a channel badge and time for every message', () => {
    const createdAt = new Date('2026-01-01T10:30:00Z')
    render(<MessageBubble message={{ id: 'm7', direction: 'OUTBOUND', content: 'Halo', channel: 'UNOFFICIAL', sentBy: 'AGENT', deliveryStatus: 'SENT', createdAt: createdAt.toISOString(), botTrace: null }} />)
    const parts = metaText().split(' · ')
    expect(parts).toContain('Unofficial')
    expect(parts).toContain(createdAt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }))
  })

  it('does not show a delivery tick for inbound messages', () => {
    render(<MessageBubble message={{ id: 'm9', direction: 'INBOUND', content: 'Halo', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null }} />)
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(metaText()).not.toContain('Diterima')
  })

  it('shows a tap-to-load placeholder for an inbound image instead of fetching it immediately', () => {
    render(
      <MessageBubble
        message={{
          id: 'm10', direction: 'INBOUND', content: 'Ini paketnya', channel: 'OFFICIAL', sentBy: 'CUSTOMER',
          deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null,
          type: 'image', mediaUrl: '/api/media/m10', mimeType: 'image/jpeg', fileName: null,
        }}
      />
    )
    expect(screen.queryByRole('img', { name: 'Ini paketnya' })).not.toBeInTheDocument()
    expect(screen.getByText('Ketuk untuk memuat gambar')).toBeInTheDocument()
    expect(screen.getByText('Ini paketnya')).toBeInTheDocument()
  })

  it('renders the real image, with its caption below, once the placeholder is tapped', () => {
    render(
      <MessageBubble
        message={{
          id: 'm10', direction: 'INBOUND', content: 'Ini paketnya', channel: 'OFFICIAL', sentBy: 'CUSTOMER',
          deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null,
          type: 'image', mediaUrl: '/api/media/m10', mimeType: 'image/jpeg', fileName: null,
        }}
      />
    )
    fireEvent.click(screen.getByText('Ketuk untuk memuat gambar'))
    const img = screen.getByRole('img', { name: 'Ini paketnya' })
    expect(img).toHaveAttribute('src', '/api/media/m10')
    expect(screen.getByText('Ini paketnya')).toBeInTheDocument()
  })

  it('renders an inbound document as a download link with its filename', () => {
    render(
      <MessageBubble
        message={{
          id: 'm11', direction: 'INBOUND', content: null, channel: 'OFFICIAL', sentBy: 'CUSTOMER',
          deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null,
          type: 'document', mediaUrl: '/api/media/m11', mimeType: 'application/pdf', fileName: 'itinerary.pdf',
        }}
      />
    )
    const link = screen.getByRole('link', { name: /itinerary\.pdf/ })
    expect(link).toHaveAttribute('href', '/api/media/m11')
  })

  it('falls back to a bracketed type placeholder for a content-less, non-media message type', () => {
    render(
      <MessageBubble
        message={{
          id: 'm12', direction: 'INBOUND', content: null, channel: 'OFFICIAL', sentBy: 'CUSTOMER',
          deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null,
          type: 'location', mediaUrl: null, mimeType: null, fileName: null,
        }}
      />
    )
    expect(screen.getByText('[location]')).toBeInTheDocument()
  })

  it('shows a quoted preview of the message being replied to', () => {
    render(
      <MessageBubble
        message={{
          id: 'm13', direction: 'INBOUND', content: 'Iya benar, paket 3D2N', channel: 'OFFICIAL', sentBy: 'CUSTOMER',
          deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null,
          replyTo: { id: 'm_parent', content: 'Paketnya yang 3D2N kan?', type: 'text', sentBy: 'AGENT' },
        }}
      />
    )
    expect(screen.getByText('Paketnya yang 3D2N kan?')).toBeInTheDocument()
    expect(screen.getByText('Agen')).toBeInTheDocument()
    expect(screen.getByText('Iya benar, paket 3D2N')).toBeInTheDocument()
  })

  it('shows a bracketed type label in the quoted preview when the parent had no text content', () => {
    render(
      <MessageBubble
        message={{
          id: 'm14', direction: 'INBOUND', content: 'Ya itu', channel: 'OFFICIAL', sentBy: 'CUSTOMER',
          deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null,
          replyTo: { id: 'm_parent2', content: null, type: 'image', sentBy: 'CUSTOMER' },
        }}
      />
    )
    expect(screen.getByText('[image]')).toBeInTheDocument()
  })

  it('calls onReply with the message when the reply button is clicked', () => {
    const onReply = vi.fn()
    const message = {
      id: 'm15', direction: 'OUTBOUND' as const, content: 'Halo', channel: 'OFFICIAL', sentBy: 'AGENT',
      deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: null,
    }
    render(<MessageBubble message={message} onReply={onReply} />)

    fireEvent.click(menuItem('Balas pesan ini'))

    expect(onReply).toHaveBeenCalledWith(message)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('does not show a reply button when onReply is not provided', () => {
    render(
      <MessageBubble
        message={{
          id: 'm16', direction: 'OUTBOUND', content: 'Halo', channel: 'OFFICIAL', sentBy: 'AGENT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: null,
        }}
      />
    )
    expect(queryMenuItem('Balas pesan ini')).not.toBeInTheDocument()
  })

  it('does not show a reply button on a handoff log placeholder', () => {
    render(
      <MessageBubble
        message={{
          id: 'm17', direction: 'OUTBOUND', content: null, channel: 'OFFICIAL', sentBy: 'BOT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(),
          botTrace: { mode: 'handoff', reason: 'x' },
        }}
        onReply={() => {}}
      />
    )
    expect(screen.queryByRole('button', { name: 'Aksi pesan' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Balas pesan ini' })).not.toBeInTheDocument()
  })

  it('renders a sent carousel template with its cards, media, body, and buttons', () => {
    render(
      <MessageBubble
        message={{
          id: 'm18', direction: 'OUTBOUND', content: 'Halo, rekomendasi untuk Anda:', channel: 'OFFICIAL', sentBy: 'AGENT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: null, type: 'template',
          templatePayload: {
            templateName: 'katalog_paket',
            bodyText: 'Halo, rekomendasi untuk Anda:',
            cards: [
              {
                mediaType: 'IMAGE', mediaUrl: 'https://example.com/ijen.jpg', bodyText: 'Paket Ijen 3D2N',
                buttons: [{ type: 'URL', text: 'Lihat Detail', url: 'https://jvto.com/ijen' }],
              },
            ],
          },
        }}
      />
    )
    expect(screen.getByText('Halo, rekomendasi untuk Anda:')).toBeInTheDocument()
    expect(metaText().split(' · ')).toContain('Template')
    expect(screen.getByText('Paket Ijen 3D2N')).toBeInTheDocument()
    const img = screen.getByAltText('Paket Ijen 3D2N')
    expect(img).toHaveAttribute('src', 'https://example.com/ijen.jpg')
    const link = screen.getByRole('link', { name: 'Lihat Detail' })
    expect(link).toHaveAttribute('href', 'https://jvto.com/ijen')
  })

  it('renders a quick-reply button in a carousel card as inert text, not a link', () => {
    render(
      <MessageBubble
        message={{
          id: 'm19', direction: 'OUTBOUND', content: 'Halo', channel: 'OFFICIAL', sentBy: 'AGENT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: null, type: 'template',
          templatePayload: {
            templateName: 'katalog_paket',
            bodyText: 'Halo',
            cards: [{ mediaType: 'IMAGE', mediaUrl: 'https://example.com/x.jpg', bodyText: 'Kartu', buttons: [{ type: 'QUICK_REPLY', text: 'Pesan Sekarang' }] }],
          },
        }}
      />
    )
    expect(screen.getByText('Pesan Sekarang')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Pesan Sekarang' })).not.toBeInTheDocument()
  })

  it('does not show a Template badge or carousel row for a plain message', () => {
    render(
      <MessageBubble
        message={{
          id: 'm20', direction: 'OUTBOUND', content: 'Halo biasa', channel: 'OFFICIAL', sentBy: 'AGENT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: null,
        }}
      />
    )
    expect(screen.queryByText('Template')).not.toBeInTheDocument()
    expect(metaText().split(' · ')).not.toContain('Template')
  })

  it('shows the LTO countdown banner with the real per-send expiration time', () => {
    render(
      <MessageBubble
        message={{
          id: 'm_lto', direction: 'OUTBOUND', content: 'Nikmati diskon spesial!', channel: 'OFFICIAL', sentBy: 'AGENT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: null, type: 'template',
          templatePayload: {
            templateName: 'promo_akhir_tahun', bodyText: 'Nikmati diskon spesial!',
            limitedTimeOffer: { text: 'Diskon 25%', expirationTimeMs: new Date('2026-12-31T23:59:00').getTime() },
          },
        }}
      />
    )
    expect(screen.getByText(/Diskon 25%/)).toBeInTheDocument()
    expect(screen.getByText(/berakhir/)).toBeInTheDocument()
  })

  it('shows the coupon code chip with the real per-send code', () => {
    render(
      <MessageBubble
        message={{
          id: 'm_coupon', direction: 'OUTBOUND', content: 'Gunakan kode ini.', channel: 'OFFICIAL', sentBy: 'AGENT',
          deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: null, type: 'template',
          templatePayload: {
            templateName: 'kode_diskon', bodyText: 'Gunakan kode ini.',
            coupon: { buttonText: 'Salin Kode', code: 'PROMO25' },
          },
        }}
      />
    )
    expect(screen.getByText('PROMO25')).toBeInTheDocument()
    expect(screen.getByText('Salin Kode')).toBeInTheDocument()
  })

  it('does not show a popover when clicking a non-bot message', () => {
    render(
      <MessageBubble
        message={{
          id: 'm5',
          direction: 'OUTBOUND',
          content: 'Halo dari agen',
          channel: 'OFFICIAL',
          sentBy: 'AGENT',
          deliveryStatus: 'SENT',
          createdAt: new Date().toISOString(),
          botTrace: null,
        }}
      />
    )
    fireEvent.click(screen.getByText('Halo dari agen'))
    expect(screen.queryByText(/mode:/i)).not.toBeInTheDocument()
  })
})

describe('MessageBubble — Perbaiki', () => {
  const botReply = {
    id: 'msg_bot',
    direction: 'OUTBOUND' as const,
    content: 'Harga ATV Rp350.000.',
    channel: 'OFFICIAL',
    sentBy: 'BOT',
    deliveryStatus: 'SENT',
    createdAt: new Date().toISOString(),
    botTrace: { mode: 'faq', draft: 'Harga ATV Rp350.000.', sourceTopic: 'price' },
  }

  it('tombol Perbaiki di popover otak membuka dan menutup panel perbaikan', () => {
    render(<MessageBubble message={botReply} />)
    expect(screen.queryByText('panel perbaikan msg_bot')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Perbaiki jawaban bot')).not.toBeInTheDocument()

    fireEvent.click(menuItem('Lihat alasan bot'))
    fireEvent.click(screen.getByRole('button', { name: 'Perbaiki jawaban bot' }))
    expect(screen.getByText('panel perbaikan msg_bot')).toBeInTheDocument()
    expect(screen.queryByText(/sumber topik/i)).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('tutup panel'))
    expect(screen.queryByText('panel perbaikan msg_bot')).not.toBeInTheDocument()
  })

  it('tidak ada perbaikan bot di pesan agen maupun pelanggan', () => {
    const { unmount } = render(<MessageBubble message={{ ...botReply, sentBy: 'AGENT', botTrace: null }} />)
    expect(screen.queryByRole('button', { name: 'Perbaiki jawaban bot' })).not.toBeInTheDocument()
    expect(queryMenuItem('Tandai jawaban salah')).not.toBeInTheDocument()
    unmount()

    render(<MessageBubble message={{ ...botReply, direction: 'INBOUND', sentBy: 'CUSTOMER', botTrace: null }} />)
    expect(screen.queryByRole('button', { name: 'Perbaiki jawaban bot' })).not.toBeInTheDocument()
    expect(queryMenuItem('Tandai jawaban salah')).not.toBeInTheDocument()
  })

  it('menandai balasan bot yang punya gap knowledge di gelembung, baris meta, dan menu aksi', () => {
    const { container } = render(
      <MessageBubble
        message={{
          ...botReply,
          knowledgeGap: {
            id: 'gap_1',
            topic: 'vehicle',
            reason: 'reply_deferred_knowledge',
            messageText: 'Can we bring ten suitcases?',
            createdAt: '2026-09-13T02:01:00.000Z',
          },
        }}
      />
    )

    expect(container.querySelector('.m.gap')).toBeInTheDocument()
    expect(metaText()).toContain('Ada gap knowledge')
    openMenu()
    expect(screen.getByText('Gap knowledge')).toBeInTheDocument()
    expect(screen.getByText('Ada bagian jawaban yang belum punya knowledge')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Tandai jawaban salah' })).toBeInTheDocument()
  })

  it('keterangan gap menempel pada gelembung jawaban', () => {
    render(
      <MessageBubble
        message={{
          ...botReply,
          knowledgeGap: {
            id: 'gap_1',
            topic: 'vehicle',
            reason: 'reply_deferred_knowledge',
            messageText: 'Can we bring ten suitcases?',
            createdAt: '2026-09-13T02:01:00.000Z',
          },
        }}
      />
    )

    expect(screen.getByText('Harga ATV Rp350.000.').closest('.m')).toHaveAttribute(
      'title',
      'Ada bagian jawaban yang belum punya knowledge'
    )
  })

  it('"Tandai jawaban salah" di menu membuka panel perbaikan untuk jawaban itu', () => {
    render(
      <MessageBubble
        message={{
          ...botReply,
          knowledgeGap: {
            id: 'gap_1',
            topic: 'vehicle',
            reason: 'reply_deferred_knowledge',
            messageText: 'Can we bring ten suitcases?',
            createdAt: '2026-09-13T02:01:00.000Z',
          },
        }}
      />
    )

    expect(screen.queryByText('panel perbaikan msg_bot')).not.toBeInTheDocument()
    fireEvent.click(menuItem('Tandai jawaban salah'))

    expect(screen.getByText('panel perbaikan msg_bot')).toBeInTheDocument()
  })
})

describe('MessageBubble retry (Phase 6)', () => {
  const failed = {
    id: 'msg_failed',
    direction: 'OUTBOUND' as const,
    content: 'Halo',
    channel: 'UNOFFICIAL',
    sentBy: 'AGENT',
    deliveryStatus: 'FAILED',
    createdAt: new Date().toISOString(),
    botTrace: null,
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('re-queues the message when Kirim Ulang is pressed', async () => {
    // This button shipped with no onClick at all: it looked like a working recovery path and
    // did nothing.
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }) as Response)
    vi.stubGlobal('fetch', fetchMock)

    render(<MessageBubble message={failed} />)
    fireEvent.click(screen.getByLabelText('Kirim ulang'))

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/outbound-jobs/retry')
    expect(JSON.parse(init.body as string)).toEqual({ messageId: 'msg_failed' })
  })

  it('does not claim the message was sent — the worker broadcasts the real outcome', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }) as Response))

    render(<MessageBubble message={failed} />)
    fireEvent.click(screen.getByLabelText('Kirim ulang'))

    // The bubble is replaced from the `message.updated` event, not optimistically here.
    // Tahap 1C: kalimatnya "Gagal terkirim", bukan nama kolom database 'FAILED'.
    await waitFor(() => expect(screen.getByText('Gagal terkirim')).toBeInTheDocument())
  })

  it('surfaces a retry failure instead of failing silently', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ error: 'Pengiriman ini sedang diproses' }) }) as Response)
    )

    render(<MessageBubble message={failed} />)
    fireEvent.click(screen.getByLabelText('Kirim ulang'))

    await waitFor(() => expect(screen.getByText('Pengiriman ini sedang diproses')).toBeInTheDocument())
  })

  it('shows no retry control on a message that did not fail', () => {
    render(<MessageBubble message={{ ...failed, deliveryStatus: 'SENT' }} />)
    expect(screen.queryByLabelText('Kirim ulang')).toBeNull()
  })
})

// Tahap 1C. Status kirim harus terbaca tanpa menebak ikon, dan isi pesan harus dibedakan dari
// meta di sekitarnya oleh ukuran, bukan hanya oleh posisi.
describe('MessageBubble — status kirim yang terbaca', () => {
  const outbound = {
    id: 'm_status',
    direction: 'OUTBOUND' as const,
    content: 'Halo kak',
    channel: 'OFFICIAL',
    sentBy: 'AGENT',
    deliveryStatus: 'SENT',
    createdAt: new Date().toISOString(),
    botTrace: null,
  }

  it('menuliskan kata statusnya di baris meta, untuk ketiga keadaan berhasil', () => {
    const { rerender } = render(<MessageBubble message={outbound} />)
    expect(metaText().split(' · ')).toContain('Terkirim')

    rerender(<MessageBubble message={{ ...outbound, deliveryStatus: 'DELIVERED' }} />)
    expect(metaText().split(' · ')).toContain('Diterima')

    rerender(<MessageBubble message={{ ...outbound, deliveryStatus: 'READ' }} />)
    expect(metaText().split(' · ')).toContain('Dibaca')
  })

  it('mengakui pesan yang masih mengantre alih-alih tidak menampilkan status apa pun', () => {
    // Sebelumnya PENDING merender null: gelembungnya muncul tanpa satu pun tanda, tidak bisa
    // dibedakan dari pesan yang gagal diam-diam.
    render(<MessageBubble message={{ ...outbound, deliveryStatus: 'PENDING' }} />)
    expect(metaText().split(' · ')).toContain('Mengantre')
  })

  it('menyebut kegagalan dengan kalimat, bukan dengan nama kolom database', () => {
    render(<MessageBubble message={{ ...outbound, deliveryStatus: 'FAILED' }} />)

    expect(screen.getByText('Gagal terkirim')).toBeInTheDocument()
    expect(screen.queryByText('FAILED')).not.toBeInTheDocument()
    expect(metaText()).not.toContain('FAILED')
    expect(screen.getByLabelText('Kirim ulang')).toBeInTheDocument()
  })

  it('tidak menempelkan status kirim pada pesan masuk — kita tidak mengirimnya', () => {
    render(<MessageBubble message={{ ...outbound, direction: 'INBOUND', sentBy: 'CUSTOMER' }} />)

    expect(metaText().split(' · ')).not.toContain('Terkirim')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('memisahkan gelembung dengan warna dan garis, tanpa bayangan', () => {
    const { container, rerender } = render(<MessageBubble message={outbound} />)
    expect(container.innerHTML).not.toContain('shadow-sm')

    rerender(<MessageBubble message={{ ...outbound, direction: 'INBOUND', sentBy: 'CUSTOMER' }} />)
    expect(container.innerHTML).not.toContain('shadow-sm')
  })
})

describe('MessageBubble — label topik', () => {
  const inbound = {
    id: 'msg_in',
    direction: 'INBOUND' as const,
    content: 'Berapa harga paket Ijen?',
    channel: 'OFFICIAL',
    sentBy: 'CUSTOMER',
    deliveryStatus: 'DELIVERED',
    createdAt: new Date().toISOString(),
    botTrace: null,
  }
  const labels: TopicLabels = {
    topic: 'price',
    alsoTopics: ['payment'],
    job: 'J2',
    topicSource: 'llm',
    source: 'auto',
    at: '2026-09-11T08:00:00.000Z',
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('menampilkan chip topik utama, topik tambahan, dan intent', () => {
    render(<MessageBubble message={{ ...inbound, topicLabels: labels }} conversationId="conv_1" />)
    expect(screen.getByText('Harga')).toBeInTheDocument()
    expect(screen.getByText('Pembayaran')).toBeInTheDocument()
    expect(screen.getByText('Harga & nilai')).toBeInTheDocument()
    expect(screen.queryByText('perkiraan')).not.toBeInTheDocument()
    expect(queryMenuItem('Cek topik')).not.toBeInTheDocument()
  })

  it('menandai label hasil regex_fallback sebagai perkiraan', () => {
    render(<MessageBubble message={{ ...inbound, topicLabels: { ...labels, topicSource: 'regex_fallback' } }} conversationId="conv_1" />)
    expect(screen.getByText('perkiraan')).toBeInTheDocument()
  })

  it('tidak menampilkan chip di pesan keluar', () => {
    render(
      <MessageBubble
        message={{ ...inbound, direction: 'OUTBOUND', sentBy: 'AGENT', content: 'Halo', topicLabels: labels }}
        conversationId="conv_1"
      />
    )
    expect(screen.queryByText('Harga & nilai')).not.toBeInTheDocument()
    expect(queryMenuItem('Cek topik')).not.toBeInTheDocument()
  })

  it('menawarkan "Cek topik" untuk pesan masuk berteks tanpa label, lalu menampilkan chip hasilnya', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ topicLabels: labels }) }) as Response)
    vi.stubGlobal('fetch', fetchMock)

    render(<MessageBubble message={inbound} conversationId="conv_1" />)
    fireEvent.click(menuItem('Cek topik'))

    await waitFor(() => expect(screen.getByText('Harga & nilai')).toBeInTheDocument())
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/conversations/conv_1/messages/msg_in/topic-labels')
    expect(init.method).toBe('POST')
    expect(queryMenuItem('Cek topik')).not.toBeInTheDocument()
  })

  it('berganti ke status memuat selama pemeriksaan', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))

    render(<MessageBubble message={inbound} conversationId="conv_1" />)
    fireEvent.click(menuItem('Cek topik'))

    expect(menuItem('Memeriksa topik...')).toBeDisabled()
  })

  it('menampilkan galat di tempat bila pemeriksaan gagal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'Topik gagal diperiksa. Coba lagi sebentar lagi.' }) }) as Response)
    )

    render(<MessageBubble message={inbound} conversationId="conv_1" />)
    fireEvent.click(menuItem('Cek topik'))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Topik gagal diperiksa. Coba lagi sebentar lagi.'))
    expect(menuItem('Cek topik')).toBeEnabled()
  })

  it('tidak menawarkan "Cek topik" untuk pesan media tanpa teks, atau tanpa conversationId', () => {
    const { unmount } = render(
      <MessageBubble message={{ ...inbound, content: null, type: 'image', mediaUrl: '/api/media/msg_in' }} conversationId="conv_1" />
    )
    expect(queryMenuItem('Cek topik')).not.toBeInTheDocument()
    unmount()

    render(<MessageBubble message={inbound} />)
    expect(queryMenuItem('Cek topik')).not.toBeInTheDocument()
  })
})

describe('MessageBubble — autoOpenFix', () => {
  const botReply = {
    id: 'msg_bot',
    direction: 'OUTBOUND' as const,
    content: 'Harga ATV Rp350.000.',
    channel: 'OFFICIAL',
    sentBy: 'BOT',
    deliveryStatus: 'SENT',
    createdAt: new Date().toISOString(),
    botTrace: { mode: 'faq', draft: 'Harga ATV Rp350.000.', sourceTopic: 'price' },
  }

  it('membuka panel perbaikan sendiri saat diminta lewat autoOpenFix', () => {
    render(<MessageBubble message={botReply} autoOpenFix />)
    expect(screen.getByText('panel perbaikan msg_bot')).toBeInTheDocument()
  })

  it('autoOpenFix pada pesan bukan-bot tidak membuka apa pun', () => {
    render(<MessageBubble message={{ ...botReply, sentBy: 'AGENT', botTrace: null }} autoOpenFix />)
    expect(screen.queryByText('panel perbaikan msg_bot')).not.toBeInTheDocument()
  })
})

// Task 5: tombol "Minta usulan" dan integrasi MessageDraftCard.
describe('MessageBubble — draft jawaban bot', () => {
  const inboundText = {
    id: 'm_in',
    direction: 'INBOUND' as const,
    content: 'Berapa harga paket Ijen?',
    channel: 'OFFICIAL',
    sentBy: 'CUSTOMER',
    deliveryStatus: 'DELIVERED',
    createdAt: new Date().toISOString(),
    botTrace: null,
  }

  const draftView = {
    id: 'draft_1',
    sourceMessageId: 'm_in',
    text: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.',
    generatedText: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.',
    suggestions: [],
    mode: 'faq' as const,
    handoffReason: null,
    decision: { mode: 'faq', draft: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.', sourceTopic: 'price' },
    knowledgeGaps: [],
    generatedAt: new Date().toISOString(),
    generatedByName: null,
    editedAt: null,
    editedByName: null,
    sentAt: null,
    sentByName: null,
    sentMessageId: null,
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('menampilkan tombol Minta usulan hanya untuk pesan masuk berteks dengan conversationId, dan belum ada draft', () => {
    render(<MessageBubble message={inboundText} conversationId="conv_1" />)
    expect(menuItem('Minta usulan')).toBeEnabled()
  })

  it('tidak menampilkan tombol Minta usulan tanpa conversationId', () => {
    render(<MessageBubble message={inboundText} />)
    expect(queryMenuItem('Minta usulan')).not.toBeInTheDocument()
  })

  it('tidak menampilkan tombol Minta usulan pada pesan keluar', () => {
    render(
      <MessageBubble
        message={{ ...inboundText, direction: 'OUTBOUND', sentBy: 'AGENT' }}
        conversationId="conv_1"
      />
    )
    expect(queryMenuItem('Minta usulan')).not.toBeInTheDocument()
  })

  it('tidak menampilkan tombol Minta usulan pada pesan media tanpa teks', () => {
    render(
      <MessageBubble
        message={{ ...inboundText, content: null, type: 'image', mediaUrl: '/api/media/m_in' }}
        conversationId="conv_1"
      />
    )
    expect(queryMenuItem('Minta usulan')).not.toBeInTheDocument()
  })

  it('tidak menampilkan tombol Minta usulan pada pesan gambar BERKAPTION (ada teks tapi type bukan text)', () => {
    render(
      <MessageBubble
        message={{ ...inboundText, type: 'image', mediaUrl: '/api/media/m_in' }}
        conversationId="conv_1"
      />
    )
    expect(queryMenuItem('Minta usulan')).not.toBeInTheDocument()
  })

  it('tidak menampilkan tombol Minta usulan kalau draft sudah ada', () => {
    render(<MessageBubble message={{ ...inboundText, draft: draftView }} conversationId="conv_1" />)
    expect(queryMenuItem('Minta usulan')).not.toBeInTheDocument()
    expect(screen.getByText('Draft jawaban bot')).toBeInTheDocument()
  })

  it('menampilkan tombol tutup pada kartu draft dan meneruskan id pesan', () => {
    const onDismissDraft = vi.fn()
    render(
      <MessageBubble
        message={{ ...inboundText, draft: draftView }}
        conversationId="conv_1"
        onDismissDraft={onDismissDraft}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Tutup usulan' }))

    expect(onDismissDraft).toHaveBeenCalledWith('m_in')
  })

  it('menyembunyikan kartu draft ketika usulannya sudah ditampilkan di composer Suggest', () => {
    render(<MessageBubble message={{ ...inboundText, draft: draftView }} conversationId="conv_1" hideDraft />)
    expect(screen.queryByText('Draft jawaban bot')).not.toBeInTheDocument()
  })

  it('Minta usulan setelah kartu ditutup membuka draft lama tanpa generate ulang', () => {
    const onDraftChange = vi.fn()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(
      <MessageBubble
        message={{ ...inboundText, draft: draftView }}
        conversationId="conv_1"
        hideDraft
        onDraftChange={onDraftChange}
      />
    )

    fireEvent.click(menuItem('Minta usulan'))

    expect(onDraftChange).toHaveBeenCalledWith('m_in', draftView)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('generate: POST ke endpoint draft, lalu memanggil onDraftChange dengan draft yang dikembalikan', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => draftView }) as Response)
    vi.stubGlobal('fetch', fetchMock)
    const onDraftChange = vi.fn()

    render(<MessageBubble message={inboundText} conversationId="conv_1" onDraftChange={onDraftChange} />)
    fireEvent.click(menuItem('Minta usulan'))

    expect(screen.getByRole('status')).toHaveTextContent('Menyusun draft...')
    expect(menuItem('Menyusun draft...')).toBeDisabled()

    await waitFor(() => expect(onDraftChange).toHaveBeenCalledWith('m_in', draftView))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/conversations/conv_1/messages/m_in/draft')
    expect(init.method).toBe('POST')
  })

  // `&draft=1` dari "Balas" di antrean /summary.
  it('autoGenerateDraft memicu POST draft tepat sekali, juga setelah render ulang', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => draftView }) as Response)
    vi.stubGlobal('fetch', fetchMock)
    const onDraftChange = vi.fn()

    const { rerender } = render(
      <MessageBubble message={inboundText} conversationId="conv_1" autoGenerateDraft onDraftChange={onDraftChange} />
    )
    expect(menuItem('Menyusun draft...')).toBeDisabled()
    await waitFor(() => expect(onDraftChange).toHaveBeenCalledWith('m_in', draftView))

    // Render ulang dengan pesan yang sama (mis. tanda terima lewat SSE) dan juga dengan draft
    // yang dibuang dari state: tidak ada panggilan kedua.
    rerender(
      <MessageBubble
        message={{ ...inboundText, deliveryStatus: 'READ' }}
        conversationId="conv_1"
        autoGenerateDraft
        onDraftChange={onDraftChange}
      />
    )
    rerender(
      <MessageBubble message={{ ...inboundText, draft: draftView }} conversationId="conv_1" autoGenerateDraft onDraftChange={onDraftChange} />
    )
    rerender(
      <MessageBubble message={inboundText} conversationId="conv_1" autoGenerateDraft onDraftChange={onDraftChange} />
    )
    await waitFor(() => expect(menuItem('Minta usulan')).toBeEnabled())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/conversations/conv_1/messages/m_in/draft')
    expect(init.method).toBe('POST')
  })

  it('jalur otomatis mengirim { ifAbsent: true }; tombol manual tetap POST tanpa body', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => draftView }) as Response)
    vi.stubGlobal('fetch', fetchMock)

    const { unmount } = render(<MessageBubble message={inboundText} conversationId="conv_1" autoGenerateDraft />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [, autoInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(String(autoInit.body))).toEqual({ ifAbsent: true })
    unmount()

    render(<MessageBubble message={inboundText} conversationId="conv_1" />)
    fireEvent.click(menuItem('Minta usulan'))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const [, manualInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(manualInit.method).toBe('POST')
    expect(manualInit.body).toBeUndefined()
  })

  it('autoGenerateDraft tidak memicu apa pun kalau draft sudah ada', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(<MessageBubble message={{ ...inboundText, draft: draftView }} conversationId="conv_1" autoGenerateDraft />)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText('Draft jawaban bot')).toBeInTheDocument()
  })

  it('autoGenerateDraft tidak memicu apa pun pada pesan keluar', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(
      <MessageBubble
        message={{ ...inboundText, direction: 'OUTBOUND', sentBy: 'AGENT' }}
        conversationId="conv_1"
        autoGenerateDraft
      />
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('tanpa autoGenerateDraft tidak ada POST draft sampai tombolnya ditekan', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(<MessageBubble message={inboundText} conversationId="conv_1" />)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('tidak menampilkan alert ketika generate draft gagal', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'Gagal membuat draft' }) }) as Response)
    vi.stubGlobal('fetch', fetchMock)

    render(<MessageBubble message={inboundText} conversationId="conv_1" />)
    fireEvent.click(menuItem('Minta usulan'))

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Gagal membuat draft')).not.toBeInTheDocument()
  })

  it('pesan terkirim dari draft (fromDraft, sentBy AGENT) menampilkan badge "Dari draft bot" dan tombol alasan bot', () => {
    render(
      <MessageBubble
        message={{
          id: 'm_out',
          direction: 'OUTBOUND',
          content: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.',
          channel: 'OFFICIAL',
          sentBy: 'AGENT',
          deliveryStatus: 'SENT',
          createdAt: new Date().toISOString(),
          botTrace: { mode: 'faq', draft: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.', sourceTopic: 'price' },
          fromDraft: true,
        }}
      />
    )

    expect(metaText().split(' · ')).toContain('Dari draft bot')
    expect(menuItem('Lihat alasan bot')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Tandai jawaban salah' })).toBeInTheDocument()
  })

  it('pesan agen biasa (fromDraft tidak diset) tidak menampilkan badge "Dari draft bot" atau tombol alasan bot', () => {
    render(
      <MessageBubble
        message={{
          id: 'm_out2',
          direction: 'OUTBOUND',
          content: 'Halo, terima kasih sudah menghubungi kami.',
          channel: 'OFFICIAL',
          sentBy: 'AGENT',
          deliveryStatus: 'SENT',
          createdAt: new Date().toISOString(),
          botTrace: null,
        }}
      />
    )

    expect(metaText()).not.toContain('Dari draft bot')
    expect(queryMenuItem('Lihat alasan bot')).not.toBeInTheDocument()
  })

  it('tombol salin balasan bot tetap hanya untuk BOT, bukan untuk pesan fromDraft dari AGENT', () => {
    render(
      <MessageBubble
        message={{
          id: 'm_out3',
          direction: 'OUTBOUND',
          content: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.',
          channel: 'OFFICIAL',
          sentBy: 'AGENT',
          deliveryStatus: 'SENT',
          createdAt: new Date().toISOString(),
          botTrace: { mode: 'faq', draft: 'x', sourceTopic: 'price' },
          fromDraft: true,
        }}
      />
    )
    expect(queryMenuItem('Salin balasan bot')).not.toBeInTheDocument()
  })
})
