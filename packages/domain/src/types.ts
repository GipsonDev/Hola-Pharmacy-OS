/** Core domain vocabulary shared by API, back office and POS. */

export const PREMISES_CATEGORIES = ['Wholesale Pharmacy', 'Retail Pharmacy', 'ADDO'] as const
export type PremisesCategory = (typeof PREMISES_CATEGORIES)[number]

export const APP_ROLES = [
  'Owner',
  'General Manager',
  'Superintendent / PIC',
  'PharmTech',
  'Inventory Officer',
  'Cashier',
  'System Administrator',
] as const
export type AppRole = (typeof APP_ROLES)[number]

export type LicenceStatus =
  | 'Evidence required'
  | 'Pending verification'
  | 'Verified'
  | 'Expired / suspended'

export type Premises = {
  id: string
  organizationId: string
  name: string
  code: string
  category: PremisesCategory
  status: 'Active' | 'Inactive'
  licenceStatus: LicenceStatus
  /** ISO date (YYYY-MM-DD) */
  licenceExpiry: string | null
  /** The PIC's name as recorded (display). */
  picAssignment: string | null
  /** The named PIC: a user holding the Superintendent / PIC role here (Step 1.6). The gate uses this. */
  picUserId: string | null
  sellingEnabled: boolean
}

export type CredentialStatus = 'Pending verification' | 'Verified' | 'Expired' | 'Suspended'

/** Professional designations (§3.3), separate from app roles. Pending superintendent confirmation. */
export const CREDENTIAL_DESIGNATIONS = ['Pharmacist', 'Pharmaceutical Technologist', 'Pharmaceutical Assistant', 'ADDO Dispenser'] as const
export type CredentialDesignation = (typeof CREDENTIAL_DESIGNATIONS)[number]

export type ProfessionalCredential = {
  userId: string
  premisesId: string
  designation: CredentialDesignation
  status: CredentialStatus
  /** ISO date (YYYY-MM-DD) */
  expiry: string
}

export type BatchStatus = 'Available' | 'Quarantined' | 'Recalled' | 'Damaged' | 'Suspended'

export type BatchBalance = {
  /** Whole base units physically present at the location */
  physical: number
  /** Whole base units reserved for allocations or open orders */
  reserved: number
  status: BatchStatus
  /** ISO date (YYYY-MM-DD) */
  expiry: string
}

/** Regulatory rule version lifecycle (spec §3.2, §3.4; Step 2.2). Suspended is final for that version. */
export const RULE_VERSION_STATUSES = ['Draft', 'Pending review', 'Approved', 'Suspended'] as const
export type RuleVersionStatus = (typeof RULE_VERSION_STATUSES)[number]

export type RuleVersion = {
  /** Present when the version comes from the database; sales record it (AC-05). */
  id?: string
  productId: string
  version: number
  status: RuleVersionStatus
  permittedCategories: PremisesCategory[]
  prescriptionRequired: boolean
  /** A controlled medicine: stronger controls apply at dispensing (Phase 4). */
  controlled?: boolean
  /** ISO dates (YYYY-MM-DD) */
  effectiveFrom: string
  effectiveTo: string | null
}

export type Pack = {
  code: string
  label: string
  /** Base units contained in one of this pack, a positive whole number */
  factor: number
}

/** Catalogue lifecycle (spec §6.5). Only Active products are sellable; Withdrawn is final. */
export const PRODUCT_LIFECYCLES = ['Draft', 'Reviewed', 'Approved', 'Active', 'Suspended', 'Withdrawn'] as const
export type ProductLifecycle = (typeof PRODUCT_LIFECYCLES)[number]

export const PRODUCT_CATEGORIES = ['Medicine', 'Medical supply', 'Cosmetic', 'Other'] as const
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number]

/** TRA VAT tax codes (V2.1 §3, ADR 0008): A standard 18%, B special, C zero-rated, D exempt, E non-VAT. */
export const TAX_CODES = ['A', 'B', 'C', 'D', 'E'] as const
export type TaxCode = (typeof TAX_CODES)[number]
