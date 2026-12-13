import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { ComposeBox, COMPOSER_PLACEHOLDER } from './ComposeBox'
import { formatIDR } from '@/lib/contact-format'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

// Template punya tombolnya sendiri di baris alat kotak tulis (di samping menu "Lampiran"
// yang berisi Foto & Video / Dokumen). Dicari lewat role button + nama persis, supaya tidak
// tertukar dengan kata "Template" lain di layar.
async function openTemplateMenu() {
  fireEvent.click(await screen.findByRole('button', { name: 'Template' }))
}

// The picker only ever shows the templates sendable on whichever channel is currently active
// (OFFICIAL templates vs QUICK_REPLY ones) -- there's no manual selector anymore (removed:
// channel sekarang murni ikut Settings.defaultChannel), so quick-reply tests seed it by
// having their own `/api/settings` mock answer 'UNOFFICIAL' instead of the 'OFFICIAL'
// fallback, then just wait for text that only renders once that seed has landed (`findBy*`
// already retries, so no separate "wait for channel" step is needed).

// Tombol "Aktifkan Bot untuk Chat Ini" / "Ambil Alih dari Bot" pindah ke header ThreadView --
// test-nya ikut pindah ke ThreadView.test.tsx. ComposeBox tidak lagi menampilkan status bot
// sama sekali (kalimatnya dianggap tidak perlu -- tombolnya di header sudah cukup jelas).

describe('ComposeBox suggestion composer', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'OFFICIAL' }) } as Response))
    )
  })

  it('menampilkan loading di input dan menonaktifkan kirim selama Suggest diproses', () => {
    render(
      <ComposeBox
        conversationId="conv_1"
        onSent={() => {}}
        replyMode="SUGGEST"
        onReplyModeChange={() => {}}
        suggestionLoading
      />
    )

    expect(screen.getByRole('status')).toHaveTextContent('Membuat saran…')
    expect(screen.getByRole('textbox', { name: 'Pesan' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Kirim' })).toBeDisabled()
  })

  it('membesarkan input mengikuti isi sampai tinggi maksimum', async () => {
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    const input = screen.getByRole('textbox', { name: 'Pesan' })
    Object.defineProperty(input, 'scrollHeight', { configurable: true, value: 120 })

    fireEvent.change(input, { target: { value: 'Balasan panjang\nbaris kedua\nbaris ketiga' } })

    await waitFor(() => expect(input).toHaveStyle({ height: '120px', overflowY: 'hidden' }))
    Object.defineProperty(input, 'scrollHeight', { configurable: true, value: 220 })
    fireEvent.change(input, { target: { value: 'Balasan panjang\nbaris kedua\nbaris ketiga\nbaris keempat' } })
    await waitFor(() => expect(input).toHaveStyle({ height: '160px', overflowY: 'auto' }))
  })
})

describe('ComposeBox quick replies', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates')
          return Promise.resolve({
            ok: true,
            json: async () => [
              { id: 'tpl_1', name: 'Cara Booking', type: 'QUICK_REPLY', category: 'Cara Booking', body: 'Ikuti panduan booking di link ini...' },
            ],
          })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
      })
    )
  })

  it('fills the text input when a quick reply is selected', async () => {
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('Cara Booking'))
    await waitFor(() => {
      expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveValue('Ikuti panduan booking di link ini...')
    })
  })

  it('closes the picker after a template is selected', async () => {
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('Cara Booking'))
    // The template's name (its picker button label) only ever lives in the picker itself --
    // unlike its body text, which the message textarea now also legitimately carries as its
    // own value after selection, so checking for the name is what actually proves the picker
    // closed rather than merely that its own content changed.
    await waitFor(() => {
      expect(screen.queryByText('Cara Booking')).not.toBeInTheDocument()
    })
  })

  it('groups templates by category, only on the Unofficial channel', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates')
          return Promise.resolve({
            ok: true,
            json: async () => [
              { id: 'tpl_1', name: 'Cara Booking', type: 'QUICK_REPLY', category: 'Panduan', body: 'Ikuti panduan booking...' },
              { id: 'tpl_2', name: 'Harga Paket', type: 'QUICK_REPLY', category: 'Paket & Harga', body: 'Berikut harga paket kami...' },
              { id: 'tpl_official', name: 'booking_confirmation', type: 'OFFICIAL', category: 'UTILITY', body: 'Booking Anda dikonfirmasi.' },
            ],
          })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await openTemplateMenu()

    expect(await screen.findByRole('heading', { name: /panduan/i })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /paket & harga/i })).toBeInTheDocument()
    expect(screen.getByText('Cara Booking')).toBeInTheDocument()
    expect(screen.getByText('Harga Paket')).toBeInTheDocument()
    expect(screen.queryByText('booking_confirmation')).not.toBeInTheDocument()
  })

  it('shows an inline error and does not open the picker when the templates request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates') return Promise.resolve({ ok: false, json: async () => ({ error: 'Internal error' }) })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()

    expect(await screen.findByText('Gagal memuat template')).toBeInTheDocument()
    expect(screen.queryByText('Belum ada balasan cepat.')).not.toBeInTheDocument()
  })

  it('shows an inline error when the templates request throws (network failure)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates') return Promise.reject(new Error('Network error'))
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()

    expect(await screen.findByText('Gagal memuat template')).toBeInTheDocument()
  })

  it('shows the empty state when there are no quick-reply templates', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates') return Promise.resolve({ ok: true, json: async () => [] })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()

    expect(await screen.findByText('Belum ada balasan cepat.')).toBeInTheDocument()
  })
})

describe('ComposeBox quick reply variables', () => {
  function mockFetch(templates: unknown[]) {
    return vi.fn((url: string) => {
      if (url === '/api/templates') return Promise.resolve({ ok: true, json: async () => templates })
      return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
    })
  }

  const varQuickReply = {
    id: 'tpl_qr_var',
    name: 'Konfirmasi Booking',
    type: 'QUICK_REPLY',
    category: null,
    body: 'Halo {{1}}, paket {{2}} sudah dikonfirmasi.',
  }

  it('opens a parameter form instead of pasting immediately when the body has {{n}} placeholders', async () => {
    vi.stubGlobal('fetch', mockFetch([varQuickReply]))
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await openTemplateMenu()

    fireEvent.click(await screen.findByText('Konfirmasi Booking'))

    expect(await screen.findByText('Balasan Cepat: Konfirmasi Booking')).toBeInTheDocument()
    expect(screen.getByLabelText('{{1}}')).toBeInTheDocument()
    expect(screen.getByLabelText('{{2}}')).toBeInTheDocument()
    expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveValue('')
  })

  it('interpolates the filled values into the text input on Gunakan Balasan', async () => {
    vi.stubGlobal('fetch', mockFetch([varQuickReply]))
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('Konfirmasi Booking'))

    fireEvent.change(await screen.findByLabelText('{{1}}'), { target: { value: 'Bruno' } })
    fireEvent.change(screen.getByLabelText('{{2}}'), { target: { value: 'Ijen 3D2N' } })
    fireEvent.click(screen.getByText('Gunakan Balasan'))

    await waitFor(() => {
      expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveValue('Halo Bruno, paket Ijen 3D2N sudah dikonfirmasi.')
    })
    expect(screen.queryByText('Balasan Cepat: Konfirmasi Booking')).not.toBeInTheDocument()
  })

  it('closes the param form and returns to the list on Batal, without touching the text input', async () => {
    vi.stubGlobal('fetch', mockFetch([varQuickReply]))
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('Konfirmasi Booking'))

    fireEvent.click(screen.getByText('Batal'))

    expect(screen.queryByText('Balasan Cepat: Konfirmasi Booking')).not.toBeInTheDocument()
    expect(screen.getByText('Konfirmasi Booking')).toBeInTheDocument()
    expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveValue('')
  })

  it('reuses the same distinct-placeholder number when {{n}} repeats in the body', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch([{ ...varQuickReply, body: 'Halo {{1}}, apakah benar {{1}}?' }])
    )
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('Konfirmasi Booking'))

    expect(screen.getAllByLabelText('{{1}}')).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('{{1}}'), { target: { value: 'Bruno' } })
    fireEvent.click(screen.getByText('Gunakan Balasan'))

    await waitFor(() => {
      expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveValue('Halo Bruno, apakah benar Bruno?')
    })
  })
})

describe('ComposeBox variable-from-data picker', () => {
  const contactName = 'Bruno Figarola'
  const bookingData = { financial: { balance: 350000 } }
  const balanceValue = formatIDR(350000)

  it('offers no picker at all when there is no variable data for this conversation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates')
          return Promise.resolve({ ok: true, json: async () => [{ id: 'tpl_qr_var', name: 'Konfirmasi', type: 'QUICK_REPLY', category: null, body: 'Halo {{1}}.' }] })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('Konfirmasi'))

    expect(screen.queryByLabelText('Isi dari data booking/kontak')).not.toBeInTheDocument()
  })

  it('fills an OFFICIAL template variable from the picked data field', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates')
          return Promise.resolve({
            ok: true,
            json: async () => [{ id: 'tpl_param', name: 'booking_confirmation', type: 'OFFICIAL', category: null, body: 'Halo {{1}}.', metaStatus: 'APPROVED', format: 'TEXT', variables: ['nama'] }],
          })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'OFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" contactName={contactName} bookingData={bookingData} onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('booking_confirmation'))

    const pickers = await screen.findAllByLabelText('Isi dari data booking/kontak')
    fireEvent.change(pickers[0], { target: { value: 'Bruno Figarola' } })

    expect(screen.getByLabelText('nama')).toHaveValue('Bruno Figarola')
  })

  it('fills a quick-reply variable from the picked data field', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates')
          return Promise.resolve({ ok: true, json: async () => [{ id: 'tpl_qr_var', name: 'Konfirmasi', type: 'QUICK_REPLY', category: null, body: 'Sisa tagihan Anda {{1}}.' }] })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" contactName={contactName} bookingData={bookingData} onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('Konfirmasi'))

    const picker = await screen.findByLabelText('Isi dari data booking/kontak')
    fireEvent.change(picker, { target: { value: balanceValue } })

    expect(screen.getByLabelText('{{1}}')).toHaveValue(balanceValue)
  })
})

describe('ComposeBox variable bindings (auto-resolved at selection time)', () => {
  const contactName = 'Bruno Figarola'
  const bookingData = { package: 'Ijen Blue Fire Trekking', financial: { balance: 350000 } }
  const balanceValue = formatIDR(350000)

  it('pre-fills a bound OFFICIAL variable from this conversation’s data, with no manual pick needed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates')
          return Promise.resolve({
            ok: true,
            json: async () => [
              {
                id: 'tpl_param',
                name: 'booking_confirmation',
                type: 'OFFICIAL',
                category: null,
                body: 'Paket {{1}}, sisa {{2}}.',
                metaStatus: 'APPROVED',
                format: 'TEXT',
                variables: ['paket', 'sisa'],
                variableBindings: { '1': 'package', '2': 'financialBalance' },
              },
            ],
          })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'OFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" contactName={contactName} bookingData={bookingData} onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('booking_confirmation'))

    expect(await screen.findByLabelText('paket')).toHaveValue('Ijen Blue Fire Trekking')
    expect(screen.getByLabelText('sisa')).toHaveValue(balanceValue)
  })

  it('leaves an unbound variable blank even when other variables on the same template are bound', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates')
          return Promise.resolve({
            ok: true,
            json: async () => [
              {
                id: 'tpl_param',
                name: 'booking_confirmation',
                type: 'OFFICIAL',
                category: null,
                body: 'Paket {{1}}, catatan {{2}}.',
                metaStatus: 'APPROVED',
                format: 'TEXT',
                variables: ['paket', 'catatan'],
                variableBindings: { '1': 'package' },
              },
            ],
          })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'OFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" contactName={contactName} bookingData={bookingData} onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('booking_confirmation'))

    expect(await screen.findByLabelText('paket')).toHaveValue('Ijen Blue Fire Trekking')
    expect(screen.getByLabelText('catatan')).toHaveValue('')
  })

  it('pre-fills a bound quick-reply variable automatically on selection, before Gunakan Balasan is even clicked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates')
          return Promise.resolve({
            ok: true,
            json: async () => [
              { id: 'tpl_qr', name: 'Konfirmasi', type: 'QUICK_REPLY', category: null, body: 'Sisa tagihan Anda {{1}}.', variableBindings: { '1': 'financialBalance' } },
            ],
          })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" contactName={contactName} bookingData={bookingData} onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('Konfirmasi'))

    expect(await screen.findByLabelText('{{1}}')).toHaveValue(balanceValue)

    fireEvent.click(screen.getByText('Gunakan Balasan'))
    await waitFor(() => {
      expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveValue(`Sisa tagihan Anda ${balanceValue}.`)
    })
  })

  it('leaves the field blank when the bound key has no data for this conversation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/templates')
          return Promise.resolve({
            ok: true,
            json: async () => [
              { id: 'tpl_qr', name: 'Konfirmasi', type: 'QUICK_REPLY', category: null, body: 'Sopir Anda: {{1}}.', variableBindings: { '1': 'driver:1' } },
            ],
          })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL' }) })
      })
    )
    render(<ComposeBox conversationId="conv_1" contactName={contactName} bookingData={bookingData} onSent={() => {}} />)
    await openTemplateMenu()
    fireEvent.click(await screen.findByText('Konfirmasi'))

    expect(await screen.findByLabelText('{{1}}')).toHaveValue('')
  })
})

// A half-written reply to a live customer only exists in this input. `send()` used to read
// any /api/send response as if it were a Message: on a 401 or 500 it appended a bubble with
// `id: undefined` and an empty delivery badge, then cleared the box — destroying what the
// agent had actually typed.
describe('ComposeBox send failures', () => {
  const TYPED = 'Halo kak, untuk tanggal 12 masih tersedia ya'

  function mockSend(sendResponse: unknown) {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/send') {
          return typeof sendResponse === 'function'
            ? (sendResponse as () => unknown)()
            : Promise.resolve(sendResponse)
        }
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'OFFICIAL' }) })
      })
    )
  }

  async function type(text: string) {
    const input = await screen.findByLabelText('Pesan')
    fireEvent.change(input, { target: { value: text } })
    return input
  }

  it('keeps the typed message, shows an error, and does not call onSent when the send fails', async () => {
    mockSend({ ok: false, status: 500, json: async () => ({ error: 'Internal error' }) })
    const onSent = vi.fn()

    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)
    const input = await type(TYPED)
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    expect(await screen.findByText('Gagal mengirim pesan — coba lagi')).toBeInTheDocument()
    expect(input).toHaveValue(TYPED)
    expect(onSent).not.toHaveBeenCalled()
  })

  it('tells the agent their session expired on a 401, and still keeps the draft', async () => {
    mockSend({ ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) })
    const onSent = vi.fn()

    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)
    const input = await type(TYPED)
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    expect(await screen.findByText('Sesi berakhir — masuk kembali lalu kirim ulang')).toBeInTheDocument()
    expect(input).toHaveValue(TYPED)
    expect(onSent).not.toHaveBeenCalled()
  })

  it('keeps the draft when the send request itself rejects (network failure)', async () => {
    mockSend(() => Promise.reject(new Error('Network error')))
    const onSent = vi.fn()

    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)
    const input = await type(TYPED)
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    expect(await screen.findByText('Gagal mengirim pesan — coba lagi')).toBeInTheDocument()
    expect(input).toHaveValue(TYPED)
    expect(onSent).not.toHaveBeenCalled()
  })

  it('re-enables the Kirim button after a failure so the agent can retry the same text', async () => {
    mockSend({ ok: false, status: 500, json: async () => ({ error: 'Internal error' }) })

    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await type(TYPED)
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    await screen.findByText('Gagal mengirim pesan — coba lagi')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Kirim' })).not.toBeDisabled())
  })

  it('still clears the input and reports the message on a successful send', async () => {
    mockSend({ ok: true, status: 200, json: async () => ({ id: 'msg_1', deliveryStatus: 'SENT' }) })
    const onSent = vi.fn()

    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)
    const input = await type(TYPED)
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    await waitFor(() =>
      expect(onSent).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'msg_1', content: TYPED, deliveryStatus: 'SENT', sentBy: 'AGENT' })
      )
    )
    await waitFor(() => expect(input).toHaveValue(''))
    expect(screen.queryByText('Gagal mengirim pesan — coba lagi')).not.toBeInTheDocument()
  })

  it('sends on a plain Enter keypress, same as clicking Kirim', async () => {
    mockSend({ ok: true, status: 200, json: async () => ({ id: 'msg_1', deliveryStatus: 'SENT' }) })
    const onSent = vi.fn()

    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)
    const input = await type(TYPED)
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(onSent).toHaveBeenCalledWith(expect.objectContaining({ content: TYPED })))
  })

  // Enter alone is the only combination that sends -- every modifier variant instead falls
  // through to the textarea's own default behavior (insert a newline), so a longer message
  // can actually be composed across multiple lines before it's sent.
  it.each([
    ['Shift+Enter', { key: 'Enter', shiftKey: true }],
    ['Ctrl+Enter', { key: 'Enter', ctrlKey: true }],
    ['Cmd+Enter', { key: 'Enter', metaKey: true }],
  ])('does not send on %s -- lets the textarea insert a newline instead', async (_label, keyEvent) => {
    mockSend({ ok: true, status: 200, json: async () => ({ id: 'msg_1', deliveryStatus: 'SENT' }) })
    const onSent = vi.fn()

    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)
    const input = await type(TYPED)
    fireEvent.keyDown(input, keyEvent)

    expect(onSent).not.toHaveBeenCalled()
    expect(input).toHaveValue(TYPED)
  })

  it('clears a previous send error once a retry succeeds', async () => {
    let ok = false
    mockSend(() =>
      Promise.resolve(
        ok
          ? { ok: true, status: 200, json: async () => ({ id: 'msg_1', deliveryStatus: 'SENT' }) }
          : { ok: false, status: 500, json: async () => ({ error: 'Internal error' }) }
      )
    )

    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    await type(TYPED)
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))
    await screen.findByText('Gagal mengirim pesan — coba lagi')

    ok = true
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    await waitFor(() => expect(screen.queryByText('Gagal mengirim pesan — coba lagi')).not.toBeInTheDocument())
  })
})

describe('ComposeBox attachments', () => {
  function mockFetch(routes: { uploads?: unknown; send?: unknown } = {}) {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/uploads') {
          const r = routes.uploads ?? { ok: true, json: async () => ({ url: 'https://x.test/uploads/f.jpg', type: 'image', mimeType: 'image/jpeg', fileName: 'foto.jpg' }) }
          return typeof r === 'function' ? (r as () => unknown)() : Promise.resolve(r)
        }
        if (url === '/api/send') {
          const r = routes.send ?? { ok: true, status: 200, json: async () => ({ id: 'msg_1', deliveryStatus: 'SENT' }) }
          return typeof r === 'function' ? (r as () => unknown)() : Promise.resolve(r)
        }
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'OFFICIAL' }) })
      })
    )
  }

  function selectFile(file: File) {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [file] } })
  }

  it('uploads a selected file and shows an attachment preview chip with its filename', async () => {
    mockFetch()
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    selectFile(new File(['x'], 'foto.jpg', { type: 'image/jpeg' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/uploads', expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByAltText(/foto\.jpg/)).toBeInTheDocument()
  })

  it('sends a media-only message (no caption) with the uploaded attachment', async () => {
    mockFetch()
    const onSent = vi.fn()
    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)

    selectFile(new File(['x'], 'foto.jpg', { type: 'image/jpeg' }))
    await screen.findByAltText(/foto\.jpg/)

    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/send', expect.objectContaining({ method: 'POST' })))
    const [, options] = vi.mocked(fetch).mock.calls.find(([url]) => url === '/api/send')!
    expect(JSON.parse((options as RequestInit).body as string)).toEqual(
      expect.objectContaining({
        media: { url: 'https://x.test/uploads/f.jpg', type: 'image', mimeType: 'image/jpeg', fileName: 'foto.jpg' },
      })
    )
    await waitFor(() => expect(onSent).toHaveBeenCalledWith(expect.objectContaining({ mediaUrl: 'https://x.test/uploads/f.jpg', type: 'image' })))
  })

  it('removes the staged attachment when its cancel button is clicked, without sending media', async () => {
    mockFetch()
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    selectFile(new File(['x'], 'foto.jpg', { type: 'image/jpeg' }))
    await screen.findByAltText(/foto\.jpg/)

    fireEvent.click(screen.getByLabelText('Batalkan lampiran'))

    expect(screen.queryByText(/foto\.jpg/)).not.toBeInTheDocument()
  })

  it('shows an error and stages nothing when the upload itself fails', async () => {
    mockFetch({ uploads: { ok: false, json: async () => ({ error: 'Ukuran file melebihi batas 5MB untuk image' }) } })
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    selectFile(new File(['x'], 'foto.jpg', { type: 'image/jpeg' }))

    expect(await screen.findByText('Ukuran file melebihi batas 5MB untuk image')).toBeInTheDocument()
    expect(screen.queryByText(/foto\.jpg/)).not.toBeInTheDocument()
  })
})

// ComposeBox always puts an explicit `channel` in its /api/send body, seeded from
// Settings.defaultChannel -- there's no manual selector anymore (removed: satu jalur kirim
// per organisasi, bukan pilihan per pesan), so this is observed purely through what actually
// lands in the /api/send request, not through a Channel <select> that no longer exists.
describe('ComposeBox default channel from Settings', () => {
  function mockSettings(response: unknown) {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/settings')
          return typeof response === 'function' ? (response as () => unknown)() : Promise.resolve(response)
        return Promise.resolve({ ok: true, json: async () => ({ id: 'm1', deliveryStatus: 'SENT' }) })
      })
    )
  }

  async function sendAndCaptureChannel() {
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    fireEvent.change(await screen.findByLabelText('Pesan'), { target: { value: 'Halo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/settings'))
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/send')).toBe(true)
    )
    const sendCall = vi.mocked(fetch).mock.calls.find(([url]) => url === '/api/send')!
    return JSON.parse((sendCall[1] as RequestInit).body as string).channel
  }

  it('sends on Settings.defaultChannel when it is UNOFFICIAL', async () => {
    mockSettings({ ok: true, json: async () => ({ defaultChannel: 'UNOFFICIAL', botAutoReplyAll: true }) })
    expect(await sendAndCaptureChannel()).toBe('UNOFFICIAL')
  })

  it('sends on Settings.defaultChannel when it is OFFICIAL', async () => {
    mockSettings({ ok: true, json: async () => ({ defaultChannel: 'OFFICIAL', botAutoReplyAll: true }) })
    expect(await sendAndCaptureChannel()).toBe('OFFICIAL')
  })

  it('falls back to OFFICIAL when the settings request is not ok', async () => {
    mockSettings({ ok: false, json: async () => ({ error: 'Internal error' }) })
    expect(await sendAndCaptureChannel()).toBe('OFFICIAL')
  })

  it('falls back to OFFICIAL when the settings request throws', async () => {
    mockSettings(() => Promise.reject(new Error('Network error')))
    expect(await sendAndCaptureChannel()).toBe('OFFICIAL')
  })

  it('falls back to OFFICIAL when defaultChannel is missing or unrecognised', async () => {
    mockSettings({ ok: true, json: async () => ({ botAutoReplyAll: true }) })
    expect(await sendAndCaptureChannel()).toBe('OFFICIAL')
  })
})

describe('ComposeBox reply preview', () => {
  const replyingTo = {
    id: 'm_parent', direction: 'INBOUND' as const, content: 'Paketnya yang 3D2N kan?', channel: 'OFFICIAL',
    sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null,
  }

  it('shows the quoted preview bar when replyingTo is set', () => {
    render(
      <ComposeBox
        conversationId="conv_1"
        replyingTo={replyingTo}
        onCancelReply={() => {}}
        onSent={() => {}}
      />
    )
    expect(screen.getByText('Membalas Pelanggan')).toBeInTheDocument()
    expect(screen.getByText('Paketnya yang 3D2N kan?')).toBeInTheDocument()
  })

  it('does not show the preview bar when replyingTo is null', () => {
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)
    expect(screen.queryByText(/^Membalas /)).not.toBeInTheDocument()
  })

  it('calls onCancelReply when the cancel button is clicked', () => {
    const onCancelReply = vi.fn()
    render(
      <ComposeBox
        conversationId="conv_1"
        replyingTo={replyingTo}
        onCancelReply={onCancelReply}
        onSent={() => {}}
      />
    )
    fireEvent.click(screen.getByLabelText('Batalkan balasan'))
    expect(onCancelReply).toHaveBeenCalled()
  })

  it('sends replyToId in the /api/send body and includes replyTo in the sent message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/send') return Promise.resolve({ ok: true, json: async () => ({ id: 'msg_1', deliveryStatus: 'SENT' }) })
        return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'OFFICIAL' }) })
      })
    )
    const onSent = vi.fn()

    render(
      <ComposeBox
        conversationId="conv_1"
        replyingTo={replyingTo}
        onCancelReply={() => {}}
        onSent={onSent}
      />
    )
    fireEvent.change(await screen.findByLabelText('Pesan'), { target: { value: 'Iya benar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/send',
        expect.objectContaining({ body: JSON.stringify({ conversationId: 'conv_1', text: 'Iya benar', channel: 'OFFICIAL', replyToId: 'm_parent' }) })
      )
    )
    await waitFor(() =>
      expect(onSent).toHaveBeenCalledWith(
        expect.objectContaining({ replyTo: { id: 'm_parent', content: 'Paketnya yang 3D2N kan?', type: 'text', sentBy: 'CUSTOMER' } })
      )
    )
  })
})

describe('ComposeBox official template dispatch', () => {
  const quickReply = { id: 'tpl_qr', name: 'Cara Booking', type: 'QUICK_REPLY', category: 'Cara Booking', body: 'Ikuti panduan booking...', metaStatus: 'NOT_APPLICABLE', format: 'TEXT', variables: null }
  const simpleOfficial = { id: 'tpl_simple', name: 'sapaan', type: 'OFFICIAL', category: null, body: 'Halo, ada yang bisa dibantu?', metaStatus: 'APPROVED', format: 'TEXT', variables: [] }
  const paramOfficial = { id: 'tpl_param', name: 'booking_confirmation', type: 'OFFICIAL', category: null, body: 'Halo {{1}}, paket {{2}} dikonfirmasi.', metaStatus: 'APPROVED', format: 'TEXT', variables: ['nama', 'paket'] }
  const pendingOfficial = { id: 'tpl_pending', name: 'belum_disetujui', type: 'OFFICIAL', category: null, body: 'x', metaStatus: 'PENDING', format: 'TEXT', variables: [] }

  function mockFetch(templates: unknown[], sendResponse?: unknown) {
    return vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/templates') return Promise.resolve({ ok: true, json: async () => templates })
      if (url === '/api/send/template') {
        return Promise.resolve(
          sendResponse ?? { ok: true, json: async () => ({ id: 'msg_1', deliveryStatus: 'SENT', content: 'Halo, ada yang bisa dibantu?', templatePayload: { templateName: 'sapaan', bodyText: 'Halo, ada yang bisa dibantu?' } }) }
        )
      }
      return Promise.resolve({ ok: true, json: async () => ({ defaultChannel: 'OFFICIAL' }) })
    })
  }

  it('only lists APPROVED official templates, not PENDING ones', async () => {
    vi.stubGlobal('fetch', mockFetch([quickReply, simpleOfficial, pendingOfficial]))
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()

    expect(await screen.findByText('sapaan')).toBeInTheDocument()
    expect(screen.queryByText('belum_disetujui')).not.toBeInTheDocument()
  })

  it('sends a variable-less official template immediately on click', async () => {
    const fetchMock = mockFetch([simpleOfficial])
    vi.stubGlobal('fetch', fetchMock)
    const onSent = vi.fn()
    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)

    await openTemplateMenu()
    fireEvent.click(await screen.findByText('sapaan'))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/send/template',
        expect.objectContaining({ body: JSON.stringify({ conversationId: 'conv_1', templateId: 'tpl_simple', bodyParams: [] }) })
      )
    )
    await waitFor(() =>
      expect(onSent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'template', content: 'Halo, ada yang bisa dibantu?', channel: 'OFFICIAL' })
      )
    )
  })

  it('opens a parameter form for a template with variables instead of sending immediately', async () => {
    vi.stubGlobal('fetch', mockFetch([paramOfficial]))
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()
    fireEvent.click(await screen.findByText('booking_confirmation'))

    expect(await screen.findByText('Kirim Template: booking_confirmation')).toBeInTheDocument()
    expect(screen.getByLabelText('nama')).toBeInTheDocument()
    expect(screen.getByLabelText('paket')).toBeInTheDocument()
  })

  it('sends the filled-in parameters in order when the form is submitted', async () => {
    const fetchMock = mockFetch([paramOfficial])
    vi.stubGlobal('fetch', fetchMock)
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()
    fireEvent.click(await screen.findByText('booking_confirmation'))
    fireEvent.change(await screen.findByLabelText('nama'), { target: { value: 'Bruno' } })
    fireEvent.change(screen.getByLabelText('paket'), { target: { value: 'Ijen 3D2N' } })
    fireEvent.click(screen.getByText('Kirim Template'))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/send/template',
        expect.objectContaining({ body: JSON.stringify({ conversationId: 'conv_1', templateId: 'tpl_param', bodyParams: ['Bruno', 'Ijen 3D2N'] }) })
      )
    )
  })

  it('closes the param form and returns to the list on Batal', async () => {
    vi.stubGlobal('fetch', mockFetch([paramOfficial]))
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()
    fireEvent.click(await screen.findByText('booking_confirmation'))
    expect(await screen.findByText('Kirim Template: booking_confirmation')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Batal'))

    expect(screen.queryByText('Kirim Template: booking_confirmation')).not.toBeInTheDocument()
    expect(screen.getByText('booking_confirmation')).toBeInTheDocument()
  })

  it('shows an inline error and does not call onSent when the template send fails', async () => {
    const fetchMock = mockFetch([simpleOfficial], { ok: false, json: async () => ({ error: 'Template belum disetujui Meta' }) })
    vi.stubGlobal('fetch', fetchMock)
    const onSent = vi.fn()
    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)

    await openTemplateMenu()
    fireEvent.click(await screen.findByText('sapaan'))

    expect(await screen.findByText('Template belum disetujui Meta')).toBeInTheDocument()
    expect(onSent).not.toHaveBeenCalled()
  })

  const ltoOfficial = { id: 'tpl_lto', name: 'promo_akhir_tahun', type: 'OFFICIAL', category: null, body: 'Nikmati diskon spesial!', metaStatus: 'APPROVED', format: 'LTO', variables: [] }
  const couponOfficial = { id: 'tpl_coupon', name: 'kode_diskon', type: 'OFFICIAL', category: null, body: 'Gunakan kode ini.', metaStatus: 'APPROVED', format: 'COUPON', variables: [] }

  it('opens the param form for an LTO template even with zero body variables, and requires an expiration', async () => {
    vi.stubGlobal('fetch', mockFetch([ltoOfficial]))
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()
    fireEvent.click(await screen.findByText('promo_akhir_tahun'))

    expect(await screen.findByText('Kirim Template: promo_akhir_tahun')).toBeInTheDocument()
    expect(screen.getByLabelText('Waktu kadaluarsa penawaran')).toBeInTheDocument()
    expect(screen.getByText('Kirim Template')).toBeDisabled()
  })

  it('sends an LTO template with the expiration converted to epoch milliseconds', async () => {
    const fetchMock = mockFetch([ltoOfficial])
    vi.stubGlobal('fetch', fetchMock)
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()
    fireEvent.click(await screen.findByText('promo_akhir_tahun'))
    fireEvent.change(await screen.findByLabelText('Waktu kadaluarsa penawaran'), { target: { value: '2026-12-31T23:59' } })
    fireEvent.click(screen.getByText('Kirim Template'))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/send/template', expect.anything()))
    const [, options] = fetchMock.mock.calls.find(([url]) => url === '/api/send/template')!
    const payload = JSON.parse((options as RequestInit).body as string)
    expect(payload.templateId).toBe('tpl_lto')
    expect(payload.expirationTimeMs).toBe(new Date('2026-12-31T23:59').getTime())
  })

  it('opens the param form for a COUPON template even with zero body variables, and requires a code', async () => {
    vi.stubGlobal('fetch', mockFetch([couponOfficial]))
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()
    fireEvent.click(await screen.findByText('kode_diskon'))

    expect(await screen.findByText('Kirim Template: kode_diskon')).toBeInTheDocument()
    expect(screen.getByLabelText('Kode kupon')).toBeInTheDocument()
    expect(screen.getByText('Kirim Template')).toBeDisabled()
  })

  it('sends a COUPON template with the real code the agent typed', async () => {
    const fetchMock = mockFetch([couponOfficial])
    vi.stubGlobal('fetch', fetchMock)
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    await openTemplateMenu()
    fireEvent.click(await screen.findByText('kode_diskon'))
    fireEvent.change(await screen.findByLabelText('Kode kupon'), { target: { value: 'PROMO25' } })
    fireEvent.click(screen.getByText('Kirim Template'))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/send/template', expect.anything()))
    const [, options] = fetchMock.mock.calls.find(([url]) => url === '/api/send/template')!
    const payload = JSON.parse((options as RequestInit).body as string)
    expect(payload.templateId).toBe('tpl_coupon')
    expect(payload.couponCode).toBe('PROMO25')
  })
})

describe('ComposeBox — test room (isTest)', () => {
  it('hides the attach menu and shows the customer-typing placeholder', () => {
    render(<ComposeBox conversationId="conv_test" isTest={true} onSent={() => {}} />)

    expect(screen.queryByRole('button', { name: 'Template' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Lampiran' })).not.toBeInTheDocument()
    expect(screen.getByPlaceholderText('Ketik sebagai customer untuk menguji bot...')).toBeInTheDocument()
  })

  it('posts to the test-message endpoint instead of /api/send, and reports the message as an inbound customer send', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ id: 'msg_1', channel: 'UNOFFICIAL', deliveryStatus: 'DELIVERED', createdAt: '2026-08-01T00:00:00.000Z' }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const onSent = vi.fn()

    render(<ComposeBox conversationId="conv_test" isTest={true} onSent={onSent} />)

    fireEvent.change(screen.getByLabelText('Pesan'), { target: { value: 'Halo bot' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/conversations/conv_test/test-message', expect.anything()))
    const [, options] = fetchMock.mock.calls.find(([url]) => url === '/api/conversations/conv_test/test-message')!
    expect(JSON.parse((options as RequestInit).body as string)).toEqual({ text: 'Halo bot' })
    await waitFor(() =>
      expect(onSent).toHaveBeenCalledWith(expect.objectContaining({ direction: 'INBOUND', sentBy: 'CUSTOMER', content: 'Halo bot' }))
    )
  })
})

// Tahap 1C. Kotak tulis sebagai alat kerja: setiap kontrolnya punya nama, jalur pintasnya
// tertulis, dan menu lampirannya adalah menu sungguhan.
describe('ComposeBox — nama kontrol dan pintasan', () => {
  it('memberi nama pada setiap kontrol yang bisa diklik di kotak tulis', async () => {
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    expect(screen.getByLabelText('Pesan')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Template' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lampiran' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Kirim' })).toBeInTheDocument()
  })

  it('membuka lampiran sebagai menu sungguhan, dengan dua pilihan yang bernama', async () => {
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} />)

    const trigger = await screen.findByRole('button', { name: 'Lampiran' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(trigger)

    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menuitem', { name: 'Foto & Video' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Dokumen' })).toBeInTheDocument()
    // Template bukan lagi pilihan di menu ini -- ia tombol sendiri di baris alat.
    expect(screen.queryByRole('menuitem', { name: 'Template' })).not.toBeInTheDocument()
  })

  it('tetap mengirim dengan Enter dan tetap membuat baris baru dengan Shift+Enter', async () => {
    // Perilaku ini TIDAK berubah di Tahap 1C -- test ini ada supaya perubahan rupa berikutnya
    // tidak diam-diam mengambilnya.
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'm1', deliveryStatus: 'SENT', channel: 'OFFICIAL', createdAt: new Date().toISOString() }) }) as Response)
    vi.stubGlobal('fetch', fetchMock)
    const onSent = vi.fn()
    render(<ComposeBox conversationId="conv_1" onSent={onSent} />)

    const box = screen.getByLabelText('Pesan')
    fireEvent.change(box, { target: { value: 'Halo kak' } })
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(fetchMock).not.toHaveBeenCalledWith('/api/send', expect.anything())

    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(onSent).toHaveBeenCalled())
  })
})

// `&followup=1` dari "Follow up" di antrean /summary. Tidak satu pun jalur ini boleh mengirim:
// yang diuji hanya pemilih template terbuka atau kotak balasan terfokus.
describe('ComposeBox — followUp dari antrean', () => {
  const HOUR = 60 * 60 * 1000
  const officialTemplate = {
    id: 'tpl_off',
    name: 'Sapa Ulang',
    type: 'OFFICIAL',
    category: 'MARKETING',
    body: 'Halo, apakah masih berminat?',
    metaStatus: 'APPROVED',
    format: 'TEXT',
    variables: [],
  }

  function stubChannel(defaultChannel: 'OFFICIAL' | 'UNOFFICIAL') {
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/templates') return Promise.resolve({ ok: true, json: async () => [officialTemplate] })
      if (url === '/api/settings') return Promise.resolve({ ok: true, json: async () => ({ defaultChannel }) })
      return Promise.resolve({ ok: true, json: async () => ({}) })
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  function sendCalls(fetchMock: ReturnType<typeof vi.fn>) {
    return fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/send'))
  }

  it('jendela tertutup (pesan masuk terakhir > 24 jam, kanal Official): pemilih template terbuka', async () => {
    const fetchMock = stubChannel('OFFICIAL')
    render(
      <ComposeBox
        conversationId="conv_1"
        onSent={() => {}}
        followUp
        platform="WHATSAPP"
        lastInboundAt={new Date(Date.now() - 30 * HOUR).toISOString()}
      />
    )
    expect(await screen.findByText('TEMPLATE RESMI (META)')).toBeInTheDocument()
    expect(screen.getByText('Sapa Ulang')).toBeInTheDocument()
    expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).not.toHaveFocus()
    expect(sendCalls(fetchMock)).toHaveLength(0)
  })

  it('tanpa pesan masuk sama sekali dihitung jendela tertutup', async () => {
    stubChannel('OFFICIAL')
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} followUp lastInboundAt={null} />)
    expect(await screen.findByText('TEMPLATE RESMI (META)')).toBeInTheDocument()
  })

  it('jendela terbuka (pesan masuk 2 jam lalu): kotak balasan difokuskan, pemilih tidak dibuka', async () => {
    const fetchMock = stubChannel('OFFICIAL')
    render(
      <ComposeBox
        conversationId="conv_1"
        onSent={() => {}}
        followUp
        platform="WHATSAPP"
        lastInboundAt={new Date(Date.now() - 2 * HOUR).toISOString()}
      />
    )
    await waitFor(() => expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveFocus())
    expect(screen.queryByText('TEMPLATE RESMI (META)')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/templates')).toBe(false)
    expect(sendCalls(fetchMock)).toHaveLength(0)
  })

  it('kanal Unofficial tidak berjendela: kotak balasan difokuskan meski pesan masuk sudah lama', async () => {
    const fetchMock = stubChannel('UNOFFICIAL')
    render(
      <ComposeBox
        conversationId="conv_1"
        onSent={() => {}}
        followUp
        lastInboundAt={new Date(Date.now() - 72 * HOUR).toISOString()}
      />
    )
    await waitFor(() => expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveFocus())
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/templates')).toBe(false)
  })

  it('tanpa followUp tidak ada pemilih yang terbuka dan tidak ada fokus otomatis', async () => {
    const fetchMock = stubChannel('OFFICIAL')
    render(<ComposeBox conversationId="conv_1" onSent={() => {}} lastInboundAt={null} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/settings'))
    await Promise.resolve()
    expect(screen.queryByText('TEMPLATE RESMI (META)')).not.toBeInTheDocument()
    expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).not.toHaveFocus()
  })

  const WARNING = 'Jendela 24 jam sudah tertutup — pesan kemungkinan ditolak Meta.'

  it('Messenger/Instagram dengan jendela tertutup: peringatan tampil, tanpa pemilih template, kirim tetap jalan', async () => {
    const fetchMock = stubChannel('OFFICIAL')
    render(
      <ComposeBox
        conversationId="conv_1"
        onSent={() => {}}
        followUp
        platform="INSTAGRAM"
        lastInboundAt={new Date(Date.now() - 30 * HOUR).toISOString()}
      />
    )
    expect(await screen.findByText(WARNING)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveFocus())
    expect(screen.queryByText('TEMPLATE RESMI (META)')).not.toBeInTheDocument()

    // Tidak diblokir: operator tetap bisa mengirim dengan klik sendiri.
    fireEvent.change(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER), { target: { value: 'Halo kak' } })
    expect(screen.getByRole('button', { name: 'Kirim' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))
    await waitFor(() => expect(sendCalls(fetchMock)).toHaveLength(1))
  })

  it('Messenger dengan jendela terbuka, atau WhatsApp tertutup: tanpa peringatan', async () => {
    stubChannel('OFFICIAL')
    const { unmount } = render(
      <ComposeBox
        conversationId="conv_1"
        onSent={() => {}}
        followUp
        platform="FACEBOOK"
        lastInboundAt={new Date(Date.now() - 2 * HOUR).toISOString()}
      />
    )
    await waitFor(() => expect(screen.getByPlaceholderText(COMPOSER_PLACEHOLDER)).toHaveFocus())
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument()
    unmount()

    render(<ComposeBox conversationId="conv_1" onSent={() => {}} followUp platform="WHATSAPP" lastInboundAt={null} />)
    expect(await screen.findByText('TEMPLATE RESMI (META)')).toBeInTheDocument()
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument()
  })

  it('pemilih dibuka sekali: pesan masuk baru (prop berubah) tidak membukanya lagi setelah ditutup', async () => {
    const fetchMock = stubChannel('OFFICIAL')
    const old = new Date(Date.now() - 30 * HOUR).toISOString()
    const { rerender } = render(<ComposeBox conversationId="conv_1" onSent={() => {}} followUp lastInboundAt={old} />)
    expect(await screen.findByText('TEMPLATE RESMI (META)')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Tutup daftar template'))
    rerender(
      <ComposeBox conversationId="conv_1" onSent={() => {}} followUp lastInboundAt={new Date(Date.now() - 31 * HOUR).toISOString()} />
    )
    await Promise.resolve()
    expect(screen.queryByText('TEMPLATE RESMI (META)')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/templates')).toHaveLength(1)
  })
})

describe('ComposeBox usulan dengan gambar pustaka', () => {
  const infographic = { id: 'vehicle-mpv-semua', judul: 'MPV', url: 'https://x.test/infografik/vehicle-mpv-semua.jpg', reason: 'tanya kendaraan' }

  function setup(withImage: boolean) {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () => (url === '/api/send' ? { id: 'm1', channel: 'OFFICIAL', deliveryStatus: 'SENT' } : { defaultChannel: 'OFFICIAL' }),
      } as Response)
    )
    vi.stubGlobal('fetch', fetchMock)
    render(
      <ComposeBox
        conversationId="conv_1"
        onSent={() => {}}
        replyMode="SUGGEST"
        onReplyModeChange={() => {}}
        suggestionOptions={['Hello, we use an MPV.']}
        suggestionInfographic={withImage ? infographic : null}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Mode balasan/ }))
    return fetchMock
  }

  it('menampilkan gambar usulan dan melampirkannya saat usulan dipilih lalu dikirim', async () => {
    const fetchMock = setup(true)
    expect(screen.getByTestId('suggestion-infographic')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pilih usulan 1' }))
    expect(screen.getByTestId('composer-attachment')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/send')).toBe(true))
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/send') as unknown as [string, RequestInit]
    const body = JSON.parse(call[1].body as string)
    expect(body.text).toBe('Hello, we use an MPV.')
    expect(body.media).toEqual({ url: infographic.url, type: 'image', mimeType: 'image/jpeg', fileName: 'vehicle-mpv-semua.jpg' })
  })

  it('gambar usulan bisa diklik untuk pratinjau besar', () => {
    setup(true)
    fireEvent.click(screen.getAllByRole('button', { name: 'Lihat gambar: MPV' })[0])
    expect(screen.getByTestId('image-preview-dialog')).toBeInTheDocument()
  })

  it('popup pratinjau tetap terbuka di atas popup Suggest dan Escape hanya menutup pratinjau', () => {
    setup(true)
    fireEvent.click(screen.getAllByRole('button', { name: 'Lihat gambar: MPV' })[0])
    const dialog = screen.getByTestId('image-preview-dialog')
    expect(dialog.parentElement).toBe(document.body)
    fireEvent.mouseDown(dialog)
    expect(screen.getByTestId('image-preview-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('suggestion-infographic')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('image-preview-dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('suggestion-infographic')).toBeInTheDocument()
  })

  it('"Buang gambar" mengirim teks saja', async () => {
    const fetchMock = setup(true)
    fireEvent.click(screen.getByRole('button', { name: 'Pilih usulan 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Buang gambar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/send')).toBe(true))
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/send') as unknown as [string, RequestInit]
    expect(JSON.parse(call[1].body as string).media).toBeUndefined()
  })

  it('tanpa gambar pustaka tidak ada pratinjau maupun lampiran', () => {
    setup(false)
    expect(screen.queryByTestId('suggestion-infographic')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pilih usulan 1' }))
    expect(screen.queryByTestId('composer-attachment')).not.toBeInTheDocument()
  })
})
