import { generateAuthenticationOptions } from '@simplewebauthn/server'
import { relyingParty } from '@/lib/chat-auth/webauthn'
import { withChallenge } from '@/lib/chat-auth/responses'

export async function POST() {
  // Tanpa allowCredentials: passkey yang dipilih di HP menentukan siapa yang masuk.
  const options = await generateAuthenticationOptions({ rpID: relyingParty().id, userVerification: 'required' })
  return withChallenge(options, 'login')
}
