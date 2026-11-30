import type { Premises, ProfessionalCredential } from '@hola/domain'
import { isOnOrBefore, parseDay } from './dates.ts'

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
  const licenceExpired =
    premises.licenceExpiry !== null &&
    (parseDay(premises.licenceExpiry) === null || isOnOrBefore(premises.licenceExpiry, at))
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
      ready: credentials.some(
        (c) =>
          c.premisesId === premises.id &&
          c.status === 'Verified' &&
          parseDay(c.expiry) !== null &&
          !isOnOrBefore(c.expiry, at),
      ),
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
