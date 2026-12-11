// A migration written with `prisma migrate diff > migration.sql` once began with dotenv's log line and failed on the
// production database (2026-12-11). Nothing but SQL may be in these files.

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = path.join(process.cwd(), 'prisma/migrations')
const files = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name, 'migration.sql'))

describe('migration files', () => {
  it.each(files)('%s holds SQL only', (file) => {
    const sql = readFileSync(file, 'utf8')
    expect(sql).not.toMatch(/◇|injected env|Loaded Prisma config/)
    expect(sql.trimStart()).toMatch(/^(--|\/\*|CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|DO|SET|BEGIN|COMMENT|WITH)/i)
  })
})
