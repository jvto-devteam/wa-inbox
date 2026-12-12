/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/db'
import { verifySessionToken } from '@/lib/auth/session'
import { verifyUnlockToken } from '@/lib/chat-auth/cookies'
import { middleware } from './middleware'

// `vi.mock` factories are hoisted above regular imports and `let`/`const`
// declarations, so the mock instance must be constructed inline inside the
// factory (referencing only the already-imported `mockDeep` and the erased
// `PrismaClient` type) rather than via an outer variable — otherwise the
// factory throws "Cannot access ... before initialization".
vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))
vi.mock('@/lib/auth/session', () => ({ verifySessionToken: vi.fn() }))
vi.mock('@/lib/chat-auth/cookies', () => ({ CHAT_UNLOCK_COOKIE: 'wa_chat_unlock', verifyUnlockToken: vi.fn() }))

const mockPrisma = prisma as unknown as DeepMockProxy<PrismaClient>

function request(path: string, cookie?: string) {
  return new NextRequest(`http://localhost${path}`, {
    headers: cookie ? { cookie } : {},
  })
}

beforeEach(() => {
  mockReset(mockPrisma)
  vi.mocked(verifySessionToken).mockResolvedValue({ accountId: 'acc_1', role: 'AGENT', tokenVersion: 3 })
  mockPrisma.account.findUnique.mockResolvedValue({ tokenVersion: 3 } as never)
})

describe('middleware — public paths', () => {
  it.each([
    '/login',
    '/api/auth/login',
    '/api/webhooks/meta',
    '/manifest.webmanifest',
    '/icon-192.png',
    '/icon-512.png',
    '/apple-icon.png',
    // final review cheap minor: service worker Web Push.
    '/sw.js',
    // infografik untuk tamu: diunduh Meta/wa-coexist tanpa sesi.
    '/infografik/destination-ijen-jvto.jpg',
  ])('lets %s through without a session', async (path) => {
    const res = await middleware(request(path))
    expect(res.status).toBe(200)
    expect(mockPrisma.account.findUnique).not.toHaveBeenCalled()
  })
})

describe('middleware — valid session', () => {
  it('allows an API request whose tokenVersion matches the account', async () => {
    const res = await middleware(request('/api/conversations', 'wa_inbox_session=tok'))
    expect(res.status).toBe(200)
    expect(mockPrisma.account.findUnique).toHaveBeenCalledWith({
      where: { id: 'acc_1' },
      select: { tokenVersion: true },
    })
  })
})

describe('middleware — tokenVersion revocation', () => {
  it('rejects an API request whose token carries a stale tokenVersion', async () => {
    // The account's password was reset (or its role changed) after this token
    // was issued, bumping tokenVersion from 3 to 4.
    mockPrisma.account.findUnique.mockResolvedValue({ tokenVersion: 4 } as never)

    const res = await middleware(request('/api/conversations', 'wa_inbox_session=tok'))

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
  })

  it('redirects a page request whose token carries a stale tokenVersion to /login', async () => {
    mockPrisma.account.findUnique.mockResolvedValue({ tokenVersion: 4 } as never)

    const res = await middleware(request('/inbox', 'wa_inbox_session=tok'))

    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost/login?next=%2Finbox')
  })
})

describe('middleware — deleted account', () => {
  it('treats a missing account row as an invalid session rather than throwing', async () => {
    mockPrisma.account.findUnique.mockResolvedValue(null)

    const res = await middleware(request('/api/conversations', 'wa_inbox_session=tok'))

    expect(res.status).toBe(401)
  })

  it('redirects to /login on a page request when the account no longer exists', async () => {
    mockPrisma.account.findUnique.mockResolvedValue(null)

    const res = await middleware(request('/inbox', 'wa_inbox_session=tok'))

    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost/login?next=%2Finbox')
  })
})

describe('middleware — no or invalid session', () => {
  it('401s an API request with no cookie at all and never queries the database', async () => {
    const res = await middleware(request('/api/conversations'))
    expect(res.status).toBe(401)
    expect(mockPrisma.account.findUnique).not.toHaveBeenCalled()
  })

  it('401s an API request whose token fails signature verification', async () => {
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    const res = await middleware(request('/api/conversations', 'wa_inbox_session=bad'))
    expect(res.status).toBe(401)
    expect(mockPrisma.account.findUnique).not.toHaveBeenCalled()
  })

  it('redirects an unauthenticated page request to /login', async () => {
    const res = await middleware(request('/inbox'))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost/login?next=%2Finbox')
  })
})

describe('middleware — cron secret', () => {
  const SECRET = 'e'.repeat(40)
  const original = process.env.OUTBOUND_CRON_SECRET

  function cronRequest(path: string, secret?: string) {
    return new NextRequest(`http://localhost${path}`, {
      headers: secret === undefined ? {} : { 'x-cron-secret': secret },
    })
  }

  beforeEach(() => {
    process.env.OUTBOUND_CRON_SECRET = SECRET
  })

  afterEach(() => {
    if (original === undefined) delete process.env.OUTBOUND_CRON_SECRET
    else process.env.OUTBOUND_CRON_SECRET = original
  })

  it('lets the worker endpoint through on a valid secret, with no session lookup', async () => {
    const res = await middleware(cronRequest('/api/outbound-jobs/process', SECRET))
    expect(res.status).toBe(200)
    // A cron has no account row; requiring one would defeat the whole point.
    expect(mockPrisma.account.findUnique).not.toHaveBeenCalled()
  })

  it('lets the daily-summary job through on a valid secret, but not its read endpoint', async () => {
    const res = await middleware(cronRequest('/api/daily-summary/generate', SECRET))
    expect(res.status).toBe(200)
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    expect((await middleware(cronRequest('/api/daily-summary', SECRET))).status).toBe(401)
  })

  it('lets the summary-queue tick through on a valid secret, and 401s it without one', async () => {
    const res = await middleware(cronRequest('/api/summary-items/tick', SECRET))
    expect(res.status).toBe(200)
    expect(mockPrisma.account.findUnique).not.toHaveBeenCalled()
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    expect((await middleware(cronRequest('/api/summary-items/tick'))).status).toBe(401)
    expect((await middleware(cronRequest('/api/summary-items', SECRET))).status).toBe(401)
  })

  it('falls through to the normal 401 when the secret is wrong', async () => {
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    const res = await middleware(cronRequest('/api/outbound-jobs/process', 'f'.repeat(40)))
    expect(res.status).toBe(401)
  })

  it('falls through to the normal 401 when no secret header is sent', async () => {
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    expect((await middleware(cronRequest('/api/outbound-jobs/process'))).status).toBe(401)
  })

  it('does NOT open sibling paths that merely share the prefix', async () => {
    // PUBLIC_PATHS is matched with startsWith; this list is matched exactly, so
    // /api/outbound-jobs/process-anything stays protected.
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    expect((await middleware(cronRequest('/api/outbound-jobs/process-anything', SECRET))).status).toBe(401)
    expect((await middleware(cronRequest('/api/outbound-jobs/retry', SECRET))).status).toBe(401)
  })

  it('does not let the secret unlock any other endpoint', async () => {
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    expect((await middleware(cronRequest('/api/conversations', SECRET))).status).toBe(401)
    expect((await middleware(cronRequest('/api/send', SECRET))).status).toBe(401)
  })

  it('protects the endpoint completely when no secret is configured', async () => {
    delete process.env.OUTBOUND_CRON_SECRET
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    expect((await middleware(cronRequest('/api/outbound-jobs/process', 'anything'))).status).toBe(401)
  })
})

describe('middleware — API key paths', () => {
  function keyRequest(path: string, authorization?: string) {
    return new NextRequest(`http://localhost${path}`, { headers: authorization ? { authorization } : {} })
  }

  it.each(['/api/v1/system-messages', '/api/v1/system-messages/templates', '/api/v1/summaries'])(
    'hands %s to the route (which verifies the key) when a Bearer key is present',
    async (path) => {
      const res = await middleware(keyRequest(path, 'Bearer wai_abc'))
      expect(res.status).toBe(200)
      expect(mockPrisma.account.findUnique).not.toHaveBeenCalled()
    }
  )

  it('falls through to the normal 401 without a key', async () => {
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    expect((await middleware(keyRequest('/api/v1/system-messages'))).status).toBe(401)
    expect((await middleware(keyRequest('/api/v1/system-messages', 'Bearer not-our-key'))).status).toBe(401)
  })

  it('does not let an API key open any other endpoint', async () => {
    vi.mocked(verifySessionToken).mockResolvedValue(null)
    expect((await middleware(keyRequest('/api/v1/system-messages/other', 'Bearer wai_abc'))).status).toBe(401)
    expect((await middleware(keyRequest('/api/system-templates', 'Bearer wai_abc'))).status).toBe(401)
    expect((await middleware(keyRequest('/api/send', 'Bearer wai_abc'))).status).toBe(401)
  })
})

describe('middleware — /chat dan sesi chatOnly', () => {
  const both = 'wa_inbox_session=tok; wa_chat_unlock=u'
  const call = (path: string, cookie?: string, method = 'GET') =>
    middleware(new NextRequest(`http://localhost${path}`, { method, headers: cookie ? { cookie } : {} }))
  beforeEach(() => {
    vi.mocked(verifySessionToken).mockResolvedValue({ accountId: 'acc_1', role: 'AGENT', tokenVersion: 3, chatOnly: true })
    vi.mocked(verifyUnlockToken).mockReset().mockResolvedValue({ accountId: 'acc_1', tokenVersion: 3 })
  })

  it.each(['/chat', '/chat/manifest.webmanifest', '/chat-icon-192.png', '/api/chat-auth/slots'])('%s terbuka tanpa sesi', async (path) => {
    expect((await call(path)).status).toBe(200)
  })
  it('/chatbot tidak ikut publik', async () => {
    expect((await call('/chatbot')).status).toBe(307)
  })
  it.each(['/api/conversations', '/api/conversations/c1/reply-mode', '/api/send', '/api/sse', '/api/settings'])('chatOnly + buka kunci: %s lolos', async (path) => {
    expect((await call(path, both)).status).toBe(200)
  })
  it('halaman lain diarahkan ke login', async () => {
    const res = await call('/inbox', both)
    expect(res.headers.get('location')).toContain('/login')
  })
  it.each([['/api/bot/mode', 'POST'], ['/api/settings', 'PATCH'], ['/api/templates', 'POST'], ['/api/chat-auth/slots/david', 'DELETE'], ['/api/accounts', 'GET']])('%s %s ditolak 403', async (path, method) => {
    expect((await call(path, both, method)).status).toBe(403)
  })
  it('tanpa cookie buka kunci, milik akun lain, atau tokenVersion lama: 401', async () => {
    expect((await call('/api/conversations', 'wa_inbox_session=tok')).status).toBe(401)
    vi.mocked(verifyUnlockToken).mockResolvedValue({ accountId: 'acc_2', tokenVersion: 3 })
    expect((await call('/api/conversations', both)).status).toBe(401)
    vi.mocked(verifyUnlockToken).mockResolvedValue({ accountId: 'acc_1', tokenVersion: 2 })
    expect((await call('/api/conversations', both)).status).toBe(401)
  })
})
