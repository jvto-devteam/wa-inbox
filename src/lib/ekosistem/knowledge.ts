import { isRec, strOrNull } from './parse'
import type { Rec } from './parse'
import type { EkoPackage, KnowledgeDoc, VehicleRule } from './types'

// Turns the allowlisted ekosistem content into KnowledgeDoc entries. Prices and rules are parsed strictly
// elsewhere; here a malformed entry only drops that one document, so a bad paragraph never takes the data down.

export type KnowledgeInput = {
  packages: EkoPackage[]
  destinationContents: Array<{ slug: string; raw: unknown }>
  pages: unknown[]
  webFeed: unknown
  tourFaq: unknown
  portalFeed: unknown
  safetyMatrix: unknown
  ijenRequirements: unknown
  screeningSop: unknown
  policeEscort: unknown
  deposit: { statements: string[]; balanceText: string }
  vehicles: { rules: VehicleRule[]; rooming: string[]; luggage: { vehicle: string; capacity: string }[]; bromoJeepRule: string }
  planB: { alternatives: { destination: string; text: string }[]; steps: string[]; boundary: string | null }
  texts: { credit: string; bookingChannel: string; screening: string; ijenAccess: string }
}

const PLACEHOLDER = /\{[A-Z_]+\}/

class DocList {
  private docs: KnowledgeDoc[] = []
  private ids = new Set<string>()

  add(source: KnowledgeDoc['source'], key: string, title: string | null, text: string | null): void {
    if (!title?.trim() || !text?.trim()) return
    if (PLACEHOLDER.test(title) || PLACEHOLDER.test(text)) return
    let id = `${source}:${key}`
    for (let n = 2; this.ids.has(id); n++) id = `${source}:${key}#${n}`
    this.ids.add(id)
    this.docs.push({ id, source, title: title.trim(), text: text.trim(), priority: source === 'eko_portal_feed' ? 1 : 2 })
  }

  all(): KnowledgeDoc[] {
    return this.docs
  }
}

const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : [])
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap((s) => strOrNull(s) ?? []) : [])
const obj = (v: unknown): Rec => (isRec(v) ? v : {})

function addDestinationDocs(docs: DocList, input: KnowledgeInput): void {
  for (const { slug, raw } of input.destinationContents) {
    for (const block of list(obj(raw).answerBlocks)) {
      const body = strOrNull(block.body_md)
      const text = [strOrNull(block.answer), body].filter(Boolean).join('\n')
      docs.add('eko_destination', `${slug}:${strOrNull(block.id) ?? strOrNull(block.question)}`, strOrNull(block.question), text)
    }
  }
}

function sectionText(section: Rec): string | null {
  const parts = [strOrNull(section.body_md)]
  for (const block of list(section.blocks)) if (block.type === 'markdown') parts.push(strOrNull(block.body_md))
  return parts.filter(Boolean).join('\n\n') || null
}

function addPageDocs(docs: DocList, input: KnowledgeInput): void {
  for (const raw of input.pages) {
    const page = obj(raw)
    const route = strOrNull(page.route) ?? strOrNull(obj(page.meta).route)
    const pageTitle = strOrNull(obj(page.meta).title)
    if (!route || !pageTitle) continue
    for (const [i, section] of list(obj(obj(page.content).payload).sections).entries()) {
      const sectionTitle = strOrNull(section.title)
      docs.add('eko_page', `${route}#${strOrNull(section.id) ?? i}`, sectionTitle ? `${pageTitle} - ${sectionTitle}` : pageTitle, sectionText(section))
    }
  }
}

function addFeedDocs(docs: DocList, input: KnowledgeInput): void {
  for (const r of list(obj(input.webFeed).records)) {
    const route = strOrNull(r.route)
    if (route) docs.add('eko_feed', route, strOrNull(r.title), strOrNull(r.answerFirst) ?? strOrNull(r.summary))
  }
  for (const item of list(obj(input.tourFaq).items)) {
    const answer = strOrNull(item.answer)
    const text = item.applies_when === 'ijen_only' && answer ? `For tours that include Ijen: ${answer}` : answer
    docs.add('eko_feed', `faq:${strOrNull(item.id) ?? strOrNull(item.question)}`, strOrNull(item.question), text)
  }
}

function addContractFaqDocs(docs: DocList, input: KnowledgeInput): void {
  for (const pkg of input.packages) {
    for (const [i, faq] of pkg.faqs.entries()) docs.add('eko_contract_faq', `${pkg.slug}:${i}`, `${faq.question} (${pkg.name})`, faq.answer)
  }
}

function addPortalDocs(docs: DocList, input: KnowledgeInput): void {
  const portal = obj(input.portalFeed)
  for (const [i, faq] of list(portal.faqs).entries()) docs.add('eko_portal_feed', `faq:${i}`, strOrNull(faq.question), strOrNull(faq.answer))
  for (const group of list(portal.packing_recommendations)) {
    const category = strOrNull(group.category)
    docs.add('eko_portal_feed', `packing:${category}`, category && `Packing: ${category}`, strings(group.items).join('\n'))
  }
  const checklist = list(portal.essential_checklist).flatMap((c) => strOrNull(c.item) ?? [])
  docs.add('eko_portal_feed', 'essential-checklist', 'Essential checklist', checklist.join('\n'))
}

function vehicleLadder(rules: VehicleRule[]): string {
  return rules
    .map((r) => `${r.minPax}${r.maxPax === null ? '+' : r.maxPax === r.minPax ? '' : `-${r.maxPax}`} guests: ${r.vehicle}`)
    .join('\n')
}

function safetyMatrixDocs(docs: DocList, raw: unknown): void {
  for (const [key, value] of Object.entries(obj(obj(raw).destinations))) {
    const dest = obj(value)
    const label = strOrNull(dest.label) ?? key
    const rows = list(dest.requirements).map((r) => {
      const detail = [strOrNull(r.value), strOrNull(r.where) && `where: ${String(r.where)}`].filter(Boolean).join('; ')
      return `${strOrNull(r.label) ?? strOrNull(r.key)} (${strOrNull(r.appliesTo) ?? 'see rule'})${detail ? `: ${detail}` : ''}`
    })
    const text = rows.length ? `Requirements for ${label}:\n${rows.join('\n')}` : strOrNull(dest.note)
    docs.add('eko_rule', `safety-permit:${key}`, `Permits and requirements: ${label}`, text)
  }
}

function ijenRequirementDocs(docs: DocList, raw: unknown): void {
  const page = obj(obj(raw).pageContent)
  const rows = list(page.requirementsTable).map(
    (r) => `${strOrNull(r.category)}: ${strOrNull(r.valueStrong)}. ${strOrNull(r.note) ?? ''}`.trim(),
  )
  const faqs = list(page.faqItems).map((f) => {
    const answer = list(f.answerSegments).flatMap((s) => strOrNull(s.text) ?? []).join('')
    return `${strOrNull(f.question)} ${answer}`.trim()
  })
  docs.add('eko_rule', 'ijen-requirements', 'Ijen Crater tour: mandatory requirements', [...rows, ...faqs].join('\n'))
}

function policeEscortText(raw: unknown): string | null {
  const s = obj(obj(raw).service)
  const name = strOrNull(s.name)
  if (!name) return null
  return [
    `${name}: ${strOrNull(s.qualifyingGroupSize) ?? 'group size not stated'}.`,
    s.approvalGuaranteed === false ? `Approval is not guaranteed; it is decided by ${strOrNull(s.approvalAuthority) ?? 'the traffic police'}.` : null,
    strings(s.requestInputs).length ? `Request needs: ${strings(s.requestInputs).join(', ')}.` : null,
    strOrNull(s.billingRule),
    strOrNull(s.boundary),
  ]
    .filter(Boolean)
    .join(' ')
}

function addRuleDocs(docs: DocList, input: KnowledgeInput): void {
  const { deposit, vehicles, planB, texts } = input
  docs.add('eko_rule', 'deposit', 'Deposit and balance payment', [...deposit.statements, deposit.balanceText].join(' '))
  docs.add('eko_rule', 'credit', 'Cancellation and Package Credit', texts.credit)
  docs.add('eko_rule', 'booking-channel', 'How to book', texts.bookingChannel)
  docs.add('eko_rule', 'screening', 'Ijen health screening: how it works', texts.screening)
  // The screening SOP contributes its public_points and nothing else from that file.
  docs.add('eko_rule', 'screening-sop', 'Ijen health screening: points JVTO publishes', strings(obj(input.screeningSop).public_points).join('\n'))
  docs.add('eko_rule', 'bromo-jeep', 'Bromo jeep', vehicles.bromoJeepRule)
  const luggage = vehicles.luggage.map((l) => `${l.vehicle}: ${l.capacity}`)
  docs.add('eko_rule', 'vehicles-rooming', 'Vehicles, luggage and rooming', [vehicleLadder(vehicles.rules), ...luggage, ...vehicles.rooming].join('\n'))
  docs.add('eko_rule', 'police-escort', 'Traffic police escort for large groups', policeEscortText(input.policeEscort))
  safetyMatrixDocs(docs, input.safetyMatrix)
  ijenRequirementDocs(docs, input.ijenRequirements)
  for (const alt of planB.alternatives) {
    docs.add('eko_rule', `plan-b:${alt.destination}`, `Plan B stops: ${alt.destination}`, `If an official closure or safety call stops the planned stop, JVTO can offer: ${alt.text}.`)
  }
  docs.add('eko_rule', 'plan-b-process', 'Plan B process', [...planB.steps, planB.boundary].filter(Boolean).join(' '))
  docs.add('eko_rule', 'ijen-access', 'Ijen general access status', texts.ijenAccess)
  for (const pkg of input.packages) {
    docs.add('eko_rule', `journey:${pkg.slug}`, `Who is responsible for the journey: ${pkg.name}`, pkg.journeyResponsibility)
  }
}

export function buildKnowledge(input: KnowledgeInput): KnowledgeDoc[] {
  const docs = new DocList()
  addDestinationDocs(docs, input)
  addPageDocs(docs, input)
  addFeedDocs(docs, input)
  addContractFaqDocs(docs, input)
  addRuleDocs(docs, input)
  addPortalDocs(docs, input)
  return docs.all()
}
