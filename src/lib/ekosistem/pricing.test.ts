import path from 'node:path'
import os from 'node:os'
import { promises as fsp } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadEkoSnapshot, resetEkoCache } from './client'
import type { EkoPackage, EkoSnapshot } from './types'
import { baliDropoffAddOn, findAddOnsByText, pickTier, quote, vehicleLabelForPax, vehicleSizeForPax } from './pricing'

const FIXTURES = path.join(__dirname, '__fixtures__')
const BALI = 'tours/from-bali/bromo-ijen-3d2n'
const IJEN = 'tours/from-surabaya/ijen-2d1n'

let snap: EkoSnapshot
let bali: EkoPackage
let ijen: EkoPackage
const SNAPSHOT_FILE = path.join(os.tmpdir(), `pricing-snap-${process.pid}.json`)

beforeAll(async () => {
  resetEkoCache()
  snap = await loadEkoSnapshot({ dir: FIXTURES, snapshotFile: SNAPSHOT_FILE })
  bali = snap.packages.find((p) => p.slug === BALI)!
  ijen = snap.packages.find((p) => p.slug === IJEN)!
})
afterAll(async () => {
  await fsp.rm(SNAPSHOT_FILE, { force: true })
})

const TODAY = '2026-12-10'

describe('pickTier', () => {
  it('matches bounded and open-ended tiers', () => {
    expect(pickTier(bali.tiers, 4)?.pricePerPerson).toBe(3550000)
    expect(pickTier(bali.tiers, 5)?.pricePerPerson).toBe(3550000)
    expect(pickTier(bali.tiers, 11)?.pricePerPerson).toBe(2850000)
    expect(pickTier(bali.tiers, 40)?.pricePerPerson).toBe(2850000)
  })
  it('returns null below the first tier', () => {
    expect(pickTier(ijen.tiers, 1)).toBeNull()
  })
})

describe('vehicle size', () => {
  it.each([0, -3, 1.5, Number.NaN])('rejects invalid pax %s', (pax) => {
    expect(() => vehicleSizeForPax(pax)).toThrow(/pax/i)
  })

  it.each([
    [1, 'small'],
    [3, 'small'],
    [4, 'medium'],
    [9, 'medium'],
    [10, 'big'],
    [25, 'big'],
  ] as const)('%i pax -> %s', (pax, size) => {
    expect(vehicleSizeForPax(pax)).toBe(size)
  })

  it('labels the vehicle from the rules in the snapshot', () => {
    expect(vehicleLabelForPax(3, snap.vehicleRules)).toBe('1 x MPV, e.g. Toyota Avanza or similar')
    expect(vehicleLabelForPax(9, snap.vehicleRules)).toBe('1 x Toyota Hiace or similar 16-seat minibus')
    expect(vehicleLabelForPax(30, snap.vehicleRules)).toContain('Toyota Hiace for every 9 guests')
  })
})

describe('quote', () => {
  it('Bali 3D2N, 1 pax', () => {
    const q = quote(snap, BALI, 1, { today: TODAY })
    expect(q.pricePerPerson).toBe(7500000)
    expect(q.total).toBe(7500000)
    expect(q.deposit.percent).toBe(20)
    expect(q.deposit.amount).toBe(1500000)
    expect(q.groupBenefit).toBeNull()
    expect(q.noTierForPax).toBe(false)
  })

  it('Bali 3D2N, 3 and 4 pax', () => {
    const q3 = quote(snap, BALI, 3, { today: TODAY })
    expect(q3.pricePerPerson).toBe(3800000)
    expect(q3.total).toBe(11400000)
    const q4 = quote(snap, BALI, 4, { today: TODAY })
    expect(q4.pricePerPerson).toBe(3550000)
    expect(q4.total).toBe(14200000)
    expect(q4.deposit.amount).toBe(2840000)
  })

  it('Ijen 2D1N Surabaya has no 1-pax tier but lists the 2-pax tier', () => {
    const q = quote(snap, IJEN, 1, { today: TODAY })
    expect(q.noTierForPax).toBe(true)
    expect(q.pricePerPerson).toBeNull()
    expect(q.packageSubtotal).toBeNull()
    expect(q.total).toBeNull()
    expect(q.deposit.amount).toBeNull()
    expect(q.tier).toBeNull()
    expect(ijen.tiers.find((t) => t.paxMin === 2)?.pricePerPerson).toBe(2300000)
  })

  it('19 pax: one FOC seat, no extra discount', () => {
    const q = quote(snap, BALI, 19, { today: TODAY })
    expect(q.pricePerPerson).toBe(2850000)
    expect(q.packageSubtotal).toBe(54150000)
    expect(q.groupBenefit).toEqual({ focSeats: 1, discountPercent: 0, discount: 2850000 })
    expect(q.total).toBe(51300000)
    expect(q.deposit.amount).toBe(10260000)
  })

  it('12 pax: below the group threshold', () => {
    const q = quote(snap, BALI, 12, { today: TODAY })
    expect(q.groupBenefit).toBeNull()
    expect(q.total).toBe(34200000)
  })

  it('adds add-on lines to the total (and the deposit) when there is no group benefit', () => {
    const dropoff = baliDropoffAddOn(snap, bali, 'Uluwatu', 3)!
    const q = quote(snap, BALI, 3, { today: TODAY, addOns: [dropoff] })
    expect(q.addOns).toEqual([dropoff])
    expect(q.total).toBe(11400000 + 1000000)
    expect(q.deposit.amount).toBe(2480000)
  })

  it('does not discount the add-on subtotal when a group benefit applies', () => {
    const dropoff = baliDropoffAddOn(snap, bali, 'Uluwatu', 19)!
    expect(dropoff.subtotal).toBe(1500000) // 19 pax -> big vehicle
    const q = quote(snap, BALI, 19, { today: TODAY, addOns: [dropoff] })
    expect(q.packageSubtotal).toBe(54150000)
    expect(q.groupBenefit?.discount).toBe(2850000)
    expect(q.total).toBe(54150000 - 2850000 + 1500000)
    expect(q.deposit.amount).toBe(Math.round((52800000 * 20) / 100))
  })

  // Bali 3D2N, tier 11+ = 2,850,000 per person. FOC = focSeats x price; the 5% (3rd rule only) applies to
  // (pax - focSeats) x price, rounded. Rules are min PAYING guests (N - focSeats >= min): 18 paying -> 1 FOC (from 19 pax), 35 -> 2 FOC (from 37), 50 -> 3 FOC + 5% (from 53).
  it.each([
    // pax, subtotal, focSeats, discountPercent, discount, total, deposit (20%)
    [18, 51300000, 0, 0, 0, 51300000, 10260000],
    [19, 54150000, 1, 0, 2850000, 51300000, 10260000],
    [36, 102600000, 1, 0, 2850000, 99750000, 19950000],
    [37, 105450000, 2, 0, 5700000, 99750000, 19950000],
    [52, 148200000, 2, 0, 5700000, 142500000, 28500000],
    // 3 x 2,850,000 = 8,550,000 FOC + 5% of (50 x 2,850,000 = 142,500,000) = 7,125,000
    [53, 151050000, 3, 5, 15675000, 135375000, 27075000],
  ])('group benefit at %i pax', (pax, subtotal, focSeats, discountPercent, discount, total, deposit) => {
    const q = quote(snap, BALI, pax, { today: TODAY })
    expect(q.pricePerPerson).toBe(2850000)
    expect(q.packageSubtotal).toBe(subtotal)
    expect(q.groupBenefit).toEqual(focSeats === 0 ? null : { focSeats, discountPercent, discount })
    expect(q.total).toBe(total)
    expect(q.deposit.amount).toBe(deposit)
  })

  it.each([0, -1, 2.5, Number.NaN])('rejects invalid pax %s', (pax) => {
    expect(() => quote(snap, BALI, pax, { today: TODAY })).toThrow(/pax/i)
  })

  it('flags possible full payment within the close-departure window', () => {
    expect(quote(snap, BALI, 2, { today: TODAY, dayOneIso: '2026-12-24' }).deposit.fullPaymentMayBeRequired).toBe(true)
    expect(quote(snap, BALI, 2, { today: TODAY, dayOneIso: '2026-12-10' }).deposit.fullPaymentMayBeRequired).toBe(true)
    expect(quote(snap, BALI, 2, { today: TODAY, dayOneIso: '2026-12-25' }).deposit.fullPaymentMayBeRequired).toBe(false)
    expect(quote(snap, BALI, 2, { today: TODAY }).deposit.fullPaymentMayBeRequired).toBe(false)
  })

  it('lists the balance deadlines', () => {
    const q = quote(snap, BALI, 2, { today: TODAY })
    expect(q.deposit.balanceDeadlines).toEqual(['card/QRIS: 5 days before Day 1', 'bank_wire/Wise: 3 days before Day 1'])
  })

  it('throws for an unknown package', () => {
    expect(() => quote(snap, 'tours/nope', 2, { today: TODAY })).toThrow()
  })
})

describe('baliDropoffAddOn', () => {
  it('picks the vehicle size from pax', () => {
    expect(baliDropoffAddOn(snap, bali, 'our villa in Uluwatu', 3)).toMatchObject({
      unitPrice: 1000000,
      transportType: 'small',
      qty: 1,
      subtotal: 1000000,
    })
    expect(baliDropoffAddOn(snap, bali, 'our villa in Uluwatu', 5)?.unitPrice).toBe(1300000)
    expect(baliDropoffAddOn(snap, bali, 'our villa in Uluwatu', 10)?.unitPrice).toBe(1500000)
    expect(baliDropoffAddOn(snap, bali, 'our villa in Uluwatu', 10)?.transportType).toBe('big')
  })

  it('maps airport synonyms to AIRPORT NGURAH RAI', () => {
    for (const text of ['Ngurah Rai', 'the airport', 'DPS', 'dps airport please']) {
      expect(baliDropoffAddOn(snap, bali, text, 2)?.unitPrice).toBe(950000)
    }
  })

  it('matches spelling variants of a destination', () => {
    expect(baliDropoffAddOn(snap, bali, 'a hotel in Tanah Lot', 2)?.unitPrice).toBe(900000)
    expect(baliDropoffAddOn(snap, bali, 'Nusa Dua', 2)?.unitPrice).toBe(950000)
    expect(baliDropoffAddOn(snap, bali, 'Singaraja', 2)?.unitPrice).toBe(750000)
  })

  it('returns null for a package that does not drop off in Bali', () => {
    expect(baliDropoffAddOn(snap, ijen, 'Uluwatu', 3)).toBeNull()
  })

  it('returns null when the text names no known destination', () => {
    expect(baliDropoffAddOn(snap, bali, 'somewhere nice', 3)).toBeNull()
  })

  it('returns null when the package is not listed for that destination', () => {
    const other: EkoSnapshot = {
      ...snap,
      baliTransport: snap.baliTransport.map((b) => ({ ...b, packageSlugs: ['tours/from-bali/other'] })),
    }
    expect(baliDropoffAddOn(other, bali, 'Uluwatu', 3)).toBeNull()
  })
})

describe('findAddOnsByText', () => {
  it('never returns the legacy zero-price Ubud transfer', () => {
    const lines = findAddOnsByText(snap, bali, 'ubud', 3)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ unitPrice: 900000, transportType: 'small' })
    expect(lines.every((l) => l.unitPrice > 0 && l.transportType !== null)).toBe(true)
    expect(lines.some((l) => l.id === '4')).toBe(false)
  })

  it('finds non-transport add-ons per guest, only for packages that list them', () => {
    const line = findAddOnsByText(snap, null, 'madakaripura', 3)[0]
    expect(line).toMatchObject({ id: '2', transportType: null, unitPrice: 200000, qty: 3, subtotal: 600000 })
    // Not listed for Bali 3D2N in the data.
    expect(findAddOnsByText(snap, bali, 'madakaripura', 3)).toEqual([])
  })

  it('returns no transport lines without a package', () => {
    expect(findAddOnsByText(snap, null, 'ubud', 3)).toEqual([])
  })

  it('returns nothing for text that matches no add-on', () => {
    expect(findAddOnsByText(snap, bali, 'xyzzy', 3)).toEqual([])
  })
})
