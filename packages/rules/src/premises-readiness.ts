import type { Premises, ProfessionalCredential } from '@hola/domain'
import { isCalendarDay } from './dates.ts'
import { credentialIsValid, requiredPicDesignations } from './credentials.ts'
import { businessDay } from './sync-actor.ts'

/**
 * Premises activation gate (spec §4.3, AC-03, AC-04).
 * Ported from the Figma Make prototype (src/lib/premises-readiness.js) after Prompt 1.
 * A premises may sell only when every item is ready. The same check runs at the
 * counter and again on the server when an offline sale is replayed.
 *
 * Step 1.6 (decided 6 Dec 2026): the PIC is a named user, and the credential item needs THAT person's
 * valid credential at this premises, of a designation the premises category requires (a Pharmacist for
 * retail and wholesale; an ADDO Dispenser or higher for an ADDO). Any other credential does not count.
 */
export type ReadinessKey = 'licence' | 'pic' | 'credential' | 'selling'

/** Why an item is not ready (stable codes; messages are in @hola/domain READINESS_MESSAGES). */
export type ReadinessCode =
  | 'licence_not_verified'
  | 'licence_expired'
  | 'pic_not_named'
  | 'pic_credential_missing'
  | 'selling_disabled'

export type ReadinessItem = {
  key: ReadinessKey
  label: string
  ready: boolean
  /** Set when not ready. */
  code: ReadinessCode | null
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
  const licenceInDate = premises.licenceExpiry !== null && isCalendarDay(premises.licenceExpiry) && premises.licenceExpiry > today
  const licenceCode: ReadinessCode | null =
    premises.licenceStatus !== 'Verified' ? 'licence_not_verified' : !licenceInDate ? 'licence_expired' : null
  const required = requiredPicDesignations(premises.category)
  const picCredential =
    premises.picUserId !== null &&
    credentials.some(
      (c) => c.userId === premises.picUserId && c.premisesId === premises.id && required.has(c.designation) && credentialIsValid(c, today),
    )
  const item = (key: ReadinessKey, label: string, code: ReadinessCode | null, missing: string): ReadinessItem => ({
    key,
    label,
    ready: code === null,
    code,
    missing,
  })
  return [
    item('licence', 'Licence evidence', licenceCode, 'licence evidence must be verified and not expired'),
    item('pic', 'Pharmacist-in-charge', premises.picUserId ? null : 'pic_not_named', 'a named superintendent / pharmacist-in-charge'),
    item(
      'credential',
      'Verified credential',
      picCredential ? null : 'pic_credential_missing',
      `the pharmacist-in-charge's verified, unexpired credential at this premises (${[...required].join(' or ')})`,
    ),
    item('selling', 'Selling enabled', premises.sellingEnabled ? null : 'selling_disabled', 'selling explicitly enabled after professional sign-off'),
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

export type SellingBlocker = ReadinessCode | 'premises_inactive'

/** What stops selling being switched on: every unready item but the switch itself, and an inactive premises (AC-03). */
export function sellingBlockers(premises: Premises, credentials: ReadonlyArray<ProfessionalCredential>, at: Date): SellingBlocker[] {
  const codes: SellingBlocker[] = premisesActivationChecklist(premises, credentials, at)
    .filter((i) => i.key !== 'selling' && !i.ready)
    .map((i) => i.code!)
  if (premises.status === 'Inactive') codes.unshift('premises_inactive')
  return codes
}
