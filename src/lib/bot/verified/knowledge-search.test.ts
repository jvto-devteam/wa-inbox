import os from 'node:os'
import path from 'node:path'
import { promises as fsp } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadEkoSnapshot, resetEkoCache } from '@/lib/ekosistem/client'
import type { EkoSnapshot, KnowledgeDoc } from '@/lib/ekosistem/types'
import { loadPublishedManagedKnowledge, type ManagedKnowledge } from '@/lib/bot/managed-knowledge'
import {
  amountsAndUrlsIn,
  buildKnowledgeIndex,
  loadVerifiedKnowledgeDocs,
  numberKnowledge,
  searchKnowledge,
} from './knowledge-search'

vi.mock('@/lib/bot/managed-knowledge', () => ({ loadPublishedManagedKnowledge: vi.fn() }))

const FIXTURES = path.join(__dirname, '../../ekosistem/__fixtures__')
const SNAPSHOT_FILE = path.join(os.tmpdir(), `knowledge-search-snap-${process.pid}.json`)

let snap: EkoSnapshot

beforeAll(async () => {
  resetEkoCache()
  snap = await loadEkoSnapshot({ dir: FIXTURES, snapshotFile: SNAPSHOT_FILE })
})
afterAll(async () => {
  await fsp.rm(SNAPSHOT_FILE, { force: true })
})

const NO_MANAGED: ManagedKnowledge = { entries: [], available: false, loadedAt: 0 }
beforeEach(() => {
  vi.mocked(loadPublishedManagedKnowledge).mockResolvedValue(NO_MANAGED)
})

const doc = (id: string, source: KnowledgeDoc['source'], priority: KnowledgeDoc['priority'], title: string, text: string): KnowledgeDoc => ({
  id,
  source,
  title,
  text,
  priority,
})

describe('searchKnowledge', () => {
  it('finds the horse answer for a horse question over mixed docs', () => {
    const hits = searchKnowledge(buildKnowledgeIndex(snap.knowledge), 'can we ride a horse at bromo')
    expect(hits.length).toBeGreaterThan(0)
    expect(`${hits[0].title} ${hits[0].text}`.toLowerCase()).toContain('horse')
  })

  it('ranks the operator (managed) doc above a catalog_module doc on the same topic', () => {
    const catalog = doc('catalog_module:a', 'catalog_module', 1, 'Bromo sunrise jeep', 'The Bromo sunrise jeep leaves at 03:00.')
    const managed = doc('managed:b:0', 'managed', 3, 'Bromo sunrise jeep', 'The Bromo sunrise jeep leaves at 03:00.')
    const hits = searchKnowledge(buildKnowledgeIndex([catalog, managed]), 'bromo sunrise jeep')
    expect(hits.map((d) => d.id)).toEqual(['managed:b:0', 'catalog_module:a'])
  })

  it('puts the ecosystem Ijen start time (00:00) above the portal feed (01:00)', () => {
    const hits = searchKnowledge(buildKnowledgeIndex(snap.knowledge), 'what time does the ijen hike start', 200)
    const ids = hits.map((d) => d.id)
    const portal = ids.indexOf('eko_portal_feed:faq:4')
    expect(portal).toBeGreaterThanOrEqual(0)
    expect(['eko_destination', 'eko_rule']).toContain(hits[0].source)
    expect(`${hits[0].title} ${hits[0].text}`).toContain('00:00')
    expect(ids.findIndex((id) => id.startsWith('eko_rule:ijen') || id.startsWith('eko_destination:ijen'))).toBeLessThan(portal)
  })

  it.each(['is travel insurance included', 'horse riding bromo price'])('has results for "%s"', (query) => {
    expect(searchKnowledge(buildKnowledgeIndex(snap.knowledge), query).length).toBeGreaterThan(0)
  })

  it('returns at most k hits (default 8) and nothing for an unrelated query', () => {
    const index = buildKnowledgeIndex(snap.knowledge)
    expect(searchKnowledge(index, 'bromo').length).toBeLessThanOrEqual(8)
    expect(searchKnowledge(index, 'bromo', 2)).toHaveLength(2)
    expect(searchKnowledge(index, 'zxqvw')).toEqual([])
    expect(searchKnowledge(index, '   ')).toEqual([])
  })
})

describe('numberKnowledge', () => {
  it('numbers K:1.. in order and prepends the question to eko_destination / eko_contract_faq text', () => {
    const numbered = numberKnowledge([
      doc('eko_destination:x:1', 'eko_destination', 2, 'Is it cold at Bromo?', 'Yes, near freezing before dawn.'),
      doc('eko_contract_faq:p:0', 'eko_contract_faq', 2, 'Is lunch included? (Pkg)', 'No.'),
      doc('eko_rule:r', 'eko_rule', 2, 'Deposit', '20 percent.'),
    ])
    expect(numbered.map((d) => d.ref)).toEqual(['K:1', 'K:2', 'K:3'])
    expect(numbered[0].text).toBe('Is it cold at Bromo?\nYes, near freezing before dawn.')
    expect(numbered[1].text).toBe('Is lunch included? (Pkg)\nNo.')
    expect(numbered[2].text).toBe('20 percent.')
  })

  it('keeps the question of a real destination answer in the numbered text', () => {
    const numbered = numberKnowledge(searchKnowledge(buildKnowledgeIndex(snap.knowledge), 'is it cold at bromo'))
    const cold = numbered.find((d) => d.id === 'eko_destination:mount-bromo:how-cold-what-to-bring')
    expect(cold).toBeDefined()
    expect(cold!.text.startsWith(cold!.title)).toBe(true)
    expect(cold!.title.toLowerCase()).toContain('cold')
  })
})

describe('amountsAndUrlsIn', () => {
  it('reads both ends of the portal-feed horse range', () => {
    const horse = snap.knowledge.find((d) => d.id === 'eko_portal_feed:faq:0')!
    const { amounts } = amountsAndUrlsIn([horse])
    expect(amounts).toContain(250000)
    expect(amounts).toContain(350000)
  })

  it('collects urls', () => {
    const { urls } = amountsAndUrlsIn([doc('a', 'managed', 3, 't', 'See https://javavolcano-touroperator.com/tours/x. Thanks')])
    expect(urls).toEqual(['https://javavolcano-touroperator.com/tours/x'])
  })
})

describe('loadVerifiedKnowledgeDocs', () => {
  it('still returns ecosystem + catalog docs when managed knowledge is unavailable', async () => {
    const docs = await loadVerifiedKnowledgeDocs(snap)
    expect(docs.some((d) => d.source === 'eko_destination')).toBe(true)
    expect(docs.some((d) => d.source === 'catalog_module' && d.priority === 1)).toBe(true)
    expect(docs.some((d) => d.source === 'managed')).toBe(false)
  })

  it('titles per-package FAQs with the package name, without duplicating them', async () => {
    const docs = await loadVerifiedKnowledgeDocs(snap)
    const faqs = docs.filter((d) => d.source === 'eko_contract_faq')
    expect(faqs.length).toBeGreaterThan(0)
    expect(new Set(faqs.map((d) => d.id)).size).toBe(faqs.length)
    for (const f of faqs) expect(snap.packages.some((p) => f.title.startsWith(`${p.name}: `))).toBe(true)
  })

  it('adds PUBLISHED operator items as managed docs (priority 3)', async () => {
    vi.mocked(loadPublishedManagedKnowledge).mockResolvedValue({
      available: true,
      loadedAt: 1,
      entries: [
        {
          sourceId: 's1',
          sourceKey: 'ops',
          sourceTitle: 'Ops',
          revisionId: 'r1',
          version: 1,
          items: [{ question: 'Horse ride at Bromo?', answer: 'Yes, ask your guide.', prices: [{ label: 'Horse', amount: 250000, currency: 'IDR' }] }],
        },
      ],
    })
    const managed = (await loadVerifiedKnowledgeDocs(snap)).filter((d) => d.source === 'managed')
    expect(managed).toHaveLength(1)
    expect(managed[0]).toMatchObject({ priority: 3, title: 'Horse ride at Bromo?' })
    expect(amountsAndUrlsIn(managed).amounts).toContain(250000)
  })

  it('keeps only customer-visible, approved general modules', async () => {
    const docs = await loadVerifiedKnowledgeDocs(snap)
    const catalog = docs.filter((d) => d.source === 'catalog_module')
    expect(catalog.length).toBeGreaterThan(0)
    expect(catalog.every((d) => d.priority === 1)).toBe(true)
    expect(new Set(catalog.map((d) => d.id)).size).toBe(catalog.length)
  })
})

describe('T4: typical phrasings find the document that answers them', () => {
  const CONTACT = doc(
    'eko_feed:/contact',
    'eko_feed',
    2,
    'Contact Us',
    'JVTO has its office at Jalan Khairil Anwar, Bondowoso, East Java, open 08:00-22:00 WIB. Reach the team on WhatsApp or email.',
  )
  const ISIC = doc('eko_feed:faq:isic', 'eko_feed', 2, 'Do you offer student discounts through ISIC?', 'Valid ISIC cardholders receive a student rate.')
  const JACKET = doc('catalog_module:service_jacket_rental', 'catalog_module', 1, 'Jacket Rental', 'Warm jackets can be rented at Bromo.')
  const DRONE = doc('catalog_module:service_drone_usage', 'catalog_module', 1, 'Drone Usage', 'Drones need a permit in the national park.')
  const FERRY = doc('catalog_module:ferry', 'catalog_module', 1, 'East Java – Bali Ferry Crossing', 'The Gilimanuk–Ketapang ferry crossing is included.')
  const PICKUP = doc('eko_contract_faq:sby:0', 'eko_contract_faq', 2, 'Where does the tour start?', 'Pick-up point: your hotel or Juanda Airport in Surabaya.')
  const index = () => buildKnowledgeIndex([...snap.knowledge, CONTACT, ISIC, JACKET, DRONE, FERRY, PICKUP])

  it.each([
    ['What is your office address?', 'eko_feed:/contact'],
    ['Where are you located?', 'eko_feed:/contact'],
    ['Can I have your phone number?', 'eko_feed:/contact'],
    ['How can I contact you?', 'eko_feed:/contact'],
    ['Do you have a student discount?', 'eko_feed:faq:isic'],
    ['Can we hire a warm coat at Bromo?', 'catalog_module:service_jacket_rental'],
    ['Can I fly my drone?', 'catalog_module:service_drone_usage'],
    ['How do we get across to Java by boat?', 'catalog_module:ferry'],
    ['Where is the meeting point in Surabaya?', 'eko_contract_faq:sby:0'],
    ['Where can I find you?', 'eko_feed:/contact'],
  ])('"%s" finds %s in the top 3', (query, id) => {
    expect(searchKnowledge(index(), query, 3).map((d) => d.id)).toContain(id)
  })
})
