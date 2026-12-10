import { SignJWT, jwtVerify, type JWTPayload } from 'jose'
import type { SlotKey } from './slots'

export const CHAT_UNLOCK_COOKIE = 'wa_chat_unlock'
export const CHAT_CHALLENGE_COOKIE = 'wa_chat_challenge'
export const CHAT_UNLOCK_MAX_AGE = 12 * 60 * 60
export const CHAT_CHALLENGE_MAX_AGE = 5 * 60

// `aud` membedakan token ini dari cookie sesi: verifySessionToken menolak token ber-audience.
const UNLOCK = 'chat-unlock'
const CHALLENGE = 'chat-challenge'

type Challenge = { challenge: string; purpose: 'register' | 'login'; slot?: SlotKey }

function secretKey() {
  const secret = process.env.SESSION_SECRET
  if (!secret) throw new Error('SESSION_SECRET environment variable is not set')
  return new TextEncoder().encode(secret)
}

function sign(payload: JWTPayload, audience: string, maxAge: number): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + maxAge)
    .sign(secretKey())
}

async function read(token: string, audience: string): Promise<JWTPayload | null> {
  try {
    return (await jwtVerify(token, secretKey(), { audience })).payload
  } catch {
    return null
  }
}

export function createUnlockToken(input: { accountId: string; tokenVersion: number }): Promise<string> {
  return sign({ accountId: input.accountId, tokenVersion: input.tokenVersion }, UNLOCK, CHAT_UNLOCK_MAX_AGE)
}

export async function verifyUnlockToken(token: string): Promise<{ accountId: string; tokenVersion: number } | null> {
  const payload = await read(token, UNLOCK)
  if (typeof payload?.accountId !== 'string' || typeof payload.tokenVersion !== 'number') return null
  return { accountId: payload.accountId, tokenVersion: payload.tokenVersion }
}

export function createChallengeToken(input: Challenge): Promise<string> {
  return sign({ ...input }, CHALLENGE, CHAT_CHALLENGE_MAX_AGE)
}

export async function verifyChallengeToken(token: string): Promise<Challenge | null> {
  const payload = await read(token, CHALLENGE)
  if (typeof payload?.challenge !== 'string' || (payload.purpose !== 'register' && payload.purpose !== 'login')) return null
  return {
    challenge: payload.challenge,
    purpose: payload.purpose,
    ...(payload.slot ? { slot: payload.slot as SlotKey } : {}),
  }
}

/** Opsi cookie sama dengan login password. */
export function chatCookieOptions(maxAge: number) {
  return { httpOnly: true, sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/', maxAge }
}
