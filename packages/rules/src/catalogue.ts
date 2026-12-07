import type { Pack, ProductLifecycle } from '@hola/domain'
import { isCredentialVerifier, type CredentialFacts } from './credentials.ts'
import type { StaffAccess } from './identity.ts'

/**
 * Catalogue rules (spec §6, Phase 2 Step 2.1; decided 7 Dec 2026).
 * - Packs: whole factors in base units, exactly one base unit, each pack a whole number of the next
 *   smaller one, so a pack breaks into whole units of the same batch (AC-09).
 * - GTINs are kept exactly as supplied and must be real GTINs; the internal code is a separate namespace.
 * - One pharmacist (Superintendent / PIC with a valid Pharmacist credential) reviews and approves, as two
 *   recorded steps; only the Owner makes an approved product Active; either suspends or withdraws.
 * - From Approved on, clinical details and pack factors are frozen (the database enforces it too).
 */

export type PackProblem = {
  code:
    | 'pack_code_invalid'
    | 'pack_code_duplicate'
    | 'pack_label_required'
    | 'pack_factor_invalid'
    | 'pack_factor_duplicate'
    | 'pack_base_missing'
    | 'pack_not_whole_multiple'
  pack?: string
}

/** A pack code: 1–12 upper-case letters, digits or hyphens (BOX, STRIP, TAB, BTL-100). */
export const PACK_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,11}$/

const wholeFactor = (f: number) => Number.isSafeInteger(f) && f > 0

/** Every problem with a set of packs (the packs in use: retired packs are left out by the caller). */
export function packProblems(packs: ReadonlyArray<Pack>): PackProblem[] {
  const problems: PackProblem[] = []
  const codes = new Set<string>()
  const factors = new Set<number>()
  for (const p of packs) {
    if (!PACK_CODE_PATTERN.test(p.code)) problems.push({ code: 'pack_code_invalid', pack: p.code })
    if (codes.has(p.code)) problems.push({ code: 'pack_code_duplicate', pack: p.code })
    codes.add(p.code)
    if (p.label.trim() === '') problems.push({ code: 'pack_label_required', pack: p.code })
    if (!wholeFactor(p.factor)) problems.push({ code: 'pack_factor_invalid', pack: p.code })
    else if (factors.has(p.factor)) problems.push({ code: 'pack_factor_duplicate', pack: p.code })
    else factors.add(p.factor)
  }
  if (packs.filter((p) => p.factor === 1).length !== 1) problems.push({ code: 'pack_base_missing' })
  // Each pack must hold a whole number of the next smaller pack (only meaningful once factors are sound).
  if (problems.length === 0) {
    const sorted = [...packs].sort((a, b) => a.factor - b.factor)
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i]!.factor % sorted[i - 1]!.factor !== 0) problems.push({ code: 'pack_not_whole_multiple', pack: sorted[i]!.code })
    }
  }
  return problems
}

export type LadderStep = Pack & { contains: { count: number; code: string } | null }

/** Packs from largest to smallest, each with how many of the next smaller pack it holds ("1 Box = 10 Strips"). */
export function packLadder(packs: ReadonlyArray<Pack>): LadderStep[] {
  const sorted = [...packs].sort((a, b) => b.factor - a.factor)
  return sorted.map((p, i) => {
    const next = sorted[i + 1]
    return { code: p.code, label: p.label, factor: p.factor, contains: next ? { count: p.factor / next.factor, code: next.code } : null }
  })
}

/**
 * A GTIN as supplied (GTIN-8, -12, -13 or -14), checked but never changed: no trimming, no padding.
 * Returns null when valid, otherwise why not.
 */
export function gtinProblem(gtin: string): 'gtin_format' | 'gtin_check_digit' | null {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(gtin)) return 'gtin_format'
  const digits = [...gtin].map(Number)
  const check = digits.pop()!
  // GS1 mod-10: from the right, weights 3, 1, 3, 1…
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === check ? null : 'gtin_check_digit'
}

/** What a caller may do in the catalogue. */
export type CatalogueActor = {
  /** Create products, edit details and packs (within the freeze). */
  edit: boolean
  /** Review and approve: a Superintendent / PIC with a valid Pharmacist credential (ADR 0012). */
  approver: boolean
  /** The Owner: activates approved products (a commercial decision). */
  owner: boolean
}

export function catalogueRights(staff: StaffAccess, credentials: ReadonlyArray<CredentialFacts>, today: string): CatalogueActor {
  const owner = staff.assignments.some((a) => a.role === 'Owner')
  // Role alone never makes an approver: the credential does (CLAUDE.md non-negotiable 6).
  const approver = isCredentialVerifier(staff, credentials, today)
  return { edit: owner || approver, approver, owner }
}

/**
 * Fields that identify the medicine and its registration: editable only before approval (decided 7 Dec 2026;
 * registration reference, manufacturer and category added by the compliance review of Step 2.1: a TMDA
 * registration belongs to one product from one manufacturer, and the category decides rule-version control).
 */
export const CLINICAL_FIELDS = ['genericName', 'strength', 'dosageForm', 'route', 'baseUnit', 'registrationReference', 'manufacturer', 'category'] as const

export function clinicalDetailsEditable(lifecycle: ProductLifecycle): boolean {
  return lifecycle === 'Draft' || lifecycle === 'Reviewed'
}

/**
 * Who edits the other details (brand, storage, pack labels and GTINs): before approval, the Owner or a
 * pharmacist; from Approved on, only a pharmacist, since a label or barcode decides what is received and sold
 * (compliance review of Step 2.1). A withdrawn product changes no more.
 */
export function detailsEditable(lifecycle: ProductLifecycle, actor: CatalogueActor): boolean {
  if (lifecycle === 'Withdrawn') return false
  return clinicalDetailsEditable(lifecycle) ? actor.edit : actor.approver
}

/**
 * The lifecycle moves `actor` may make from `from`, in display order. `suspendedByApprover`: the
 * suspension was made by a pharmacist, so only a pharmacist lifts it (a professional control the Owner
 * cannot override, spec §5). demo: fictional seed data, never approved or sold (migration 0019).
 */
export function lifecycleMoves(from: ProductLifecycle, actor: CatalogueActor, ctx: { suspendedByApprover: boolean; demo?: boolean }): ProductLifecycle[] {
  const stop = actor.owner || actor.approver
  switch (from) {
    case 'Draft':
      return [...(actor.approver ? (['Reviewed'] as const) : []), ...(stop ? (['Withdrawn'] as const) : [])]
    case 'Reviewed':
      return [...(actor.approver && !ctx.demo ? (['Approved'] as const) : []), ...(actor.approver ? (['Draft'] as const) : []), ...(stop ? (['Withdrawn'] as const) : [])]
    case 'Approved':
      return [...(actor.owner ? (['Active'] as const) : []), ...(stop ? (['Withdrawn'] as const) : [])]
    case 'Active':
      return stop ? ['Suspended', 'Withdrawn'] : []
    case 'Suspended': {
      const lifts = ctx.suspendedByApprover ? actor.approver : actor.owner
      return [...(lifts ? (['Active'] as const) : []), ...(stop ? (['Withdrawn'] as const) : [])]
    }
    case 'Withdrawn':
      return []
  }
}
