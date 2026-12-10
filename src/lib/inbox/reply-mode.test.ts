import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockDeep, mockReset, type DeepMockProxy } from 'vitest-mock-extended'
import type { PrismaClient } from '@prisma/client'

vi.mock('@/lib/db', () => ({ prisma: mockDeep<PrismaClient>() }))

import { prisma } from '@/lib/db'
import { botSends, botRunsOnInbound, bulkModeUpdate, defaultReplyMode } from './reply-mode'

const db = prisma as unknown as DeepMockProxy<PrismaClient>
const on = {
  botAutoReplyAll: true,
  botEnabledWhatsapp: true,
  botEnabledInstagram: false,
  botEnabledFacebook: false,
  botEnabledEmail: false,
  skipBotForIndonesianNumbers: false,
}
const settings = (over: Partial<typeof on>) => db.settings.findUniqueOrThrow.mockResolvedValue({ ...on, ...over } as never)

beforeEach(() => mockReset(db))

describe('aturan mode', () => {
  it('hanya AUTO yang mengirim', () => {
    expect([botSends('AUTO'), botSends('SUGGEST'), botSends('MANUAL')]).toEqual([true, false, false])
  })
  it('AUTO dan SUGGEST jalan saat pesan masuk', () => {
    expect([botRunsOnInbound('AUTO'), botRunsOnInbound('SUGGEST'), botRunsOnInbound('MANUAL')]).toEqual([true, true, false])
  })
  it('tombol massal nyalakan hanya MANUAL→AUTO, matikan semua→MANUAL', () => {
    expect(bulkModeUpdate(true)).toEqual({ where: { replyMode: 'MANUAL' }, data: { replyMode: 'AUTO' } })
    expect(bulkModeUpdate(false)).toEqual({ where: {}, data: { replyMode: 'MANUAL' } })
  })
})

describe('defaultReplyMode', () => {
  const wa = { platform: 'WHATSAPP' as const, phone: '12025551234' }
  it('AUTO bila sakelar global dan channel menyala', async () => {
    settings({})
    expect(await defaultReplyMode(wa)).toBe('AUTO')
  })
  it('MANUAL bila salah satu sakelar mati', async () => {
    settings({ botAutoReplyAll: false })
    expect(await defaultReplyMode(wa)).toBe('MANUAL')
    settings({ botEnabledWhatsapp: false })
    expect(await defaultReplyMode(wa)).toBe('MANUAL')
  })
  it('MANUAL untuk +62 bila filter menyala, hanya di platform bernomor', async () => {
    settings({ skipBotForIndonesianNumbers: true })
    expect(await defaultReplyMode({ platform: 'WHATSAPP', phone: '6281234567890' })).toBe('MANUAL')
    expect(await defaultReplyMode(wa)).toBe('AUTO')
  })
})
