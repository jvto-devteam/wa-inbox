import { prisma } from '@/lib/db'
import { broadcast } from '@/lib/realtime'
import { generateDraft } from '@/lib/inbox/message-draft'

/** Mode Suggest: siapkan usulan untuk pesan teks terakhir pelanggan. Tidak pernah mengirim ke pelanggan. */
export async function generateSuggestionsForLatest(conversationId: string): Promise<void> {
  const latest = await prisma.message.findFirst({
    where: { conversationId, direction: 'INBOUND', type: 'text' },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  })
  if (!latest) return

  const draft = await generateDraft({ conversationId, messageId: latest.id, accountId: null, ifAbsent: true })

  // Pelanggan perlu manusia: sama seperti handoff bot, minus kalimat otomatisnya.
  if (draft.mode === 'handoff') {
    const conversation = await prisma.conversation.update({
      where: { id: conversationId },
      data: { replyMode: 'MANUAL' },
      select: { contact: { select: { name: true } } },
    })
    broadcast({ type: 'handoff.alert', conversationId, contactName: conversation.contact.name })
    return
  }

  broadcast({ type: 'draft.ready', conversationId, messageId: latest.id })
}
