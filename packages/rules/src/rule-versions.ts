import type { PremisesCategory, RuleVersion, RuleVersionStatus } from '@hola/domain'
import type { CatalogueActor } from './catalogue.ts'

/**
 * Regulatory rule versions (spec §3.2, §3.4; Phase 2 Step 2.2; decided 8 Dec 2026).
 * - The Owner or a pharmacist approver drafts a version and submits it for review; only a pharmacist
 *   approver (a Superintendent / PIC with a valid Pharmacist credential) approves it, never the Owner.
 *   During the pilot the approver may be the person who submitted it (flagged, ADR 0012).
 * - The Owner or a pharmacist suspends an approved version, with a reason. Suspended is final for that
 *   version: a new version is approved instead, and an older one never comes back by itself.
 * - A version takes effect today or later (Dar es Salaam business day): history is never rewritten.
 * - A demo product's version is never approved.
 * Which version applies on a day is `ruleVersionInForce` / `activeRuleVersion` in eligibility.ts.
 */

export function ruleVersionMoves(from: RuleVersionStatus, actor: CatalogueActor, ctx: { demo: boolean }): RuleVersionStatus[] {
  if (!actor.edit) return []
  switch (from) {
    case 'Draft':
      return ['Pending review']
    case 'Pending review':
      return [...(actor.approver && !ctx.demo ? (['Approved'] as const) : []), 'Draft']
    case 'Approved':
      return ['Suspended']
    case 'Suspended':
      return []
  }
}

export type RuleVersionDraft = {
  permittedCategories: ReadonlyArray<PremisesCategory>
  /** YYYY-MM-DD */
  effectiveFrom: string
  /** YYYY-MM-DD, the first day it no longer applies; null for no end */
  effectiveTo: string | null
  sourceReference: string
  /** Who issued the source, e.g. TMDA (spec §3.4); required from submission on */
  sourceAuthority: string | null
  /** YYYY-MM-DD, when the source was last checked; required from submission on */
  sourceCheckedOn: string | null
}

export type RuleVersionProblem =
  | 'rule_categories_required'
  | 'rule_categories_duplicate'
  | 'rule_effective_from_past'
  | 'rule_effective_to_before_from'
  | 'rule_source_required'
  | 'rule_checked_in_future'
  | 'rule_source_authority_required'
  | 'rule_source_checked_required'

/**
 * Every problem with a version's content; `today` is the business day (YYYY-MM-DD). A draft may still lack
 * the issuing authority and the day the source was checked; a version submitted for review or approved must
 * name both (spec §3.4 source register; compliance review of Step 2.2).
 */
export function ruleVersionProblems(d: RuleVersionDraft, today: string, stage: 'draft' | 'review' = 'draft'): RuleVersionProblem[] {
  const problems: RuleVersionProblem[] = []
  if (d.permittedCategories.length === 0) problems.push('rule_categories_required')
  if (new Set(d.permittedCategories).size !== d.permittedCategories.length) problems.push('rule_categories_duplicate')
  if (d.effectiveFrom < today) problems.push('rule_effective_from_past')
  if (d.effectiveTo !== null && d.effectiveTo <= d.effectiveFrom) problems.push('rule_effective_to_before_from')
  if (d.sourceReference.trim() === '') problems.push('rule_source_required')
  if (d.sourceCheckedOn !== null && d.sourceCheckedOn > today) problems.push('rule_checked_in_future')
  if (stage === 'review' && (d.sourceAuthority === null || d.sourceAuthority.trim() === '')) problems.push('rule_source_authority_required')
  if (stage === 'review' && d.sourceCheckedOn === null) problems.push('rule_source_checked_required')
  return problems
}

/**
 * An approved (or suspended) lower version scheduled to start later that approving `candidate` would
 * silently cancel: the higher version wins every day it covers, so the scheduled one would never take
 * effect (security review of Step 2.2). Returns that version, or undefined. Suspend it first, or start the
 * candidate on or after its first day.
 */
export function overriddenScheduledVersion(
  versions: ReadonlyArray<RuleVersion>,
  candidate: Pick<RuleVersion, 'productId' | 'version' | 'effectiveFrom' | 'effectiveTo'>,
  today: string,
): RuleVersion | undefined {
  return versions.find(
    (v) =>
      v.productId === candidate.productId &&
      v.version < candidate.version &&
      v.status === 'Approved' &&
      v.effectiveFrom > today &&
      candidate.effectiveFrom <= v.effectiveFrom &&
      (candidate.effectiveTo === null || candidate.effectiveTo > v.effectiveFrom),
  )
}
