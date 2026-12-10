import { NextResponse } from 'next/server'
import { verifyAuthenticationResponse, type AuthenticationResponseJSON, type AuthenticatorTransportFuture } from '@simplewebauthn/server'
import { prisma } from '@/lib/db'
import { relyingParty } from '@/lib/chat-auth/webauthn'
import { loggedIn, readChallenge } from '@/lib/chat-auth/responses'

const refused = () => NextResponse.json({ error: 'Sidik jari tidak dikenal' }, { status: 401 })

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { response?: AuthenticationResponseJSON } | null
  const challenge = await readChallenge(req)
  if (!body?.response || challenge?.purpose !== 'login') return refused()

  const stored = await prisma.passkeyCredential.findUnique({
    where: { credentialId: String(body.response.id) },
    include: { account: { select: { id: true, tokenVersion: true, name: true } } },
  })
  if (!stored) return refused()

  const rp = relyingParty()
  const result = await verifyAuthenticationResponse({
    response: body.response,
    expectedChallenge: challenge.challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    credential: {
      id: stored.credentialId,
      publicKey: new Uint8Array(stored.publicKey),
      counter: stored.counter,
      transports: stored.transports as AuthenticatorTransportFuture[],
    },
    requireUserVerification: true,
  }).catch(() => null)
  if (!result?.verified) return refused()

  await prisma.passkeyCredential.update({
    where: { id: stored.id },
    data: { counter: result.authenticationInfo.newCounter, lastUsedAt: new Date() },
  })
  return loggedIn(stored.account)
}
