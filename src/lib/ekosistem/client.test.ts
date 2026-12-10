import path from 'node:path'
import os from 'node:os'
import { promises as fsp } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EKO_ALLOWLIST, EkoUnavailableError, isEkoPathAllowed, loadEkoSnapshot, readEkoJson, resetEkoCache } from './client'

const { cp, mkdtemp, rm, writeFile } = fsp
// The spy wraps the real readFile, so the loader still reads the fixtures; tests inspect which paths it asked for.
const readFile = fsp.readFile.bind(fsp)
const readFileSpy = vi.spyOn(fsp, 'readFile')

const FIXTURES = path.join(__dirname, '__fixtures__')
const CORE = '2-product-and-commercial-core'
const BALI = 'tours/from-bali/bromo-ijen-3d2n'
const TUMPAK = 'tours/from-surabaya/tumpak-sewu-bromo-3d2n'
const contractFile = (slug: string) => `${CORE}/tour-products/${slug.replace(/\//g, '__')}.product-contract.json`

let tmp: string
let snapshotCounter = 0
const freshSnapshotFile = () => path.join(tmp, `snapshot-${snapshotCounter++}.json`)
const load = (dir = FIXTURES, extra: { snapshotFile?: string; now?: number } = {}) =>
  loadEkoSnapshot({ dir, snapshotFile: extra.snapshotFile ?? freshSnapshotFile(), now: extra.now })

async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
}

async function copyFixtures(name: string): Promise<string> {
  const dir = path.join(tmp, name)
  await cp(FIXTURES, dir, { recursive: true })
  return dir
}

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'eko-test-'))
})
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true })
})
beforeEach(() => resetEkoCache())
afterEach(() => {
  vi.useRealTimers()
  readFileSpy.mockClear()
})

describe('loadEkoSnapshot', () => {
  it('drops hidden packages', async () => {
    // Real data: id 86 is only in excludedFromMainPublicSnapshot; the 16 other packages of the index are all offered.
    const real = await load()
    const offered = real.packages.map((p) => p.slug)
    expect(offered).toHaveLength(16)
    expect(offered).toEqual(expect.arrayContaining(['tours/from-bali/bromo-ijen-3d2n', 'tours/from-surabaya/ijen-2d1n']))
    expect(offered).not.toContain(TUMPAK)

    // Test-only copy: id 86 is put into packages[] with its order channel switched on, so only
    // excludedFromMainPublicSnapshot can hide it; a synthetic package has every channel off.
    const dir = await copyFixtures('hidden-packages')
    const indexFile = path.join(dir, `${CORE}/tour-products/package-index.json`)
    const index = await readJson(indexFile)
    const packages = index.packages as Array<Record<string, unknown>>
    packages.push({ id: 86, slug: TUMPAK, name: 'Tumpak Sewu', status: 'active_public_main' })
    packages.push({ id: 999, slug: 'tours/from-surabaya/synthetic-closed-1d1n', name: 'Synthetic closed' })
    await writeFile(indexFile, JSON.stringify(index))

    const tumpakFile = path.join(dir, contractFile(TUMPAK))
    const tumpak = await readJson(tumpakFile)
    ;(tumpak.channel_availability as { order_channel_enabled: Record<string, boolean> }).order_channel_enabled.JVTO = true
    await writeFile(tumpakFile, JSON.stringify(tumpak))

    const synthetic = await readJson(path.join(dir, contractFile('tours/from-surabaya/ijen-2d1n')))
    synthetic.slug = 'tours/from-surabaya/synthetic-closed-1d1n'
    synthetic.channel_availability = { order_channel_enabled: { JVTO: false, KLOOK: false } }
    await writeFile(path.join(dir, contractFile('tours/from-surabaya/synthetic-closed-1d1n')), JSON.stringify(synthetic))

    const snap = await load(dir)
    const slugs = snap.packages.map((p) => p.slug)
    expect(slugs).toContain(BALI)
    expect(slugs).not.toContain(TUMPAK)
    expect(slugs).not.toContain('tours/from-surabaya/synthetic-closed-1d1n')
  })

  it('maps the Bali 3D2N contract', async () => {
    const pkg = (await load()).packages.find((p) => p.slug === BALI)
    if (!pkg) throw new Error('Bali 3D2N package missing')
    expect(pkg.backofficeId).toBe(80)
    expect(pkg.endCity).toBe('Bali')
    expect(pkg.url).toBe('https://javavolcano-touroperator.com/tours/from-bali/bromo-ijen-3d2n')
    expect(pkg.hotels[0]?.name).toBe('Joglo Kecombrang Bromo')
    expect(pkg.ijenDayNumber).toBe(3)
    expect(pkg.pickupStartTime).toBe('08:00')
    expect(pkg.days).toBe(3)
    expect(pkg.nights).toBe(2)
    expect(pkg.pickupCities).toEqual(['Bali'])
    expect(pkg.minLeadTimeHours).toBe(24)
    expect(pkg.tiers.find((t) => t.paxMin === 1)?.pricePerPerson).toBe(7500000)
    expect(pkg.tiers.find((t) => t.paxMin === 11)?.paxMax).toBeNull()
    expect(pkg.tiers.find((t) => t.paxMin === 1)?.paxMax).toBe(1)
  })

  it('orders packages by package-catalog-index.json, not package-index.json', async () => {
    const { packages } = await load()
    // package-index.json lists ijen-2d1n (position 6) before Bali 3D2N (position 14); the catalog index has them the other way round.
    expect(packages.find((p) => p.slug === BALI)?.catalogOrder).toBe(0)
    expect(packages.find((p) => p.slug === 'tours/from-surabaya/ijen-2d1n')?.catalogOrder).toBe(7)
  })

  it('maps package extras', async () => {
    const pkg = (await load()).packages.find((p) => p.slug === BALI)
    if (!pkg) throw new Error('Bali 3D2N package missing')
    expect(pkg.needsIjenScreening).toBe(true)
    expect(pkg.healthSummary).toBeTruthy()
    expect(pkg.closurePlanBNote).toContain('Ijen')
    expect(pkg.journeyResponsibility).toBeTruthy()
    expect(pkg.mealsByDay[0]?.meals).toBeTruthy()
    expect(pkg.gear.length).toBeGreaterThan(0)
    expect(pkg.travelerNotes.length).toBeGreaterThan(0)
    expect(pkg.faqs.length).toBeGreaterThan(0)
  })

  it('never reads forbidden files', async () => {
    const snapshotFile = freshSnapshotFile()
    await load(FIXTURES, { snapshotFile })
    // The last-good snapshot file (read for the package floor) is our own cache, not an ekosistem file.
    const asked = readFileSpy.mock.calls
      .filter((call) => String(call[0]) !== snapshotFile)
      .map((call) => path.relative(FIXTURES, String(call[0])).replace(/\\/g, '/'))
    expect(asked.length).toBeGreaterThan(10)
    for (const rel of asked) {
      expect(rel.startsWith('archive/')).toBe(false)
      expect(rel.startsWith('..')).toBe(false)
      expect(rel).not.toMatch(/package-pricing-matrix|channel-product-map|inclusions-exclusions-baseline|ijen-incidents|destination-activity-profiles/)
    }
    // Everything it asked for is on the allowlist (the snapshot cache file is outside the ekosistem dir and excluded above).
    for (const rel of asked) await expect(readEkoJson(rel, FIXTURES)).resolves.toBeDefined()
  })

  it('caches for 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-10T08:00:00Z'))
    const snapshotFile = freshSnapshotFile()
    await loadEkoSnapshot({ dir: FIXTURES, snapshotFile })
    const afterFirst = readFileSpy.mock.calls.length
    expect(afterFirst).toBeGreaterThan(0)

    vi.setSystemTime(new Date('2026-12-10T08:09:00Z'))
    await loadEkoSnapshot({ dir: FIXTURES, snapshotFile })
    expect(readFileSpy.mock.calls.length).toBe(afterFirst)

    vi.setSystemTime(new Date('2026-12-10T08:11:00Z'))
    await loadEkoSnapshot({ dir: FIXTURES, snapshotFile })
    expect(readFileSpy.mock.calls.length).toBeGreaterThan(afterFirst)
  })

  it('reads source pages only from public-page folders, never trust material', async () => {
    const snap = await load()
    // The fixtures hold a why-jvto page with a markdown section; it would become an eko_page doc if it were read.
    const asked = readFileSpy.mock.calls.map((call) => String(call[0]))
    expect(asked.some((p) => p.includes('rijik-monthly-closure.source.json'))).toBe(true)
    expect(asked.some((p) => /why-jvto|verify-jvto/.test(p))).toBe(false)
    expect(snap.knowledge.some((d) => /why-jvto|verify-jvto/.test(d.id))).toBe(false)
    expect(snap.knowledge.some((d) => /Our Story/.test(d.title))).toBe(false)
    expect(isEkoPathAllowed('1-knowledge-and-evidence-core/why-jvto/our-story.source.json')).toBe(false)
    expect(isEkoPathAllowed('1-knowledge-and-evidence-core/travel-guide/rijik-monthly-closure.source.json')).toBe(true)
  })

  it('drops placeholder text', async () => {
    const snap = await load()
    for (const doc of snap.knowledge) {
      expect(doc.text).not.toMatch(/\{[A-Z_]+\}/)
      expect(doc.title).not.toMatch(/\{[A-Z_]+\}/)
    }
    // The /tours feed record carries {PRICE_FROM}; a clean feed record from the same file survives.
    expect(snap.knowledge.some((d) => d.id === 'eko_feed:/tours')).toBe(false)
    expect(snap.knowledge.some((d) => d.id === 'eko_feed:/travel-guide/faq')).toBe(true)
  })

  it('loads rules', async () => {
    const snap = await load()
    expect(snap.prohibitedWording).toContain('guaranteed safe')
    expect(snap.luggageByVehicle.map((l) => l.vehicle)).toEqual(expect.arrayContaining(['MPV', 'Hiace']))
    expect(snap.luggageByVehicle.find((l) => l.vehicle === 'Hiace')?.capacity).toBe('11 medium bags')
    // Only the owner-approved Ijen alternatives; Papuma and Bromo are ownerApproved false.
    expect(snap.planBAlternatives.map((a) => a.destination)).toEqual(['ijen'])
    expect(snap.planBAlternatives[0]?.text).toContain('Kalipait Waterfall')
    expect(snap.bromoJeepRule).toContain('max about 4 guests per jeep')
    expect(snap.generalAccessText).toContain('closed to visitors')
    expect(snap.screeningText).toContain('health certificate')
    expect(snap.websiteUrl).toBe('https://javavolcano-touroperator.com')
    expect(snap.source).toBe('live')
  })

  it('maps commercial rules', async () => {
    const snap = await load()
    expect(snap.deposit.depositPercent).toBe(20)
    expect(snap.deposit.fullPaymentWithinDays).toBe(14)
    expect(snap.deposit.balanceDeadlines).toEqual([
      { methods: ['card', 'QRIS'], daysBeforeDay1: 5 },
      { methods: ['bank_wire', 'Wise'], daysBeforeDay1: 3 },
    ])
    expect(snap.deposit.cashAtOfficeCondition).toContain('approved in writing')
    const partial = snap.creditRules.rules.find((r) => r.type === 'partial_cancellation')
    expect(partial?.refundSchedule.map((s) => s.cashRefundPercent)).toEqual([100, 50, 0])
    expect(snap.creditRules.rules.find((r) => r.type === 'flight_disruption')?.recoveryFeePercent).toBe(50)
    expect(snap.creditRules.rules.find((r) => r.id === 'full-cancellation-48h-plus')?.cashRefund).toBe(false)
    expect(snap.bookingRules.websiteOnly).toBe(true)
    expect(snap.bookingRules.supportChannels).toEqual(['WhatsApp', 'email'])
    expect(snap.groupDiscount.rules.map((r) => r.minPayingGuests)).toEqual([18, 35, 50])
    expect(snap.groupDiscount.rules[2]?.additionalDiscountPercent).toBe(5)
    expect(snap.vehicleRules).toEqual([
      { minPax: 1, maxPax: 3, vehicle: '1 x MPV, e.g. Toyota Avanza or similar' },
      { minPax: 4, maxPax: 9, vehicle: '1 x Toyota Hiace or similar 16-seat minibus' },
      { minPax: 10, maxPax: 11, vehicle: '1 x Toyota Hiace + 1 x MPV for seating and luggage space' },
      { minPax: 12, maxPax: 18, vehicle: '2 x Toyota Hiace' },
      { minPax: 19, maxPax: null, vehicle: '1 x Toyota Hiace for every 9 guests, rounded up (e.g. 19-27 guests = 3 x Toyota Hiace)' },
    ])
    expect(snap.creditPolicyText).toContain('100% Lifetime Package Credit')
    expect(snap.bookingChannelText).toContain('official website checkout')
  })

  it('maps closures, add-ons and Bali transport', async () => {
    const snap = await load()
    expect(snap.closures).toContainEqual({ start: '2026-09-04', end: '2026-09-27', scope: 'authority', area: 'TWA Kawah Ijen', reason: 'Forest fire; reopened 2026-09-28' })
    expect(snap.closures).toContainEqual({ start: '2026-03-16', end: '2026-03-20', scope: 'jvto', area: null, reason: null })

    const airport = snap.addOns.find((a) => a.id === '54')
    expect(airport).toMatchObject({ name: 'Transport to Airport Ngurah Rai', type: 'transport', transportType: 'small', price: 950000 })
    expect(airport?.packageSlugs).toContain(BALI)

    expect(snap.baliTransport).toHaveLength(36)
    const pemuteran = snap.baliTransport.find((t) => t.destination === 'PEMUTERAN')
    expect(pemuteran?.prices).toEqual({ small: 500000, medium: 700000, big: 900000 })
    expect(pemuteran?.addOnIds).toEqual({ small: '21', medium: '57', big: '129' })
    expect(pemuteran?.packageSlugs).toContain(BALI)
  })

  it('loads rule knowledge', async () => {
    const snap = await load()
    const rules = snap.knowledge.filter((d) => d.source === 'eko_rule')
    expect(rules.every((d) => d.priority === 2)).toBe(true)
    expect(rules.some((d) => /minimum 10 years/i.test(d.text))).toBe(true)
    expect(rules.some((d) => /police escort/i.test(d.text))).toBe(true)

    // The screening SOP is allowlisted but yields no document: its public_points are pointer strings, not customer text.
    const sopFile = await readJson(path.join(FIXTURES, '1-knowledge-and-evidence-core/health-and-safety-rules/ijen-screening-sop.json'))
    const pointers = sopFile.public_points as string[]
    expect(pointers.length).toBeGreaterThan(0)
    for (const pointer of pointers) expect(snap.knowledge.some((d) => d.text.includes(pointer))).toBe(false)
    expect(snap.knowledge.some((d) => /procedures\.lowland_baseline/.test(d.text))).toBe(false)
    expect(rules.some((d) => d.id.startsWith('eko_rule:screening-sop'))).toBe(false)
    expect(rules.some((d) => d.id === 'eko_rule:screening')).toBe(true)

    expect(snap.knowledge.some((d) => d.source === 'eko_destination' && d.priority === 2)).toBe(true)
    expect(snap.knowledge.some((d) => d.source === 'eko_page' && /Rijik/.test(d.text))).toBe(true)
    expect(snap.knowledge.some((d) => d.source === 'eko_contract_faq')).toBe(true)
    expect(snap.knowledge.some((d) => d.source === 'eko_feed')).toBe(true)
    const portal = snap.knowledge.filter((d) => d.source === 'eko_portal_feed')
    expect(portal.length).toBeGreaterThan(0)
    expect(portal.every((d) => d.priority === 1)).toBe(true)
    expect(new Set(snap.knowledge.map((d) => d.id)).size).toBe(snap.knowledge.length)
  })

  it('throws EkoUnavailableError when a deposit condition cannot be parsed', async () => {
    const dir = await copyFixtures('bad-deposit')
    const file = path.join(dir, `${CORE}/deposit-rules/deposit-and-balance-rules.json`)
    const text = (await readFile(file, 'utf8')).replace('Day 1 is within 14 days', 'Day 1 is very soon')
    await writeFile(file, text)
    await expect(load(dir)).rejects.toBeInstanceOf(EkoUnavailableError)
  })

  it('falls back to the last good snapshot when a file becomes invalid JSON', async () => {
    const dir = await copyFixtures('fallback')
    const snapshotFile = freshSnapshotFile()
    const live = await load(dir, { snapshotFile })
    expect(live.source).toBe('live')

    await writeFile(path.join(dir, `${CORE}/deposit-rules/deposit-and-balance-rules.json`), '{ not json')
    resetEkoCache() // memory is gone; only the snapshot on disk survives
    const fallback = await load(dir, { snapshotFile })
    expect(fallback.source).toBe('last_good')
    expect(fallback.packages.map((p) => p.slug)).toContain(BALI)
    expect(fallback.deposit.fullPaymentWithinDays).toBe(14)
    expect(fallback.loadedAt).toBe(live.loadedAt)
  })

  it('I5: an empty EKO_SNAPSHOT_FILE (as .env loads "EKO_SNAPSHOT_FILE=") still uses .cache/eko-snapshot.json', async () => {
    vi.stubEnv('EKO_SNAPSHOT_FILE', '  ')
    const mkdir = vi.spyOn(fsp, 'mkdir').mockResolvedValue(undefined)
    const write = vi.spyOn(fsp, 'writeFile').mockResolvedValue(undefined)
    const rename = vi.spyOn(fsp, 'rename').mockResolvedValue(undefined)
    try {
      await loadEkoSnapshot({ dir: FIXTURES })
      expect(String(write.mock.calls[0]?.[0])).toMatch(/^\.cache\/eko-snapshot\.json\.\d+\.tmp$/)
      expect(rename).toHaveBeenCalledWith(expect.any(String), '.cache/eko-snapshot.json')

      resetEkoCache()
      readFileSpy.mockClear()
      await loadEkoSnapshot({ dir: path.join(tmp, 'does-not-exist') }).catch(() => undefined)
      expect(readFileSpy.mock.calls.map((c) => String(c[0]))).toContain('.cache/eko-snapshot.json')
    } finally {
      mkdir.mockRestore()
      write.mockRestore()
      rename.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('I6: a live snapshot with no package is never accepted; with no last good one it is unavailable', async () => {
    const dir = await copyFixtures('no-packages')
    const contracts = path.join(dir, `${CORE}/tour-products`)
    for (const f of await fsp.readdir(contracts)) if (f.endsWith('.product-contract.json')) await rm(path.join(contracts, f))
    const snapshotFile = freshSnapshotFile()
    await expect(load(dir, { snapshotFile })).rejects.toBeInstanceOf(EkoUnavailableError)
    await expect(load(dir, { snapshotFile })).rejects.toThrow(/snapshot floor/)
    await expect(fsp.access(snapshotFile)).rejects.toThrow()
  })

  it('I6: a drop below 80% of the last good package count serves the last good snapshot and keeps it on disk', async () => {
    const full = await load(FIXTURES)
    const keep = async (name: string, slugs: string[]) => {
      const dir = await copyFixtures(name)
      const contracts = path.join(dir, `${CORE}/tour-products`)
      const wanted = new Set(slugs.map((slug) => path.basename(contractFile(slug))))
      for (const f of await fsp.readdir(contracts)) if (f.endsWith('.product-contract.json') && !wanted.has(f)) await rm(path.join(contracts, f))
      return dir
    }
    const ten = full.packages.slice(0, 10).map((p) => p.slug)
    expect(ten).toHaveLength(10)
    const snapshotFile = freshSnapshotFile()

    resetEkoCache()
    expect((await load(await keep('ten', ten), { snapshotFile })).packages).toHaveLength(10)

    // 10 -> 5 (a renamed contract field or channel flag): the last good 10 are served, the file is not overwritten.
    resetEkoCache()
    const five = await keep('five', ten.slice(0, 5))
    await load(await keep('ten-again', ten), { snapshotFile }) // seed the in-memory last good
    const served = await load(five, { snapshotFile, now: Date.now() + 11 * 60_000 })
    expect(served.source).toBe('last_good')
    expect(served.packages).toHaveLength(10)
    resetEkoCache() // after a restart only the disk copy is left: still 10, and the floor still applies
    const afterRestart = await load(five, { snapshotFile })
    expect(afterRestart.source).toBe('last_good')
    expect(afterRestart.packages).toHaveLength(10)

    // 10 -> 8 is within the floor (ceil(0.8 x 10) = 8) and accepted.
    resetEkoCache()
    const eight = await load(await keep('eight', ten.slice(0, 8)), { snapshotFile })
    expect(eight.source).toBe('live')
    expect(eight.packages).toHaveLength(8)
  })

  it('throws EkoUnavailableError when no live data and no snapshot exist', async () => {
    await expect(load(path.join(tmp, 'does-not-exist'))).rejects.toBeInstanceOf(EkoUnavailableError)
    await expect(loadEkoSnapshot({ snapshotFile: freshSnapshotFile() })).rejects.toBeInstanceOf(EkoUnavailableError)
  })
})

describe('readEkoJson', () => {
  it('rejects paths outside the allowlist, archive/ and ..', async () => {
    await expect(readEkoJson('archive/x.json', FIXTURES)).rejects.toThrow()
    await expect(readEkoJson('../x.json', FIXTURES)).rejects.toThrow()
    await expect(readEkoJson(`${CORE}/tour-products/../../archive/x.json`, FIXTURES)).rejects.toThrow()
    await expect(readEkoJson(`${CORE}/pricing-rules/package-pricing-matrix.json`, FIXTURES)).rejects.toThrow(/allowlist/)
    await expect(readEkoJson('1-knowledge-and-evidence-core/destination-knowledge/ijen-incidents.json', FIXTURES)).rejects.toThrow(/allowlist/)
    await expect(readEkoJson(`${CORE}/deposit-rules/deposit-and-balance-rules.json`, FIXTURES)).resolves.toMatchObject({ id: 'deposit-and-balance-rules' })
  })

  it('keeps archive/ and the unused destination files off the allowlist', () => {
    expect(EKO_ALLOWLIST.some((entry) => entry.startsWith('archive'))).toBe(false)
    expect(EKO_ALLOWLIST).not.toContain('1-knowledge-and-evidence-core/destination-knowledge/')
  })
})
