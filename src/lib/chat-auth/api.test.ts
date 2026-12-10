// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/bot-control/audit', () => ({ writeBotAuditLog: vi.fn() }))
vi.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
  generateAuthenticationOptions: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}))

import * as webauthn from '@simplewebauthn/server'
import { prisma } from '@/lib/db'
import { writeBotAuditLog } from '@/lib/bot-control/audit'
import { createSessionCookie, verifySessionToken } from '@/lib/auth/session'
import { createChallengeToken, verifyUnlockToken } from './cookies'
import { GET as getSlots } from '@/app/api/chat-auth/slots/route'
import { DELETE as clearSlot } from '@/app/api/chat-auth/slots/[key]/route'
import { POST as registerOptions } from '@/app/api/chat-auth/register/options/route'
import { POST as registerVerify } from '@/app/api/chat-auth/register/verify/route'
import { POST as loginOptions } from '@/app/api/chat-auth/login/options/route'
import { POST as loginVerify } from '@/app/api/chat-auth/login/verify/route'

const db = prisma as unknown as DeepMockProxy<PrismaClient>
const filled = (...emails: string[]) => db.account.findMany.mockResolvedValue(emails.map((email) => ({ email })) as never)
const post = (body: unknown, cookie?: string) =>
  new Request('http://x', { method: 'POST', body: JSON.stringify(body), headers: cookie ? { cookie } : {} })
const challengeCookie = async (purpose: 'register' | 'login', slot?: 'david' | 'inant') =>
  `wa_chat_challenge=${await createChallengeToken({ challenge: 'tantangan', purpose, ...(slot ? { slot } : {}) })}`
const cookieValue = (res: Response, name: string) =>
  res.headers.getSetCookie().find((c) => c.startsWith(name + '='))?.split(';')[0].slice(name.length + 1)

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'rahasia-uji')
  mockReset(db)
  vi.clearAllMocks()
  db.$transaction.mockImplementation(((fn: (tx: unknown) => unknown) => fn(db)) as never)
  db.account.upsert.mockResolvedValue({ id: 'a1', tokenVersion: 0, name: 'David' } as never)
  db.passkeyCredential.count.mockResolvedValue(0)
  filled()
  vi.mocked(webauthn.generateRegistrationOptions).mockResolvedValue({ challenge: 'tantangan' } as never)
  vi.mocked(webauthn.generateAuthenticationOptions).mockResolvedValue({ challenge: 'tantangan' } as never)
  vi.mocked(webauthn.verifyRegistrationResponse).mockResolvedValue({
    verified: true,
    registrationInfo: { credential: { id: 'cred1', publicKey: new Uint8Array([1]), counter: 0, transports: ['internal'] } },
  } as never)
  vi.mocked(webauthn.verifyAuthenticationResponse).mockResolvedValue({ verified: true, authenticationInfo: { newCounter: 5 } } as never)
})
afterEach(() => vi.unstubAllEnvs())

async function expectLoggedIn(res: Response) {
  expect(await verifySessionToken(cookieValue(res, 'wa_inbox_session')!)).toMatchObject({ accountId: 'a1', role: 'AGENT', chatOnly: true })
  expect(await verifyUnlockToken(cookieValue(res, 'wa_chat_unlock')!)).toEqual({ accountId: 'a1', tokenVersion: 0 })
}

describe('slot', () => {
  it('terisi hanya bila akun slot punya passkey', async () => {
    expect(await (await getSlots()).json()).toMatchObject({ anyFilled: false, slots: [{ filled: false }, { filled: false }, { filled: false }] })
    filled('david@chat.jvto.internal')
    const body = await (await getSlots()).json()
    expect(body.anyFilled).toBe(true)
    expect(body.slots.map((s: { filled: boolean }) => s.filled)).toEqual([true, false, false])
  })
})

describe('daftar', () => {
  const verify = async (cookie: string, slot = 'david') => registerVerify(post({ slot, response: { id: 'cred1' } }, cookie))

  it('options untuk slot terisi: 409', async () => {
    filled('david@chat.jvto.internal')
    expect((await registerOptions(post({ slot: 'david' }))).status).toBe(409)
  })
  it('options mewajibkan verifikasi pengguna dan menyetel cookie challenge', async () => {
    const res = await registerOptions(post({ slot: 'inant' }))
    expect(res.status).toBe(200)
    expect(cookieValue(res, 'wa_chat_challenge')).toBeTruthy()
    expect(webauthn.generateRegistrationOptions).toHaveBeenCalledWith(expect.objectContaining({
      rpID: 'inbox.jvto.me', authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    }))
  })
  it('slot diisi orang lain sejak options: 409, tidak menyimpan', async () => {
    db.passkeyCredential.count.mockResolvedValue(1)
    expect((await verify(await challengeCookie('register', 'david'))).status).toBe(409)
    expect(db.passkeyCredential.create).not.toHaveBeenCalled()
  })
  it('challenge salah tujuan atau slot lain: 400', async () => {
    expect((await verify(await challengeCookie('login'))).status).toBe(400)
    expect((await verify(await challengeCookie('register', 'inant'))).status).toBe(400)
    expect(db.passkeyCredential.create).not.toHaveBeenCalled()
  })
  it('sukses: simpan passkey, masuk sebagai chatOnly, audit', async () => {
    const res = await verify(await challengeCookie('register', 'david'))
    expect(res.status).toBe(200)
    expect(db.passkeyCredential.create).toHaveBeenCalled()
    expect(writeBotAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'ENABLE', entityType: 'CHAT_PASSKEY' }))
    await expectLoggedIn(res)
  })
})

describe('masuk', () => {
  const stored = { id: 'p1', credentialId: 'cred1', publicKey: new Uint8Array([1]), counter: 0, transports: [], account: { id: 'a1', tokenVersion: 0, name: 'David' } }
  const verify = async () => loginVerify(post({ response: { id: 'cred1' } }, await challengeCookie('login')))

  it('options tanpa daftar credential', async () => {
    expect((await loginOptions()).status).toBe(200)
    expect(webauthn.generateAuthenticationOptions).toHaveBeenCalledWith({ rpID: 'inbox.jvto.me', userVerification: 'required' })
  })
  it('credential tak dikenal atau verifikasi gagal: 401', async () => {
    db.passkeyCredential.findUnique.mockResolvedValue(null)
    expect((await verify()).status).toBe(401)
    db.passkeyCredential.findUnique.mockResolvedValue(stored as never)
    vi.mocked(webauthn.verifyAuthenticationResponse).mockRejectedValue(new Error('tanda tangan salah'))
    expect((await verify()).status).toBe(401)
  })
  it('sukses: perbarui counter dan masuk', async () => {
    db.passkeyCredential.findUnique.mockResolvedValue(stored as never)
    const res = await verify()
    expect(db.passkeyCredential.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { counter: 5, lastUsedAt: expect.any(Date) } })
    await expectLoggedIn(res)
  })
})

describe('kosongkan slot', () => {
  const call = async (key: string, role?: 'ADMIN' | 'AGENT' | 'OWNER', chatOnly?: true) => {
    const cookie = role ? `wa_inbox_session=${await createSessionCookie({ accountId: 'adm', role, tokenVersion: 0, ...(chatOnly ? { chatOnly } : {}) })}` : ''
    return clearSlot(new Request('http://x', { method: 'DELETE', headers: cookie ? { cookie } : {} }), { params: Promise.resolve({ key }) })
  }
  beforeEach(() => db.account.findUnique.mockResolvedValue({ id: 'a1', name: 'David' } as never))

  it('401 tanpa sesi; 403 untuk AGENT dan sesi chatOnly', async () => {
    expect((await call('david')).status).toBe(401)
    expect((await call('david', 'AGENT')).status).toBe(403)
    expect((await call('david', 'ADMIN', true)).status).toBe(403)
    expect(db.passkeyCredential.deleteMany).not.toHaveBeenCalled()
  })
  it.each(['ADMIN', 'OWNER'] as const)('%s: passkey dihapus, sesi dicabut, audit', async (role) => {
    expect((await call('david', role)).status).toBe(200)
    expect(db.passkeyCredential.deleteMany).toHaveBeenCalledWith({ where: { accountId: 'a1' } })
    expect(db.account.update).toHaveBeenCalledWith({ where: { id: 'a1' }, data: { tokenVersion: { increment: 1 } } })
    expect(writeBotAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'DISABLE', entityType: 'CHAT_PASSKEY' }))
  })
  it('slot tak dikenal: 404', async () => {
    expect((await call('budi', 'OWNER')).status).toBe(404)
  })
})
