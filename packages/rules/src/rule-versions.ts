import type { PremisesCategory, RuleVersionStatus } from '@hola/domain'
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
  /** YYYY-MM-DD, when the source was last checked */
  sourceCheckedOn: string | null
}

export type RuleVersionProblem =
  | 'rule_categories_required'
  | 'rule_categories_duplicate'
  | 'rule_effective_from_past'
  | 'rule_effective_to_before_from'
  | 'rule_source_required'
  | 'rule_checked_in_future'

/** Every problem with a version's content; `today` is the business day (YYYY-MM-DD). */
export function ruleVersionProblems(d: RuleVersionDraft, today: string): RuleVersionProblem[] {
  const problems: RuleVersionProblem[] = []
  if (d.permittedCategories.length === 0) problems.push('rule_categories_required')
  if (new Set(d.permittedCategories).size !== d.permittedCategories.length) problems.push('rule_categories_duplicate')
  if (d.effectiveFrom < today) problems.push('rule_effective_from_past')
  if (d.effectiveTo !== null && d.effectiveTo <= d.effectiveFrom) problems.push('rule_effective_to_before_from')
  if (d.sourceReference.trim() === '') problems.push('rule_source_required')
  if (d.sourceCheckedOn !== null && d.sourceCheckedOn > today) problems.push('rule_checked_in_future')
  return problems
}
