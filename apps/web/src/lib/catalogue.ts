import type { PremisesCategory, ProductCategory, ProductLifecycle, RuleVersionStatus, TaxCode } from '@hola/domain'
import type { AssortmentLevels, PriceEntry, RangeWarning } from '@hola/rules'
import { api } from './api.ts'

/** Shapes of /v1/catalogue (Phase 2 Step 2.1). The API decides what the caller may do; screens only show it. */
export type CataloguePack = {
  id: string
  code: string
  label: string
  factor: number
  gtin: string | null
  internalCode: string
  retiredOn: string | null
  createdAt: string
}
export type ProductSummary = {
  id: string
  productNumber: number
  genericName: string
  brandName: string | null
  strength: string | null
  dosageForm: string | null
  category: ProductCategory
  lifecycle: ProductLifecycle
  demo: boolean
  baseUnit: string
  packs: Array<Pick<CataloguePack, 'code' | 'label' | 'factor' | 'gtin' | 'internalCode'>>
}
export type ProductDetails = {
  genericName: string
  brandName: string | null
  strength: string | null
  dosageForm: string | null
  route: string | null
  manufacturer: string | null
  registrationReference: string | null
  category: ProductCategory
  storage: string | null
  baseUnit: string
}
export type Product = ProductDetails & {
  id: string
  productNumber: number
  lifecycle: ProductLifecycle
  demo: boolean
  revision: number
  createdBy: string | null
  createdAt: string
  updatedAt: string
  reviewedBy: string | null
  reviewedAt: string | null
  approvedBy: string | null
  approvedAt: string | null
  suspendedBy: string | null
  suspendedAt: string | null
  suspendedAs: 'Owner' | 'Pharmacist' | null
  /** VAT code (ADR 0008): provisional until the Owner confirms it. */
  taxCode: TaxCode
  taxCodeConfirmedBy: string | null
  taxCodeConfirmedAt: string | null
  packs: CataloguePack[]
  allowed: { edit: boolean; editClinical: boolean; addPack: boolean; moves: ProductLifecycle[]; setTaxCode: boolean }
}
export type CatalogueRights = { edit: boolean; approver: boolean; owner: boolean }
export type NewPack = { code: string; label: string; factor: number; gtin: string | null }

/** Query keys: a change to a product reloads its page and the list. */
export const CATALOGUE_LIST = ['catalogue']
export const productKey = (id: string) => ['catalogue', 'product', id]
export const productKeys = (id: string) => [productKey(id), CATALOGUE_LIST]
/** Under the product's key, so any change to the product reloads its rule versions too. */
export const rulesKey = (id: string) => [...productKey(id), 'rules']
export const pricesKey = (id: string) => [...productKey(id), 'prices']
/** A premises' range; any price change reloads every range (a price may apply at many premises). */
export const ASSORTMENTS = ['assortment']
export const assortmentKey = (premisesId: string) => [...ASSORTMENTS, premisesId]

const C = '/v1/catalogue'
const enc = encodeURIComponent

export const catalogue = {
  rights: () => api<CatalogueRights>(`${C}/rights`),
  list: (q: string, lifecycle: ProductLifecycle | '') => {
    const p = new URLSearchParams()
    if (q.trim()) p.set('q', q.trim())
    if (lifecycle) p.set('lifecycle', lifecycle)
    const s = p.toString()
    return api<ProductSummary[]>(`${C}/products${s ? `?${s}` : ''}`)
  },
  get: (id: string) => api<Product>(`${C}/products/${enc(id)}`),
  create: (b: ProductDetails & { packs: NewPack[] }) => api<Product>(`${C}/products`, { body: b }),
  update: (id: string, b: Partial<ProductDetails>) => api<Product>(`${C}/products/${enc(id)}`, { method: 'PATCH', body: b }),
  addPack: (id: string, b: NewPack) => api<Product>(`${C}/products/${enc(id)}/packs`, { body: b }),
  updatePack: (id: string, packId: string, b: { label?: string; gtin?: string | null; factor?: number }) =>
    api<Product>(`${C}/products/${enc(id)}/packs/${enc(packId)}`, { method: 'PATCH', body: b }),
  retirePack: (id: string, packId: string, reason: string) => api<Product>(`${C}/products/${enc(id)}/packs/${enc(packId)}/retire`, { body: { reason } }),
  move: (id: string, b: { to: ProductLifecycle; revision: number; reason?: string }) => api<Product>(`${C}/products/${enc(id)}/lifecycle`, { body: b }),
  rules: (id: string) => api<RuleVersionList>(`${C}/products/${enc(id)}/rule-versions`),
  addRule: (id: string, b: RuleVersionContent) => api<RuleVersionView>(`${C}/products/${enc(id)}/rule-versions`, { body: b }),
  updateRule: (id: string, versionId: string, b: Partial<RuleVersionContent> & { revision: number }) =>
    api<RuleVersionView>(`${C}/products/${enc(id)}/rule-versions/${enc(versionId)}`, { method: 'PATCH', body: b }),
  moveRule: (id: string, versionId: string, b: { to: RuleVersionStatus; revision: number; reason?: string }) =>
    api<RuleVersionView>(`${C}/products/${enc(id)}/rule-versions/${enc(versionId)}/status`, { body: b }),
  setTaxCode: (id: string, b: { taxCode: TaxCode; confirmed: boolean; revision: number }) => api<Product>(`${C}/products/${enc(id)}/tax-code`, { body: b }),
  prices: (id: string) => api<PriceList>(`${C}/products/${enc(id)}/prices`),
  addPrice: (id: string, b: NewPrice) => api<PriceEntryView>(`${C}/products/${enc(id)}/prices`, { body: b }),
  cancelPrice: (id: string, entryId: string) => api<PriceEntryView>(`${C}/products/${enc(id)}/prices/${enc(entryId)}/cancel`, { body: {} }),
  assortment: (premisesId: string) => api<AssortmentList>(`${C}/premises/${enc(premisesId)}/assortment`),
  addToAssortment: (premisesId: string, b: { productId: string } & AssortmentLevels) =>
    api<AssortmentRow>(`${C}/premises/${enc(premisesId)}/assortment`, { body: b }),
  updateAssortment: (premisesId: string, productId: string, b: Partial<AssortmentLevels> & { active?: boolean; revision: number }) =>
    api<AssortmentRow>(`${C}/premises/${enc(premisesId)}/assortment/${enc(productId)}`, { method: 'PATCH', body: b }),
  /** The pharmacist in charge authorizes a prescription or controlled medicine in the range (V2.1 §17, AC-31). */
  authorizeInRange: (premisesId: string, productId: string, b: { revision: number; attested: true }) =>
    api<AssortmentRow>(`${C}/premises/${enc(premisesId)}/assortment/${enc(productId)}/authorize`, { body: b }),
  /** The pharmacist in charge withdraws an authorization, with a reason; the medicine waits again. */
  withdrawInRange: (premisesId: string, productId: string, b: { revision: number; reason: string }) =>
    api<AssortmentRow>(`${C}/premises/${enc(premisesId)}/assortment/${enc(productId)}/withdraw`, { body: b }),
  declineInRange: (premisesId: string, productId: string, b: { revision: number; reason: string }) =>
    api<AssortmentRow>(`${C}/premises/${enc(premisesId)}/assortment/${enc(productId)}/decline`, { body: b }),
}

/** Shapes of the Step 2.3 routes: price entries, a premises' range, tax codes. Prices are whole TZS. */
export type PriceEntryView = PriceEntry & {
  productId: string
  reason: string | null
  createdBy: string
  cancelledBy: string | null
  cancelledAt: string | null
}
export type PriceList = { entries: PriceEntryView[]; today: string; allowed: { organization: boolean } }
export type NewPrice = {
  packId: string
  /** null: the organization price */
  premisesId: string | null
  priceTzs: number | null
  followsOrganization: boolean
  /** YYYY-MM-DD, today or later */
  effectiveFrom: string
  reason: string | null
}
export type AssortmentRow = AssortmentLevels & {
  id: string
  premisesId: string
  productId: string
  active: boolean
  revision: number
  createdBy: string
  createdAt: string
  updatedBy: string | null
  updatedAt: string
  /** The pharmacist who authorized a prescription or controlled medicine here, when, on which credential and under which rule version (V2.1 §17). */
  authorizedBy: string | null
  authorizedAt: string | null
  authorizationCredentialId: string | null
  authorizedRuleVersionId: string | null
  authorizedRuleVersion: number | null
  /** It is a prescription or controlled medicine, so it sells here only once authorized. */
  needsAuthorization: boolean
  /** The rule version an authorization must name now, with what it requires; null when none is needed. */
  authorizationTarget: { id: string; version: number; prescriptionRequired: boolean; controlled: boolean } | null
  /** In the range and waiting for an authorization under `authorizationTarget`. */
  awaitingAuthorization: boolean
  product: Pick<ProductSummary, 'productNumber' | 'genericName' | 'brandName' | 'strength' | 'dosageForm' | 'category' | 'lifecycle' | 'demo' | 'baseUnit'> & {
    taxCode: TaxCode
    taxCodeConfirmed: boolean
  }
  /** Packs in use, largest first. */
  packs: Array<{ id: string; code: string; label: string; factor: number }>
  /** Why today's rule version still stops the sale here, or null. */
  warning: RangeWarning | null
}
export type AssortmentList = {
  premises: { id: string; code: string; name: string; category: PremisesCategory }
  rows: AssortmentRow[]
  prices: PriceEntryView[]
  today: string
  /** `authorize`: the caller is the Superintendent / PIC here with a valid Pharmacist credential. */
  allowed: { manage: boolean; prices: boolean; organizationPrices: boolean; authorize: boolean }
}

const TZS = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
/** 8000 → "TZS 8,000" (whole shillings, never a fraction). */
export const tzs = (n: number) => `TZS ${TZS.format(n)}`

/** Shapes of /v1/catalogue/products/:id/rule-versions (Phase 2 Step 2.2). */
export type RuleVersionContent = {
  permittedCategories: PremisesCategory[]
  prescriptionRequired: boolean
  controlled: boolean
  sourceReference: string
  sourceAuthority: string | null
  /** YYYY-MM-DD */
  sourceCheckedOn: string | null
  /** YYYY-MM-DD */
  effectiveFrom: string
  /** YYYY-MM-DD, the first day it no longer applies */
  effectiveTo: string | null
}
export type RuleVersionView = RuleVersionContent & {
  id: string
  productId: string
  version: number
  status: RuleVersionStatus
  demo: boolean
  revision: number
  createdBy: string | null
  createdAt: string
  updatedAt: string
  submittedBy: string | null
  submittedAt: string | null
  approvedBy: string | null
  approvedAt: string | null
  suspendedBy: string | null
  suspendedAt: string | null
  allowed: { edit: boolean; moves: RuleVersionStatus[] }
}
export type RuleVersionList = { versions: RuleVersionView[]; inForceId: string | null; today: string }

/** Badge tone of a rule version: only Approved applies. */
export const ruleTone = (s: RuleVersionStatus) => (s === 'Approved' ? 'good' : s === 'Suspended' ? 'bad' : 'warn')

/** Badge tone of a lifecycle state: only Active sells. */
export const lifecycleTone = (l: ProductLifecycle) =>
  l === 'Active' ? 'good' : l === 'Suspended' || l === 'Withdrawn' ? 'bad' : l === 'Approved' ? 'neutral' : 'warn'

/** "Paracetamol 500 mg Tablet" */
export const productTitle = (p: Pick<ProductSummary, 'genericName' | 'strength' | 'dosageForm'>) =>
  [p.genericName, p.strength, p.dosageForm].filter(Boolean).join(' ')
