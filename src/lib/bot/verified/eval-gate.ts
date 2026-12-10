import { execFileSync } from 'node:child_process'
import { prisma } from '@/lib/db'

/**
 * Minimum share of the maximum score an eval run must reach (spec 2026-12-09 §8.2: 75 of 84 on
 * the original 28 questions). A ratio rather than 75, because the question set keeps growing.
 */
export const VERIFIED_PASS_RATIO = 75 / 84

let commitCache: { value: string | null } | undefined

/** `git rev-parse HEAD`, asked once per process; `null` when git is unavailable. */
export function currentCommit(): string | null {
  if (commitCache) return commitCache.value
  let value: string | null
  try {
    value = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
  } catch {
    value = null
  }
  commitCache = { value }
  return value
}

/**
 * The only gate on switching to the `verified` brain: the latest `verified` BotEvalRun must have
 * passed for the commit this process is running. `legacy` and `shadow` need no gate.
 */
export async function canSwitchToVerified(): Promise<{ ok: true } | { ok: false; reason: string }> {
  const commit = currentCommit()
  if (!commit) return { ok: false, reason: 'Commit yang sedang berjalan tidak bisa ditentukan, jadi hasil evaluasi tidak bisa dicocokkan.' }

  const run = await prisma.botEvalRun.findFirst({ where: { brain: 'verified' }, orderBy: { createdAt: 'desc' } })
  if (!run) return { ok: false, reason: 'Belum ada hasil evaluasi untuk otak terverifikasi. Jalankan evaluasi dulu.' }
  if (run.commit !== commit) {
    return { ok: false, reason: 'Hasil evaluasi terakhir untuk commit yang berbeda dari yang sedang berjalan. Jalankan evaluasi lagi.' }
  }
  if (!run.passed) return { ok: false, reason: 'Evaluasi terakhir tidak lulus untuk commit yang sedang berjalan.' }
  return { ok: true }
}
