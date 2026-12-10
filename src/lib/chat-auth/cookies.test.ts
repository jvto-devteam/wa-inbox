// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { SignJWT } from 'jose'
import { verifySessionToken } from '@/lib/auth/session'
import { createUnlockToken, verifyUnlockToken, createChallengeToken, verifyChallengeToken } from './cookies'

beforeEach(() => vi.stubEnv('SESSION_SECRET', 'rahasia-uji'))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const who = { accountId: 'a1', tokenVersion: 2 }
const later = (ms: number) => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.now() + ms)
}

describe('cookie chat', () => {
  it('buka kunci bolak-balik, kedaluwarsa setelah 12 jam', async () => {
    const token = await createUnlockToken(who)
    expect(await verifyUnlockToken(token)).toEqual(who)
    later(13 * 3_600_000)
    expect(await verifyUnlockToken(token)).toBeNull()
  })
  it('challenge kedaluwarsa setelah 5 menit', async () => {
    const token = await createChallengeToken({ challenge: 'abc', purpose: 'register', slot: 'sam' })
    expect(await verifyChallengeToken(token)).toEqual({ challenge: 'abc', purpose: 'register', slot: 'sam' })
    later(6 * 60_000)
    expect(await verifyChallengeToken(token)).toBeNull()
  })
  it('menolak tanda tangan lain', async () => {
    const asing = await new SignJWT(who).setProtectedHeader({ alg: 'HS256' }).setAudience('chat-unlock').sign(new TextEncoder().encode('lain'))
    expect(await verifyUnlockToken(asing)).toBeNull()
  })
  it('token buka kunci TIDAK bisa dipakai sebagai cookie sesi, dan sebaliknya', async () => {
    expect(await verifySessionToken(await createUnlockToken(who))).toBeNull()
    const challenge = await createChallengeToken({ challenge: 'abc', purpose: 'login' })
    expect(await verifyUnlockToken(challenge)).toBeNull()
  })
})
