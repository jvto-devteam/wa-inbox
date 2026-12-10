// Types for the read-only jvto-ekosistem data layer (spec §5.2). Everything here is data the bot may
// state as fact; nothing is invented in wa-inbox -- it is parsed from the allowlisted ekosistem files.

export class EkoUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EkoUnavailableError'
  }
}

export type VehicleSize = 'small' | 'medium' | 'big'

/** paxMax is null when the data has no upper bound (0 or null in the file). */
export type PriceTier = { sku: string | null; paxMin: number; paxMax: number | null; pricePerPerson: number }

export type EkoPackage = {
  backofficeId: number | null
  slug: string
  name: string
  /** Position in package-catalog-index.json (joined on public_url === '/' + slug); the tie-breaker when recommending. */
  catalogOrder: number
  url: string | null
  originCity: string
  endCity: string
  days: number
  nights: number
  route: string[]
  tiers: PriceTier[]
  inclusions: string[]
  exclusions: string[]
  hotels: { night: number; name: string; area: string }[]
  pickupCities: string[]
  dropoffCities: string[]
  pickupStartTime: string | null
  pickupPlace: string | null
  minLeadTimeHours: number
  physicalDifficulty: string | null
  ijenDayNumber: number | null
  needsIjenScreening: boolean
  healthSummary: string | null
  closurePlanBNote: string | null
  journeyResponsibility: string | null
  mealsByDay: { day: number; meals: string }[]
  /** One line per itinerary day: title and activities with their time windows. */
  itinerary: string[]
  gear: string[]
  travelerNotes: string[]
  faqs: { question: string; answer: string }[]
}

export type AddOn = {
  id: string
  name: string
  type: string | null
  transportType: VehicleSize | null
  transportDestination: string | null
  price: number
  packageSlugs: string[]
}

export type VehicleRule = { minPax: number; maxPax: number | null; vehicle: string }

export type ClosureRange = {
  start: string
  end: string
  scope: 'authority' | 'jvto'
  area: string | null
  reason: string | null
}

export type KnowledgeDoc = {
  id: string
  source:
    | 'eko_destination'
    | 'eko_page'
    | 'eko_feed'
    | 'eko_contract_faq'
    | 'eko_rule'
    | 'eko_portal_feed'
    | 'managed'
    | 'catalog_module'
  title: string
  text: string
  priority: 1 | 2 | 3
}

export type DepositRules = {
  depositPercent: number
  fullPaymentWithinDays: number
  balanceDeadlines: Array<{ methods: string[]; daysBeforeDay1: number }>
  cashAtOfficeCondition: string
}

export type GroupDiscountRules = {
  rules: Array<{ minPayingGuests: number; focSeats: number; additionalDiscountPercent: number | null }>
  conditions: string[]
}

export type CreditRules = {
  rules: Array<{
    id: string
    type: string
    condition: string
    outcome: string | null
    cashRefund: boolean | null
    refundSchedule: Array<{ condition: string; cashRefundPercent: number }>
    recoveryFeePercent: number | null
  }>
}

export type BookingRules = { websiteOnly: boolean; supportChannels: string[]; paymentBoundary: string }

export type BaliTransport = {
  destination: string
  region: string
  prices: Record<VehicleSize, number>
  addOnIds: Record<VehicleSize, string>
  packageSlugs: string[]
}

export type EkoSnapshot = {
  websiteUrl: string
  packages: EkoPackage[]
  addOns: AddOn[]
  baliTransport: BaliTransport[]
  vehicleRules: VehicleRule[]
  luggageByVehicle: { vehicle: string; capacity: string }[]
  bromoJeepRule: string
  closures: ClosureRange[]
  planBAlternatives: { destination: string; text: string }[]
  deposit: DepositRules
  groupDiscount: GroupDiscountRules
  creditRules: CreditRules
  bookingRules: BookingRules
  creditPolicyText: string
  bookingChannelText: string
  screeningText: string
  generalAccessText: string
  prohibitedWording: string[]
  knowledge: KnowledgeDoc[]
  loadedAt: number
  source: 'live' | 'last_good'
}
