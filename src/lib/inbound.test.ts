import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import { Prisma, type PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import {
  ingestMetaMessage,
  scheduleBotRun,
  runBotForConversation,
  __resetPendingBurstsForTests,
  type MetaWebhookPayload,
} from './inbound'
import { defaultReplyMode } from '@/lib/inbox/reply-mode'
import { generateSuggestionsForLatest } from '@/lib/inbox/suggestions'
import { decideAndRespond } from '@/lib/bot/orchestrator'
import { __resetRateLimiterForTests } from '@/lib/bot/rate-limiter'
import { sendMessage } from '@/lib/send'
import { broadcast } from '@/lib/realtime'
import { recordUnsourcedReplyGap } from '@/lib/inbox/gap-log'
import { classifyAndStoreTopicLabels } from '@/lib/inbox/topic-labels'
import { ingestMessengerPayload } from '@/lib/inbound-messenger'
import { runBookingExtractionNow, scheduleBookingExtraction } from '@/lib/booking-actions/schedule'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/inbox/suggestions', () => ({ generateSuggestionsForLatest: vi.fn() }))
vi.mock('@/lib/bot/orchestrator', () => ({ decideAndRespond: vi.fn() }))
vi.mock('@/lib/send', () => ({ sendMessage: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ broadcast: vi.fn() }))
vi.mock('@/lib/inbox/topic-labels', () => ({ classifyAndStoreTopicLabels: vi.fn() }))
vi.mock('@/lib/inbox/gap-log', () => ({ recordUnsourcedReplyGap: vi.fn() }))
vi.mock('@/lib/inbound-messenger', () => ({ ingestMessengerPayload: vi.fn() }))
vi.mock('@/lib/booking-actions/schedule', () => ({ scheduleBookingExtraction: vi.fn(), runBookingExtractionNow: vi.fn() }))

const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

beforeEach(() => {
  mockReset(mockPrisma)
  // Bawaan: pesan tidak menjadi kartu aksi booking, jadi bot menjawab seperti biasa.
  vi.mocked(runBookingExtractionNow).mockReset().mockResolvedValue(false)
  // decideAndRespond/sendMessage are plain vi.fn() module mocks (not reset by mockReset(mockPrisma)
  // above), so without this their call history leaks across tests and, absent a default resolved
  // value, a pre-existing test with replyMode: 'AUTO' would crash on `decision.mode` being undefined.
  // 'handoff' is a safe no-op default since it triggers no sendMessage call.
  vi.mocked(decideAndRespond).mockReset().mockResolvedValue({ mode: 'handoff', reason: 'default test stub' })
  vi.mocked(sendMessage).mockReset()
  vi.mocked(scheduleBookingExtraction).mockReset()
  vi.mocked(broadcast).mockReset()
  // Default: klasifikasi selesai tanpa label. Tanpa nilai ini `.catch` di jalur ingest akan
  // dipanggil pada `undefined` untuk setiap test lama yang membuat pesan berteks.
  vi.mocked(classifyAndStoreTopicLabels).mockReset().mockResolvedValue(null)
  vi.mocked(recordUnsourcedReplyGap).mockReset().mockResolvedValue(undefined)
  // Read by defaultReplyMode() whenever a new conversation is created, so a brand-new
  // conversation starts in whatever state the per-platform toggle currently dictates.
  // Matches the schema defaults: only WhatsApp on, the other three platforms off.
  mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({
    botAutoReplyAll: true,
    skipBotForIndonesianNumbers: false,
    botEnabledWhatsapp: true,
    botEnabledInstagram: false,
    botEnabledFacebook: false,
    botEnabledEmail: false,
  } as never)
  // The two operator-editable bot sentences (runtime-integration.ts). Null by default so every
  // pre-existing test sees the code's own wording, which is what they were written against.
  mockPrisma.settings.findUnique.mockResolvedValue({ fallbackReply: null, handoffReply: null } as never)
  // flushBurst's own fresh re-check (see scheduleBotRun's header) -- default to "still on" so
  // every existing botEnabled:true test doesn't have to know this second read exists.
  mockPrisma.conversation.findUnique.mockResolvedValue({ replyMode: 'AUTO' } as never)
  // vi.stubGlobal('fetch', ...) is not undone between tests by default, so a leaked stub from a
  // previous test would silently satisfy an avatar fetch a later test never meant to allow.
  vi.unstubAllGlobals()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // Phase 3 audit recording runs inside runBotForConversation. Stubbed here so the many
  // pre-existing tests below exercise the same path production does, without every one of
  // them needing to know the audit table exists.
  mockPrisma.botDecisionRun.create.mockResolvedValue({ id: 'run_1' } as never)
  mockPrisma.botDecisionRun.update.mockResolvedValue({ id: 'run_1' } as never)
  // Dual-write target (Task 4). Defaulted here so every pre-existing test below -- written
  // before ChannelIdentity existed -- doesn't need to know upsertChannelIdentity's return value
  // is read (`identity.id`) before conversation.upsert is even called.
  mockPrisma.channelIdentity.upsert.mockResolvedValue({ id: 'ci_default', contactId: 'contact_1' } as never)
  vi.mocked(ingestMessengerPayload).mockReset()
})

const contactRow = {
  id: 'contact_1',
  phone: '6281234567890',
  name: 'Bruno Figarola',
  avatarUrl: null,
  avatarCheckedAt: null,
  source: null,
  createdAt: new Date(),
}

const conversationRow = {
  id: 'conv_1',
  contactId: 'contact_1',
  botEnabled: true,
  replyMode: 'AUTO' as const,
  assignedAgentId: null,
  status: 'OPEN' as const,
  pipelineStage: 'new',
  bookingData: null,
  bookingCheckedAt: null,
  orderChannel: null,
  tripBrief: null,
  lastMessageAt: new Date(),
  lastReadAt: null,
  isPinned: false,
  isTest: false,
  dryRun: false,
  createdAt: new Date(),
  channelIdentityId: null,
  externalThreadId: '',
  mailAccountId: null,
  subject: null,
  mailAutomated: false,
  chatReview: null,
  chatReviewAt: null,
}

const samplePayload = {
  entry: [{
    changes: [{
      value: {
        contacts: [{ profile: { name: 'Bruno Figarola' }, wa_id: '6281234567890' }],
        messages: [{
          id: 'wamid.ABC123',
          from: '6281234567890',
          timestamp: '1700000000',
          type: 'text',
          text: { body: 'Halo, mau tanya paket Ijen' },
        }],
      },
    }],
  }],
}

/** Stubs the happy path everything-exists case so individual tests only override what they care about. */
function stubHappyPath(overrides: { contact?: object; conversation?: object } = {}) {
  mockPrisma.message.findUnique.mockResolvedValue(null)
  // Kontak dicari lewat ChannelIdentity sekarang (Task 5b), bukan contact.upsert({ where: {
  // phone } }). Default channelIdentity.findUnique tidak di-stub di sini (resolve ke
  // `undefined`, falsy), jadi jalur default adalah "identitas belum ada" -> contact.create.
  // Test yang perlu jalur "identitas sudah ada" meng-override channelIdentity.findUnique
  // sendiri, dan contact.update di bawah ini echo balik `where.id` supaya kontak yang
  // dikembalikan tetap kontak yang sama dengan yang diminta test itu.
  mockPrisma.contact.create.mockResolvedValue({ ...contactRow, avatarUrl: 'x', ...overrides.contact } as never)
  mockPrisma.contact.update.mockImplementation(
    ((args: { where: { id: string } }) =>
      Promise.resolve({ ...contactRow, avatarUrl: 'x', ...overrides.contact, id: args.where.id })) as never,
  )
  mockPrisma.conversation.upsert.mockResolvedValue({ ...conversationRow, ...overrides.conversation } as never)
  mockPrisma.message.create.mockResolvedValue({ id: 'msg_new' } as never)
}

describe('ingestMetaMessage', () => {
  it('creates Contact, Conversation, and Message when none exist', async () => {
    mockPrisma.message.findUnique.mockResolvedValue(null)
    mockPrisma.contact.create.mockResolvedValue(contactRow)
    mockPrisma.conversation.upsert.mockResolvedValue(conversationRow)
    mockPrisma.waNumber.findFirst.mockResolvedValue({ coexistBaseUrl: 'http://x' } as never)
    mockPrisma.message.create.mockResolvedValue({} as never)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ url: null }) }))

    const result = await ingestMetaMessage(samplePayload)

    expect(result).toEqual({ processed: 1, skipped: 0, statusUpdates: 0, templateStatusUpdates: 0, echoed: 0 })
    // Identitas belum pernah ada (channelIdentity.findUnique tidak di-stub -> falsy), jadi
    // kontak dibuat baru lewat contact.create, bukan contact.upsert({ where: { phone } }) yang
    // berhenti dikompilasi begitu Task 9 melepas Contact.phone @unique.
    expect(mockPrisma.contact.create).toHaveBeenCalledWith({
      data: { phone: '6281234567890', name: 'Bruno Figarola' },
    })
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ externalId: 'wamid.ABC123', direction: 'INBOUND', sentBy: 'CUSTOMER' }),
    }))
  })

  it('skips a message already ingested (retry from Meta)', async () => {
    mockPrisma.message.findUnique.mockResolvedValue({ id: 'msg_existing' } as never)

    const result = await ingestMetaMessage(samplePayload)

    expect(result).toEqual({ processed: 0, skipped: 1, statusUpdates: 0, templateStatusUpdates: 0, echoed: 0 })
    expect(mockPrisma.message.create).not.toHaveBeenCalled()
  })

  it('treats a concurrent duplicate create (P2002 unique constraint) as an idempotent skip', async () => {
    // Simulates two concurrent deliveries of the same Meta webhook retry both passing the
    // findUnique idempotency check (both see null) before either message.create() commits.
    // The DB's @unique constraint on externalId rejects the loser's insert with P2002; the
    // function must swallow that and report a clean skip instead of throwing/500ing.
    mockPrisma.message.findUnique.mockResolvedValue(null)
    mockPrisma.contact.create.mockResolvedValue({ ...contactRow, avatarUrl: 'x' })
    mockPrisma.conversation.upsert.mockResolvedValue(conversationRow)
    mockPrisma.message.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`externalId`)', {
        code: 'P2002',
        clientVersion: '7.9.0',
      })
    )

    const result = await ingestMetaMessage(samplePayload)

    expect(result).toEqual({ processed: 0, skipped: 1, statusUpdates: 0, templateStatusUpdates: 0, echoed: 0 })
  })

  it('menulis ChannelIdentity WhatsApp untuk pesan masuk', async () => {
    stubHappyPath()
    await ingestMetaMessage(samplePayload)

    expect(mockPrisma.channelIdentity.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { platform_externalId: { platform: 'WHATSAPP', externalId: '6281234567890' } },
      }),
    )
  })

  it('menautkan conversation ke ChannelIdentity yang baru ditulis', async () => {
    stubHappyPath()
    mockPrisma.channelIdentity.upsert.mockResolvedValue({ id: 'ci_wa_1', contactId: 'contact_1' } as never)

    await ingestMetaMessage(samplePayload)

    const arg = mockPrisma.conversation.upsert.mock.calls[0][0]
    // `where` sendiri sudah dikunci lewat channelIdentityId (Task 5b) -- `update` tidak perlu
    // menulisnya lagi karena baris yang ditemukan sudah pasti identitas yang sama.
    expect(arg.where).toEqual({
      channelIdentityId_externalThreadId: { channelIdentityId: 'ci_wa_1', externalThreadId: '' },
    })
    expect(arg.create).toEqual(expect.objectContaining({ channelIdentityId: 'ci_wa_1' }))
  })
})

describe('pencarian lepas dari kunci unik lama', () => {
  it('mencari conversation lewat kunci benang, bukan lewat contactId', async () => {
    stubHappyPath()
    mockPrisma.channelIdentity.findUnique.mockResolvedValue({ contactId: 'contact_1' } as never)
    mockPrisma.channelIdentity.upsert.mockResolvedValue({ id: 'ci_wa_1', contactId: 'contact_1' } as never)

    await ingestMetaMessage(samplePayload)

    const arg = mockPrisma.conversation.upsert.mock.calls[0][0]
    expect(arg.where).toEqual({
      channelIdentityId_externalThreadId: { channelIdentityId: 'ci_wa_1', externalThreadId: '' },
    })
  })

  // contact.upsert({ where: { phone } }) berhenti dikompilasi begitu Task 9 melepas
  // Contact.phone @unique. Kontak dicari lewat identitasnya, bukan lewat nomornya.
  it('tidak pernah memanggil contact.upsert', async () => {
    stubHappyPath()
    mockPrisma.channelIdentity.findUnique.mockResolvedValue({ contactId: 'contact_1' } as never)

    await ingestMetaMessage(samplePayload)

    expect(mockPrisma.contact.upsert).not.toHaveBeenCalled()
  })

  it('memakai kontak yang sudah tertaut ke identitas itu', async () => {
    stubHappyPath()
    mockPrisma.channelIdentity.findUnique.mockResolvedValue({ contactId: 'contact_lama' } as never)

    await ingestMetaMessage(samplePayload)

    expect(mockPrisma.contact.create).not.toHaveBeenCalled()
    // upsertChannelIdentity() (src/lib/channel/identity.ts) membungkus argumen prisma di
    // bawah `create`/`update`, bukan top-level -- contactId lama harus mengalir ke sana.
    expect(mockPrisma.channelIdentity.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ contactId: 'contact_lama' }) }),
    )
  })

  it('membuat kontak baru saat identitasnya belum pernah ada', async () => {
    stubHappyPath()
    mockPrisma.channelIdentity.findUnique.mockResolvedValue(null as never)
    mockPrisma.contact.create.mockResolvedValue({ id: 'contact_baru', phone: '6281234567890' } as never)

    await ingestMetaMessage(samplePayload)

    expect(mockPrisma.contact.create).toHaveBeenCalled()
  })

  // --- Temuan I-4/I-5: balapan kontak ganda ---
  //
  // Contact.phone tidak lagi @unique, jadi dua pesan pertama yang nyaris bersamaan dari nomor
  // baru yang sama sama-sama gagal menemukan identitas dan sama-sama membuat Contact (A dan B).
  // upsertChannelIdentity mengikat identitas ke salah satunya saja dan mengembalikan pemilik
  // yang sebenarnya lewat `contactId`. Yang kalah balapan HARUS memakai nilai itu, bukan
  // `contact.id` hasil create-nya sendiri: kalau tidak, Conversation.contactId dan
  // ChannelIdentity.contactId menunjuk Contact berbeda selamanya, dan
  // src/app/api/send/route.ts menjawab 404 "Percakapan tidak ditemukan" untuk nomor yang
  // thread-nya jelas ada di Inbox.
  it('memakai contactId milik identitas untuk percakapan, bukan kontak yang baru saja dibuat sendiri', async () => {
    stubHappyPath()
    mockPrisma.channelIdentity.findUnique.mockResolvedValue(null as never)
    // Request ini kalah balapan: ia membuat contact_B, tapi identitasnya sudah terikat ke
    // contact_A milik request yang menang.
    mockPrisma.contact.create.mockResolvedValue({ id: 'contact_B', phone: '6281234567890', name: null } as never)
    mockPrisma.channelIdentity.upsert.mockResolvedValue({ id: 'ci_wa_1', contactId: 'contact_A' } as never)

    await ingestMetaMessage(samplePayload)

    expect(mockPrisma.conversation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ contactId: 'contact_A' }),
    }))
  })

  it('echo coexistence juga memakai contactId milik identitas', async () => {
    stubHappyPath()
    mockPrisma.channelIdentity.findUnique.mockResolvedValue(null as never)
    mockPrisma.contact.create.mockResolvedValue({ id: 'contact_B', phone: '6281234567890', name: null } as never)
    mockPrisma.channelIdentity.upsert.mockResolvedValue({ id: 'ci_wa_1', contactId: 'contact_A' } as never)
    mockPrisma.message.findFirst.mockResolvedValue(null as never)

    await ingestMetaMessage({
      entry: [{ changes: [{ value: { message_echoes: [
        { id: 'wamid.echo_race', from: '628999', to: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: 'halo' } },
      ] } }] }],
    })

    expect(mockPrisma.conversation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ contactId: 'contact_A' }),
    }))
  })
})

describe('defaultReplyMode (new conversation creation)', () => {
  const usPayload = {
    entry: [{
      changes: [{
        value: {
          contacts: [{ profile: { name: 'John Doe' }, wa_id: '12025551234' }],
          messages: [{ id: 'wamid.US1', from: '12025551234', timestamp: '1700000000', type: 'text', text: { body: 'Hi' } }],
        },
      }],
    }],
  }

  it('starts a brand-new conversation active when botEnabledWhatsapp is on and the Indonesia filter is off', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ botAutoReplyAll: true, botEnabledWhatsapp: true, skipBotForIndonesianNumbers: false } as never)
    stubHappyPath()

    await ingestMetaMessage(samplePayload)

    expect(mockPrisma.conversation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ replyMode: 'AUTO' }),
    }))
  })

  // The operator-facing feature this describe block exists for: an Indonesian contact's very
  // first conversation must start inactive too when the filter is on, not just existing
  // conversations caught by the toggle route's own bulk write.
  it('starts a brand-new INDONESIAN-number conversation inactive when the Indonesia filter is on, even though botEnabledWhatsapp is on', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ botAutoReplyAll: true, botEnabledWhatsapp: true, skipBotForIndonesianNumbers: true } as never)
    stubHappyPath()

    await ingestMetaMessage(samplePayload) // samplePayload's contact is 6281234567890 -- Indonesian

    expect(mockPrisma.conversation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ replyMode: 'MANUAL' }),
    }))
  })

  it('still starts a NON-Indonesian conversation active when the Indonesia filter is on', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ botAutoReplyAll: true, botEnabledWhatsapp: true, skipBotForIndonesianNumbers: true } as never)
    // defaultReplyMode() now checks message.from straight off the payload (Task 5b), not the
    // upserted contact's phone -- usPayload's own `from` (12025551234, non-Indonesian) is
    // already enough, no contact override needed.
    stubHappyPath()

    await ingestMetaMessage(usPayload)

    expect(mockPrisma.conversation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ replyMode: 'AUTO' }),
    }))
  })

  // --- The OR that used to be here ---
  //
  // `defaultReplyMode` used to read `settings.skipBotForIndonesianNumbers || skipViaRule`,
  // where `skipViaRule` came from a published rule row. Either switch being on won,
  // which made the whole draft -> review -> approve -> publish cycle for that rule a no-op in
  // the direction that mattered: publishing it as DISABLED changed nothing while the Settings
  // toggle was on. These two tests pin the column as the single writer, both ways.
  it('answers an Indonesian number as soon as the column is false — nothing else can force a skip', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ botAutoReplyAll: true, botEnabledWhatsapp: true, skipBotForIndonesianNumbers: false } as never)
    stubHappyPath()

    await ingestMetaMessage(samplePayload) // 6281234567890 -- Indonesian

    expect(mockPrisma.conversation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ replyMode: 'AUTO' }),
    }))
    // One read, of one row. A second source consulted here is exactly the bug being pinned.
    expect(mockPrisma.settings.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 1 } })
  })

  it('has no second source to OR the skip decision against, in the source itself', () => {
    // Asserted against the file because the failure mode is a re-added fallback that no
    // behavioural test would catch: a second reader that agrees with the column today and
    // silently overrides it the day somebody turns the column off.
    const source = readFileSync(path.resolve(__dirname, 'inbox/reply-mode.ts'), 'utf8')
    const start = source.indexOf('async function defaultReplyMode')
    const body = source.slice(start, source.indexOf('\n}', start))

    expect(start).toBeGreaterThan(-1)
    expect(body).not.toContain('||')
    // The import list is the complete set of Bot Control modules that could influence the
    // decision, so pinning it to the audit recorder alone is what says "no rule loader here".
    const botControlImports = [...source.matchAll(/from '@\/lib\/bot-control\/([\w-]+)'/g)].map((m) => m[1])
    expect(botControlImports).toEqual([])
  })

  it('the Indonesia filter never overrides botEnabledWhatsapp being off -- both must independently allow the bot', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ botAutoReplyAll: true, botEnabledWhatsapp: false, skipBotForIndonesianNumbers: false } as never)
    stubHappyPath()

    await ingestMetaMessage(usPayload)

    expect(mockPrisma.conversation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ replyMode: 'MANUAL' }),
    }))
  })

  // --- Temuan C-1: regresi produksi ---
  //
  // Saat migrasi multi-channel, baris terakhir defaultReplyMode berubah dari
  // `return settings.botAutoReplyAll` menjadi `return settings[TOGGLE_BY_PLATFORM[...]]`, dan
  // SETIAP test di blok ini ikut diganti namanya dari `botAutoReplyAll` ke
  // `botEnabledWhatsapp`. Tidak ada satu pun test yang dihapus -- itulah kenapa hilangnya
  // cakupan ini tidak terlihat sama sekali di diff. Akibatnya di produksi: operator menekan
  // "Matikan (Off)" (botAutoReplyAll=false, 405 percakapan ikut mati), tapi
  // botEnabledWhatsapp tetap true, sehingga nomor yang baru pertama kali menulis mendapat
  // percakapan yang lahir botEnabled:true dan dibalas bot -- sementara /chatbot menampilkan
  // "Bot: Off (Manual per Chat)".
  //
  // Dua test di bawah menjaga kedua arah sakelar global, terpisah dari sakelar platform.
  it('starts a brand-new conversation INACTIVE when the global botAutoReplyAll is off, even though botEnabledWhatsapp is on', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ botAutoReplyAll: false, botEnabledWhatsapp: true, skipBotForIndonesianNumbers: false } as never)
    stubHappyPath()

    await ingestMetaMessage(usPayload)

    expect(mockPrisma.conversation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ replyMode: 'MANUAL' }),
    }))
  })

  it('needs BOTH switches on: global off + platform off is off too', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({ botAutoReplyAll: false, botEnabledWhatsapp: false, skipBotForIndonesianNumbers: false } as never)

    await expect(defaultReplyMode({ platform: 'WHATSAPP', phone: '12025551234' })).resolves.toBe('MANUAL')
  })
})

describe('defaultReplyMode per platform', () => {
  // Sakelar global mati = semua platform mati, apa pun posisi sakelar per-channel-nya
  // (Temuan C-1). Diuji lewat keempat platform sekaligus supaya penambahan channel baru yang
  // lupa melewati gerbang global langsung terlihat.
  it('sakelar global mati mematikan keempat platform', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({
      botAutoReplyAll: false, skipBotForIndonesianNumbers: false,
      botEnabledWhatsapp: true, botEnabledFacebook: true,
      botEnabledInstagram: true, botEnabledEmail: true,
    } as never)

    await expect(defaultReplyMode({ platform: 'WHATSAPP', phone: '491234567' })).resolves.toBe('MANUAL')
    await expect(defaultReplyMode({ platform: 'FACEBOOK', phone: null })).resolves.toBe('MANUAL')
    await expect(defaultReplyMode({ platform: 'INSTAGRAM', phone: null })).resolves.toBe('MANUAL')
    await expect(defaultReplyMode({ platform: 'EMAIL', phone: null })).resolves.toBe('MANUAL')
  })

  it('memakai sakelar WhatsApp untuk percakapan WhatsApp', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({
      botAutoReplyAll: true, skipBotForIndonesianNumbers: false,
      botEnabledWhatsapp: false, botEnabledFacebook: true,
      botEnabledInstagram: false, botEnabledEmail: false,
    } as never)

    await expect(defaultReplyMode({ platform: 'WHATSAPP', phone: '491234567' })).resolves.toBe('MANUAL')
  })

  it('memakai sakelar Facebook untuk percakapan Facebook', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({
      botAutoReplyAll: true, skipBotForIndonesianNumbers: false,
      botEnabledWhatsapp: false, botEnabledFacebook: true,
      botEnabledInstagram: false, botEnabledEmail: false,
    } as never)

    await expect(defaultReplyMode({ platform: 'FACEBOOK', phone: null })).resolves.toBe('AUTO')
  })

  // Tanpa penjagaan hasPhoneNumber(), PSID Facebook berupa angka panjang bisa lolos ke
  // regex /^62\d+$/ kalau suatu saat regexnya dilonggarkan -- dan filter nomor Indonesia
  // akan diam-diam mematikan bot di channel yang sama sekali tidak punya nomor telepon.
  it('filter nomor Indonesia tidak pernah berlaku di platform non-telepon', async () => {
    mockPrisma.settings.findUniqueOrThrow.mockResolvedValue({
      botAutoReplyAll: true, skipBotForIndonesianNumbers: true,
      botEnabledWhatsapp: true, botEnabledFacebook: true,
      botEnabledInstagram: true, botEnabledEmail: true,
    } as never)

    await expect(defaultReplyMode({ platform: 'FACEBOOK', phone: '628123456789' })).resolves.toBe('AUTO')
    await expect(defaultReplyMode({ platform: 'WHATSAPP', phone: '628123456789' })).resolves.toBe('MANUAL')
  })
})

describe('ingestMetaMessage batching', () => {
  // Meta's Cloud API batches: entry, changes and messages are all arrays and a single
  // webhook delivery routinely carries several messages. Reading index [0] at each level
  // dropped everything after the first while still answering 200 -- so Meta never retried
  // and the extra customer messages were lost permanently and invisibly.
  const twoMessagePayload = {
    entry: [{
      changes: [{
        value: {
          contacts: [{ profile: { name: 'Bruno Figarola' }, wa_id: '6281234567890' }],
          messages: [
            { id: 'wamid.ONE', from: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: 'Halo' } },
            { id: 'wamid.TWO', from: '6281234567890', timestamp: '1700000005', type: 'text', text: { body: 'Masih ada slot?' } },
          ],
        },
      }],
    }],
  }

  it('ingests every message in a batched delivery, not just the first', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })

    const result = await ingestMetaMessage(twoMessagePayload)

    expect(result).toEqual({ processed: 2, skipped: 0, statusUpdates: 0, templateStatusUpdates: 0, echoed: 0 })
    const externalIds = mockPrisma.message.create.mock.calls.map((c) => (c[0] as { data: { externalId?: string } }).data.externalId)
    expect(externalIds).toEqual(['wamid.ONE', 'wamid.TWO'])
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ externalId: 'wamid.TWO', content: 'Masih ada slot?', direction: 'INBOUND' }),
    }))
  })

  it('iterates multiple entries and multiple changes, sourcing the profile name from each change', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })

    const result = await ingestMetaMessage({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ profile: { name: 'Bruno' }, wa_id: '628111' }],
                messages: [{ id: 'wamid.A', from: '628111', timestamp: '1700000000', type: 'text', text: { body: 'a' } }],
              },
            },
            {
              value: {
                contacts: [{ profile: { name: 'Ayu' }, wa_id: '628222' }],
                messages: [{ id: 'wamid.B', from: '628222', timestamp: '1700000001', type: 'text', text: { body: 'b' } }],
              },
            },
          ],
        },
        {
          changes: [
            {
              value: {
                contacts: [{ profile: { name: 'Citra' }, wa_id: '628333' }],
                messages: [{ id: 'wamid.C', from: '628333', timestamp: '1700000002', type: 'text', text: { body: 'c' } }],
              },
            },
          ],
        },
      ],
    })

    expect(result.processed).toBe(3)
    // The profile name must come from the SAME change as the message -- a hoisted
    // contacts[0] would label every contact 'Bruno'.
    expect(mockPrisma.contact.create).toHaveBeenCalledWith({ data: { phone: '628222', name: 'Ayu' } })
    expect(mockPrisma.contact.create).toHaveBeenCalledWith({ data: { phone: '628333', name: 'Citra' } })
  })

  it('tolerates a payload with no entry/changes/messages at all', async () => {
    const result = await ingestMetaMessage({})
    expect(result).toEqual({ processed: 0, skipped: 0, statusUpdates: 0, templateStatusUpdates: 0, echoed: 0 })
    expect(mockPrisma.message.create).not.toHaveBeenCalled()
  })
})

describe('ingestMetaMessage timestamp handling', () => {
  it('falls back to the current time when the Meta timestamp is missing or garbage', async () => {
    // Number(undefined) / Number('not-a-number') is NaN -> `Invalid Date`, which Prisma
    // rejects on write, failing ingestion of an otherwise perfectly good message.
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })

    const before = Date.now()
    await ingestMetaMessage({
      entry: [{ changes: [{ value: { messages: [{ id: 'wamid.BAD', from: '628111', timestamp: 'garbage', type: 'text', text: { body: 'hi' } }] } }] }],
    })

    const createdAt = (mockPrisma.message.create.mock.calls[0][0] as { data: { createdAt: Date } }).data.createdAt
    expect(Number.isNaN(createdAt.getTime())).toBe(false)
    expect(createdAt.getTime()).toBeGreaterThanOrEqual(before)
  })
})

describe('ingestMetaMessage media messages', () => {
  it('stores mediaId, mimeType, and the caption as content for an inbound image', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })

    await ingestMetaMessage({
      entry: [{
        changes: [{
          value: {
            messages: [{
              id: 'wamid.IMG1',
              from: '6281234567890',
              timestamp: '1700000000',
              type: 'image',
              image: { id: 'media_123', mime_type: 'image/jpeg', caption: 'Ini paketnya ya' },
            }],
          },
        }],
      }],
    })

    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        type: 'image',
        content: 'Ini paketnya ya',
        mediaId: 'media_123',
        mimeType: 'image/jpeg',
        fileName: null,
      }),
    }))
  })

  it('stores the filename for an inbound document, with null content when there is no caption', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })

    await ingestMetaMessage({
      entry: [{
        changes: [{
          value: {
            messages: [{
              id: 'wamid.DOC1',
              from: '6281234567890',
              timestamp: '1700000000',
              type: 'document',
              document: { id: 'media_456', mime_type: 'application/pdf', filename: 'itinerary.pdf' },
            }],
          },
        }],
      }],
    })

    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        type: 'document',
        content: null,
        mediaId: 'media_456',
        mimeType: 'application/pdf',
        fileName: 'itinerary.pdf',
      }),
    }))
  })

  it('does not invoke the bot for an image message even when it has a caption', async () => {
    // Wave 2's `botCanAnswer` check is keyed off `message.type === 'text'`; a captioned photo
    // must not be treated as a question the bot should answer.
    stubHappyPath({ conversation: { replyMode: 'AUTO' } })

    await ingestMetaMessage({
      entry: [{
        changes: [{
          value: {
            messages: [{
              id: 'wamid.IMG2',
              from: '6281234567890',
              timestamp: '1700000000',
              type: 'image',
              image: { id: 'media_789', mime_type: 'image/jpeg', caption: 'Paket Ijen berapa harganya?' },
            }],
          },
        }],
      }],
    })

    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('leaves mediaId/mimeType/fileName null for an ordinary text message', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })

    await ingestMetaMessage(samplePayload)

    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ mediaId: null, mimeType: null, fileName: null }),
    }))
  })
})

describe('ingestMetaMessage quoted replies', () => {
  it('resolves context.id to the local parent message and stores it as replyToId', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })
    mockPrisma.message.findUnique
      .mockResolvedValueOnce(null) // idempotency check for the new message itself
      .mockResolvedValueOnce({ id: 'msg_parent' } as never) // lookup of the quoted parent

    await ingestMetaMessage({
      entry: [{
        changes: [{
          value: {
            messages: [{
              id: 'wamid.REPLY1',
              from: '6281234567890',
              timestamp: '1700000000',
              type: 'text',
              text: { body: 'Iya benar' },
              context: { id: 'wamid.PARENT' },
            }],
          },
        }],
      }],
    })

    expect(mockPrisma.message.findUnique).toHaveBeenCalledWith({ where: { externalId: 'wamid.PARENT' } })
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ replyToId: 'msg_parent' }),
      include: { replyTo: true },
    }))
  })

  it('stores a null replyToId when the quoted parent was never ingested locally', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })
    mockPrisma.message.findUnique
      .mockResolvedValueOnce(null) // idempotency check
      .mockResolvedValueOnce(null) // parent lookup: not found

    await ingestMetaMessage({
      entry: [{
        changes: [{
          value: {
            messages: [{
              id: 'wamid.REPLY2',
              from: '6281234567890',
              timestamp: '1700000000',
              type: 'text',
              text: { body: 'Balasan ke pesan lama' },
              context: { id: 'wamid.UNKNOWN' },
            }],
          },
        }],
      }],
    })

    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ replyToId: null }),
    }))
  })

  it('does not look up a parent at all for an ordinary (non-reply) message', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })

    await ingestMetaMessage(samplePayload)

    // Only the idempotency check -- no second findUnique for a context that doesn't exist.
    expect(mockPrisma.message.findUnique).toHaveBeenCalledTimes(1)
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ replyToId: null }),
    }))
  })
})

describe('ingestMetaMessage bot dispatch', () => {
  // scheduleBotRun (see src/lib/inbound.ts) buffers a message and only actually runs the bot
  // after a 5s debounce window -- fake timers let these tests fast-forward past that wait
  // instead of the bot never running at all.
  beforeEach(() => {
    vi.useFakeTimers()
    __resetPendingBurstsForTests()
    // Sibling module state to pendingBursts: checkAndRecordRateLimit's own counters persist
    // across tests otherwise (it's a plain module-level Map, same as pendingBursts), so a
    // conversation id reused by several tests in this block would silently accumulate toward
    // its 20-per-window budget and eventually suppress decideAndRespond in a test that never
    // touched rate limiting at all.
    __resetRateLimiterForTests()
  })
  afterEach(() => {
    __resetPendingBurstsForTests()
    __resetRateLimiterForTests()
    vi.useRealTimers()
  })

  it('calls the bot orchestrator and sends its reply when the conversation has botEnabled', async () => {
    stubHappyPath()
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Info paket...', sourceTopic: 'inclusions' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(decideAndRespond).toHaveBeenCalledWith('conv_1', 'Halo, mau tanya paket Ijen', expect.anything())
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conv_1', text: 'Info paket...', sentBy: 'BOT' }))
  })

  it('schedules booking extraction for a text message even when botEnabled=false, without touching the bot', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(scheduleBookingExtraction).toHaveBeenCalledWith('conv_1', { text: 'Halo, mau tanya paket Ijen' })
    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('extractor throws synchronously -> ingest still succeeds and the bot reply path is unaffected', async () => {
    stubHappyPath()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(scheduleBookingExtraction).mockImplementation(() => {
      throw new Error('boom')
    })
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Info paket...', sourceTopic: 'inclusions' })

    const result = await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(result.processed).toBe(1)
    expect(decideAndRespond).toHaveBeenCalledWith('conv_1', 'Halo, mau tanya paket Ijen', expect.anything())
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Info paket...', sentBy: 'BOT' }))
  })

  it('sends a clarify reply and keeps botEnabled on, unlike a real handoff', async () => {
    stubHappyPath()
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'clarify', reply: 'Anda tertarik jalan-jalan ke mana?' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conv_1', text: 'Anda tertarik jalan-jalan ke mana?', sentBy: 'BOT' }))
    expect(mockPrisma.conversation.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { replyMode: 'MANUAL' } }))
    expect(broadcast).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'handoff.alert' }))
  })

  it('does not call the orchestrator when botEnabled is false', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })

    await ingestMetaMessage(samplePayload)

    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('does not invoke the bot for a non-text message', async () => {
    // A photo/audio/location message carries no question. Passing '' to the orchestrator
    // made Mode 3 (booking_context) generate an LLM answer to an empty prompt -- an
    // automated reply to a message the bot never actually read.
    stubHappyPath()

    const result = await ingestMetaMessage({
      entry: [{
        changes: [{
          value: {
            contacts: [{ profile: { name: 'Bruno Figarola' }, wa_id: '6281234567890' }],
            messages: [{ id: 'wamid.IMG', from: '6281234567890', timestamp: '1700000000', type: 'image' }],
          },
        }],
      }],
    })

    // The message itself is still ingested and broadcast -- it shows up in the inbox
    // like any other unanswered customer message.
    expect(result.processed).toBe(1)
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ externalId: 'wamid.IMG', type: 'image', direction: 'INBOUND' }),
    }))
    expect(decideAndRespond).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    // No handoff-alert machinery either: a customer sending a photo is not a bot failure.
    expect(mockPrisma.message.create).toHaveBeenCalledTimes(1)
    expect(broadcast).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'handoff.alert' }))
  })

  it('does not invoke the bot for a text message whose body is whitespace only', async () => {
    stubHappyPath()

    await ingestMetaMessage({
      entry: [{
        changes: [{
          value: {
            messages: [{ id: 'wamid.WS', from: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: '   ' } }],
          },
        }],
      }],
    })

    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  // Confirmed with the operator 2026-08-06: EVERY handoff now sends one honest, generic
  // acknowledgment before going silent -- leaving the customer with zero reply while waiting
  // for a human agent to notice used to read as the bot having failed, not as "a person will
  // help you shortly". This replaced the old "handoff never dispatches anything" invariant.
  it('sends a generic handoff acknowledgment (not the raw internal reason) and tags it with the full decision as botTrace', async () => {
    stubHappyPath()
    const decision = { mode: 'handoff' as const, reason: 'Kata kunci eskalasi terdeteksi' }
    vi.mocked(decideAndRespond).mockResolvedValue(decision)

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(decideAndRespond).toHaveBeenCalledWith('conv_1', 'Halo, mau tanya paket Ijen', expect.anything())
    expect(sendMessage).toHaveBeenCalledWith({
      conversationId: 'conv_1',
      text: "Thank you for your message! I'm connecting you with a member of our team, and they'll follow up with you shortly.",
      sentBy: 'BOT',
      botTrace: decision,
    })
    // The internal reason ("Kata kunci eskalasi terdeteksi") is never the customer's own
    // reply text -- some reasons (e.g. an escalation keyword match) would read oddly quoted
    // back to the customer who triggered them.
    const [call] = vi.mocked(sendMessage).mock.calls
    expect(call[0].text).not.toContain('Kata kunci eskalasi terdeteksi')
  })

  /**
   * Regression cover for the audit finding "6 dari 7 field safe-config flow tidak dibaca
   * orchestrator". `handoffReply` is the one that had a real sentence to override, and this is
   * the proof it is now genuinely wired: the SAME handoff, with a published flow config, says
   * the operator's words instead of the constant.
   *
   * Deliberately asserted through ingestMetaMessage rather than the Test Lab simulator: the
   * simulator stops at the decision and never sends, so the handoff sentence does not exist on
   * that path at all. This is the level the behaviour actually lives at.
   */
  it('memakai handoffReply dari Settings, bukan konstanta kode (regresi Temuan 2)', async () => {
    stubHappyPath()
    mockPrisma.settings.findUnique.mockResolvedValue({
      fallbackReply: null,
      handoffReply: 'Mohon tunggu, tim kami segera membalas ya.',
    } as never)
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'Kata kunci eskalasi terdeteksi' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(vi.mocked(sendMessage).mock.calls[0][0].text).toBe('Mohon tunggu, tim kami segera membalas ya.')
  })

  it('kembali ke konstanta kode saat kolom Settings kosong', async () => {
    // The other half of the same guarantee: an operator who clears the box is reverting to the
    // code's wording, so the handoff must still send a real sentence, never an empty message.
    stubHappyPath()
    mockPrisma.settings.findUnique.mockResolvedValue({ fallbackReply: null, handoffReply: '' } as never)
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'x' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(vi.mocked(sendMessage).mock.calls[0][0].text).toContain('connecting you with a member of our team')
  })

  it('tetap membalas walau pembacaan Settings gagal', async () => {
    // Fail open, asserted at the level the behaviour lives at: a database hiccup must not turn
    // a handoff into a thrown turn and a customer left with no reply at all.
    stubHappyPath()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockPrisma.settings.findUnique.mockRejectedValue(new Error('db down'))
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'x' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(vi.mocked(sendMessage).mock.calls[0][0].text).toContain('connecting you with a member of our team')
  })

  /**
   * The off-hours handoff note (item b5), asserted end to end.
   *
   * `Settings.workingHoursStart/End/offHoursAutoReply` had a card on /chatbot and no reader
   * anywhere in the message path: an operator could fill all three in and nothing whatsoever
   * changed. These tests are the whole of what those columns now do -- one extra sentence on
   * one branch -- and the boundary of it.
   *
   * Asia/Jakarta is UTC+7, so 19:00Z below is 02:00 WIB: outside 09:00-17:00 by any reading.
   */
  it('(b) menambahkan catatan jam kerja pada handoff di luar jam kerja TANPA membuang handoffReply', async () => {
    stubHappyPath()
    vi.setSystemTime(new Date('2026-09-08T19:00:00Z')) // 02:00 WIB
    mockPrisma.settings.findUnique.mockResolvedValue({
      fallbackReply: null,
      handoffReply: 'Mohon tunggu, tim kami segera membalas ya.',
      workingHoursStart: '09:00',
      workingHoursEnd: '17:00',
      offHoursAutoReply: 'Saat ini di luar jam operasional kami. Tim membalas mulai pukul 09:00 WIB.',
    } as never)
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'Kata kunci eskalasi terdeteksi' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    // One message, both sentences: the note ADDS to the handoff wording, it never replaces it.
    // A customer told "someone will follow up" and nothing else at 2am cannot tell an
    // out-of-hours wait from a broken bot.
    expect(vi.mocked(sendMessage)).toHaveBeenCalledTimes(1)
    const text = vi.mocked(sendMessage).mock.calls[0][0].text
    expect(text).toContain('Mohon tunggu, tim kami segera membalas ya.')
    expect(text).toContain('Saat ini di luar jam operasional kami. Tim membalas mulai pukul 09:00 WIB.')
  })

  it('(a) mengirim handoff apa adanya, tanpa catatan tambahan, saat masih di dalam jam kerja', async () => {
    stubHappyPath()
    vi.setSystemTime(new Date('2026-09-08T05:00:00Z')) // 12:00 WIB, tengah hari kerja
    mockPrisma.settings.findUnique.mockResolvedValue({
      fallbackReply: null,
      handoffReply: null,
      workingHoursStart: '09:00',
      workingHoursEnd: '17:00',
      offHoursAutoReply: 'Saat ini di luar jam operasional kami.',
    } as never)
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'x' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    const text = vi.mocked(sendMessage).mock.calls[0][0].text
    expect(text).toBe("Thank you for your message! I'm connecting you with a member of our team, and they'll follow up with you shortly.")
    expect(text).not.toContain('di luar jam operasional')
  })

  /**
   * The invariant this whole feature is bounded by: working hours must never silence the bot.
   *
   * The bot answers 24/7 through the LLM and that is its main value -- replacing a real answer
   * with "we are closed" at 2am would be a worse service, not a safer one. So an ordinary FAQ
   * turn outside working hours has to be byte-for-byte the turn it was before this existed:
   * the answer, nothing appended, botEnabled untouched, no handoff alert.
   */
  it('membiarkan bot menjawab 24/7 -- pesan biasa di luar jam kerja dijawab persis seperti sebelumnya', async () => {
    stubHappyPath()
    vi.setSystemTime(new Date('2026-09-08T19:00:00Z')) // 02:00 WIB
    mockPrisma.settings.findUnique.mockResolvedValue({
      fallbackReply: null,
      handoffReply: null,
      workingHoursStart: '09:00',
      workingHoursEnd: '17:00',
      offHoursAutoReply: 'Saat ini di luar jam operasional kami.',
    } as never)
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Info paket...', sourceTopic: 'inclusions' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Info paket...', sentBy: 'BOT' }))
    expect(vi.mocked(sendMessage).mock.calls[0][0].text).not.toContain('di luar jam operasional')
    expect(mockPrisma.conversation.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { replyMode: 'MANUAL' } })
    )
    expect(broadcast).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'handoff.alert' }))
  })

  it('turns the bot off on the conversation when it hands off to a human', async () => {
    // Without this, the conversation stays bot-driven: it never reaches the dashboard's
    // "needs attention" widget (replyMode: 'MANUAL', assignedAgentId: null) and every further
    // customer message re-runs the same decision and re-fires handoff.alert.
    stubHappyPath()
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'Kata kunci eskalasi terdeteksi' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(mockPrisma.conversation.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { replyMode: 'MANUAL' } })
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'handoff.alert', conversationId: 'conv_1' }))
  })

  it('owner 2026-10-21: a burst that becomes a booking change card is answered by booking actions only -- the bot stays silent', async () => {
    mockPrisma.message.findUnique.mockResolvedValue(null)
    mockPrisma.contact.create.mockResolvedValue({ ...contactRow, avatarUrl: 'x' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_new' } as never)
    mockPrisma.conversation.upsert.mockResolvedValue({ ...conversationRow, replyMode: 'AUTO' })
    mockPrisma.conversation.findUnique.mockResolvedValue({ replyMode: 'AUTO', isTest: false } as never)
    vi.mocked(runBookingExtractionNow).mockResolvedValue(true)

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(runBookingExtractionNow).toHaveBeenCalledWith('conv_1')
    expect(decideAndRespond).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('merges two messages arriving close together into one combined decision, not one reply per fragment', async () => {
    // scheduleBotRun's debounce (see its header in inbound.ts) is exactly for this: a customer
    // splitting one thought across "halo" / "is ijen safe?" must not produce two disjointed bot
    // replies -- both fragments land in the same 5s window and are joined into one inboundText.
    mockPrisma.message.findUnique.mockResolvedValue(null)
    mockPrisma.contact.create.mockResolvedValue({ ...contactRow, avatarUrl: 'x' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_new' } as never)
    mockPrisma.conversation.upsert.mockResolvedValue({ ...conversationRow, replyMode: 'AUTO' })
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'Kata kunci eskalasi terdeteksi' })

    await ingestMetaMessage({
      entry: [{
        changes: [{
          value: {
            contacts: [{ profile: { name: 'Bruno Figarola' }, wa_id: '6281234567890' }],
            messages: [
              { id: 'wamid.ONE', from: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: 'halo' } },
              { id: 'wamid.TWO', from: '6281234567890', timestamp: '1700000005', type: 'text', text: { body: 'is ijen safe?' } },
            ],
          },
        }],
      }],
    })
    await vi.advanceTimersByTimeAsync(5000)

    expect(decideAndRespond).toHaveBeenCalledTimes(1)
    expect(decideAndRespond).toHaveBeenCalledWith('conv_1', 'halo\nis ijen safe?', expect.anything())
    expect(mockPrisma.conversation.update).toHaveBeenCalledTimes(1)
    // Exactly one handoff alert for the merged decision, not one per fragment.
    const alerts = vi.mocked(broadcast).mock.calls.filter(([e]) => e.type === 'handoff.alert')
    expect(alerts).toHaveLength(1)
  })

  it('always disables the bot per-conversation and sends the handoff acknowledgment -- the global bot mode never reaches this far', async () => {
    // Settings.botAutoReplyAll only ever affects conversation.botEnabled (bulk-written by
    // src/app/api/bot/mode/route.ts, and read fresh for brand-new conversations) -- by the time
    // decideAndRespond returns a handoff, this function has no idea (and no need to know)
    // whether that was due to the global mode or an ordinary per-conversation reason. Every
    // handoff always flips botEnabled off and always sends the acknowledgment.
    stubHappyPath()
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'Kata kunci eskalasi terdeteksi' })

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(mockPrisma.conversation.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { replyMode: 'MANUAL' } })
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'handoff.alert' }))
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ sentBy: 'BOT', conversationId: 'conv_1' }))
  })

  it("re-checks botEnabled fresh at flush time, so an agent taking over mid-wait cancels the bot's reply", async () => {
    stubHappyPath()
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Info paket...', sourceTopic: 'inclusions' })
    // The conversation still looked bot-enabled when the message was first ingested, but an
    // agent clicks "Ambil Alih dari Bot" before the debounce window elapses -- flushBurst's own
    // fresh read must see that and skip running the bot entirely.
    mockPrisma.conversation.findUnique.mockResolvedValue({ replyMode: 'MANUAL' } as never)

    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(5000)

    expect(decideAndRespond).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })
})

describe('runBotForConversation', () => {
  it('does not send the bot reply when an agent took over during the LLM call', async () => {
    const conversation = { id: 'conv_takeover', contactName: null }
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Hi!', sourceTopic: 'general' })
    // botEnabled was true when the turn started; the agent flipped it during
    // decideAndRespond.
    mockPrisma.conversation.findUnique.mockResolvedValue({ replyMode: 'MANUAL', isTest: false } as never)

    await runBotForConversation(conversation, 'halo')

    expect(sendMessage).not.toHaveBeenCalled()
  })
})

describe('scheduleBotRun burst batching', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    __resetPendingBurstsForTests()
    // Sibling module state to pendingBursts (see the identical comment in the
    // 'ingestMetaMessage bot dispatch' describe block above): without this, the several tests
    // below that flush 'conv_1' through decideAndRespond would silently eat into the rate
    // limiter's 20-per-window budget across test-run order instead of starting fresh.
    __resetRateLimiterForTests()
    vi.mocked(decideAndRespond).mockReset().mockResolvedValue({ mode: 'handoff', reason: 'default test stub' })
    mockPrisma.conversation.findUnique.mockResolvedValue({ replyMode: 'AUTO' } as never)
    // A resolvable default in case any test in this block exercises a path that still touches
    // prisma.message.create directly (the default 'handoff' mode itself now sends its
    // acknowledgment via the separately-mocked sendMessage(), not this).
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_burst' } as never)
  })
  afterEach(() => {
    __resetPendingBurstsForTests()
    __resetRateLimiterForTests()
    vi.useRealTimers()
  })

  const conv = { id: 'conv_1', contactName: 'Bruno Figarola' }

  it('does not run the bot before the debounce window elapses', () => {
    scheduleBotRun(conv, 'halo')
    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('a second message before the window elapses restarts the timer instead of running two decisions', async () => {
    scheduleBotRun(conv, 'halo')
    await vi.advanceTimersByTimeAsync(4000)
    expect(decideAndRespond).not.toHaveBeenCalled()

    // Second fragment arrives with 1s left on the original timer -- that must not fire on
    // schedule; the wait restarts from THIS message instead.
    scheduleBotRun(conv, 'is ijen safe?')
    await vi.advanceTimersByTimeAsync(4000)
    expect(decideAndRespond).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000)
    expect(decideAndRespond).toHaveBeenCalledTimes(1)
    expect(decideAndRespond).toHaveBeenCalledWith('conv_1', 'halo\nis ijen safe?', expect.anything())
  })

  it('joins three or more fragments in arrival order', async () => {
    scheduleBotRun(conv, 'halo')
    scheduleBotRun(conv, 'is ijen safe?')
    scheduleBotRun(conv, 'i want to go there')
    await vi.advanceTimersByTimeAsync(5000)

    expect(decideAndRespond).toHaveBeenCalledTimes(1)
    expect(decideAndRespond).toHaveBeenCalledWith('conv_1', 'halo\nis ijen safe?\ni want to go there', expect.anything())
  })

  it('buffers different conversations independently, without cross-contaminating their text', async () => {
    scheduleBotRun({ id: 'conv_1', contactName: 'A' }, 'halo dari conv 1')
    scheduleBotRun({ id: 'conv_2', contactName: 'B' }, 'halo dari conv 2')
    await vi.advanceTimersByTimeAsync(5000)

    expect(decideAndRespond).toHaveBeenCalledTimes(2)
    expect(decideAndRespond).toHaveBeenCalledWith('conv_1', 'halo dari conv 1', expect.anything())
    expect(decideAndRespond).toHaveBeenCalledWith('conv_2', 'halo dari conv 2', expect.anything())
  })

  it('skips running the bot entirely if botEnabled turned false before the window elapsed', async () => {
    mockPrisma.conversation.findUnique.mockResolvedValue({ replyMode: 'MANUAL' } as never)

    scheduleBotRun(conv, 'halo')
    await vi.advanceTimersByTimeAsync(5000)

    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('__resetPendingBurstsForTests cancels a pending timer so it never fires', async () => {
    scheduleBotRun(conv, 'halo')
    __resetPendingBurstsForTests()
    await vi.advanceTimersByTimeAsync(10000)

    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('flushes a never-pausing burst once the max wait elapses', async () => {
    vi.useFakeTimers()
    const conversation = { id: 'conv_burst_cap', contactName: null }
    // A customer typing every 4s keeps resetting the 5s trailing debounce
    // forever. Without a ceiling they are never answered at all.
    scheduleBotRun(conversation, 'satu')
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(4000)
      scheduleBotRun(conversation, `lagi-${i}`)
    }
    await vi.advanceTimersByTimeAsync(4000)
    expect(decideAndRespond).toHaveBeenCalledTimes(1)
    // Every fragment up to the cap is in the one combined decision.
    expect(vi.mocked(decideAndRespond).mock.calls[0][1]).toContain('satu')
    vi.useRealTimers()
  })

  it('skips the bot reply once a conversation exceeds its rate-limit budget', async () => {
    __resetRateLimiterForTests()
    vi.useFakeTimers()
    const conversation = { id: 'conv_rate', contactName: null }
    mockPrisma.conversation.findUnique.mockResolvedValue({ replyMode: 'AUTO', isTest: false } as never)
    for (let i = 0; i < 21; i++) {
      scheduleBotRun(conversation, `pesan ${i}`)
      await vi.advanceTimersByTimeAsync(6000)
    }
    // 20 turns answered, the 21st dropped -- the customer's messages are all
    // still persisted by the caller, only the automated reply is skipped.
    expect(decideAndRespond).toHaveBeenCalledTimes(20)
    vi.useRealTimers()
  })
})

describe('ingestMetaMessage delivery-status callbacks', () => {
  function statusPayload(entries: Array<{ id: string; status: string }>) {
    return { entry: [{ changes: [{ value: { statuses: entries.map((e) => ({ ...e, recipient_id: '6281234567890' })) } }] }] }
  }

  it('updates an existing outbound message to DELIVERED', async () => {
    mockPrisma.message.findUnique.mockResolvedValue({ id: 'msg_1', deliveryStatus: 'SENT' } as never)
    mockPrisma.message.update.mockResolvedValue({ id: 'msg_1', conversationId: 'conv_1', deliveryStatus: 'DELIVERED' } as never)

    const result = await ingestMetaMessage(statusPayload([{ id: 'wamid.OUT1', status: 'delivered' }]))

    expect(result.statusUpdates).toBe(1)
    expect(mockPrisma.message.findUnique).toHaveBeenCalledWith({ where: { externalId: 'wamid.OUT1' } })
    expect(mockPrisma.message.update).toHaveBeenCalledWith({ where: { id: 'msg_1' }, data: { deliveryStatus: 'DELIVERED' } })
    expect(broadcast).toHaveBeenCalledWith({
      type: 'message.updated',
      conversationId: 'conv_1',
      message: { id: 'msg_1', conversationId: 'conv_1', deliveryStatus: 'DELIVERED', mediaUrl: null },
    })
  })

  it('updates a message to FAILED on an asynchronous delivery failure', async () => {
    // The business-impact case: sendMessage() recorded SENT from the synchronous API call,
    // but Meta later failed to deliver (invalid number, closed 24h window, rejected template).
    mockPrisma.message.findUnique.mockResolvedValue({ id: 'msg_2', deliveryStatus: 'SENT' } as never)
    mockPrisma.message.update.mockResolvedValue({ id: 'msg_2', conversationId: 'conv_1', deliveryStatus: 'FAILED' } as never)

    const result = await ingestMetaMessage(statusPayload([{ id: 'wamid.OUT2', status: 'failed' }]))

    expect(result.statusUpdates).toBe(1)
    expect(mockPrisma.message.update).toHaveBeenCalledWith({ where: { id: 'msg_2' }, data: { deliveryStatus: 'FAILED' } })
  })

  it('is a silent no-op for a status referencing a message this system never sent', async () => {
    mockPrisma.message.findUnique.mockResolvedValue(null)

    const result = await ingestMetaMessage(statusPayload([{ id: 'wamid.UNKNOWN', status: 'read' }]))

    expect(result).toEqual({ processed: 0, skipped: 0, statusUpdates: 0, templateStatusUpdates: 0, echoed: 0 })
    expect(mockPrisma.message.update).not.toHaveBeenCalled()
  })

  it('never walks a message backwards when receipts arrive out of order', async () => {
    // Meta does not guarantee ordering between status callbacks.
    mockPrisma.message.findUnique.mockResolvedValue({ id: 'msg_3', deliveryStatus: 'READ' } as never)

    const result = await ingestMetaMessage(statusPayload([{ id: 'wamid.OUT3', status: 'sent' }]))

    expect(result.statusUpdates).toBe(0)
    expect(mockPrisma.message.update).not.toHaveBeenCalled()
  })

  it('ignores an unrecognised status string', async () => {
    const result = await ingestMetaMessage(statusPayload([{ id: 'wamid.OUT4', status: 'something_new' }]))

    expect(result.statusUpdates).toBe(0)
    expect(mockPrisma.message.findUnique).not.toHaveBeenCalled()
  })

  it('handles messages and statuses arriving in the same change', async () => {
    mockPrisma.message.findUnique
      .mockResolvedValueOnce(null) // inbound idempotency check
      .mockResolvedValueOnce({ id: 'msg_out', deliveryStatus: 'SENT' } as never) // status lookup
    mockPrisma.contact.create.mockResolvedValue({ ...contactRow, avatarUrl: 'x' })
    mockPrisma.conversation.upsert.mockResolvedValue({ ...conversationRow, replyMode: 'MANUAL' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_in' } as never)
    mockPrisma.message.update.mockResolvedValue({ id: 'msg_out', conversationId: 'conv_1', deliveryStatus: 'READ' } as never)

    const result = await ingestMetaMessage({
      entry: [{
        changes: [{
          value: {
            contacts: [{ profile: { name: 'Bruno Figarola' }, wa_id: '6281234567890' }],
            messages: [{ id: 'wamid.IN', from: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: 'halo' } }],
            statuses: [{ id: 'wamid.OUT', status: 'read' }],
          },
        }],
      }],
    })

    expect(result).toEqual({ processed: 1, skipped: 0, statusUpdates: 1, templateStatusUpdates: 0, echoed: 0 })
  })
})

describe('ingestMetaMessage template-status callbacks', () => {
  // Meta's message_template_status_update change: the fields sit flat on `value`,
  // and the change carries neither messages nor statuses.
  function templatePayload(value: Record<string, unknown>) {
    return { entry: [{ changes: [{ field: 'message_template_status_update', value }] }] }
  }

  it('reconciles an APPROVED verdict onto the Template row matching metaId', async () => {
    // The whole point of storing metaId: Meta approves hours after submission, so
    // without this the row is stuck at the PENDING the submission response returned.
    mockPrisma.template.updateMany.mockResolvedValue({ count: 1 } as never)

    const result = await ingestMetaMessage(templatePayload({
      event: 'APPROVED',
      message_template_id: 671551331431970,
      message_template_name: 'booking_confirmation',
      message_template_language: 'id',
      reason: 'NONE',
    }))

    expect(result.templateStatusUpdates).toBe(1)
    expect(mockPrisma.template.updateMany).toHaveBeenCalledWith({
      // Meta sends the id as a number; Template.metaId is a string column.
      where: { metaId: '671551331431970', metaStatus: { not: 'APPROVED' } },
      data: { metaStatus: 'APPROVED' },
    })
  })

  it('reconciles a REJECTED verdict', async () => {
    mockPrisma.template.updateMany.mockResolvedValue({ count: 1 } as never)

    const result = await ingestMetaMessage(templatePayload({
      event: 'REJECTED',
      message_template_id: '990',
      reason: 'INVALID_FORMAT',
    }))

    expect(result.templateStatusUpdates).toBe(1)
    expect(mockPrisma.template.updateMany).toHaveBeenCalledWith({
      where: { metaId: '990', metaStatus: { not: 'REJECTED' } },
      data: { metaStatus: 'REJECTED' },
    })
  })

  it('ignores a verdict this schema cannot express rather than mislabelling it', async () => {
    // PAUSED/DISABLED/FLAGGED have no TemplateMetaStatus member. NOT_APPLICABLE means
    // "never submitted to Meta", so writing it here would be actively wrong.
    const result = await ingestMetaMessage(templatePayload({ event: 'PAUSED', message_template_id: '991' }))

    expect(result.templateStatusUpdates).toBe(0)
    expect(mockPrisma.template.updateMany).not.toHaveBeenCalled()
  })

  it('is a silent no-op for a verdict about a template this system never submitted', async () => {
    mockPrisma.template.updateMany.mockResolvedValue({ count: 0 } as never)

    const result = await ingestMetaMessage(templatePayload({ event: 'APPROVED', message_template_id: '992' }))

    expect(result).toEqual({ processed: 0, skipped: 0, statusUpdates: 0, templateStatusUpdates: 0, echoed: 0 })
  })

  it('does not treat a template change as a message change', async () => {
    mockPrisma.template.updateMany.mockResolvedValue({ count: 1 } as never)

    await ingestMetaMessage(templatePayload({ event: 'APPROVED', message_template_id: '993' }))

    expect(mockPrisma.message.create).not.toHaveBeenCalled()
    expect(mockPrisma.contact.create).not.toHaveBeenCalled()
    expect(mockPrisma.contact.update).not.toHaveBeenCalled()
  })

  it('still ingests ordinary message changes batched alongside a template change', async () => {
    mockPrisma.template.updateMany.mockResolvedValue({ count: 1 } as never)
    mockPrisma.message.findUnique.mockResolvedValue(null)
    mockPrisma.contact.create.mockResolvedValue({ ...contactRow, avatarUrl: 'x' })
    mockPrisma.conversation.upsert.mockResolvedValue({ ...conversationRow, replyMode: 'MANUAL' })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_in' } as never)

    const result = await ingestMetaMessage({
      entry: [{
        changes: [
          { field: 'message_template_status_update', value: { event: 'APPROVED', message_template_id: '994' } },
          {
            field: 'messages',
            value: {
              contacts: [{ profile: { name: 'Bruno Figarola' }, wa_id: '6281234567890' }],
              messages: [{ id: 'wamid.IN', from: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: 'halo' } }],
            },
          },
        ],
      }],
    })

    expect(result).toEqual({ processed: 1, skipped: 0, statusUpdates: 0, templateStatusUpdates: 1, echoed: 0 })
  })
})

describe('ingestMetaMessage message echoes (smb_message_echoes)', () => {
  function echoPayload(echoes: Array<Record<string, unknown>>): MetaWebhookPayload {
    return { entry: [{ changes: [{ field: 'smb_message_echoes', value: { message_echoes: echoes as never } }] }] }
  }

  it('stores an echoed text message as an OUTBOUND/AGENT message keyed to the customer (echo.to), not echo.from', async () => {
    stubHappyPath()

    const result = await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO1',
      from: '622244788833',
      to: '6281234567890',
      timestamp: '1700000000',
      type: 'text',
      text: { body: 'Halo, ini info yang Anda minta.' },
    }]))

    expect(result).toEqual({ processed: 0, skipped: 0, statusUpdates: 0, templateStatusUpdates: 0, echoed: 1 })
    // Kontak dicari lewat identitas WhatsApp echo.to, bukan contact.upsert({ where: { phone } }).
    expect(mockPrisma.contact.create).toHaveBeenCalledWith({ data: { phone: '6281234567890', name: null } })
    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        externalId: 'wamid.ECHO1',
        direction: 'OUTBOUND',
        sentBy: 'AGENT',
        channel: 'UNOFFICIAL',
        content: 'Halo, ini info yang Anda minta.',
        deliveryStatus: 'SENT',
      }),
    }))
  })

  // Temuan M-3: kontak yang identitasnya sudah dikenal dulu dibaca lewat
  // `contact.update({ where: { id }, data: {} })` -- UPDATE kosong di SETIAP pesan echo, murni
  // untuk mengambil barisnya. Echo tidak membawa nama profil, jadi memang tidak pernah ada yang
  // perlu ditulis.
  it('membaca kontak yang sudah dikenal tanpa menulis apa pun (bukan UPDATE kosong)', async () => {
    stubHappyPath()
    mockPrisma.channelIdentity.findUnique.mockResolvedValue({ contactId: 'contact_lama' } as never)
    mockPrisma.contact.findUniqueOrThrow.mockResolvedValue({ id: 'contact_lama', phone: '6281234567890', name: null } as never)

    await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO_NOWRITE', from: '622244788833', to: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: 'Halo' },
    }]))

    expect(mockPrisma.contact.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'contact_lama' } })
    expect(mockPrisma.contact.update).not.toHaveBeenCalled()
    expect(mockPrisma.contact.create).not.toHaveBeenCalled()
  })

  it('does not invoke the bot orchestrator for an echoed message', async () => {
    stubHappyPath({ conversation: { replyMode: 'AUTO' } })

    await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO2', from: '622244788833', to: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: 'Halo' },
    }]))

    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('skips an already-ingested echo (idempotent retry)', async () => {
    mockPrisma.message.findUnique.mockResolvedValue({ id: 'msg_existing' } as never)

    const result = await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO3', from: '622244788833', to: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: 'x' },
    }]))

    expect(result.echoed).toBe(0)
    expect(mockPrisma.message.create).not.toHaveBeenCalled()
  })

  it('stores media fields for an echoed image with a caption', async () => {
    stubHappyPath()

    await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO4', from: '622244788833', to: '6281234567890', timestamp: '1700000000', type: 'image',
      image: { id: 'media_1', mime_type: 'image/jpeg', caption: 'Ini paketnya' },
    }]))

    expect(mockPrisma.message.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ type: 'image', content: 'Ini paketnya', mediaId: 'media_1', mimeType: 'image/jpeg' }),
    }))
  })

  it('ignores a revoke echo without creating a Message row', async () => {
    stubHappyPath()

    const result = await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO5', from: '622244788833', to: '6281234567890', timestamp: '1700000000', type: 'revoke',
      revoke: { original_message_id: 'wamid.ORIGINAL' },
    }]))

    expect(result.echoed).toBe(0)
    expect(mockPrisma.message.create).not.toHaveBeenCalled()
  })

  it('ignores an edit echo without creating a Message row', async () => {
    stubHappyPath()

    const result = await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO6', from: '622244788833', to: '6281234567890', timestamp: '1700000000', type: 'edit',
      edit: { original_message_id: 'wamid.ORIGINAL' },
    }]))

    expect(result.echoed).toBe(0)
    expect(mockPrisma.message.create).not.toHaveBeenCalled()
  })

  it('attaches the echo id to an existing self-sent row instead of creating a duplicate, when wa-coexist never returned a message id for it', async () => {
    // wa-coexist's send API never returns a message id (see src/lib/coexist/client.ts), so a
    // message THIS app just sent over Unofficial (agent or bot) has externalId: null the
    // instant it's created. The matching coexistence echo for that same send has to attach to
    // THAT row, not spawn a second one.
    mockPrisma.message.findUnique.mockResolvedValue(null)
    mockPrisma.contact.create.mockResolvedValue({ ...contactRow, avatarUrl: 'x' })
    mockPrisma.conversation.upsert.mockResolvedValue(conversationRow)
    mockPrisma.message.findFirst.mockResolvedValue({ id: 'msg_self_sent', content: 'Where would you like to go?' } as never)
    mockPrisma.message.update.mockResolvedValue({ id: 'msg_self_sent', externalId: 'wamid.ECHO_SELF' } as never)

    const result = await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO_SELF', from: '622244788833', to: '6281234567890', timestamp: '1700000000', type: 'text',
      text: { body: 'Where would you like to go?' },
    }]))

    expect(result.echoed).toBe(1)
    expect(mockPrisma.message.create).not.toHaveBeenCalled()
    expect(mockPrisma.message.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'msg_self_sent' },
      data: { externalId: 'wamid.ECHO_SELF' },
    }))
    expect(vi.mocked(broadcast)).toHaveBeenCalledWith(expect.objectContaining({ type: 'message.updated' }))
  })

  it('only matches a self-sent row that is still unmatched (externalId: null), UNOFFICIAL, and recent -- scoping the findFirst query correctly', async () => {
    mockPrisma.message.findUnique.mockResolvedValue(null)
    mockPrisma.contact.create.mockResolvedValue({ ...contactRow, avatarUrl: 'x' })
    mockPrisma.conversation.upsert.mockResolvedValue(conversationRow)
    mockPrisma.message.findFirst.mockResolvedValue(null)
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_new' } as never)

    await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO_SCOPED', from: '622244788833', to: '6281234567890', timestamp: '1700000000', type: 'text',
      text: { body: 'Halo' },
    }]))

    expect(mockPrisma.message.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        conversationId: conversationRow.id,
        direction: 'OUTBOUND',
        channel: 'UNOFFICIAL',
        externalId: null,
        content: 'Halo',
      }),
    }))
    // No self-sent match found -> falls through to the normal create path.
    expect(mockPrisma.message.create).toHaveBeenCalled()
  })

  it('treats a concurrent duplicate echo create (P2002) as an idempotent skip', async () => {
    mockPrisma.message.findUnique.mockResolvedValue(null)
    mockPrisma.contact.create.mockResolvedValue({ ...contactRow, avatarUrl: 'x' })
    mockPrisma.conversation.upsert.mockResolvedValue(conversationRow)
    mockPrisma.message.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`externalId`)', {
        code: 'P2002',
        clientVersion: '7.9.0',
      })
    )

    const result = await ingestMetaMessage(echoPayload([{
      id: 'wamid.ECHO7', from: '622244788833', to: '6281234567890', timestamp: '1700000000', type: 'text', text: { body: 'x' },
    }]))

    expect(result.echoed).toBe(0)
  })
})

describe('runBotForConversation decision recording', () => {
  const conversation = { id: 'conv_1', contactName: 'Bruno' }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('records a run for every decision, with the mapped status', async () => {
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Rp 1.500.000', sourceTopic: 'price' })
    vi.mocked(sendMessage).mockResolvedValue({ id: 'msg_1' } as never)

    await runBotForConversation(conversation, 'berapa harga ijen?')

    expect(mockPrisma.botDecisionRun.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.botDecisionRun.create.mock.calls[0][0].data).toMatchObject({
      conversationId: 'conv_1',
      inboundText: 'berapa harga ijen?',
      mode: 'faq',
      status: 'REPLIED',
    })
  })

  it('keeps writing Message.botTrace exactly as before', async () => {
    // BotDecisionRun supplements botTrace, it does not replace it -- the inbox bubble and
    // every historical row still depend on it.
    const decision = { mode: 'faq' as const, draft: 'x', sourceTopic: 'price' }
    vi.mocked(decideAndRespond).mockResolvedValue(decision)
    vi.mocked(sendMessage).mockResolvedValue({ id: 'msg_1' } as never)

    await runBotForConversation(conversation, 'halo')

    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ botTrace: decision }))
  })

  it('links the run to the message that carried the reply', async () => {
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'clarify', reply: 'Ke mana?' })
    vi.mocked(sendMessage).mockResolvedValue({ id: 'msg_42' } as never)

    await runBotForConversation(conversation, 'halo')

    expect(mockPrisma.botDecisionRun.update).toHaveBeenCalledWith({
      where: { id: 'run_1' },
      // `data` diperiksa dengan objectContaining, bukan sama-persis: penulisan yang sama kini
      // juga membawa kolom `steps` (jejak langkah pipeline, lihat pipeline/tracer.ts). Yang
      // ditegakkan test ini -- run tertaut ke pesan yang membawa balasannya -- tidak berubah.
      data: expect.objectContaining({ messageId: 'msg_42' }),
    })
  })

  it('records a handoff run and still flips botEnabled off', async () => {
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'Minta manusia' })
    vi.mocked(sendMessage).mockResolvedValue({ id: 'msg_9' } as never)

    await runBotForConversation(conversation, 'mau bicara dengan orang')

    expect(mockPrisma.botDecisionRun.create.mock.calls[0][0].data).toMatchObject({ status: 'HANDOFF' })
    expect(mockPrisma.conversation.update).toHaveBeenCalledWith({
      where: { id: 'conv_1' },
      data: { replyMode: 'MANUAL' },
    })
  })

  it('records the run even when an agent takes over mid-flight and nothing is sent', async () => {
    // This is the case Message.botTrace structurally cannot capture: no message is ever
    // created, so before Phase 3 the turn left no trace at all.
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'x', sourceTopic: 'price' })
    mockPrisma.conversation.findUnique.mockResolvedValue({ replyMode: 'MANUAL' } as never)

    await runBotForConversation(conversation, 'halo')

    expect(sendMessage).not.toHaveBeenCalled()
    expect(mockPrisma.botDecisionRun.create).toHaveBeenCalledTimes(1)
  })

  it('records FAILED and re-throws when the orchestrator crashes', async () => {
    // The rethrow is the point: swallowing it would turn a broken turn into a silent no-op,
    // which is a real behaviour change. The caller must see exactly what it saw before.
    vi.mocked(decideAndRespond).mockRejectedValue(new Error('Ollama timeout'))

    await expect(runBotForConversation(conversation, 'halo')).rejects.toThrow('Ollama timeout')

    expect(mockPrisma.botDecisionRun.create.mock.calls[0][0].data).toMatchObject({
      status: 'FAILED',
      error: 'Ollama timeout',
    })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('still replies to the customer when recording the audit row fails', async () => {
    // Audit bookkeeping must never cost a customer their answer.
    mockPrisma.botDecisionRun.create.mockRejectedValue(new Error('db down'))
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Rp 1.500.000', sourceTopic: 'price' })
    vi.mocked(sendMessage).mockResolvedValue({ id: 'msg_1' } as never)

    await runBotForConversation(conversation, 'halo')

    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Rp 1.500.000' }))
  })

  it('still replies when sendMessage returns nothing to link the run to', async () => {
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'x', sourceTopic: 'price' })
    vi.mocked(sendMessage).mockResolvedValue(undefined as never)

    await expect(runBotForConversation(conversation, 'halo')).resolves.toBeUndefined()
    expect(mockPrisma.botDecisionRun.update).not.toHaveBeenCalled()
  })
})

describe('ingestMetaMessage — label topik otomatis', () => {
  const base = samplePayload.entry[0].changes[0].value

  function payloadWithMessage(message: Record<string, unknown>): MetaWebhookPayload {
    return {
      entry: [{ changes: [{ value: { contacts: base.contacts, messages: [{ ...base.messages[0], ...message }] } }] }],
    } as MetaWebhookPayload
  }

  it('mengklasifikasi pesan teks masuk dengan source auto, termasuk di percakapan tanpa bot', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_new', conversationId: 'conv_1', content: 'Halo, mau tanya paket Ijen' } as never)

    const result = await ingestMetaMessage(samplePayload)

    expect(result.processed).toBe(1)
    expect(classifyAndStoreTopicLabels).toHaveBeenCalledTimes(1)
    expect(classifyAndStoreTopicLabels).toHaveBeenCalledWith('msg_new', 'auto')
  })

  it('tidak menunggu klasifikasi: ingest selesai walau model tidak pernah menjawab', async () => {
    stubHappyPath()
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_new', conversationId: 'conv_1', content: 'Halo, mau tanya paket Ijen' } as never)
    vi.mocked(classifyAndStoreTopicLabels).mockReturnValue(new Promise(() => {}))

    const result = await ingestMetaMessage(samplePayload)

    expect(result.processed).toBe(1)
  })

  it('kegagalan klasifikasi hanya dicatat; ingest tetap berhasil', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_new', conversationId: 'conv_1', content: 'Halo' } as never)
    vi.mocked(classifyAndStoreTopicLabels).mockRejectedValue(new Error('ollama down'))

    const result = await ingestMetaMessage(samplePayload)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(result.processed).toBe(1)
    expect(errorSpy).toHaveBeenCalledWith(
      'classifyAndStoreTopicLabels (auto) gagal',
      expect.objectContaining({ messageId: 'msg_new' })
    )
    errorSpy.mockRestore()
  })

  it('tidak mengklasifikasi pesan media tanpa teks', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_img', conversationId: 'conv_1', content: null } as never)

    await ingestMetaMessage(
      payloadWithMessage({ id: 'wamid.IMG1', type: 'image', text: undefined, image: { id: 'media_1', mime_type: 'image/jpeg' } })
    )

    expect(classifyAndStoreTopicLabels).not.toHaveBeenCalled()
  })

  it('mengklasifikasi foto yang punya caption', async () => {
    stubHappyPath({ conversation: { replyMode: 'MANUAL' } })
    mockPrisma.message.create.mockResolvedValue({ id: 'msg_cap', conversationId: 'conv_1', content: 'Ini hotelnya?' } as never)

    await ingestMetaMessage(
      payloadWithMessage({
        id: 'wamid.IMG2',
        type: 'image',
        text: undefined,
        image: { id: 'media_2', mime_type: 'image/jpeg', caption: 'Ini hotelnya?' },
      })
    )

    expect(classifyAndStoreTopicLabels).toHaveBeenCalledWith('msg_cap', 'auto')
  })
})

describe('runBotForConversation — catatan gap tidak bersumber', () => {
  const conversation = { id: 'conv_gap', contactName: 'Bruno' }
  const knowledge = {
    catalogLines: [],
    managedLines: [{ line: 'ATV 1 jam: IDR 350000', source: 'FAQ Harga ATV (v2)', sourceId: 'ks_1', sourceKey: 'managed/atv', version: 2 }],
    rejected: [],
    gateBypassed: false,
    attributions: [],
  }

  it('memanggil penulis gap setelah balasan terkirim, membawa id pesan dan id run', async () => {
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Halo kak!', sourceTopic: 'price', knowledge })
    vi.mocked(sendMessage).mockResolvedValue({ id: 'msg_bot' } as never)

    await runBotForConversation(conversation, 'berapa harga ATV sekarang?')

    expect(sendMessage).toHaveBeenCalled()
    expect(recordUnsourcedReplyGap).toHaveBeenCalledWith({
      decision: expect.objectContaining({ mode: 'faq' }),
      conversationId: 'conv_gap',
      messageId: 'msg_bot',
      runId: 'run_1',
      inboundText: 'berapa harga ATV sekarang?',
    })
  })

  it('tidak menunggu penulis gap: giliran selesai walau penulisannya menggantung', async () => {
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Halo kak!', sourceTopic: 'price', knowledge })
    vi.mocked(sendMessage).mockResolvedValue({ id: 'msg_bot' } as never)
    vi.mocked(recordUnsourcedReplyGap).mockReturnValue(new Promise(() => {}))

    await expect(runBotForConversation(conversation, 'berapa harga ATV sekarang?')).resolves.toBeUndefined()
  })

  it('kegagalan penulis gap hanya dicatat, giliran tetap berhasil', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Halo kak!', sourceTopic: 'price', knowledge })
    vi.mocked(sendMessage).mockResolvedValue({ id: 'msg_bot' } as never)
    vi.mocked(recordUnsourcedReplyGap).mockRejectedValue(new Error('db down'))

    await runBotForConversation(conversation, 'berapa harga ATV sekarang?')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(errorSpy).toHaveBeenCalledWith('recordUnsourcedReplyGap gagal dipanggil', expect.objectContaining({ conversationId: 'conv_gap' }))
    errorSpy.mockRestore()
  })

  it('cabang handoff tidak memanggil penulis gap sama sekali', async () => {
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'handoff', reason: 'kata kunci eskalasi' })
    vi.mocked(sendMessage).mockResolvedValue({ id: 'msg_handoff' } as never)

    await runBotForConversation(conversation, 'mau bicara dengan orang')

    expect(recordUnsourcedReplyGap).not.toHaveBeenCalled()
  })
})

describe('mode balasan', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(generateSuggestionsForLatest).mockReset().mockResolvedValue(undefined as never)
    vi.mocked(decideAndRespond).mockReset()
    vi.mocked(sendMessage).mockReset()
  })
  afterEach(() => vi.useRealTimers())

  async function inbound(atSchedule: string, atFlush: string = atSchedule) {
    stubHappyPath({ conversation: { replyMode: atSchedule } })
    mockPrisma.conversation.findUnique.mockResolvedValue({ replyMode: atFlush } as never)
    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(60_000)
  }

  it('SUGGEST: membuat usulan, tidak pernah mengirim', async () => {
    await inbound('SUGGEST')
    expect(generateSuggestionsForLatest).toHaveBeenCalledWith('conv_1')
    expect(decideAndRespond).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('MANUAL: bot tidak dijalankan', async () => {
    await inbound('MANUAL')
    expect(generateSuggestionsForLatest).not.toHaveBeenCalled()
    expect(decideAndRespond).not.toHaveBeenCalled()
  })

  it('diganti MANUAL selama jeda burst: model tidak dipanggil', async () => {
    await inbound('AUTO', 'MANUAL')
    expect(decideAndRespond).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('diganti SUGGEST saat model berpikir: tidak mengirim', async () => {
    stubHappyPath()
    mockPrisma.conversation.findUnique
      .mockResolvedValueOnce({ replyMode: 'AUTO' } as never)
      .mockResolvedValue({ replyMode: 'SUGGEST' } as never)
    vi.mocked(decideAndRespond).mockResolvedValue({ mode: 'faq', draft: 'Info', sourceTopic: 'inclusions' })
    await ingestMetaMessage(samplePayload)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(decideAndRespond).toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })
})

describe('perutean payload.object', () => {
  it('meneruskan payload page ke ingest Messenger', async () => {
    const spy = vi.mocked(ingestMessengerPayload).mockResolvedValue({ processed: 1, skipped: 0 })
    await ingestMetaMessage({ object: 'page', entry: [] } as never)
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ object: 'page' }), 'FACEBOOK')
  })

  it('meneruskan payload instagram ke ingest Messenger dengan platform INSTAGRAM', async () => {
    const spy = vi.mocked(ingestMessengerPayload).mockResolvedValue({ processed: 1, skipped: 0 })
    await ingestMetaMessage({ object: 'instagram', entry: [] } as never)
    expect(spy).toHaveBeenCalledWith(expect.anything(), 'INSTAGRAM')
  })

  // Penjaga regresi: jalur WhatsApp tidak boleh ikut berubah bentuk.
  it('payload WhatsApp tetap lewat jalur changes[].value.messages[]', async () => {
    stubHappyPath()
    const result = await ingestMetaMessage(samplePayload)
    expect(result.processed).toBe(1)
    expect(vi.mocked(ingestMessengerPayload)).not.toHaveBeenCalled()
  })
})
