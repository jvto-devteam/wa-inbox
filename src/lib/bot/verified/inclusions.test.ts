import os from 'node:os'
import path from 'node:path'
import { promises as fsp } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadEkoSnapshot, resetEkoCache } from '@/lib/ekosistem/client'
import type { EkoSnapshot } from '@/lib/ekosistem/types'
import { INCLUSION_VOCAB, contractLabel, inclusionStatus } from './inclusions'

const SNAPSHOT_FILE = path.join(os.tmpdir(), `inclusions-snap-${process.pid}.json`)
let snap: EkoSnapshot

beforeAll(async () => {
  resetEkoCache()
  snap = await loadEkoSnapshot({ dir: path.join(__dirname, '../../ekosistem/__fixtures__'), snapshotFile: SNAPSHOT_FILE })
})
afterAll(async () => {
  await fsp.rm(SNAPSHOT_FILE, { force: true })
})

const pkgOf = (slug: string) => snap.packages.find((p) => p.slug === slug)!

describe('INCLUSION_VOCAB', () => {
  it('has the 12 inclusion and 6 exclusion labels, and every contract label is one of them', () => {
    expect(INCLUSION_VOCAB.filter((v) => v.kind === 'inclusion')).toHaveLength(12)
    expect(INCLUSION_VOCAB.filter((v) => v.kind === 'exclusion')).toHaveLength(6)
    const labels = new Set(INCLUSION_VOCAB.map((v) => v.label))
    for (const p of snap.packages) {
      for (const e of [...p.inclusions, ...p.exclusions]) expect(labels.has(contractLabel(e))).toBe(true)
    }
  })

  it.each([
    ['Is the ferry included?', 'Ferry Tickets'],
    ['do we get a jeep at Bromo', 'Private 4WD Jeep'],
    ['gas mask', 'Gas Mask'],
    ['Is travel insurance included', 'Travel Insurance'],
    ['are tips included', 'Tips'],
    ['do I need to buy flights', 'International/Domestic Air Tickets'],
    ['is breakfast included', 'Meals'],
    ['do I get a T-shirt', 'JVTO Travel T-Shirt'],
    ['Do I need a visa', 'Indonesian VISA'],
    ['how much for souvenirs and snacks', 'Personal Expenses'],
  ])('"%s" maps to %s', (text, label) => {
    expect(INCLUSION_VOCAB.filter((v) => v.pattern.test(text)).map((v) => v.label)).toContain(label)
  })

  it('a pattern can be tested repeatedly (no global flag)', () => {
    const ferry = INCLUSION_VOCAB.find((v) => v.label === 'Ferry Tickets')!
    expect([ferry.pattern.test('ferry'), ferry.pattern.test('ferry')]).toEqual([true, true])
  })
})

describe('inclusionStatus', () => {
  const bali = () => pkgOf('tours/from-bali/bromo-ijen-3d2n')

  it('reads included, excluded and not-in-data from the package', () => {
    expect(inclusionStatus(bali(), 'Ferry Tickets', snap.addOns)).toBe('included')
    expect(inclusionStatus(bali(), 'Tips', snap.addOns)).toBe('excluded')
    expect(inclusionStatus(pkgOf('tours/from-surabaya/ijen-2d1n'), 'Ferry Tickets', snap.addOns)).toBe('unknown')
    expect(inclusionStatus(bali(), 'Spa Massage', snap.addOns)).toBe('unknown')
  })

  it('is case-insensitive on the label', () => {
    expect(inclusionStatus(bali(), 'ferry tickets', snap.addOns)).toBe('included')
  })

  it('a paid add-on of the package that matches an excluded label is an add-on', () => {
    const insurance = { id: 'x1', name: 'Travel Insurance', type: 'insurance', transportType: null, transportDestination: null, price: 100000, packageSlugs: [bali().slug] }
    expect(inclusionStatus(bali(), 'Travel Insurance', [insurance])).toBe('addon')
    expect(inclusionStatus(bali(), 'Travel Insurance', [{ ...insurance, packageSlugs: ['tours/other'] }])).toBe('excluded')
    expect(inclusionStatus(bali(), 'Travel Insurance', [{ ...insurance, price: 0 }])).toBe('excluded')
  })
})
