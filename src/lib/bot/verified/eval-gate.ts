import { execFileSync } from 'node:child_process'
import { prisma } from '@/lib/db'
import { VERIFIED_CASE_COUNT } from '@/lib/bot/eval/verified-cases'

/**
 * Minimum share of the maximum score an eval run must reach (spec 2026-12-09 §8.2: 75 of 84 on
 * the original 28 questions). A ratio rather than 75, because the question set keeps growing.
 */
export const VERIFIED_PASS_RATIO = 75 / 84

/** Spec §8.2: the score is the average of 3 rounds. */
export const MIN_EVAL_RUNS = 3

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
 * passed for the commit this process is running, averaged over at least 3 rounds of the full
 * question set (spec §8.2; a `--runs 1` or reduced run proves less). `legacy` and `shadow` need no gate.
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
  if (run.runs < MIN_EVAL_RUNS) {
    return { ok: false, reason: `Evaluasi terakhir hanya ${run.runs} putaran; perlu rata-rata ${MIN_EVAL_RUNS} putaran (--runs ${MIN_EVAL_RUNS}).` }
  }
  if (run.maxScore < 3 * VERIFIED_CASE_COUNT) {
    return { ok: false, reason: `Evaluasi terakhir tidak memakai semua ${VERIFIED_CASE_COUNT} soal (skor maksimum ${run.maxScore}). Jalankan evaluasi lengkap.` }
  }
  return { ok: true }
}
