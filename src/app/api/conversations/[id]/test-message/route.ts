import { NextResponse } from 'next/server'
import { botRunsOnInbound } from '@/lib/inbox/reply-mode'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { broadcast } from '@/lib/realtime'
import { withMediaUrl } from '@/lib/serialize-message'
import { scheduleBotRun } from '@/lib/inbound'
import { scheduleBookingExtraction } from '@/lib/booking-actions/schedule'
import { noteInboundForChatReview } from '@/lib/chat-review/auto-refresh'
import { classifyAndStoreTopicLabels } from '@/lib/inbox/topic-labels'
import { parseJsonBody } from '@/lib/parse-json'
import { canUseDryRun } from '@/lib/booking-actions/rollout'

const bodySchema = z.object({ text: z.string().min(1) })

/**
 * Simulates one inbound customer message for the pinned sandbox conversation
 * (src/lib/test-conversation.ts) and runs the bot against it -- an admin talks to this
 * endpoint as if they were the customer, to exercise the bot without a real WhatsApp number.
 * Gated on conversation.isTest so this can never be used to fabricate an inbound message on a
 * real customer's conversation.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const parsed = await parseJsonBody(req, bodySchema, 'Pesan wajib diisi')
  if (!parsed.success) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { id },
    include: { contact: true },
  })
  // Sandbox, atau percakapan nomor uji yang sedang "Mode uji tanpa WA" (`dryRun`): hanya itu yang boleh diberi pesan
  // tamu buatan. Nomor pelanggan sungguhan tidak pernah lolos (`canUseDryRun` = whitelist).
  if (!conversation.isTest && !(conversation.dryRun && canUseDryRun(conversation))) {
    return NextResponse.json({ error: 'Endpoint ini hanya untuk percakapan tes' }, { status: 403 })
  }

  const created = await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'INBOUND',
      type: 'text',
      content: parsed.data.text,
      channel: 'UNOFFICIAL',
      sentBy: 'CUSTOMER',
      deliveryStatus: 'DELIVERED',
    },
    include: { replyTo: true },
  })
  await prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: created.createdAt } })
  broadcast({ type: 'message.created', conversationId: conversation.id, message: withMediaUrl(created) })

  if (created.content?.trim()) {
    // Tidak ditunggu, sama seperti jalur webhook di src/lib/inbound.ts.
    classifyAndStoreTopicLabels(created.id, 'auto').catch((error: unknown) => {
      console.error('classifyAndStoreTopicLabels (auto) gagal', { messageId: created.id, error })
    })
  }

  if (botRunsOnInbound(conversation.replyMode)) {
    // Not awaited: same debounce/burst-batching as the real webhook path (see
    // scheduleBotRun's header in src/lib/inbound.ts) -- the sandbox room exercises the exact
    // same behavior an admin is testing for, including how rapid-fire messages get combined.
    scheduleBotRun({ id: conversation.id, contactName: conversation.contact.name }, parsed.data.text)
  }

  // Ekstraksi sinyal booking, sama seperti jalur webhook: tidak ditunggu, tidak bergantung
  // botEnabled, dan galatnya tidak boleh mengubah respons route ini.
  try {
    scheduleBookingExtraction(conversation.id, { text: parsed.data.text })
  } catch (error) {
    console.error('scheduleBookingExtraction gagal', { conversationId: conversation.id, error })
  }

  noteInboundForChatReview(conversation.id, { type: 'text', content: parsed.data.text })

  return NextResponse.json(withMediaUrl(created))
}
