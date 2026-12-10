import { NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { getSession } from '@/lib/auth/get-session'
import { writeBotAuditLog } from '@/lib/bot-control/audit'

const bodySchema = z.object({ mode: z.enum(['AUTO', 'SUGGEST', 'MANUAL']) }).strict()

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession(req)
  if (!session) return NextResponse.json({ error: 'Belum masuk' }, { status: 401 })
  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Mode tidak dikenal' }, { status: 400 })

  const { id } = await params
  const { mode } = parsed.data
  const updated = await prisma.conversation.update({ where: { id }, data: { replyMode: mode }, select: { replyMode: true } })

  const actor = await prisma.account.findUnique({ where: { id: session.accountId }, select: { name: true } })
  await writeBotAuditLog({
    action: 'UPDATE',
    entityType: 'CONVERSATION_REPLY_MODE',
    entityId: id,
    entityKey: mode,
    actorId: session.accountId,
    actorName: actor?.name ?? null,
  })
  return NextResponse.json({ replyMode: updated.replyMode })
}
