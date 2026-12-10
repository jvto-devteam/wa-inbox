import { NextResponse } from 'next/server'
import { generateRegistrationOptions } from '@simplewebauthn/server'
import { findSlot } from '@/lib/chat-auth/slots'
import { slotStatus } from '@/lib/chat-auth/slot-store'
import { relyingParty } from '@/lib/chat-auth/webauthn'
import { withChallenge } from '@/lib/chat-auth/responses'

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { slot?: unknown } | null
  const slot = findSlot(body?.slot)
  if (!slot) return NextResponse.json({ error: 'Slot tidak dikenal' }, { status: 400 })
  if ((await slotStatus()).some((s) => s.key === slot.key && s.filled)) {
    return NextResponse.json({ error: 'Slot sudah terisi' }, { status: 409 })
  }
  const rp = relyingParty()
  const options = await generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userName: slot.name,
    userDisplayName: slot.name,
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  })
  return withChallenge(options, 'register', slot.key)
}
