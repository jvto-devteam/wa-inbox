import { NextResponse } from 'next/server'
import type { Prisma, Platform } from '@prisma/client'
import { prisma } from '@/lib/db'
import { ensureTestConversation } from '@/lib/test-conversation'
import { bookingGuestName } from '@/lib/booking/display-name'
import { ALL_PLATFORMS } from '@/lib/channel/platform'
import { currentBookingId, inCurrentBooking } from '@/lib/booking-actions/scope'

export async function GET(req: Request) {
  const url = new URL(req.url)
  const q = url.searchParams.get('q')?.trim() || null
  const orderChannel = url.searchParams.get('orderChannel')?.trim() || null
  const labelId = url.searchParams.get('labelId')?.trim() || null
  const platformParam = url.searchParams.get('platform')?.trim() || null
  const groupParam = url.searchParams.get('group')?.trim().toUpperCase() || null
  const offsetParam = Number(url.searchParams.get('offset') ?? '0')
  const offset = Number.isSafeInteger(offsetParam) && offsetParam >= 0 ? offsetParam : 0
  const groups = ['FOLLOWUP', 'JVTO', 'KLOOK', 'CREW', 'VENDOR', 'OTHER'] as const
  if (groupParam !== null && !groups.includes(groupParam as (typeof groups)[number])) {
    return NextResponse.json({ error: 'group tidak valid' }, { status: 400 })
  }
  // Validated against the enum's actual values -- never hand a raw query string to Prisma as
  // a Platform. An unrecognized value is a caller bug (typo, stale link), not "show nothing
  // filtered", so it's rejected rather than silently ignored or silently matching zero rows.
  if (platformParam !== null && !ALL_PLATFORMS.includes(platformParam as Platform)) {
    return NextResponse.json({ error: 'platform tidak valid' }, { status: 400 })
  }
  const platform = platformParam as Platform | null

  // Only on the unfiltered load -- a search's own result set deciding whether the sandbox
  // room matches is normal filtering behavior, no need to re-upsert on every keystroke.
  if (!q) await ensureTestConversation()

  const where: Prisma.ConversationWhereInput = {}
  if (q) {
    where.OR = [
      { contact: { name: { contains: q, mode: 'insensitive' } } },
      { contact: { phone: { contains: q } } },
      { messages: { some: { content: { contains: q, mode: 'insensitive' } } } },
    ]
  }
  if (orderChannel) {
    where.orderChannel = orderChannel
  }
  if (groupParam === 'FOLLOWUP') {
    // Tab Follow Up = antrean Follow Up yang masih terbuka di halaman /summary (SummaryItem FOLLOW_UP/OPEN).
    where.summaryItem = { is: { kind: 'FOLLOW_UP', state: 'OPEN' } }
  } else if (groupParam === 'JVTO' || groupParam === 'KLOOK') {
    where.orderChannel = groupParam
  } else if (groupParam === 'CREW' || groupParam === 'VENDOR') {
    where.labels = {
      some: { label: { name: { equals: groupParam === 'CREW' ? 'Crew' : 'Vendor', mode: 'insensitive' } } },
    }
  } else if (groupParam === 'OTHER') {
    where.AND = [
      { OR: [{ orderChannel: null }, { orderChannel: { notIn: ['JVTO', 'KLOOK'] } }] },
      {
        labels: {
          none: { label: { name: { in: ['Crew', 'Vendor'], mode: 'insensitive' } } },
        },
      },
    ]
  }
  // The inbox filter row is single-select (one pill active at a time), so the UI never sends
  // both -- but nothing here stops a caller from combining them, same as `q` above.
  if (labelId) {
    where.labels = { some: { labelId } }
  }
  // channelIdentityId is nullable (see schema.prisma), so this relation filter behaves like an
  // inner join: a row with no channelIdentity matches neither `platform` nor its absence. That
  // is fine here ONLY because it's conditional -- the "Semua" tab sends no `platform` param at
  // all, so this branch never runs and no filter (not even a match-everything one) is applied.
  if (platform) {
    if (platform === 'WHATSAPP') {
      // Percakapan lama sebelum ChannelIdentity diperkenalkan memakai null dan secara historis
      // adalah WhatsApp. Tetap sertakan agar filter khusus WA tidak menghilangkan chat lama.
      const existingAnd = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []
      where.AND = [...existingAnd, { OR: [{ channelIdentity: { platform } }, { channelIdentityId: null }] }]
    } else {
      where.channelIdentity = { platform }
    }
  }

  const conversations = await prisma.conversation.findMany({
    where: Object.keys(where).length ? where : undefined,
    orderBy: [{ isPinned: 'desc' }, { lastMessageAt: 'desc' }],
    // Produksi memiliki lebih dari seribu percakapan. Ambil per halaman agar WebView Android
    // tidak menerima respons sekitar 3 MB sekaligus. Klien meminta halaman berikutnya saat
    // pengguna mencapai bagian bawah daftar.
    take: 50,
    skip: offset,
    // JSONB ringkasan LLM besar dan tidak dipakai daftar; hanya tab Ringkasan chat yang membacanya.
    omit: { chatReview: true },
    include: {
      contact: true,
      messages: { orderBy: { createdAt: 'desc' }, take: 1 },
      labels: { include: { label: true } },
      // Only `platform` -- the row only needs to know which messaging channel this is, not
      // the rest of ChannelIdentity (externalId etc.).
      channelIdentity: { select: { platform: true } },
    },
  })

  // One count query per conversation rather than a single aggregated one: Prisma
  // can't compare a relation's own column (Message.createdAt) against another
  // column on the parent row (Conversation.lastReadAt) within one query, and at
  // this app's scale (a single tour operator's inbox) that's the same accepted
  // trade-off the rest of this codebase already makes (see Message's `content`
  // index comment) rather than reaching for raw SQL.
  const unreadCounts = await Promise.all(
    conversations.map((c) =>
      prisma.message.count({
        where: { conversationId: c.id, direction: 'INBOUND', createdAt: { gt: c.lastReadAt ?? new Date(0) } },
      })
    )
  )

  // Label "Permintaan perubahan": satu kueri untuk seluruh halaman (bukan N+1). Lingkup booking
  // disaring di memori memakai bookingData yang sudah ikut termuat -- aksi booking lama yang tak
  // pernah ditutup saat booking berganti tidak dihitung. Tanpa batas umur: tidak ada kedaluwarsa.
  const openActions = await prisma.bookingAction.findMany({
    where: { conversationId: { in: conversations.map((c) => c.id) }, state: 'OPEN', type: { in: ['CHANGE', 'TASK'] } },
    select: { conversationId: true, bookingId: true },
  })
  const openByConversation = new Map<string, Array<{ bookingId: string | null }>>()
  for (const a of openActions) {
    const list = openByConversation.get(a.conversationId)
    if (list) list.push(a)
    else openByConversation.set(a.conversationId, [a])
  }

  return NextResponse.json(conversations.map((c, i) => ({
    id: c.id,
    contactName: c.contact.name,
    contactPhone: c.contact.phone ?? '',
    avatarUrl: c.contact.avatarUrl,
    // Daftar hanya membutuhkan cuplikan. Beberapa pesan produksi mencapai 20 ribu karakter;
    // mengirim dan merender seluruhnya pada 50 baris membuat WebView Android kehabisan sumber
    // daya. Pencarian tetap memakai isi lengkap langsung di query `where.messages.some` di atas.
    lastMessage: c.messages[0]?.content?.slice(0, 240) ?? null,
    lastMessageSentBy: c.messages[0]?.sentBy ?? null,
    lastMessageAt: c.lastMessageAt.toISOString(),
    replyMode: c.replyMode,
    status: c.status,
    pipelineStage: c.pipelineStage,
    // Which messaging platform this conversation itself is on -- WhatsApp/Facebook/... --
    // null when channelIdentityId is null (see schema.prisma). A DIFFERENT fact from
    // orderChannel below: this is the channel the conversation is happening on, orderChannel
    // is where a booking originated. Both can be true for the same row at once.
    platform: c.channelIdentity?.platform ?? null,
    // Hanya terisi untuk EMAIL: subjek benang, ditampilkan di depan cuplikan pesan terakhir.
    subject: c.subject,
    // Sidebar shows this instead of the Bot/Agen badge -- null (no badge at all) until
    // there's an actual booking on file. A dedicated column (see schema.prisma), not parsed
    // out of bookingData: it's snapshotted once and permanent, unlike the rest of bookingData.
    orderChannel: c.orderChannel,
    // Nama dari data booking (bookingData.guest), ditampilkan di samping nama kontak WhatsApp
    // lewat contactDisplayName -- lihat src/lib/booking/display-name.ts.
    bookingGuestName: bookingGuestName(c.bookingData),
    isPinned: c.isPinned,
    isTest: c.isTest,
    unreadCount: unreadCounts[i],
    openChangeRequests: (openByConversation.get(c.id) ?? []).filter((a) => inCurrentBooking(a, currentBookingId(c.bookingData))).length,
    labels: c.labels.map((l) => ({ id: l.label.id, name: l.label.name, color: l.label.color })),
  })))
}
