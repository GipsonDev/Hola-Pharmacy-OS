import type { PremisesCategory, ProductCategory, ProductLifecycle, RuleVersionStatus } from '@hola/domain'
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
  packs: CataloguePack[]
  allowed: { edit: boolean; editClinical: boolean; addPack: boolean; moves: ProductLifecycle[] }
}
export type CatalogueRights = { edit: boolean; approver: boolean; owner: boolean }
export type NewPack = { code: string; label: string; factor: number; gtin: string | null }

/** Query keys: a change to a product reloads its page and the list. */
export const CATALOGUE_LIST = ['catalogue']
export const productKey = (id: string) => ['catalogue', 'product', id]
export const productKeys = (id: string) => [productKey(id), CATALOGUE_LIST]
/** Under the product's key, so any change to the product reloads its rule versions too. */
export const rulesKey = (id: string) => [...productKey(id), 'rules']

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
}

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
