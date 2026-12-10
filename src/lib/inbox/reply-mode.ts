// Mode balasan per percakapan. Komponen klien hanya boleh `import type` dari sini (file ini menyentuh Prisma).
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { BOT_TOGGLE_COLUMN_BY_PLATFORM, hasPhoneNumber, type Platform } from '@/lib/channel/platform'
import { isIndonesianNumber } from '@/lib/phone'

export type ReplyMode = 'AUTO' | 'SUGGEST' | 'MANUAL'

/** Hanya AUTO yang boleh mengirim balasan bot ke pelanggan. */
export function botSends(mode: ReplyMode): boolean {
  return mode === 'AUTO'
}

export function botRunsOnInbound(mode: ReplyMode): boolean {
  return mode === 'AUTO' || mode === 'SUGGEST'
}

/**
 * Mode awal percakapan baru: AUTO hanya bila sakelar global (Settings.botAutoReplyAll) DAN sakelar
 * channel platform itu menyala. Filter nomor Indonesia hanya berlaku di platform bernomor telepon.
 * Dibaca sekali saat percakapan lahir; gerbang saat pesan masuk tetap Conversation.replyMode.
 */
export async function defaultReplyMode(input: { platform: Platform; phone: string | null }): Promise<ReplyMode> {
  const settings = await prisma.settings.findUniqueOrThrow({ where: { id: 1 } })

  if (hasPhoneNumber(input.platform) && input.phone && isIndonesianNumber(input.phone) && settings.skipBotForIndonesianNumbers) {
    return 'MANUAL'
  }

  return settings.botAutoReplyAll && settings[BOT_TOGGLE_COLUMN_BY_PLATFORM[input.platform]] ? 'AUTO' : 'MANUAL'
}

/** Tombol massal: "matikan" menimpa semua; "nyalakan" tidak menyentuh SUGGEST. Pemanggil menambah cakupannya sendiri. */
export function bulkModeUpdate(turnOn: boolean): { where: Prisma.ConversationWhereInput; data: { replyMode: ReplyMode } } {
  return turnOn ? { where: { replyMode: 'MANUAL' }, data: { replyMode: 'AUTO' } } : { where: {}, data: { replyMode: 'MANUAL' } }
}
