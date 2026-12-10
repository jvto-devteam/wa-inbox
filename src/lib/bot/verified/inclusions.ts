// Inclusion vocabulary of the verified bot (spec §5.7 "Inklusi dan kebijakan"): the 12 inclusion and 6 exclusion
// labels every product contract uses, the words a reply uses for each of them, and the status of one label on one
// package. Used by the FactSheet (inclusionRows) and, in Task 8, by the claim checker.

import type { AddOn, EkoPackage } from '@/lib/ekosistem/types'

export type InclusionStatus = 'included' | 'excluded' | 'addon' | 'unknown'

export type InclusionVocabEntry = { label: string; kind: 'inclusion' | 'exclusion'; pattern: RegExp }

// Labels are the contract's own (the text before the first ":" of an inclusions/exclusions entry). Patterns carry
// no "g" flag, so .test() is safe to call repeatedly.
export const INCLUSION_VOCAB: readonly InclusionVocabEntry[] = [
  { label: 'Private Transport', kind: 'inclusion', pattern: /\b(?:private\s+(?:transport|vehicle|car)|transportation|vehicle|driver|fuel|tolls?|parking|mpv|hiace)\b/i },
  { label: 'Tour Guides', kind: 'inclusion', pattern: /\b(?:tour\s+)?guides?\b/i },
  { label: 'Mineral Water', kind: 'inclusion', pattern: /\b(?:mineral|bottled|drinking)\s+water\b/i },
  { label: 'Health Screening', kind: 'inclusion', pattern: /\b(?:health|medical)\s+(?:screening|certificate|check(?:[\s-]?up)?)\b|\bsurat\s+sehat\b/i },
  { label: 'Full Assistance', kind: 'inclusion', pattern: /\bfull\s+assistance\b|\bassistance\b/i },
  { label: 'Hotel Accommodation', kind: 'inclusion', pattern: /\b(?:hotels?|accommodations?|homestays?|lodging)\b/i },
  { label: 'All Entrance Fees & Permits', kind: 'inclusion', pattern: /\b(?:entrance|entry)\s+(?:fees?|tickets?)\b|\bpermits?\b|\bentrance\b/i },
  { label: 'Meals', kind: 'inclusion', pattern: /\b(?:meals?|lunch(?:es)?|dinners?|breakfasts?)\b/i },
  { label: 'Private 4WD Jeep', kind: 'inclusion', pattern: /\b(?:4wd|jeeps?)\b/i },
  { label: 'JVTO Travel T-Shirt', kind: 'inclusion', pattern: /\bt-?shirts?\b/i },
  { label: 'Gas Mask', kind: 'inclusion', pattern: /\bgas\s+masks?\b|\brespirators?\b/i },
  { label: 'Ferry Tickets', kind: 'inclusion', pattern: /\bferr(?:y|ies)\b/i },
  { label: 'International/Domestic Air Tickets', kind: 'exclusion', pattern: /\b(?:flights?|air\s*tickets?|airfare|plane\s+tickets?)\b/i },
  { label: 'Indonesian VISA', kind: 'exclusion', pattern: /\bvisas?\b/i },
  { label: 'Travel Insurance', kind: 'exclusion', pattern: /\binsurance\b/i },
  { label: 'Meals Not Stated in Itinerary', kind: 'exclusion', pattern: /\b(?:extra|additional|other|unlisted)\s+(?:meals?|lunch(?:es)?|dinners?)\b|\bmeals?\s+not\s+(?:stated|listed|included)\b/i },
  { label: 'Personal Expenses', kind: 'exclusion', pattern: /\b(?:personal\s+expenses?|souvenirs?|snacks?|laundry|spending\s+money)\b/i },
  { label: 'Tips', kind: 'exclusion', pattern: /\b(?:tips?|tipping|gratuity)\b/i },
]

/** The label of a contract inclusion/exclusion entry: the text before the first ":". */
export function contractLabel(entry: string): string {
  const i = entry.indexOf(':')
  return (i < 0 ? entry : entry.slice(0, i)).trim()
}

const sameLabel = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/**
 * What the package's own data says about one label. A label the contract lists as included is "included"; one that is
 * offered as a paid add-on for this package (an add-on of the package whose name matches the label's words) is "addon"
 * even when the contract also lists it as an exclusion; otherwise an exclusion is "excluded"; a label the data does
 * not mention is "unknown".
 */
export function inclusionStatus(pkg: EkoPackage, label: string, addOns: AddOn[]): InclusionStatus {
  if (pkg.inclusions.some((e) => sameLabel(contractLabel(e), label))) return 'included'
  const pattern = INCLUSION_VOCAB.find((v) => sameLabel(v.label, label))?.pattern
  if (pattern && addOns.some((a) => a.price > 0 && a.packageSlugs.includes(pkg.slug) && pattern.test(a.name))) return 'addon'
  if (pkg.exclusions.some((e) => sameLabel(contractLabel(e), label))) return 'excluded'
  return 'unknown'
}
