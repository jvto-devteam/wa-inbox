import path from 'node:path'
import { promises as fsp } from 'node:fs'
import { buildKnowledge } from './knowledge'
import {
  isRec,
  parseAccessText,
  parseAddOns,
  parseBaliTransport,
  parseBookingChannel,
  parseClosures,
  parseContract,
  parseCredit,
  parseDeposit,
  parseGroupDiscount,
  parseIjenProductSlugs,
  parsePackageIndex,
  parsePlanB,
  parseProhibitedWording,
  parsePublicUrls,
  parseScreeningText,
  parseVehicleRules,
  parseWebsiteUrl,
  parseLuggage,
} from './parse'
import { EkoUnavailableError } from './types'
import type { EkoSnapshot } from './types'

export { EkoUnavailableError } from './types'

// Read-only loader for the curated jvto-ekosistem data (spec §5.2). Only allowlisted files are ever read;
// archive/ and ".." are refused; the parsed result is cached in memory for 10 minutes and the last good
// result is kept on disk, so a broken ekosistem file degrades to the previous data instead of an outage.

const K1 = '1-knowledge-and-evidence-core'
const CORE = '2-product-and-commercial-core'
const OPS = '4-operations-core'
const FEED = '5-experience-engine/knowledge-feed'

const FILES = {
  packageIndex: `${CORE}/tour-products/package-index.json`,
  catalogIndex: `${CORE}/tour-products/package-catalog-index.json`,
  organization: `${K1}/organization-identity/organization.json`,
  ijenHealthByProduct: `${CORE}/health-requirements/ijen-health-requirements-by-product.json`,
  addOnsIndex: `${CORE}/add-ons/add-ons-index.json`,
  baliTransport: `${CORE}/add-ons/bali-transport-addons.json`,
  policeEscort: `${CORE}/add-ons/police-escort-large-groups.json`,
  vehicleRules: `${CORE}/luggage-and-pax-rules/vehicle-rooming-pax-rules.json`,
  vehiclePlans: `${OPS}/vehicle-assignment/vehicle-plans.json`,
  closures: `${OPS}/closure-and-plan-b/departure-closures.json`,
  planB: `${OPS}/closure-and-plan-b/closure-plan-b-rules.json`,
  deposit: `${CORE}/deposit-rules/deposit-and-balance-rules.json`,
  groupDiscount: `${CORE}/pricing-rules/group-discount-foc.json`,
  credit: `${CORE}/cancellation-and-credit-rules/package-credit-rules.json`,
  bookingChannel: `${CORE}/channel-availability/booking-channel-policy.json`,
  screeningWorkflow: `${OPS}/health-certificate-status/ijen-health-screening-workflow.json`,
  routeProfiles: `${K1}/destination-knowledge/ijen-route-profiles.json`,
  governance: `${K1}/evidence-amplification/governance.json`,
  safetyMatrix: `${K1}/destination-knowledge/safety-permit-matrix.json`,
  ijenRequirements: `${K1}/credentials-and-public-evidence/ijen-crater-tour-requirements.json`,
  screeningSop: `${K1}/health-and-safety-rules/ijen-screening-sop.json`,
  webFeed: `${FEED}/public-web-content.feed-output.json`,
  tourFaq: `${FEED}/tour-spine-faq.feed-output.json`,
  portalFeed: `${FEED}/customer-portal-faq-packing-feed.json`,
}

// Public-page sources only; trust/evidence material (why-jvto, verify-jvto, blog, markets, isic, home) is not read.
const SOURCE_PAGE_DIRS = ['travel-guide', 'policies', 'tours', 'destinations', 'contact']
const CONTRACT_DIR = `${CORE}/tour-products`
const DESTINATION_DIR = `${K1}/destination-knowledge`

/**
 * Exact paths, a prefix (ends with "/"), and globs (`*` = one path segment, `**` = any depth). The unused
 * files of destination-knowledge/ (incidents, activity profiles, master list ...) are deliberately not covered.
 */
export const EKO_ALLOWLIST: readonly string[] = [
  ...Object.values(FILES),
  `${CONTRACT_DIR}/`,
  `${DESTINATION_DIR}/*.content.json`,
  ...SOURCE_PAGE_DIRS.map((d) => `${K1}/${d}/**/*.source.json`),
]

function entryMatcher(entry: string): (p: string) => boolean {
  if (entry.endsWith('/')) return (p) => p.startsWith(entry)
  if (!entry.includes('*')) return (p) => p === entry
  const pattern = entry
    .split('**/')
    .map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
    .join('(?:.*/)?')
  const re = new RegExp(`^${pattern}$`)
  return (p) => re.test(p)
}

const matchers = EKO_ALLOWLIST.map(entryMatcher)

/** Normalises a relative path; throws for "..", archive/ and anything that is not relative. */
function cleanPath(relPath: string): string {
  if (relPath.trim() === '' || relPath.includes('\0')) throw new EkoUnavailableError('empty or invalid ekosistem path')
  const segments = relPath.trim().replace(/\\/g, '/').replace(/^\/+/, '').split('/').filter((s) => s !== '' && s !== '.')
  if (segments.includes('..')) throw new EkoUnavailableError('ekosistem path must not contain ".."')
  if (segments.some((s) => s.toLowerCase() === 'archive')) throw new EkoUnavailableError('archive/ is never read')
  return segments.join('/')
}

export function isEkoPathAllowed(relPath: string): boolean {
  try {
    const clean = cleanPath(relPath)
    return matchers.some((m) => m(clean))
  } catch {
    return false
  }
}

/** Reads and parses one allowlisted ekosistem file. Nothing else in this module touches the ekosistem directory. */
export async function readEkoJson(relPath: string, dir: string): Promise<unknown> {
  const clean = cleanPath(relPath)
  if (!matchers.some((m) => m(clean))) throw new EkoUnavailableError(`${clean} is not on the ekosistem allowlist`)
  let text: string
  try {
    text = await fsp.readFile(path.join(dir, clean), 'utf8')
  } catch {
    throw new EkoUnavailableError(`cannot read ekosistem file ${clean}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new EkoUnavailableError(`ekosistem file ${clean} is not valid JSON`)
  }
}

async function listFiles(dir: string, rel: string): Promise<string[]> {
  try {
    const entries = await fsp.readdir(path.join(dir, rel), { withFileTypes: true })
    return entries.filter((e) => e.isFile()).map((e) => e.name)
  } catch {
    throw new EkoUnavailableError(`cannot list ekosistem folder ${rel}`)
  }
}

/** Every *.source.json under a source-page folder (archive/ folders are skipped; a folder that does not exist yields none). */
async function listSourceFiles(dir: string, rel: string): Promise<string[]> {
  let entries
  try {
    entries = await fsp.readdir(path.join(dir, rel), { withFileTypes: true })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw new EkoUnavailableError(`cannot list ekosistem folder ${rel}`)
  }
  const nested = await Promise.all(
    entries
      .filter((e) => e.isDirectory() && e.name.toLowerCase() !== 'archive')
      .map((e) => listSourceFiles(dir, `${rel}/${e.name}`)),
  )
  const own = entries.filter((e) => e.isFile() && e.name.endsWith('.source.json')).map((e) => `${rel}/${e.name}`)
  return [...own, ...nested.flat()].sort()
}

const contractPath = (slug: string): string => `${CONTRACT_DIR}/${slug.replace(/^\/+/, '').replace(/\//g, '__')}.product-contract.json`

async function loadLive(dir: string | undefined, now: number): Promise<EkoSnapshot> {
  if (!dir) throw new EkoUnavailableError('EKOSISTEM_DIR is not set')
  const read = (rel: string) => readEkoJson(rel, dir)

  const [
    packageIndexRaw, catalogRaw, organizationRaw, ijenHealthRaw, addOnsRaw, baliRaw, policeRaw, vehicleRaw, plansRaw,
    closuresRaw, planBRaw, depositRaw, groupRaw, creditRaw, bookingRaw, workflowRaw, routeRaw, governanceRaw,
    safetyRaw, requirementsRaw, webFeed, tourFaq, portalFeed,
  ] = await Promise.all([
    read(FILES.packageIndex), read(FILES.catalogIndex), read(FILES.organization), read(FILES.ijenHealthByProduct),
    read(FILES.addOnsIndex), read(FILES.baliTransport), read(FILES.policeEscort), read(FILES.vehicleRules),
    read(FILES.vehiclePlans), read(FILES.closures), read(FILES.planB), read(FILES.deposit), read(FILES.groupDiscount),
    read(FILES.credit), read(FILES.bookingChannel), read(FILES.screeningWorkflow), read(FILES.routeProfiles),
    read(FILES.governance), read(FILES.safetyMatrix), read(FILES.ijenRequirements),
    read(FILES.webFeed), read(FILES.tourFaq), read(FILES.portalFeed),
  ])

  const websiteUrl = parseWebsiteUrl(organizationRaw, FILES.organization)
  const index = parsePackageIndex(packageIndexRaw, FILES.packageIndex)
  const publicUrls = parsePublicUrls(catalogRaw, FILES.catalogIndex)
  const ijenSlugs = parseIjenProductSlugs(ijenHealthRaw, FILES.ijenHealthByProduct)

  // A package is offered only if it is not excluded from the public snapshot and its contract says an
  // order channel is enabled. A listed package without a contract file cannot be priced, so it is not offered.
  const contractFiles = new Set(await listFiles(dir, CONTRACT_DIR))
  const candidates = index.entries.filter(
    (e) =>
      !index.excluded.some((x) => (x.id !== null && x.id === e.id) || (x.slug !== null && x.slug === e.slug)) &&
      contractFiles.has(path.posix.basename(contractPath(e.slug))),
  )
  const parsed = await Promise.all(
    candidates.map(async (entry) => {
      const where = contractPath(entry.slug)
      return parseContract(await read(where), where, { entry, websiteUrl, publicUrls, ijenSlugs })
    }),
  )
  const packages = parsed.flatMap((p) => (p ? [p] : []))

  const destinationFiles = (await listFiles(dir, DESTINATION_DIR)).filter((f) => f.endsWith('.content.json')).sort()
  const destinationContents = await Promise.all(
    destinationFiles.map(async (f) => ({ slug: f.replace(/\.content\.json$/, ''), raw: await read(`${DESTINATION_DIR}/${f}`) })),
  )
  const pageFiles = (await Promise.all(SOURCE_PAGE_DIRS.map((d) => listSourceFiles(dir, `${K1}/${d}`)))).flat()
  const pages = await Promise.all(pageFiles.map(read))

  const addOns = parseAddOns(addOnsRaw, FILES.addOnsIndex)
  const vehicles = parseVehicleRules(vehicleRaw, FILES.vehicleRules)
  const luggage = parseLuggage(plansRaw, FILES.vehiclePlans)
  const planB = parsePlanB(planBRaw, FILES.planB)
  const deposit = parseDeposit(depositRaw, FILES.deposit)
  const credit = parseCredit(creditRaw, FILES.credit)
  const booking = parseBookingChannel(bookingRaw, FILES.bookingChannel)
  const screeningText = parseScreeningText(workflowRaw, FILES.screeningWorkflow)
  const generalAccessText = parseAccessText(routeRaw, FILES.routeProfiles)

  const balanceText = deposit.rules.balanceDeadlines
    .map((b) => `Balance by ${b.methods.join(' or ')}: at least ${b.daysBeforeDay1} days before Day 1.`)
    .join(' ')

  return {
    websiteUrl,
    packages,
    addOns,
    baliTransport: parseBaliTransport(baliRaw, FILES.baliTransport, addOns),
    vehicleRules: vehicles.vehicleRules,
    luggageByVehicle: luggage,
    bromoJeepRule: vehicles.bromoJeepRule,
    closures: parseClosures(closuresRaw, FILES.closures),
    planBAlternatives: planB.alternatives,
    deposit: deposit.rules,
    groupDiscount: parseGroupDiscount(groupRaw, FILES.groupDiscount),
    creditRules: credit.rules,
    bookingRules: booking.rules,
    creditPolicyText: credit.text,
    bookingChannelText: booking.text,
    screeningText,
    generalAccessText,
    prohibitedWording: parseProhibitedWording(governanceRaw, FILES.governance),
    knowledge: buildKnowledge({
      packages,
      destinationContents,
      pages,
      webFeed,
      tourFaq,
      portalFeed,
      safetyMatrix: safetyRaw,
      ijenRequirements: requirementsRaw,
      policeEscort: policeRaw,
      deposit: { statements: deposit.statements, balanceText },
      vehicles: { rules: vehicles.vehicleRules, rooming: vehicles.roomingRules, luggage, bromoJeepRule: vehicles.bromoJeepRule },
      planB,
      texts: { credit: credit.text, bookingChannel: booking.text, screening: screeningText, ijenAccess: generalAccessText },
    }),
    loadedAt: now,
    source: 'live',
  }
}

// ---------------------------------------------------------------------------
// Memory cache and the last-good snapshot on disk

const TTL_MS = 10 * 60_000
const SNAPSHOT_FORMAT = 1

let memory: { dir: string | undefined; at: number; snapshot: EkoSnapshot } | null = null
let lastGood: EkoSnapshot | null = null

export function resetEkoCache(): void {
  memory = null
  lastGood = null
}

/** Shallow check of the fields every consumer relies on; the file is our own output, versioned by SNAPSHOT_FORMAT. */
function isEkoSnapshot(v: unknown): v is EkoSnapshot {
  if (!isRec(v)) return false
  const arrays = ['packages', 'addOns', 'baliTransport', 'vehicleRules', 'luggageByVehicle', 'closures', 'planBAlternatives', 'prohibitedWording', 'knowledge']
  const strings = ['websiteUrl', 'bromoJeepRule', 'creditPolicyText', 'bookingChannelText', 'screeningText', 'generalAccessText']
  const objects = ['deposit', 'groupDiscount', 'creditRules', 'bookingRules']
  return (
    arrays.every((k) => Array.isArray(v[k])) &&
    strings.every((k) => typeof v[k] === 'string') &&
    objects.every((k) => isRec(v[k])) &&
    typeof v.loadedAt === 'number'
  )
}

async function writeSnapshotFile(file: string, snapshot: EkoSnapshot): Promise<void> {
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fsp.writeFile(tmp, JSON.stringify({ format: SNAPSHOT_FORMAT, snapshot }), 'utf8')
    await fsp.rename(tmp, file)
  } catch (error) {
    // A failed disk write must never fail the turn; the in-memory copy still serves as the last good one.
    console.warn('ekosistem: could not write the last-good snapshot', error)
  }
}

async function readSnapshotFile(file: string): Promise<EkoSnapshot | null> {
  try {
    const parsed: unknown = JSON.parse(await fsp.readFile(file, 'utf8'))
    return isRec(parsed) && parsed.format === SNAPSHOT_FORMAT && isEkoSnapshot(parsed.snapshot) ? parsed.snapshot : null
  } catch {
    return null
  }
}

/** Share of the last good package count a live snapshot must keep (I6): fewer means a contract field or flag broke. */
const MIN_PACKAGE_SHARE = 0.8

/**
 * Throws when a live snapshot parses but is degenerate: no package at all, or far fewer than the last good one. Every
 * file can still parse when an ekosistem commit renames a contract field or the channel flags, and the bot would then
 * tell customers that real tours are not offered.
 */
function assertPlausible(snapshot: EkoSnapshot, previous: EkoSnapshot | null): void {
  const count = snapshot.packages.length
  if (count < 1) throw new EkoUnavailableError('snapshot floor: the live ekosistem data has no offered package')
  const floor = previous ? Math.ceil(MIN_PACKAGE_SHARE * previous.packages.length) : 0
  if (count < floor) {
    throw new EkoUnavailableError(`snapshot floor: the live ekosistem data has ${count} offered packages, the last good snapshot ${previous?.packages.length} (at least ${floor} expected)`)
  }
}

export async function loadEkoSnapshot(opts: { dir?: string; snapshotFile?: string; now?: number } = {}): Promise<EkoSnapshot> {
  const now = opts.now ?? Date.now()
  // `||`, not `??`: an empty line in .env ("EKO_SNAPSHOT_FILE=") loads as '' and must still mean the default.
  const dir = opts.dir ?? (process.env.EKOSISTEM_DIR?.trim() || undefined)
  const snapshotFile = opts.snapshotFile ?? (process.env.EKO_SNAPSHOT_FILE?.trim() || '.cache/eko-snapshot.json')

  if (memory && memory.dir === dir && now - memory.at < TTL_MS) return memory.snapshot

  try {
    const snapshot = await loadLive(dir, now)
    assertPlausible(snapshot, lastGood ?? (await readSnapshotFile(snapshotFile)))
    memory = { dir, at: now, snapshot }
    lastGood = snapshot
    await writeSnapshotFile(snapshotFile, snapshot)
    return snapshot
  } catch (error) {
    const fallback = lastGood ?? (await readSnapshotFile(snapshotFile))
    if (!fallback) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new EkoUnavailableError(`ekosistem data unavailable and no last-good snapshot exists: ${reason}`)
    }
    console.warn('ekosistem: serving the last good snapshot;', error instanceof Error ? error.message : error)
    return { ...fallback, source: 'last_good' }
  }
}
