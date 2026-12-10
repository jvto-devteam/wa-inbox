// Bagian slot yang menyentuh database -- dipisah dari slots.ts supaya konstantanya aman diimpor di mana saja.
import { randomBytes } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { hashPassword } from '@/lib/auth/password'
import { CHAT_SLOTS } from './slots'

/** Terisi = akun slot ada DAN punya minimal satu passkey. */
export async function slotStatus() {
  const rows = await prisma.account.findMany({
    where: { email: { in: CHAT_SLOTS.map((s) => s.email) }, passkeys: { some: {} } },
    select: { email: true },
  })
  const filled = new Set(rows.map((r) => r.email))
  return CHAT_SLOTS.map((s) => ({ key: s.key, name: s.name, filled: filled.has(s.email) }))
}

/** Akun di belakang slot: role AGENT, kata sandinya acak dan tidak pernah diketahui siapa pun. */
export async function ensureSlotAccount(slot: { name: string; email: string }, tx: Prisma.TransactionClient) {
  return tx.account.upsert({
    where: { email: slot.email },
    update: {},
    create: { email: slot.email, name: slot.name, role: 'AGENT', passwordHash: await hashPassword(randomBytes(32).toString('hex')) },
    select: { id: true, tokenVersion: true, name: true },
  })
}
