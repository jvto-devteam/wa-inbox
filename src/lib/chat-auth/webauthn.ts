/** Identitas relying party; nilai bawaan = produksi. */
export function relyingParty() {
  return {
    id: process.env.WEBAUTHN_RP_ID || 'inbox.jvto.me',
    origin: process.env.WEBAUTHN_ORIGIN || 'https://inbox.jvto.me',
    name: process.env.WEBAUTHN_RP_NAME || 'JVTO Chat',
  }
}
