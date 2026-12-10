import { NextResponse } from 'next/server'
import { createSessionCookie } from '@/lib/auth/session'
import { SESSION_COOKIE_NAME } from '@/lib/auth/get-session'
import {
  CHAT_CHALLENGE_COOKIE, CHAT_CHALLENGE_MAX_AGE, CHAT_UNLOCK_COOKIE, CHAT_UNLOCK_MAX_AGE,
  chatCookieOptions, createChallengeToken, createUnlockToken, verifyChallengeToken,
} from './cookies'
import type { SlotKey } from './slots'

const CHALLENGE_PATTERN = new RegExp(`(?:^|;\\s*)${CHAT_CHALLENGE_COOKIE}=([^;]+)`)

export function readChallenge(req: Request) {
  const token = req.headers.get('cookie')?.match(CHALLENGE_PATTERN)?.[1]
  return token ? verifyChallengeToken(token) : Promise.resolve(null)
}

export async function withChallenge(options: { challenge: string }, purpose: 'register' | 'login', slot?: SlotKey) {
  const res = NextResponse.json(options)
  const token = await createChallengeToken({ challenge: options.challenge, purpose, ...(slot ? { slot } : {}) })
  res.cookies.set(CHAT_CHALLENGE_COOKIE, token, chatCookieOptions(CHAT_CHALLENGE_MAX_AGE))
  return res
}

/** Sidik jari terverifikasi: sesi khusus chat + bukti buka kunci; challenge dibuang. */
export async function loggedIn(account: { id: string; tokenVersion: number; name: string }) {
  const res = NextResponse.json({ ok: true, name: account.name })
  const who = { accountId: account.id, tokenVersion: account.tokenVersion }
  const session = await createSessionCookie({ ...who, role: 'AGENT', chatOnly: true })
  res.cookies.set(SESSION_COOKIE_NAME, session, chatCookieOptions(60 * 60 * 24 * 30))
  res.cookies.set(CHAT_UNLOCK_COOKIE, await createUnlockToken(who), chatCookieOptions(CHAT_UNLOCK_MAX_AGE))
  res.cookies.set(CHAT_CHALLENGE_COOKIE, '', chatCookieOptions(0))
  return res
}
