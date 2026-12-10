import { NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { verifyRegistrationResponse, type RegistrationResponseJSON } from '@simplewebauthn/server'
import { prisma } from '@/lib/db'
import { writeBotAuditLog } from '@/lib/bot-control/audit'
import { findSlot } from '@/lib/chat-auth/slots'
import { ensureSlotAccount } from '@/lib/chat-auth/slot-store'
import { relyingParty } from '@/lib/chat-auth/webauthn'
import { loggedIn, readChallenge } from '@/lib/chat-auth/responses'

const taken = () => NextResponse.json({ error: 'Slot sudah terisi' }, { status: 409 })

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { slot?: unknown; response?: RegistrationResponseJSON } | null
  const slot = findSlot(body?.slot)
  const challenge = await readChallenge(req)
  if (!slot || !body?.response || challenge?.purpose !== 'register' || challenge.slot !== slot.key) {
    return NextResponse.json({ error: 'Pendaftaran kedaluwarsa, coba lagi' }, { status: 400 })
  }

  const rp = relyingParty()
  const result = await verifyRegistrationResponse({
    response: body.response,
    expectedChallenge: challenge.challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    requireUserVerification: true,
  }).catch(() => null)
  if (!result?.verified || !result.registrationInfo) {
    return NextResponse.json({ error: 'Sidik jari tidak bisa diverifikasi' }, { status: 400 })
  }
  const { credential } = result.registrationInfo

  // Serializable: dua HP yang memilih slot sama bersamaan tidak bisa sama-sama lolos pemeriksaan "masih kosong".
  let account
  try {
    account = await prisma.$transaction(
      async (tx) => {
        const owner = await ensureSlotAccount(slot, tx)
        if ((await tx.passkeyCredential.count({ where: { accountId: owner.id } })) > 0) return null
        await tx.passkeyCredential.create({
          data: {
            accountId: owner.id,
            credentialId: credential.id,
            publicKey: new Uint8Array(credential.publicKey),
            counter: credential.counter,
            transports: credential.transports ?? [],
            deviceName: req.headers.get('user-agent')?.slice(0, 200) ?? null,
          },
        })
        return owner
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    )
  } catch (error) {
    // P2002/P2034: pendaftaran lain menang lebih dulu.
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2002' || error.code === 'P2034')) return taken()
    throw error
  }
  if (!account) return taken()

  await writeBotAuditLog({
    action: 'ENABLE', entityType: 'CHAT_PASSKEY', entityId: account.id, entityKey: slot.key,
    actorId: account.id, actorName: account.name,
  })
  return loggedIn(account)
}
