import type { Premises, ProfessionalCredential } from '@hola/domain'
import { isCalendarDay } from './dates.ts'
import { businessDay } from './sync-actor.ts'
import { credentialIsValid } from './credentials.ts'

/**
 * Premises activation gate (spec §4.3, AC-03, AC-04).
 * Ported from the Figma Make prototype (src/lib/premises-readiness.js) after Prompt 1.
 * A premises may sell only when every item is ready. The same check runs at the
 * counter and again on the server when an offline sale is replayed.
 */
export type ReadinessKey = 'licence' | 'pic' | 'credential' | 'selling'

export type ReadinessItem = {
  key: ReadinessKey
  label: string
  ready: boolean
  missing: string
}

export function premisesActivationChecklist(
  premises: Premises,
  credentials: ReadonlyArray<ProfessionalCredential>,
  at: Date,
): ReadinessItem[] {
  // Expiry is compared with the Dar es Salaam business day, as everywhere else: a licence or
  // credential stops counting at the start of its expiry day there (not at UTC midnight).
  const today = businessDay(at)
  const licenceExpired = premises.licenceExpiry !== null && !(isCalendarDay(premises.licenceExpiry) && premises.licenceExpiry > today)
  return [
    {
      key: 'licence',
      label: 'Licence evidence',
      ready: premises.licenceStatus === 'Verified' && !licenceExpired,
      missing: 'licence evidence must be verified and not expired',
    },
    {
      key: 'pic',
      label: 'Pharmacist-in-charge',
      ready: !!premises.picAssignment?.trim(),
      missing: 'a named superintendent / pharmacist-in-charge',
    },
    {
      key: 'credential',
      label: 'Verified credential',
      ready: credentials.some((c) => c.premisesId === premises.id && credentialIsValid(c, today)),
      missing: 'a verified, unexpired professional credential assigned to this premises',
    },
    {
      key: 'selling',
      label: 'Selling enabled',
      ready: premises.sellingEnabled,
      missing: 'selling explicitly enabled after professional sign-off',
    },
  ]
}

/** Every reason the premises cannot sell; empty when it can. */
export function premisesActivationIssues(
  premises: Premises | undefined,
  credentials: ReadonlyArray<ProfessionalCredential>,
  at: Date,
): string[] {
  if (!premises) return ['select one selling premises; a consolidated view or warehouse cannot transact']
  const missing = premisesActivationChecklist(premises, credentials, at)
    .filter((i) => !i.ready)
    .map((i) => i.missing)
  if (premises.status === 'Inactive') missing.unshift('premises is inactive')
  return missing
}
