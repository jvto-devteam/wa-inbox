import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BotDecision } from '@/lib/bot/types'

const REDIRECTS_FILE = join(process.cwd(), 'docs', 'shortlink', 'bulk-redirects-jvto-me.csv')
const URL_PATTERN = /https?:\/\/[^\s<>()"']+/gi
const TRAILING_PUNCTUATION = /[.,;:!?)\]]+$/

let redirectsCache: Map<string, string> | null = null

function lookupKey(raw: string): string | null {
  try {
    const url = new URL(raw)
    url.hostname = url.hostname.toLowerCase()
    url.hash = ''
    return url.toString().replace(/\/$/, '')
  } catch {
    return null
  }
}

/** Daftar redirect Cloudflare adalah sumber kebenaran short link yang memang sudah tersedia. */
function redirects(): Map<string, string> {
  if (redirectsCache) return redirectsCache
  const map = new Map<string, string>()
  try {
    for (const line of readFileSync(REDIRECTS_FILE, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      const [shortWithoutScheme, destination] = line.split(',')
      if (!shortWithoutScheme || !destination) continue
      const key = lookupKey(destination.trim())
      if (key) map.set(key, `https://${shortWithoutScheme.trim().replace(/^https?:\/\//i, '')}`)
    }
  } catch {
    // Fail closed: jvto.me links remain valid; URL eksternal tanpa redirect dikenal dibuang.
  }
  redirectsCache = map
  return map
}

function shortLinkFor(raw: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }

  const hostname = parsed.hostname.toLowerCase()
  if (hostname === 'jvto.me' || hostname === 'www.jvto.me') {
    parsed.protocol = 'https:'
    parsed.hostname = 'jvto.me'
    parsed.port = ''
    const normalized = parsed.toString()
    return parsed.pathname === '/' && !parsed.search && !parsed.hash ? normalized.slice(0, -1) : normalized
  }

  const key = lookupKey(raw)
  const direct = key ? redirects().get(key) : undefined
  if (direct) return `${direct}${parsed.hash}`

  // Query/anchor tambahan tidak mengubah halaman tujuan. Cocokkan halaman dasarnya dan
  // pertahankan bagian tersebut pada short link (mis. #price).
  const suffix = `${parsed.search}${parsed.hash}`
  parsed.search = ''
  parsed.hash = ''
  const baseKey = lookupKey(parsed.toString())
  const base = baseKey ? redirects().get(baseKey) : undefined
  return base ? `${base}${suffix}` : null
}

/**
 * Semua URL customer-facing harus berupa short link jvto.me. URL panjang yang punya pasangan
 * di daftar redirect diganti; URL eksternal/tidak dikenal dibuang agar model tidak bisa
 * mengirim link karangan. Em dash/en dash juga dinormalkan ke minus biasa agar gaya jawaban
 * WhatsApp tidak terasa seperti teks AI.
 */
export function enforceCustomerShortLinks(text: string): string {
  return text
    .replace(URL_PATTERN, (matched) => {
      const trailing = matched.match(TRAILING_PUNCTUATION)?.[0] ?? ''
      const raw = trailing ? matched.slice(0, -trailing.length) : matched
      return `${shortLinkFor(raw) ?? ''}${trailing}`
    })
    .replace(/\s*[—–]\s*/g, ' - ')
}

/** Titik bersama jawaban AUTO dan draft SUGGEST sebelum hasilnya meninggalkan orkestrator. */
export function enforceDecisionShortLinks(decision: BotDecision): BotDecision {
  if (decision.mode === 'handoff') return decision
  if (decision.mode === 'faq') return { ...decision, draft: enforceCustomerShortLinks(decision.draft) }
  return { ...decision, reply: enforceCustomerShortLinks(decision.reply) }
}

