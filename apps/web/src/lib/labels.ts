import {
  APP_ROLE_LABELS,
  BATCH_STATUS_LABELS,
  CREDENTIAL_DESIGNATION_LABELS,
  CREDENTIAL_STATUS_LABELS,
  ERROR_MESSAGES,
  LICENCE_STATUS_LABELS,
  LOCATION_KIND_LABELS,
  OBLIGATION_KIND_LABELS,
  PREMISES_CATEGORY_LABELS,
  PRODUCT_CATEGORY_LABELS,
  PRODUCT_LIFECYCLE_LABELS,
  READINESS_MESSAGES,
  RULE_VERSION_STATUS_LABELS,
  TAX_CODE_LABELS,
  type AppRole,
  type BatchStatus,
  type CredentialDesignation,
  type CredentialStatus,
  type Label,
  type LicenceStatus,
  type LocationKind,
  type ObligationKind,
  type PremisesCategory,
  type ProductCategory,
  type ProductLifecycle,
  type RuleVersionStatus,
  type TaxCode,
} from '@hola/domain'
import i18next from '../i18n/index.ts'
import { useLanguage, type Language } from '../i18n/index.ts'
import { ApiError } from './api.ts'

/**
 * Labels shared with the API and POS (@hola/domain), in the language the screen shows. Taken from the
 * code, not from the API's message, so they follow the language switch without reloading.
 */
export function useLabels() {
  const lng = useLanguage()
  const pick = (l: Label | undefined, fallback: string) => l?.[lng] ?? fallback
  return {
    lng,
    category: (c: PremisesCategory) => pick(PREMISES_CATEGORY_LABELS[c], c),
    licence: (s: LicenceStatus) => pick(LICENCE_STATUS_LABELS[s], s),
    locationKind: (k: LocationKind) => pick(LOCATION_KIND_LABELS[k], k),
    obligationKind: (k: ObligationKind) => pick(OBLIGATION_KIND_LABELS[k], k),
    role: (r: AppRole) => pick(APP_ROLE_LABELS[r], r),
    batchStatus: (s: BatchStatus) => pick(BATCH_STATUS_LABELS[s], s),
    designation: (d: CredentialDesignation) => pick(CREDENTIAL_DESIGNATION_LABELS[d], d),
    credentialStatus: (s: CredentialStatus) => pick(CREDENTIAL_STATUS_LABELS[s], s),
    lifecycle: (l: ProductLifecycle) => pick(PRODUCT_LIFECYCLE_LABELS[l], l),
    productCategory: (c: ProductCategory) => pick(PRODUCT_CATEGORY_LABELS[c], c),
    ruleStatus: (s: RuleVersionStatus) => pick(RULE_VERSION_STATUS_LABELS[s], s),
    taxCode: (c: TaxCode) => pick(TAX_CODE_LABELS[c], c),
    readiness: (code: string) => pick(READINESS_MESSAGES[code], code),
    error: (e: unknown) => errorText(e, lng),
  }
}

/** A failed request in words: the API's code looked up in the shared messages; anything unknown is generic. */
export function errorText(e: unknown, lng: Language): string {
  if (e instanceof ApiError) {
    const known = ERROR_MESSAGES[e.code] ?? READINESS_MESSAGES[e.code]
    if (!known) return i18next.t('common.error', { lng })
    const reasons = Array.isArray(e.detail.reasons) ? (e.detail.reasons as Array<{ code?: unknown }>) : []
    const why = reasons.map((r) => READINESS_MESSAGES[String(r.code)]?.[lng]).filter(Boolean)
    return why.length ? `${known[lng]}: ${why.join('; ')}` : known[lng]
  }
  return i18next.t(e instanceof TypeError ? 'common.network' : 'common.error', { lng })
}

const DAR_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dar_es_Salaam', year: 'numeric', month: '2-digit', day: '2-digit' })
/** Today's business day (YYYY-MM-DD) in Africa/Dar_es_Salaam, as the API's app_business_day(). */
export const darToday = (at = new Date()) => DAR_DAY.format(at)

const DAR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Dar_es_Salaam', dateStyle: 'medium', timeStyle: 'short' })
/** A UTC timestamp shown in Africa/Dar_es_Salaam time (CLAUDE.md non-negotiable 3). */
export const darTime = (iso: string | null) => (iso ? DAR.format(new Date(iso)) : '')
