/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { verifySessionToken } from '@/lib/auth/session'
import { dismissDraftInfographic } from '@/lib/inbox/message-draft'
import { DELETE } from './route'

vi.mock('@/lib/auth/session', () => ({ verifySessionToken: vi.fn() }))
vi.mock('@/lib/inbox/message-draft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/inbox/message-draft')>()
  return { ...actual, dismissDraftInfographic: vi.fn() }
})

const params = () => ({ params: Promise.resolve({ id: 'conv_1', messageId: 'msg_1' }) })
const req = (withSession = true) =>
  new Request('http://localhost/api/conversations/conv_1/messages/msg_1/draft/infographic', {
    method: 'DELETE',
    headers: withSession ? { cookie: 'wa_inbox_session=tok' } : {},
  })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(verifySessionToken).mockResolvedValue({ accountId: 'acc_1', role: 'AGENT', tokenVersion: 0 })
  vi.mocked(dismissDraftInfographic).mockResolvedValue({ id: 'draft_1' } as never)
})

describe('DELETE .../draft/infographic', () => {
  it('401 tanpa sesi', async () => {
    const res = await DELETE(req(false), params())
    expect(res.status).toBe(401)
    expect(dismissDraftInfographic).not.toHaveBeenCalled()
  })

  it('400 kalau params tidak valid', async () => {
    const res = await DELETE(req(), { params: Promise.resolve({ id: 'conv_1', messageId: ' ' }) })
    expect(res.status).toBe(400)
  })

  it('sukses: memanggil dismissDraftInfographic dan mengembalikan draft', async () => {
    const res = await DELETE(req(), params())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: 'draft_1' })
    expect(dismissDraftInfographic).toHaveBeenCalledWith({ conversationId: 'conv_1', messageId: 'msg_1' })
  })

  it('DraftError diteruskan dengan status sendiri', async () => {
    const { DraftError } = await import('@/lib/inbox/message-draft')
    vi.mocked(dismissDraftInfographic).mockRejectedValue(new DraftError(409, 'Draft sudah terkirim'))
    const res = await DELETE(req(), params())
    expect(res.status).toBe(409)
  })
})
