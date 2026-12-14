import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { useState } from 'react'
import { ThreadView } from './ThreadView'
import { scrollToThreadMessage, threadMessageDomId } from '@/lib/inbox/message-anchor'
import type { MessageDraftView } from '@/lib/inbox/message-draft-view'

// Mirrors how `src/app/inbox/page.tsx` renders `ThreadView`: keyed by
// `conversationId` so switching conversations fully remounts the component
// (resetting its `messages`/`botEnabled` state) instead of requiring a
// synchronous `setState` inside the fetch effect, which would trip the
// `react-hooks/set-state-in-effect` lint rule.
function Harness() {
  const [conversationId, setConversationId] = useState('conv_1')
  return (
    <div>
      <button onClick={() => setConversationId('conv_2')}>switch</button>
      <ThreadView key={conversationId} conversationId={conversationId} />
    </div>
  )
}

const conv1Messages = [
  {
    id: 'm1',
    direction: 'INBOUND',
    content: 'Hello from conv1',
    channel: 'OFFICIAL',
    sentBy: 'CUSTOMER',
    deliveryStatus: 'DELIVERED',
    createdAt: new Date().toISOString(),
    botTrace: null,
  },
]

// ThreadView also opens an EventSource for live updates; jsdom doesn't implement it, so
// stub a minimal no-op version (this component's SSE behavior itself is exercised
// separately, not by this test) just enough to satisfy `new EventSource(...)` and `.close()`.
class FakeEventSource {
  static instances: FakeEventSource[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  close = vi.fn()
  constructor() {
    FakeEventSource.instances.push(this)
  }
  emit(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent)
  }
}

// Mode balasan berada sebagai tombol popup di kiri kotak tulis.
const modeButton = () => screen.getByRole('button', { name: /Mode balasan:/ })
const findModeButton = () => screen.findByRole('button', { name: /Mode balasan:/ })
async function chooseMode(label: 'Otomatis' | 'Suggest' | 'Manual') {
  fireEvent.click(await findModeButton())
  fireEvent.click(screen.getByRole('menuitemradio', { name: label }))
}

// Aksi per pesan (Balas, Minta usulan, Cek topik, ...) ada di menu panah gelembungnya.
function openMessageMenu(index = 0) {
  fireEvent.click(screen.getAllByRole('button', { name: 'Aksi pesan' })[index])
}

beforeEach(() => {
  FakeEventSource.instances = []
  vi.stubGlobal('fetch', vi.fn())
  vi.stubGlobal('EventSource', FakeEventSource)
})

// ThreadView fires two distinct GET requests per conversation:
//   /api/conversations/:id/messages  -> Message[]
//   /api/conversations/:id           -> { replyMode: string }
// (Tahap "belum ditugaskan tidak perlu" menghapus request ketiga, /api/accounts -- dropdown
// assign-agent yang memakainya sudah dihapus dari header, lihat 'ThreadView header — toggle
// bot' di bawah.) A mock that only branches on "does the URL contain the conversation id"
// (without also checking the `/messages` suffix) would answer the detail
// request with the messages array, silently resolving `data.botEnabled` to
// `undefined` — the test would then pass without ever exercising the real
// botEnabled-sourcing behavior. This helper routes each endpoint separately
// so the calls can be asserted independently.
function routeFetchByEndpoint(routes: {
  messages: Record<string, unknown>
  detail: Record<string, { replyMode: string }>
}) {
  return (url: RequestInfo | URL) => {
    const s = String(url)
    if (s.endsWith('/messages')) {
      const id = s.split('/').at(-2)!
      return Promise.resolve({ ok: true, json: () => Promise.resolve(routes.messages[id] ?? []) } as Response)
    }
    const id = s.split('/').at(-1)!
    return Promise.resolve({ ok: true, json: () => Promise.resolve(routes.detail[id]) } as Response)
  }
}

describe('ThreadView keyed by conversationId', () => {
  it('does not show the previous conversation messages after switching, even before the new fetch resolves', async () => {
    let resolveConv2Messages: (value: unknown) => void = () => {}
    const conv2MessagesPending = new Promise((resolve) => {
      resolveConv2Messages = resolve
    })

    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) {
        if (s.includes('conv_1')) return Promise.resolve({ ok: true, json: () => Promise.resolve(conv1Messages) } as Response)
        return conv2MessagesPending.then((data) => ({ ok: true, json: () => Promise.resolve(data) }) as Response)
      }
      if (s.endsWith('/api/accounts')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      }
      // conversation-detail requests: resolve immediately, irrelevant to this test
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL' }) } as Response)
    })

    render(<Harness />)

    await waitFor(() => expect(screen.getByText('Hello from conv1')).toBeInTheDocument())

    fireEvent.click(screen.getByText('switch'))

    // The conv_2 fetch has not resolved yet, but the remount (via the
    // changed `key`) must already have cleared conv_1's messages.
    expect(screen.queryByText('Hello from conv1')).not.toBeInTheDocument()

    resolveConv2Messages([])
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining('conv_2')))
  })

  it("does not carry over the previous conversation's botEnabled value after switching (true -> false)", async () => {
    vi.mocked(fetch).mockImplementation(
      routeFetchByEndpoint({
        messages: { conv_1: [], conv_2: [] },
        detail: { conv_1: { replyMode: 'AUTO' }, conv_2: { replyMode: 'MANUAL' } },
      })
    )

    render(<Harness />)

    // conv_1 has the bot on: the bot switch is checked.
    await waitFor(() => expect(modeButton()).toHaveAccessibleName('Mode balasan: Otomatis'))

    fireEvent.click(screen.getByText('switch'))

    // conv_2 has the bot off. If ThreadView carried over conv_1's `true`
    // instead of resetting on remount and re-fetching conv_2's own value,
    // the switch would incorrectly stay checked.
    await waitFor(() => expect(modeButton()).toHaveAccessibleName('Mode balasan: Manual'))
  })

  it("does not carry over the previous conversation's botEnabled value after switching (false -> true)", async () => {
    vi.mocked(fetch).mockImplementation(
      routeFetchByEndpoint({
        messages: { conv_1: [], conv_2: [] },
        detail: { conv_1: { replyMode: 'MANUAL' }, conv_2: { replyMode: 'AUTO' } },
      })
    )

    render(<Harness />)

    // conv_1 has the bot off: switch unchecked, and the remount default (false) agrees.
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining('conv_1')))
    expect(modeButton()).toHaveAccessibleName('Mode balasan: Manual')

    fireEvent.click(screen.getByText('switch'))

    // conv_2 has the bot on — the switch must turn checked once conv_2's own
    // detail fetch resolves, proving the value is freshly sourced per
    // conversation rather than stuck at whatever conv_1 had (or the default).
    await waitFor(() => expect(modeButton()).toHaveAccessibleName('Mode balasan: Otomatis'))
  })
})

describe('ThreadView header identity', () => {
  // Kepala thread desain artifact tidak lagi memakai foto: avatarUrl diabaikan, inisial yang tampil.
  it("shows the contact's name and initials (never the avatar photo) in the header", async () => {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ replyMode: 'MANUAL', contactName: 'Bruno Figarola', avatarUrl: 'https://x.test/photo.jpg' }),
      } as Response)
    })

    render(<ThreadView conversationId="conv_1" />)

    expect(await screen.findByText('Bruno Figarola')).toBeInTheDocument()
    expect(screen.getByText('BF')).toBeInTheDocument()
    expect(screen.queryByAltText('Bruno Figarola')).not.toBeInTheDocument()
  })

  it('shows initials when the contact has no avatarUrl', async () => {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ replyMode: 'MANUAL', contactName: 'Bruno Figarola', avatarUrl: null }),
      } as Response)
    })

    render(<ThreadView conversationId="conv_1" />)

    await screen.findByText('Bruno Figarola')
    expect(screen.getByText('BF')).toBeInTheDocument()
  })

  it('percakapan email: subjek tampil di header dan tombol bot tidak ada', async () => {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ replyMode: 'MANUAL', platform: 'EMAIL', subject: 'Tur Bromo 3D2N', contactName: 'Sinta' }),
      } as Response)
    })

    render(<ThreadView conversationId="conv_mail" />)

    await waitFor(() => expect(screen.getByText('Tur Bromo 3D2N')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /Mode balasan:/ })).not.toBeInTheDocument()
  })

  it('shows the "Room Tes" badge when isTest is true', async () => {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ replyMode: 'AUTO', isTest: true, contactName: '🧪 Tes Bot (Internal)' }),
      } as Response)
    })

    render(<ThreadView conversationId="conv_test" />)

    expect(await screen.findByText(/Room Tes/)).toBeInTheDocument()
  })
})

describe('ThreadView clear-chat button', () => {
  function mockTestRoomFetch(messages: unknown[] = []) {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve(messages) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/clear')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) } as Response)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'AUTO', isTest: true }) } as Response)
    })
  }

  it('shows "Hapus Chat" only when isTest is true', async () => {
    mockTestRoomFetch()
    render(<ThreadView conversationId="conv_test" />)
    expect(await screen.findByRole('button', { name: 'Hapus Chat' })).toBeInTheDocument()
  })

  it('does not show "Hapus Chat" for a normal (non-test) conversation', async () => {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'AUTO', isTest: false }) } as Response)
    })
    render(<ThreadView conversationId="conv_1" />)
    await screen.findByText('Tanpa nama')
    expect(screen.queryByRole('button', { name: 'Hapus Chat' })).not.toBeInTheDocument()
  })

  it('asks for confirmation, then POSTs to /clear and empties the message list on confirm', async () => {
    mockTestRoomFetch(conv1Messages)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<ThreadView conversationId="conv_test" />)

    expect(await screen.findByText('Hello from conv1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Chat' }))

    expect(confirmSpy).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByText('Hello from conv1')).not.toBeInTheDocument())
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/conversations/conv_test/clear', { method: 'POST' })
  })

  it('does nothing when the confirmation dialog is declined', async () => {
    mockTestRoomFetch(conv1Messages)
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<ThreadView conversationId="conv_test" />)

    expect(await screen.findByText('Hello from conv1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Chat' }))

    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith('/api/conversations/conv_test/clear', { method: 'POST' })
    expect(screen.getByText('Hello from conv1')).toBeInTheDocument()
  })

  it('empties the message list on a conversation.cleared SSE event (e.g. cleared from another tab)', async () => {
    mockTestRoomFetch(conv1Messages)
    render(<ThreadView conversationId="conv_test" />)

    expect(await screen.findByText('Hello from conv1')).toBeInTheDocument()
    const es = FakeEventSource.instances[0]
    act(() => {
      es.emit({ type: 'conversation.cleared', conversationId: 'conv_test' })
    })

    await waitFor(() => expect(screen.queryByText('Hello from conv1')).not.toBeInTheDocument())
  })

  it('ignores a conversation.cleared event for a different conversation', async () => {
    mockTestRoomFetch(conv1Messages)
    render(<ThreadView conversationId="conv_test" />)

    expect(await screen.findByText('Hello from conv1')).toBeInTheDocument()
    const es = FakeEventSource.instances[0]
    act(() => {
      es.emit({ type: 'conversation.cleared', conversationId: 'conv_other' })
    })

    expect(screen.getByText('Hello from conv1')).toBeInTheDocument()
  })
})

describe('ThreadView live delivery-status updates', () => {
  function mockBasicFetch(messages: unknown[]) {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve(messages) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL', assignedAgentId: null }) } as Response)
    })
  }

  const outboundMessage = {
    id: 'm1',
    direction: 'OUTBOUND',
    content: 'Penawaran paket Ijen',
    channel: 'OFFICIAL',
    sentBy: 'AGENT',
    deliveryStatus: 'SENT',
    createdAt: new Date().toISOString(),
    botTrace: null,
  }

  it('replaces an existing bubble in place on a message.updated event', async () => {
    // Meta's delivery receipt arrives long after the message was sent. Appending it as a
    // new message would duplicate the bubble; the status badge must just change.
    mockBasicFetch([outboundMessage])

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText(/· Terkirim$/)).toBeInTheDocument())

    const es = FakeEventSource.instances[0]
    act(() => {
      es.emit({
        type: 'message.updated',
        conversationId: 'conv_1',
        message: { ...outboundMessage, deliveryStatus: 'FAILED' },
      })
    })

    // Tahap 1C: lencana ini menampilkan kalimat ("Gagal terkirim"), bukan nama status
    // mentah dari database. Perilaku yang ditegakkan tidak berubah: gelembungnya diganti
    // di tempat, dan kata "Terkirim"-nya hilang dari baris waktu.
    await waitFor(() => expect(screen.getByText('Gagal terkirim')).toBeInTheDocument())
    expect(screen.queryByText(/· Terkirim$/)).not.toBeInTheDocument()
    expect(screen.getAllByText('Penawaran paket Ijen')).toHaveLength(1)
  })

  it('menampilkan label topik yang tiba lewat message.updated tanpa muat ulang', async () => {
    const inboundMessage = {
      id: 'm_in',
      direction: 'INBOUND',
      content: 'Berapa harga paket Ijen?',
      channel: 'OFFICIAL',
      sentBy: 'CUSTOMER',
      deliveryStatus: 'DELIVERED',
      createdAt: new Date().toISOString(),
      botTrace: null,
      topicLabels: null,
    }
    mockBasicFetch([inboundMessage])

    render(<ThreadView conversationId="conv_1" />)
    await screen.findByText('Berapa harga paket Ijen?')
    openMessageMenu()
    expect(screen.getByRole('menuitem', { name: 'Cek topik' })).toBeInTheDocument()

    act(() => {
      FakeEventSource.instances[0].emit({
        type: 'message.updated',
        conversationId: 'conv_1',
        message: {
          ...inboundMessage,
          topicLabels: { topic: 'price', alsoTopics: [], job: 'J2', topicSource: 'llm', source: 'auto', at: '2026-09-11T08:00:00.000Z' },
        },
      })
    })

    await waitFor(() => expect(screen.getByText('Harga & nilai')).toBeInTheDocument())
    // Menu masih terbuka; "Cek topik" hilang dari situ karena labelnya sudah ada.
    expect(screen.getByRole('menuitem', { name: 'Balas pesan ini' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Cek topik' })).not.toBeInTheDocument()
  })

  it('memuat ulang message list saat knowledge.gap tiba, lalu menampilkan warning di bubble terkait', async () => {
    const cleanReply = {
      id: 'm_bot',
      direction: 'OUTBOUND',
      content: 'Let me check with our team.',
      channel: 'OFFICIAL',
      sentBy: 'BOT',
      deliveryStatus: 'SENT',
      createdAt: new Date().toISOString(),
      botTrace: { mode: 'faq', draft: 'Let me check with our team.', sourceTopic: 'vehicle' },
      knowledgeGap: null,
    }
    const gappedReply = {
      ...cleanReply,
      knowledgeGap: {
        id: 'gap_1',
        topic: 'vehicle',
        reason: 'reply_deferred_knowledge',
        messageText: 'Can we bring ten suitcases?',
        missingQuestion: 'Can we bring ten suitcases?',
        answerSnippet: 'Let me check with our team.',
        answerParagraph: 0,
        createdAt: '2026-09-13T02:01:00.000Z',
      },
    }
    let messages: unknown[] = [cleanReply]
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve(messages) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL', assignedAgentId: null }) } as Response)
    })

    render(<ThreadView conversationId="conv_1" />)
    await screen.findByText('Let me check with our team.')
    expect(screen.queryByText(/Ada gap knowledge/)).not.toBeInTheDocument()
    expect(screen.queryByTitle('Ada bagian jawaban yang belum punya knowledge')).not.toBeInTheDocument()

    messages = [gappedReply]
    act(() => {
      FakeEventSource.instances[0].emit({ type: 'knowledge.gap', conversationId: 'conv_1' })
    })

    // Gelembung gap: kelas "gap", judul = alasan gap, dan baris waktu menyebut "Ada gap knowledge".
    await waitFor(() => expect(screen.getByText(/· Ada gap knowledge$/)).toBeInTheDocument())
    expect(screen.getByTitle('Ada bagian jawaban yang belum punya knowledge')).toHaveClass('gap')
    // Menu aksi pesan memuat kepala "Gap knowledge" dengan alasannya.
    openMessageMenu()
    expect(screen.getByText('Gap knowledge')).toBeInTheDocument()
    expect(screen.getByText('Ada bagian jawaban yang belum punya knowledge')).toBeInTheDocument()
  })

  it('ignores a message.updated event for a different conversation', async () => {
    mockBasicFetch([outboundMessage])

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText(/· Terkirim$/)).toBeInTheDocument())

    const es = FakeEventSource.instances[0]
    act(() => {
      es.emit({
        type: 'message.updated',
        conversationId: 'conv_other',
        message: { ...outboundMessage, deliveryStatus: 'FAILED' },
      })
    })

    await waitFor(() => expect(screen.getByText(/· Terkirim$/)).toBeInTheDocument())
    expect(screen.queryByText('Gagal terkirim')).not.toBeInTheDocument()
  })

  it('tidak menghapus draft yang sudah tampil saat message.updated tiba tanpa field draft (broadcast SSE tidak pernah membawanya)', async () => {
    // broadcast() di inbound.ts/send.ts/worker.ts mengirim `withMediaUrl(prismaRow)` -- baris
    // Message mentah, yang TIDAK PERNAH punya kolom `draft`/`fromDraft` (keduanya dihitung
    // hanya oleh GET .../messages dan endpoint draft). Tanpa penjagaan ini, tanda terima
    // pengiriman apa pun yang tiba lewat message.updated akan diam-diam menghapus kartu draft
    // yang sedang dilihat operator.
    const draftView = {
      id: 'draft_1',
      sourceMessageId: 'm_in',
      text: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.',
      generatedText: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.',
      mode: 'faq',
      handoffReason: null,
      decision: { mode: 'faq', draft: 'Harga paket Ijen 3D2N mulai Rp1.500.000 per orang.', sourceTopic: 'price' },
      suggestions: [],
      knowledgeGaps: [],
      generatedAt: new Date().toISOString(),
      generatedByName: null,
      editedAt: null,
      editedByName: null,
      sentAt: null,
      sentByName: null,
      sentMessageId: null,
    }
    const inboundMessage = {
      id: 'm_in',
      direction: 'INBOUND',
      content: 'Berapa harga paket Ijen?',
      channel: 'OFFICIAL',
      sentBy: 'CUSTOMER',
      deliveryStatus: 'DELIVERED',
      createdAt: new Date().toISOString(),
      botTrace: null,
      draft: draftView,
    }
    mockBasicFetch([inboundMessage])

    render(<ThreadView conversationId="conv_1" />)
    await screen.findByText('Berapa harga paket Ijen?')
    // Draft tersimpan tidak tampil sendiri; "Minta usulan" membukanya tanpa menyusun ulang.
    expect(screen.queryByText('Draft jawaban bot')).not.toBeInTheDocument()
    openMessageMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Minta usulan' }))
    expect(screen.getByText('Draft jawaban bot')).toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)

    const es = FakeEventSource.instances[0]
    act(() => {
      // Payload SSE realistis: baris Message mentah, tanpa field `draft` sama sekali --
      // bukan `draft: null`, yang justru harus menang (lihat komentar withPreservedDraftFields
      // di ThreadView.tsx untuk kenapa keduanya dibedakan).
      es.emit({
        type: 'message.updated',
        conversationId: 'conv_1',
        message: { ...inboundMessage, deliveryStatus: 'DELIVERED', draft: undefined },
      })
    })

    await waitFor(() => expect(screen.getByText('Draft jawaban bot')).toBeInTheDocument())
  })
})

describe('ThreadView live handoff sync', () => {
  function mockFetchWithBotEnabled() {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      // Agent manually re-activated the bot for this one chat (replyMode: 'AUTO'), the scenario
      // where a stale "Bot aktif" switch reads exactly backwards after a handoff.
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'AUTO', assignedAgentId: null }) } as Response)
    })
  }

  it('flips botEnabled to false the moment a handoff.alert arrives, without a page reload', async () => {
    mockFetchWithBotEnabled()

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(modeButton()).toHaveAccessibleName('Mode balasan: Otomatis'))

    const es = FakeEventSource.instances[0]
    act(() => {
      es.emit({ type: 'handoff.alert', conversationId: 'conv_1', contactName: 'David Setya' })
    })

    await waitFor(() => expect(modeButton()).toHaveAccessibleName('Mode balasan: Manual'))
  })

  it('ignores a handoff.alert event for a different conversation', async () => {
    mockFetchWithBotEnabled()

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(modeButton()).toHaveAccessibleName('Mode balasan: Otomatis'))

    const es = FakeEventSource.instances[0]
    act(() => {
      es.emit({ type: 'handoff.alert', conversationId: 'conv_other', contactName: 'Someone Else' })
    })

    await waitFor(() => expect(modeButton()).toHaveAccessibleName('Mode balasan: Otomatis'))
  })
})

describe('ThreadView read tracking', () => {
  function mockFetchWithDetail(messages: unknown[], detail: { lastReadAt: string | null }) {
    return vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve(messages) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/read') && init?.method === 'PATCH') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ lastReadAt: new Date().toISOString() }) } as Response)
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL', assignedAgentId: null, ...detail }) } as Response)
    })
  }

  it('marks the conversation as read on mount', async () => {
    const fetchMock = mockFetchWithDetail([], { lastReadAt: null })
    vi.stubGlobal('fetch', fetchMock)

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/conversations/conv_1/read', expect.objectContaining({ method: 'PATCH' }))
    )
  })

  it('marks the conversation as read again when a new message arrives while the thread is open', async () => {
    const fetchMock = mockFetchWithDetail([], { lastReadAt: null })
    vi.stubGlobal('fetch', fetchMock)

    render(<ThreadView conversationId="conv_1" />)
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/conversations/conv_1/read', expect.objectContaining({ method: 'PATCH' }))
    )
    fetchMock.mockClear()

    const es = FakeEventSource.instances[0]
    act(() => {
      es.emit({
        type: 'message.created',
        conversationId: 'conv_1',
        message: { id: 'm_new', direction: 'INBOUND', content: 'Halo lagi', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null },
      })
    })

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/conversations/conv_1/read', expect.objectContaining({ method: 'PATCH' }))
    )
  })

  it('shows an unread divider above the first inbound message received after lastReadAt', async () => {
    const messages = [
      { id: 'm1', direction: 'INBOUND', content: 'Pesan lama', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: '2026-07-20T09:00:00.000Z', botTrace: null },
      { id: 'm2', direction: 'INBOUND', content: 'Pesan baru', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: '2026-07-20T11:00:00.000Z', botTrace: null },
    ]
    vi.stubGlobal('fetch', mockFetchWithDetail(messages, { lastReadAt: '2026-07-20T10:00:00.000Z' }))

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Pesan baru')).toBeInTheDocument())
    expect(screen.getByText('Pesan belum dibaca')).toBeInTheDocument()

    // The divider sits between the already-read message and the first unread one, not
    // above the whole thread.
    const container = screen.getByRole('log', { name: 'Riwayat pesan' })
    const order = [...container.querySelectorAll('div')].map((el) => el.textContent).join('|')
    const oldIndex = order.indexOf('Pesan lama')
    const dividerIndex = order.indexOf('Pesan belum dibaca')
    const newIndex = order.indexOf('Pesan baru')
    expect(oldIndex).toBeLessThan(dividerIndex)
    expect(dividerIndex).toBeLessThan(newIndex)
  })

  it('shows no unread divider when the conversation has never been read before', async () => {
    const messages = [
      { id: 'm1', direction: 'INBOUND', content: 'Halo', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null },
    ]
    vi.stubGlobal('fetch', mockFetchWithDetail(messages, { lastReadAt: null }))

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Halo')).toBeInTheDocument())
    expect(screen.queryByText('Pesan belum dibaca')).not.toBeInTheDocument()
  })
})

// Dropdown "Belum ditugaskan" (assign-agent) dihapus dari header -- satu peran nyata
// (JVTO cuma ADMIN/AGENT, lihat CLAUDE.md) tidak butuh siapa-mengerjakan-apa yang eksplisit.
// Tombol toggle bot pindah ke slot yang ditinggalkannya, di ThreadView.test.tsx sekarang
// (bukan ComposeBox.test.tsx lagi) karena fetch POST /toggle-bot dan state botEnabled-nya juga
// pindah kemari.
describe('ThreadView header — toggle bot', () => {
  function mockFetchWithBotEnabled(botEnabled: boolean) {
    return vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/toggle-bot') && init?.method === 'POST') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ botEnabled: !botEnabled }) } as Response)
      }
      if (s.endsWith('/reply-mode') && init?.method === 'PUT') {
        const { mode } = JSON.parse(String(init.body))
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: mode }) } as Response)
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: botEnabled ? 'AUTO' : 'MANUAL' }) } as Response)
    })
  }

  // Klik sakelar sebelum GET detail mendarat bisa ditimpa nilai detail; markAsRead dipanggil
  // tepat sesudah detail diterapkan, jadi PATCH /read menandai state awal sudah final.
  async function waitForDetail(fetchMock: ReturnType<typeof vi.fn>) {
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/conversations/conv_1/read', expect.objectContaining({ method: 'PATCH' }))
    )
  }

  it('dropdown mode menampilkan Manual saat bot nonaktif', async () => {
    const fetchMock = mockFetchWithBotEnabled(false)
    vi.stubGlobal('fetch', fetchMock)
    render(<ThreadView conversationId="conv_1" />)

    await waitForDetail(fetchMock)
    expect(await findModeButton()).toHaveAccessibleName('Mode balasan: Manual')
  })

  it('dropdown mode menampilkan Otomatis saat bot aktif', async () => {
    vi.stubGlobal('fetch', mockFetchWithBotEnabled(true))
    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(modeButton()).toHaveAccessibleName('Mode balasan: Otomatis'))
  })

  it('klik Suggest mengirim PUT reply-mode dan memilihnya', async () => {
    const fetchMock = mockFetchWithBotEnabled(false)
    vi.stubGlobal('fetch', fetchMock)
    render(<ThreadView conversationId="conv_1" />)
    await waitForDetail(fetchMock)

    await chooseMode('Suggest')

    expect(fetchMock).toHaveBeenCalledWith('/api/conversations/conv_1/reply-mode', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ mode: 'SUGGEST' }) }))
    await waitFor(() => expect(modeButton()).toHaveAccessibleName('Mode balasan: Suggest'))
    expect(modeButton().closest('.compose-line')).toContainElement(screen.getByRole('textbox', { name: 'Pesan' }))
  })

  it('klik Suggest menampilkan tiga pilihan, memakai cache, dan mengisi input setelah dipilih', async () => {
    const inbound = {
      id: 'm_customer',
      direction: 'INBOUND',
      type: 'text',
      content: 'Apakah besok masih tersedia?',
      channel: 'OFFICIAL',
      sentBy: 'CUSTOMER',
      deliveryStatus: 'DELIVERED',
      createdAt: new Date().toISOString(),
      botTrace: null,
    }
    const draft: MessageDraftView = {
      id: 'draft_1',
      sourceMessageId: inbound.id,
      text: 'Ya, besok masih tersedia.',
      generatedText: 'Ya, besok masih tersedia.',
      suggestions: [
        'Yes, tomorrow is still available.',
        'Sure, we still have availability for tomorrow 😊',
        'Tomorrow is available. Would you like me to help with the booking?',
      ],
      mode: 'faq',
      handoffReason: null,
      decision: null,
      knowledgeGaps: [],
      generatedAt: new Date().toISOString(),
      generatedByName: 'Bot',
      editedAt: null,
      editedByName: null,
      sentAt: null,
      sentByName: null,
      sentMessageId: null,
    }
    const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([inbound]) } as Response)
      if (s.endsWith('/reply-mode') && init?.method === 'PUT') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'SUGGEST' }) } as Response)
      }
      if (s.endsWith(`/messages/${inbound.id}/draft`) && init?.method === 'POST') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(draft) } as Response)
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL' }) } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ThreadView conversationId="conv_1" />)
    await waitForDetail(fetchMock)
    await screen.findByText(inbound.content)

    await chooseMode('Suggest')

    expect(await screen.findByRole('button', { name: 'Pilih usulan 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pilih usulan 2' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pilih usulan 3' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Pesan' })).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Pilih usulan 2' }))
    expect(screen.getByRole('textbox', { name: 'Pesan' })).toHaveValue(draft.suggestions[1])
    expect(await screen.findByText('Draft jawaban bot')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Tutup usulan' }))
    expect(screen.queryByText('Draft jawaban bot')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/conversations/conv_1/messages/${inbound.id}/draft`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ ifAbsent: true }) })
    )

    const generatedBeforeReopen = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).endsWith(`/messages/${inbound.id}/draft`) && init?.method === 'POST'
    ).length
    fireEvent.click(modeButton())
    expect(screen.getByRole('button', { name: 'Pilih usulan 1' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(
      ([url, init]) => String(url).endsWith(`/messages/${inbound.id}/draft`) && init?.method === 'POST'
    )).toHaveLength(generatedBeforeReopen)

    fireEvent.click(screen.getByRole('button', { name: 'Tutup pilihan mode' }))
    expect(screen.queryByRole('menu', { name: 'Mode dan usulan balasan' })).not.toBeInTheDocument()
    fireEvent.click(modeButton())
    expect(screen.getByRole('button', { name: 'Pilih usulan 1' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Generate ulang' }))
    await waitFor(() => {
      const regenerateCall = fetchMock.mock.calls.find(
        ([url, init]) => String(url).endsWith(`/messages/${inbound.id}/draft`) && init?.method === 'POST' && init.body === undefined
      )
      expect(regenerateCall).toBeDefined()
    })
    expect(await screen.findByText('Draft jawaban bot')).toBeInTheDocument()
  })

  it('klik Suggest saat draft kosong (diserahkan ke staf): menampilkan catatan, bukan diam', async () => {
    const inbound = {
      id: 'm_customer', direction: 'INBOUND', type: 'text', content: 'Okay, I will change that on my page soon',
      channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null,
    }
    const emptyDraft: MessageDraftView = {
      id: 'draft_empty', sourceMessageId: inbound.id, text: null, generatedText: null, suggestions: [], mode: 'handoff',
      handoffReason: null, decision: null, knowledgeGaps: [], generatedAt: new Date().toISOString(), generatedByName: 'Bot',
      editedAt: null, editedByName: null, sentAt: null, sentByName: null, sentMessageId: null,
    }
    const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([inbound]) } as Response)
      if (s.endsWith('/reply-mode') && init?.method === 'PUT') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'SUGGEST' }) } as Response)
      }
      if (s.endsWith(`/messages/${inbound.id}/draft`) && init?.method === 'POST') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(emptyDraft) } as Response)
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL' }) } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ThreadView conversationId="conv_1" />)
    await waitForDetail(fetchMock)
    await screen.findByText(inbound.content)

    await chooseMode('Suggest')

    expect(await screen.findByText(/Bot tidak menyusun usulan untuk pesan ini/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pilih usulan 1' })).not.toBeInTheDocument()
  })

  it('gagal membuka Suggest: tanpa alert dan pilihan tetap', async () => {
    const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/reply-mode') && init?.method === 'PUT') return Promise.reject(new Error('network error'))
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL' }) } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ThreadView conversationId="conv_1" />)
    await waitForDetail(fetchMock)

    await chooseMode('Suggest')

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/reply-mode'), expect.objectContaining({ method: 'PUT' })))
    expect(screen.queryByText('Gagal mengganti mode balasan')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(modeButton()).toHaveAccessibleName('Mode balasan: Manual')
  })
})

describe('ThreadView reply/quote', () => {
  const inboundMessage = {
    id: 'm1',
    direction: 'INBOUND',
    content: 'Paketnya yang 3D2N kan?',
    channel: 'OFFICIAL',
    sentBy: 'CUSTOMER',
    deliveryStatus: 'DELIVERED',
    createdAt: new Date().toISOString(),
    botTrace: null,
  }

  function mockFetch(opts: { sendResponse?: unknown } = {}) {
    return vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([inboundMessage]) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s === '/api/send' && init?.method === 'POST') {
        return Promise.resolve(
          opts.sendResponse ?? ({ ok: true, json: () => Promise.resolve({ id: 'm_new', deliveryStatus: 'SENT' }) } as Response)
        )
      }
      if (s.endsWith('/read') && init?.method === 'PATCH') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ lastReadAt: new Date().toISOString() }) } as Response)
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL', assignedAgentId: null, lastReadAt: null }) } as Response)
    })
  }

  it('shows the reply preview bar in ComposeBox after choosing Balas from a message menu', async () => {
    vi.stubGlobal('fetch', mockFetch())

    render(<ThreadView conversationId="conv_1" />)
    await waitFor(() => expect(screen.getByText('Paketnya yang 3D2N kan?')).toBeInTheDocument())

    openMessageMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Balas pesan ini' }))

    expect(screen.getByText('Membalas Pelanggan')).toBeInTheDocument()
  })

  it('clears the reply preview bar after a successful send', async () => {
    vi.stubGlobal('fetch', mockFetch())

    render(<ThreadView conversationId="conv_1" />)
    await waitFor(() => expect(screen.getByText('Paketnya yang 3D2N kan?')).toBeInTheDocument())
    openMessageMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Balas pesan ini' }))
    expect(screen.getByText('Membalas Pelanggan')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Pesan'), { target: { value: 'Iya benar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    await waitFor(() => expect(screen.queryByText('Membalas Pelanggan')).not.toBeInTheDocument())
  })

  it('clears the reply preview bar when the cancel button is clicked', async () => {
    vi.stubGlobal('fetch', mockFetch())

    render(<ThreadView conversationId="conv_1" />)
    await waitFor(() => expect(screen.getByText('Paketnya yang 3D2N kan?')).toBeInTheDocument())
    openMessageMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Balas pesan ini' }))

    fireEvent.click(screen.getByLabelText('Batalkan balasan'))

    expect(screen.queryByText('Membalas Pelanggan')).not.toBeInTheDocument()
  })
})

describe('ThreadView test-room send/SSE race', () => {
  it("does not duplicate a message that arrives via SSE before ComposeBox's own fetch response resolves", async () => {
    // Reproduces a real bug: /api/conversations/[id]/test-message broadcasts the customer's
    // message immediately, then awaits the (possibly slow, real-LLM) bot before returning its
    // HTTP response -- so the SSE echo can land in the browser well before ComposeBox's own
    // fetch() resolves and calls onSent for the very same message id.
    let resolveSend: (value: unknown) => void = () => {}
    const sendPending = new Promise((resolve) => {
      resolveSend = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn((url: RequestInfo | URL) => {
        const s = String(url)
        if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
        if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
        if (s.endsWith('/test-message')) return sendPending.then((data) => ({ ok: true, json: () => Promise.resolve(data) }) as Response)
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'AUTO', isTest: true }) } as Response)
      })
    )

    render(<ThreadView conversationId="conv_test" />)
    await screen.findByPlaceholderText('Ketik sebagai customer untuk menguji bot...')

    fireEvent.change(screen.getByLabelText('Pesan'), { target: { value: 'is ijen safe?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))

    // SSE echo of the same message arrives first, while the bot is still "thinking" server-side.
    const es = FakeEventSource.instances[0]
    const broadcastMessage = {
      id: 'msg_1', direction: 'INBOUND', content: 'is ijen safe?', channel: 'UNOFFICIAL',
      sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: '2026-08-04T00:00:00.000Z', botTrace: null,
    }
    // A <textarea> exposes its own value as DOM text content, so getAllByText would otherwise
    // ambiguously match both the still-typed draft AND the rendered bubble -- excluded here.
    const bubbleCopies = () => screen.getAllByText('is ijen safe?').filter((el) => el.tagName !== 'TEXTAREA')

    act(() => {
      es.emit({ type: 'message.created', conversationId: 'conv_test', message: broadcastMessage })
    })
    await waitFor(() => expect(bubbleCopies()).toHaveLength(1))

    // Only now does the slow fetch() resolve, calling ComposeBox's onSent with the same id.
    resolveSend({ id: 'msg_1', channel: 'UNOFFICIAL', deliveryStatus: 'DELIVERED', createdAt: '2026-08-04T00:00:00.000Z' })

    await waitFor(() => expect(screen.queryByLabelText('Pesan')).toHaveValue(''))
    expect(bubbleCopies()).toHaveLength(1)
  })
})

describe('ThreadView template variable data', () => {
  function mockFetch() {
    return vi.fn((url: RequestInfo | URL) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s === '/api/templates') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([{ id: 'tpl_1', name: 'Konfirmasi', type: 'QUICK_REPLY', category: null, body: 'Sisa tagihan: {{1}}' }]),
        } as Response)
      }
      // ComposeBox tidak lagi punya pemilih channel manual -- test ini butuh channel
      // UNOFFICIAL supaya template QUICK_REPLY di atas kelihatan di picker, jadi
      // /api/settings (jatuh ke cabang ini juga) menjawab defaultChannel: 'UNOFFICIAL'.
      if (s === '/api/settings') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ defaultChannel: 'UNOFFICIAL' }) } as Response)
      }
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            replyMode: 'MANUAL',
            lastReadAt: null,
            contactName: 'Bruno Figarola',
            bookingData: { financial: { balance: 350000 } },
          }),
      } as Response)
    })
  }

  it('passes the conversation’s contact name and booking data into ComposeBox as pickable variable fields', async () => {
    vi.stubGlobal('fetch', mockFetch())

    render(<ThreadView conversationId="conv_1" />)
    await waitFor(() => expect(screen.getByText('Bruno Figarola')).toBeInTheDocument())

    fireEvent.click(await screen.findByRole('button', { name: 'Template' }))
    fireEvent.click(await screen.findByText('Konfirmasi'))

    const picker = await screen.findByLabelText('Isi dari data booking/kontak')
    fireEvent.change(picker, { target: { value: 'Bruno Figarola' } })
    expect(screen.getByLabelText('{{1}}')).toHaveValue('Bruno Figarola')
  })
})

describe('ThreadView initial scroll position', () => {
  // Element.prototype.scrollIntoView is a shared, module-level target -- vi.spyOn wraps
  // whatever is currently installed, so without restoring it after each test the call count
  // would keep accumulating across every test in this block instead of resetting per test.
  afterEach(() => vi.restoreAllMocks())

  const oldMessage = {
    id: 'm_old',
    direction: 'INBOUND',
    content: 'Pesan lama yang sudah dibaca',
    channel: 'OFFICIAL',
    sentBy: 'CUSTOMER',
    deliveryStatus: 'DELIVERED',
    createdAt: '2026-07-01T08:00:00.000Z',
    botTrace: null,
  }
  const newUnreadMessage = {
    id: 'm_new',
    direction: 'INBOUND',
    content: 'Pesan baru yang belum dibaca',
    channel: 'OFFICIAL',
    sentBy: 'CUSTOMER',
    deliveryStatus: 'DELIVERED',
    createdAt: '2026-07-01T09:00:00.000Z',
    botTrace: null,
  }

  function mockFetch(messages: unknown[], lastReadAt: string | null) {
    return vi.fn((url: RequestInfo | URL) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve(messages) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL', assignedAgentId: null, lastReadAt }) } as Response)
    })
  }

  it('scrolls the "Pesan belum dibaca" divider into view when there is an unread message', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView')
    vi.stubGlobal('fetch', mockFetch([oldMessage, newUnreadMessage], '2026-07-01T08:30:00.000Z'))

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Pesan belum dibaca')).toBeInTheDocument())
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ block: 'start' }))
  })

  it('scrolls to the last message (bottom) when everything is already read', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView')
    vi.stubGlobal('fetch', mockFetch([oldMessage, newUnreadMessage], '2026-07-02T00:00:00.000Z'))

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Pesan baru yang belum dibaca')).toBeInTheDocument())
    expect(screen.queryByText('Pesan belum dibaca')).not.toBeInTheDocument()
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ block: 'end' }))
  })

  it('scrolls to the last message on a conversation that has never been opened before (lastReadAt: null)', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView')
    vi.stubGlobal('fetch', mockFetch([oldMessage, newUnreadMessage], null))

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Pesan baru yang belum dibaca')).toBeInTheDocument())
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ block: 'end' }))
  })

  it('only scrolls once, even if messages/detail state updates again later', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView')
    vi.stubGlobal('fetch', mockFetch([oldMessage], '2026-07-02T00:00:00.000Z'))

    render(<ThreadView conversationId="conv_1" />)
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledTimes(1))

    const es = FakeEventSource.instances[0]
    act(() => {
      es.emit({ type: 'message.created', conversationId: 'conv_1', message: newUnreadMessage })
    })

    await waitFor(() => expect(screen.getByText('Pesan baru yang belum dibaca')).toBeInTheDocument())
    expect(scrollSpy).toHaveBeenCalledTimes(1)
  })
})

describe('ThreadView date dividers', () => {
  function mockFetch(messages: unknown[]) {
    return vi.fn((url: RequestInfo | URL) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve(messages) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL', assignedAgentId: null, lastReadAt: null }) } as Response)
    })
  }

  it('labels a message from today as "Hari ini"', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch([
        { id: 'm1', direction: 'INBOUND', content: 'Halo', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: new Date().toISOString(), botTrace: null },
      ])
    )

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Hari ini')).toBeInTheDocument())
  })

  it('labels a message from yesterday as "Kemarin"', async () => {
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    vi.stubGlobal(
      'fetch',
      mockFetch([
        { id: 'm1', direction: 'INBOUND', content: 'Halo kemarin', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: yesterday.toISOString(), botTrace: null },
      ])
    )

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Kemarin')).toBeInTheDocument())
  })

  it('labels an older message with its full date', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch([
        { id: 'm1', direction: 'INBOUND', content: 'Pesan lama', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: '2026-01-05T03:00:00.000Z', botTrace: null },
      ])
    )

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('5 Januari 2026')).toBeInTheDocument())
  })

  it('shows only one divider for consecutive messages on the same day', async () => {
    const today = new Date().toISOString()
    vi.stubGlobal(
      'fetch',
      mockFetch([
        { id: 'm1', direction: 'INBOUND', content: 'Pesan satu', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: today, botTrace: null },
        { id: 'm2', direction: 'OUTBOUND', content: 'Pesan dua', channel: 'OFFICIAL', sentBy: 'AGENT', deliveryStatus: 'SENT', createdAt: today, botTrace: null },
      ])
    )

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Pesan dua')).toBeInTheDocument())
    expect(screen.getAllByText('Hari ini')).toHaveLength(1)
  })

  it('shows a new divider when messages cross a day boundary', async () => {
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    vi.stubGlobal(
      'fetch',
      mockFetch([
        { id: 'm1', direction: 'INBOUND', content: 'Pesan kemarin', channel: 'OFFICIAL', sentBy: 'CUSTOMER', deliveryStatus: 'DELIVERED', createdAt: yesterday.toISOString(), botTrace: null },
        { id: 'm2', direction: 'OUTBOUND', content: 'Pesan hari ini', channel: 'OFFICIAL', sentBy: 'AGENT', deliveryStatus: 'SENT', createdAt: new Date().toISOString(), botTrace: null },
      ])
    )

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Pesan hari ini')).toBeInTheDocument())
    expect(screen.getByText('Kemarin')).toBeInTheDocument()
    expect(screen.getByText('Hari ini')).toBeInTheDocument()
  })
})

// Tahap 1C. Kepala percakapan, bentuk layar sempit, dan aturan gulungan kolom tengah.
describe('ThreadView — kepala, layar sempit, dan gulungan', () => {
  function mockBasic() {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ replyMode: 'MANUAL', contactName: 'Bruno Figarola' }),
      } as Response)
    })
  }

  it('memberi kolomnya nama, dan riwayat pesannya diumumkan sebagai log yang bertambah', async () => {
    mockBasic()
    render(<ThreadView conversationId="conv_1" />)

    expect(await screen.findByRole('region', { name: 'Percakapan' })).toBeInTheDocument()
    expect(screen.getByRole('log', { name: 'Riwayat pesan' })).toBeInTheDocument()
  })

  it('menggulung di dalam riwayatnya sendiri; kolomnya tidak pernah menggulung utuh', async () => {
    mockBasic()
    const { container } = render(<ThreadView conversationId="conv_1" />)
    await screen.findByRole('log', { name: 'Riwayat pesan' })

    // Aturan gulungnya sekarang di CSS (src/app/(app)/new.css): `.col` = kolom flex min-height:0
    // tanpa overflow, `.msgs` = flex:1; min-height:0; overflow:auto. jsdom tidak memuat CSS itu,
    // jadi yang dijaga di sini adalah kelas yang membawanya.
    const column = container.firstElementChild as HTMLElement
    expect(column).toHaveClass('col')
    expect(column).not.toHaveClass('msgs')

    const log = screen.getByRole('log', { name: 'Riwayat pesan' })
    expect(log).toHaveClass('msgs')
    expect(column.contains(log)).toBe(true)
  })

  it('tidak menampilkan tombol kembali kalau tidak ada tempat untuk kembali', async () => {
    mockBasic()
    render(<ThreadView conversationId="conv_1" />)
    await screen.findByRole('log', { name: 'Riwayat pesan' })

    expect(screen.queryByLabelText('Kembali ke daftar percakapan')).not.toBeInTheDocument()
  })

  it('menawarkan jalan kembali ke daftar saat halaman memberinya satu', async () => {
    mockBasic()
    const onBack = vi.fn()
    render(<ThreadView conversationId="conv_1" onBack={onBack} />)

    fireEvent.click(await screen.findByLabelText('Kembali ke daftar percakapan'))
    expect(onBack).toHaveBeenCalled()
  })

  it('mengatakan percakapan ini masih kosong, alih-alih memperlihatkan area kosong tanpa penjelasan', async () => {
    mockBasic()
    render(<ThreadView conversationId="conv_1" />)

    expect(await screen.findByText(/Belum ada pesan di percakapan ini/)).toBeInTheDocument()
  })
})

describe('ThreadView — lompat ke pesan tertentu', () => {
  const inbound = {
    id: 'm_in',
    direction: 'INBOUND',
    content: 'berapa harga ATV sekarang?',
    channel: 'OFFICIAL',
    sentBy: 'CUSTOMER',
    deliveryStatus: 'DELIVERED',
    createdAt: new Date().toISOString(),
    botTrace: null,
    topicLabels: null,
  }
  const botReply = {
    id: 'm_bot',
    direction: 'OUTBOUND',
    content: 'Harga ATV mulai Rp350.000.',
    channel: 'OFFICIAL',
    sentBy: 'BOT',
    deliveryStatus: 'SENT',
    createdAt: new Date().toISOString(),
    botTrace: { mode: 'faq', draft: 'Harga ATV mulai Rp350.000.', sourceTopic: 'price' },
    topicLabels: null,
  }

  function stubThread(messages: unknown[]) {
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve(messages) } as Response)
      if (s.endsWith('/api/accounts')) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL', assignedAgentId: null }) } as Response)
    })
  }

  it('menggulung ke pesan yang diminta, bukan ke bawah', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    stubThread([inbound, botReply])

    render(<ThreadView conversationId="conv_1" focusMessageId="m_bot" />)

    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' }))
    scrollSpy.mockRestore()
  })

  // Ketujuh gap terbuka di produksi hari ini ada di SATU percakapan, jadi "gap berikutnya"
  // hampir selalu berarti pesan lain di thread yang sudah terbuka. ThreadView tidak remount di
  // situ (key-nya conversationId), dan gulungan pertamanya sekali-jalan -- tanpa penanganan
  // khusus, notifikasi kedua hanya memindahkan cincin sorot ke pesan yang bisa jauh di luar
  // layar, dan operator lagi-lagi melihat "tidak terjadi apa-apa".
  it('menggulung ke pesan gap berikutnya di percakapan yang sama', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    stubThread([inbound, botReply])

    const { rerender } = render(<ThreadView conversationId="conv_1" focusMessageId="m_bot" />)
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' }))
    scrollSpy.mockClear()

    rerender(<ThreadView conversationId="conv_1" focusMessageId="m_in" />)

    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' }))
    scrollSpy.mockRestore()
  })

  // Tautan "Lihat pesan" di tab Ringkasan chat menggulung ulang lewat id ini saat butir yang SAMA
  // diklik lagi (URL tidak berubah, jadi efek sorot di atas tidak terpicu).
  it('setiap pesan punya id DOM dari threadMessageDomId, dan scrollToThreadMessage menggulung ke sana', async () => {
    stubThread([inbound, botReply])
    render(<ThreadView conversationId="conv_1" focusMessageId="m_bot" />)
    await waitFor(() => expect(document.getElementById(threadMessageDomId('m_bot'))).not.toBeNull())
    expect(document.getElementById(threadMessageDomId('m_in'))).not.toBeNull()

    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    scrollToThreadMessage('m_bot')
    expect(scrollSpy).toHaveBeenCalledTimes(1)
    expect(scrollSpy.mock.contexts[0]).toBe(document.getElementById(threadMessageDomId('m_bot')))
    scrollToThreadMessage('tidak_ada')
    expect(scrollSpy).toHaveBeenCalledTimes(1)
    scrollSpy.mockRestore()
  })

  it('membuka panel perbaikan untuk pesan yang diminta', async () => {
    stubThread([inbound, botReply])

    render(<ThreadView conversationId="conv_1" focusMessageId="m_bot" />)

    expect(await screen.findByText('Perbaiki jawaban bot')).toBeInTheDocument()
  })

  // Butir Ringkasan chat (`&lihat=1`) hanya menunjukkan pesan sumbernya; membuka panel perbaikan
  // bot di sana mengubah "lihat" menjadi "perbaiki" tanpa diminta.
  it('openFixOnFocus={false}: pesan bot disorot dan digulung, panel perbaikan tidak terbuka', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    stubThread([inbound, botReply])

    render(<ThreadView conversationId="conv_1" focusMessageId="m_bot" openFixOnFocus={false} />)

    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' }))
    expect(screen.getByText('Harga ATV mulai Rp350.000.')).toBeInTheDocument()
    expect(document.getElementById(threadMessageDomId('m_bot'))).toHaveClass('flash')
    expect(screen.queryByText('Perbaiki jawaban bot')).not.toBeInTheDocument()
    scrollSpy.mockRestore()
  })

  it('tanpa focusMessageId, panel perbaikan tidak terbuka sendiri', async () => {
    stubThread([inbound, botReply])

    render(<ThreadView conversationId="conv_1" />)

    await waitFor(() => expect(screen.getByText('Harga ATV mulai Rp350.000.')).toBeInTheDocument())
    expect(screen.queryByText('Perbaiki jawaban bot')).not.toBeInTheDocument()
  })
})

// Tombol "Balas" (`&draft=1`) dan "Follow up" (`&followup=1`) di antrean /summary. Keduanya
// hanya menyiapkan balasan: tidak ada POST ke /api/send di jalur mana pun.
describe('ThreadView — siap kirim dari antrean', () => {
  const HOUR = 60 * 60 * 1000
  const inbound = (createdAt: string) => ({
    id: 'm_in',
    direction: 'INBOUND',
    content: 'berapa harga ATV sekarang?',
    channel: 'OFFICIAL',
    sentBy: 'CUSTOMER',
    deliveryStatus: 'DELIVERED',
    createdAt,
    botTrace: null,
    topicLabels: null,
    draft: null,
  })
  const draftView = {
    id: 'draft_1',
    sourceMessageId: 'm_in',
    text: 'Harga ATV mulai Rp350.000.',
    generatedText: 'Harga ATV mulai Rp350.000.',
    mode: 'faq',
    handoffReason: null,
    decision: null,
    suggestions: [],
    knowledgeGaps: [],
    generatedAt: new Date().toISOString(),
    generatedByName: null,
    editedAt: null,
    editedByName: null,
    sentAt: null,
    sentByName: null,
    sentMessageId: null,
  }

  function stubThread(messages: unknown[]) {
    vi.mocked(fetch).mockImplementation((url, init) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => Promise.resolve(messages) } as Response)
      if (s.endsWith('/draft') && init?.method === 'POST')
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(draftView) } as Response)
      if (s === '/api/settings') return Promise.resolve({ ok: true, json: () => Promise.resolve({ defaultChannel: 'OFFICIAL' }) } as Response)
      if (s === '/api/templates') return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL', platform: 'WHATSAPP' }) } as Response)
    })
  }

  const callsTo = (predicate: (url: string, init?: RequestInit) => boolean) =>
    vi.mocked(fetch).mock.calls.filter(([url, init]) => predicate(String(url), init))

  it('autoDraft: draft untuk pesan masuk yang disorot disusun tepat sekali dan ditampilkan', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    stubThread([inbound(new Date().toISOString())])

    render(<ThreadView conversationId="conv_1" focusMessageId="m_in" autoDraft />)

    expect(await screen.findByText('Draft jawaban bot')).toBeInTheDocument()
    expect(callsTo((url, init) => url.endsWith('/messages/m_in/draft') && init?.method === 'POST')).toHaveLength(1)
    expect(callsTo((url) => url.startsWith('/api/send'))).toHaveLength(0)
    scrollSpy.mockRestore()
  })

  const msg = (id: string, over: Record<string, unknown> = {}) => ({ ...inbound(new Date().toISOString()), id, ...over })
  const draftPosts = () => callsTo((url, init) => url.endsWith('/draft') && init?.method === 'POST')

  it('autoDraft: dua pesan masuk berturut-turut -> draft untuk yang KEDUA, sorotan tetap di pesan fokus', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    stubThread([msg('m_in', { content: 'Halo' }), msg('m_in2', { content: 'Berapa harga ATV?' })])

    render(<ThreadView conversationId="conv_1" focusMessageId="m_in" autoDraft />)

    await waitFor(() => expect(draftPosts()).toHaveLength(1))
    expect(String(draftPosts()[0][0])).toBe('/api/conversations/conv_1/messages/m_in2/draft')
    expect(document.getElementById(threadMessageDomId('m_in'))).toHaveClass('flash')
    expect(document.getElementById(threadMessageDomId('m_in2'))).not.toHaveClass('flash')
    scrollSpy.mockRestore()
  })

  it('autoDraft: pesan pertama non-teks, kedua teks -> draft untuk yang kedua', async () => {
    stubThread([msg('m_in', { type: 'image', content: null, mediaUrl: '/api/media/m_in' }), msg('m_in2')])
    render(<ThreadView conversationId="conv_1" focusMessageId="m_in" autoDraft />)
    await waitFor(() => expect(draftPosts()).toHaveLength(1))
    expect(String(draftPosts()[0][0])).toBe('/api/conversations/conv_1/messages/m_in2/draft')
  })

  it('autoDraft: semua pesan di run non-teks -> catatan tampil, tanpa POST', async () => {
    stubThread([
      msg('m_in', { type: 'image', content: null, mediaUrl: '/api/media/m_in' }),
      msg('m_in2', { type: 'sticker', content: null }),
      { ...msg('m_out'), direction: 'OUTBOUND', sentBy: 'AGENT', content: 'Baik kak' },
      msg('m_in3', { content: 'pertanyaan di run lain' }),
    ])
    render(<ThreadView conversationId="conv_1" focusMessageId="m_in" autoDraft />)
    expect(await screen.findByText(/Tidak ada pesan teks dari pelanggan di sini/)).toBeInTheDocument()
    expect(draftPosts()).toHaveLength(0)
  })

  it('autoDraft: fokus berpindah di percakapan yang sudah terbuka -> tepat satu POST, ke target baru', async () => {
    stubThread([
      msg('m_a', { draft: draftView }),
      { ...msg('m_out'), direction: 'OUTBOUND', sentBy: 'AGENT', content: 'Baik kak' },
      msg('m_b', { content: 'Halo lagi' }),
      msg('m_c', { content: 'Kalau 3 orang berapa?' }),
    ])
    const { rerender } = render(<ThreadView conversationId="conv_1" focusMessageId="m_a" autoDraft />)
    expect(await screen.findByText('Draft jawaban bot')).toBeInTheDocument()
    expect(draftPosts()).toHaveLength(0)

    rerender(<ThreadView conversationId="conv_1" focusMessageId="m_b" autoDraft />)
    await waitFor(() => expect(draftPosts()).toHaveLength(1))
    expect(String(draftPosts()[0][0])).toBe('/api/conversations/conv_1/messages/m_c/draft')
    // Render ulang dengan fokus yang sama tidak memicu lagi.
    rerender(<ThreadView conversationId="conv_1" focusMessageId="m_b" autoDraft />)
    await Promise.resolve()
    expect(draftPosts()).toHaveLength(1)
  })

  it('followUp: pemilih template tidak terbuka sebelum /messages selesai', async () => {
    let resolveMessages: (value: unknown[]) => void = () => {}
    const pending = new Promise<unknown[]>((resolve) => {
      resolveMessages = resolve
    })
    vi.mocked(fetch).mockImplementation((url) => {
      const s = String(url)
      if (s.endsWith('/messages')) return Promise.resolve({ ok: true, json: () => pending } as Response)
      if (s === '/api/settings') return Promise.resolve({ ok: true, json: () => Promise.resolve({ defaultChannel: 'OFFICIAL' }) } as Response)
      if (s === '/api/templates') return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ replyMode: 'MANUAL', platform: 'WHATSAPP' }) } as Response)
    })

    render(<ThreadView conversationId="conv_1" followUp />)
    // Detail dan settings sudah mendarat; hanya /messages yang tertahan.
    await waitFor(() => expect(callsTo((url) => url === '/api/settings')).toHaveLength(1))
    await waitFor(() => expect(callsTo((url) => url === '/api/conversations/conv_1')).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText('TEMPLATE RESMI (META)')).not.toBeInTheDocument()
    expect(callsTo((url) => url === '/api/templates')).toHaveLength(0)

    await act(async () => {
      resolveMessages([inbound(new Date(Date.now() - 30 * HOUR).toISOString())])
    })
    expect(await screen.findByText('TEMPLATE RESMI (META)')).toBeInTheDocument()
  })

  it('tanpa autoDraft tidak ada draft yang disusun', async () => {
    stubThread([inbound(new Date().toISOString())])
    render(<ThreadView conversationId="conv_1" focusMessageId="m_in" />)
    await screen.findByText('berapa harga ATV sekarang?')
    openMessageMenu()
    expect(screen.getByRole('menuitem', { name: 'Minta usulan' })).toBeInTheDocument()
    expect(callsTo((url) => url.endsWith('/draft'))).toHaveLength(0)
  })

  it('followUp + pesan masuk terakhir > 24 jam: pemilih template resmi terbuka', async () => {
    stubThread([inbound(new Date(Date.now() - 30 * HOUR).toISOString())])
    render(<ThreadView conversationId="conv_1" followUp />)
    expect(await screen.findByText('TEMPLATE RESMI (META)')).toBeInTheDocument()
    expect(callsTo((url) => url.startsWith('/api/send'))).toHaveLength(0)
  })

  it('followUp + pesan masuk terakhir < 24 jam: kotak balasan difokuskan', async () => {
    stubThread([inbound(new Date(Date.now() - 2 * HOUR).toISOString())])
    render(<ThreadView conversationId="conv_1" followUp />)
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Pesan' })).toHaveFocus())
    expect(screen.queryByText('TEMPLATE RESMI (META)')).not.toBeInTheDocument()
  })
})
