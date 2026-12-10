import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSession } from '@/lib/auth/get-session'
import { hasAdminPowers } from '@/lib/bot-control/permissions'
import { writeBotAuditLog } from '@/lib/bot-control/audit'
import { findSlot } from '@/lib/chat-auth/slots'

/** Kosongkan slot (HP hilang / ganti HP): passkey dihapus dan semua sesinya dicabut. */
export async function DELETE(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const session = await getSession(req)
  if (!session) return NextResponse.json({ error: 'Belum masuk' }, { status: 401 })
  if (session.chatOnly || !hasAdminPowers(session.role)) {
    return NextResponse.json({ error: 'Hanya admin yang bisa mengosongkan slot' }, { status: 403 })
  }
  const slot = findSlot((await params).key)
  if (!slot) return NextResponse.json({ error: 'Slot tidak dikenal' }, { status: 404 })

  const account = await prisma.account.findUnique({ where: { email: slot.email }, select: { id: true } })
  if (account) {
    await prisma.$transaction(async (tx) => {
      await tx.passkeyCredential.deleteMany({ where: { accountId: account.id } })
      await tx.account.update({ where: { id: account.id }, data: { tokenVersion: { increment: 1 } } })
    })
    const actor = await prisma.account.findUnique({ where: { id: session.accountId }, select: { name: true } })
    await writeBotAuditLog({
      action: 'DISABLE', entityType: 'CHAT_PASSKEY', entityId: account.id, entityKey: slot.key,
      actorId: session.accountId, actorName: actor?.name ?? null,
    })
  }
  return NextResponse.json({ ok: true })
}
