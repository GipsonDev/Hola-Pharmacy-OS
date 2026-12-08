import { PREMISES_CATEGORIES, type PremisesCategory, type RuleVersionStatus } from '@hola/domain'
import { overriddenScheduledVersion, ruleVersionProblems } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, ReasonForm, Section, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Alert } from '../components/ui/card.tsx'
import { Field } from '../components/ui/field.tsx'
import { useT } from '../i18n/index.ts'
import { ApiError } from '../lib/api.ts'
import {
  catalogue,
  productKeys,
  productTitle,
  ruleTone,
  rulesKey,
  type Product,
  type RuleVersionContent,
  type RuleVersionList,
  type RuleVersionView,
} from '../lib/catalogue.ts'
import { darTime, useLabels } from '../lib/labels.ts'
import { useMe } from '../lib/premises.tsx'
import { problemError, useRights, useWho } from './catalogue.tsx'

/**
 * A product's sale rules (Phase 2 Step 2.2, AC-05, AC-06): which premises types may sell it, whether it
 * needs a prescription, whether it is controlled, and the source of that classification. Versions move
 * Draft → Pending review → Approved → Suspended; the API decides who may do what (`allowed` on each version)
 * and refuses anything else, so this screen only offers what it allows and explains why.
 */

/** The version changed (another user, another tab) while a form was open: check it again first. */
const CHANGED = new ApiError(409, 'rule_version_changed', '')

const DAY = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })
/** "2026-12-08" → "8 Dec 2026" (a calendar day, no time zone shift). */
export const dayText = (d: string) => DAY.format(new Date(`${d}T00:00:00Z`))

const MOVE_LABEL: Record<RuleVersionStatus, string> = {
  'Pending review': 'catalogue.rules.move.submit',
  Draft: 'catalogue.rules.move.sendBack',
  Approved: 'catalogue.rules.move.approve',
  Suspended: 'catalogue.rules.move.suspend',
}
const CONFIRM: Record<RuleVersionStatus, string> = {
  'Pending review': 'catalogue.rules.confirm.submit',
  Draft: 'catalogue.rules.confirm.sendBack',
  Approved: 'catalogue.rules.confirm.approve',
  Suspended: 'catalogue.rules.confirm.suspend',
}
/** Moves that must say why (as the API's NEEDS_REASON). */
const NEEDS_REASON: ReadonlySet<RuleVersionStatus> = new Set(['Draft', 'Suspended'])

/** Still relevant today: the one in force, anything not yet decided, or approved and not yet ended. */
const isCurrent = (v: RuleVersionView, list: RuleVersionList) =>
  v.id === list.inForceId || v.status === 'Draft' || v.status === 'Pending review' || (v.status === 'Approved' && (v.effectiveTo === null || v.effectiveTo > list.today))

export function RulesSection({ p }: { p: Product }) {
  const t = useT()
  const rights = useRights()
  const list = useQuery({ queryKey: rulesKey(p.id), queryFn: () => catalogue.rules(p.id) })
  const [adding, setAdding] = useState(false)
  const data = list.data
  const inForce = data?.versions.find((v) => v.id === data.inForceId) ?? null
  const current = data?.versions.filter((v) => isCurrent(v, data)) ?? []
  const earlier = data?.versions.filter((v) => !isCurrent(v, data)) ?? []
  const canAdd = rights.data?.edit === true && p.lifecycle !== 'Withdrawn'
  return (
    <Section
      title={t('catalogue.rules.title')}
      intro={t('catalogue.rules.intro')}
      actions={
        canAdd && data && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('catalogue.rules.add')}
          </Button>
        ) : null
      }
    >
      {list.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      <ErrorAlert error={list.error} />
      {data ? (
        <>
          <p className="mb-3 text-sm font-medium" role="status">
            {inForce === null
              ? t('catalogue.rules.noneInForce')
              : inForce.status === 'Suspended'
                ? t('catalogue.rules.suspendedInForce', { version: inForce.version })
                : t('catalogue.rules.inForce', { version: inForce.version })}
          </p>
          {p.demo ? <p className="mb-3 text-xs text-muted-foreground">{t('catalogue.rules.demoNote')}</p> : null}
          {adding ? <AddVersion p={p} list={data} onDone={() => setAdding(false)} /> : null}
          {data.versions.length === 0 && !adding ? <Empty /> : null}
          <div className="grid gap-3">
            {current.map((v) => (
              <VersionCard key={v.id} p={p} v={v} list={data} />
            ))}
          </div>
          {earlier.length ? (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-muted-foreground">{t('catalogue.rules.older', { count: earlier.length })}</summary>
              <div className="mt-2 grid gap-3">
                {earlier.map((v) => (
                  <VersionCard key={v.id} p={p} v={v} list={data} />
                ))}
              </div>
            </details>
          ) : null}
        </>
      ) : null}
    </Section>
  )
}

/** What a version says, in words: where, prescription, controlled, when, and from which source. */
function RuleFacts({ v }: { v: RuleVersionContent }) {
  const t = useT()
  const labels = useLabels()
  const none = t('catalogue.rules.notGiven')
  const rows: Array<[string, string]> = [
    ['catalogue.rules.where', v.permittedCategories.map((c) => labels.category(c)).join(', ') || none],
    ['catalogue.rules.prescription', t(v.prescriptionRequired ? 'catalogue.rules.prescriptionRequired' : 'catalogue.rules.noPrescription')],
    ['catalogue.rules.controlled', t(v.controlled ? 'catalogue.rules.controlledYes' : 'catalogue.rules.controlledNo')],
    [
      'catalogue.rules.applies',
      v.effectiveTo ? t('catalogue.rules.fromTo', { from: dayText(v.effectiveFrom), to: dayText(v.effectiveTo) }) : t('catalogue.rules.from', { from: dayText(v.effectiveFrom) }),
    ],
    [
      'catalogue.rules.source',
      t('catalogue.rules.sourceLine', {
        reference: v.sourceReference || none,
        authority: v.sourceAuthority ?? none,
        checked: v.sourceCheckedOn ? dayText(v.sourceCheckedOn) : none,
      }),
    ],
  ]
  return (
    <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map(([k, text]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{t(k)}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  )
}

function VersionCard({ p, v, list }: { p: Product; v: RuleVersionView; list: RuleVersionList }) {
  const t = useT()
  const labels = useLabels()
  const who = useWho()
  const me = useMe()
  // The move names the revision the user had in front of them when they chose it, never a later refetch:
  // the API then refuses it if the version changed meanwhile.
  const [opened, setOpened] = useState<{ to: RuleVersionStatus; revision: number } | null>(null)
  const [editing, setEditing] = useState(false)
  const [checked, setChecked] = useState(false)
  const to = opened?.to ?? null
  const stale = opened !== null && opened.revision !== v.revision
  const move = useChange(
    (b: { to: RuleVersionStatus; revision: number; reason?: string }) => {
      // Submitted and approved content must be complete, as the API checks it (spec §3.4 source register).
      if (b.to === 'Pending review' || b.to === 'Approved') {
        const problem = ruleVersionProblems(v, list.today, 'review')[0]
        if (problem) return Promise.reject(problemError(problem))
      }
      return catalogue.moveRule(p.id, v.id, b)
    },
    productKeys(p.id),
    () => {
      setOpened(null)
      setChecked(false)
    },
  )
  const choose = (next: RuleVersionStatus) => {
    move.reset()
    setChecked(false)
    setEditing(false)
    setOpened({ to: next, revision: v.revision })
  }
  // An approval never silently cancels an approved version scheduled to start later (the API refuses it too).
  const overridden = to === 'Approved' ? overriddenScheduledVersion(list.versions, v, list.today) : undefined
  const sameSubmitter = v.approvedBy !== null && v.approvedBy === v.submittedBy
  const history: Array<[string, string | null, string | null]> = [
    ['catalogue.rules.history.drafted', v.createdBy, v.createdAt],
    ['catalogue.rules.history.submitted', v.submittedBy, v.submittedAt],
    ['catalogue.rules.history.approved', v.approvedBy, v.approvedAt],
    ['catalogue.rules.history.suspended', v.suspendedBy, v.suspendedAt],
  ]
  const title = t('catalogue.rules.version', { version: v.version })
  return (
    <article aria-label={title} className="rounded-lg border p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          {title}
          <Badge tone={ruleTone(v.status)}>{labels.ruleStatus(v.status)}</Badge>
        </h3>
        {v.allowed.edit && !editing && to === null ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            {t('common.edit')}
          </Button>
        ) : null}
      </div>
      {editing ? (
        <EditVersion p={p} v={v} list={list} onDone={() => setEditing(false)} />
      ) : (
        <RuleFacts v={v} />
      )}
      <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs text-muted-foreground sm:grid-cols-[max-content_1fr]">
        {history
          .filter(([, , at]) => at !== null)
          .map(([key, by, at]) => (
            <div key={key} className="contents">
              <dt>{t(key)}</dt>
              <dd>
                {who(by)} · {darTime(at)}
              </dd>
            </div>
          ))}
      </dl>
      {sameSubmitter ? (
        <p className="mt-2">
          <Badge tone="warn">{t('catalogue.rules.sameSubmitter')}</Badge> <span className="text-xs text-muted-foreground">{t('catalogue.rules.sameSubmitterNote')}</span>
        </p>
      ) : null}
      {v.allowed.moves.length && to === null && !editing ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {v.allowed.moves.map((m) => (
            <Button key={m} size="sm" variant={NEEDS_REASON.has(m) ? 'outline' : 'default'} onClick={() => choose(m)}>
              {t(MOVE_LABEL[m])}
            </Button>
          ))}
        </div>
      ) : null}
      {to !== null && NEEDS_REASON.has(to) ? (
        <ReasonForm
          id={`rule-reason-${v.id}`}
          label={t(MOVE_LABEL[to])}
          note={t(CONFIRM[to], { version: v.version, product: productTitle(p) })}
          pending={move.isPending}
          disabled={stale}
          error={stale ? CHANGED : move.error}
          onCancel={() => setOpened(null)}
          onConfirm={(reason) => move.mutate({ to, revision: opened!.revision, reason })}
        />
      ) : null}
      {to !== null && !NEEDS_REASON.has(to) ? (
        <form className="mt-3 grid gap-3 rounded-lg border border-input p-3" onSubmit={onSubmit(() => move.mutate({ to, revision: opened!.revision }))}>
          {to === 'Approved' && v.submittedBy === me.user.id ? <Alert>{t('catalogue.rules.youSubmitted')}</Alert> : null}
          {to === 'Approved' ? <RuleFacts v={v} /> : null}
          {overridden ? <Alert>{t('catalogue.rules.overrides', { version: overridden.version, from: dayText(overridden.effectiveFrom) })}</Alert> : null}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            <span>{t(CONFIRM[to], { version: v.version, product: productTitle(p), from: dayText(v.effectiveFrom) })}</span>
          </label>
          <ErrorAlert error={stale ? CHANGED : move.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={!checked || stale || overridden !== undefined || move.isPending}>
              {t(MOVE_LABEL[to])}
            </Button>
            <Button type="button" variant="outline" onClick={() => setOpened(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : null}
    </article>
  )
}

// ——— Form (new version and Draft edits) ———

type RuleDraft = {
  categories: PremisesCategory[]
  prescriptionRequired: boolean
  controlled: boolean
  sourceReference: string
  sourceAuthority: string
  sourceCheckedOn: string
  effectiveFrom: string
  effectiveTo: string
}
const draftOf = (v: RuleVersionContent): RuleDraft => ({
  categories: [...v.permittedCategories],
  prescriptionRequired: v.prescriptionRequired,
  controlled: v.controlled,
  sourceReference: v.sourceReference,
  sourceAuthority: v.sourceAuthority ?? '',
  sourceCheckedOn: v.sourceCheckedOn ?? '',
  effectiveFrom: v.effectiveFrom,
  effectiveTo: v.effectiveTo ?? '',
})
const contentOf = (d: RuleDraft): RuleVersionContent => ({
  // In the order the API lists premises types, whatever order they were ticked in.
  permittedCategories: PREMISES_CATEGORIES.filter((c) => d.categories.includes(c)),
  prescriptionRequired: d.prescriptionRequired,
  controlled: d.controlled,
  sourceReference: d.sourceReference.trim(),
  sourceAuthority: d.sourceAuthority.trim() || null,
  sourceCheckedOn: d.sourceCheckedOn || null,
  effectiveFrom: d.effectiveFrom,
  effectiveTo: d.effectiveTo || null,
})

function RuleFields({ prefix, d, set, today }: { prefix: string; d: RuleDraft; set: (d: RuleDraft) => void; today: string }) {
  const t = useT()
  const labels = useLabels()
  const optional = (k: string) => `${t(k)} (${t('common.optional')})`
  return (
    <>
      <fieldset className="grid gap-1 sm:col-span-2">
        <legend className="mb-1 text-sm font-medium">{t('catalogue.rules.field.categories')}</legend>
        <p className="text-xs text-muted-foreground">{t('catalogue.rules.field.categoriesHint')}</p>
        {PREMISES_CATEGORIES.map((c) => (
          <label key={c} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={d.categories.includes(c)}
              onChange={(e) => set({ ...d, categories: e.target.checked ? [...d.categories, c] : d.categories.filter((x) => x !== c) })}
            />
            {labels.category(c)}
          </label>
        ))}
      </fieldset>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={d.prescriptionRequired} onChange={(e) => set({ ...d, prescriptionRequired: e.target.checked })} />
        {t('catalogue.rules.field.prescriptionRequired')}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={d.controlled} onChange={(e) => set({ ...d, controlled: e.target.checked })} />
        {t('catalogue.rules.field.controlled')}
      </label>
      <Field
        id={`${prefix}-ref`}
        className="sm:col-span-2"
        label={t('catalogue.rules.field.sourceReference')}
        hint={t('catalogue.rules.field.sourceReferenceHint')}
        required
        maxLength={200}
        value={d.sourceReference}
        onChange={(e) => set({ ...d, sourceReference: e.target.value })}
      />
      <Field
        id={`${prefix}-authority`}
        label={optional('catalogue.rules.field.sourceAuthority')}
        hint={t('catalogue.rules.field.sourceAuthorityHint')}
        maxLength={120}
        value={d.sourceAuthority}
        onChange={(e) => set({ ...d, sourceAuthority: e.target.value })}
      />
      <Field
        id={`${prefix}-checked`}
        type="date"
        label={optional('catalogue.rules.field.sourceCheckedOn')}
        hint={t('catalogue.rules.field.sourceCheckedOnHint')}
        max={today}
        value={d.sourceCheckedOn}
        onChange={(e) => set({ ...d, sourceCheckedOn: e.target.value })}
      />
      <Field
        id={`${prefix}-from`}
        type="date"
        label={t('catalogue.rules.field.effectiveFrom')}
        hint={t('catalogue.rules.field.effectiveFromHint')}
        required
        min={today}
        value={d.effectiveFrom}
        onChange={(e) => set({ ...d, effectiveFrom: e.target.value })}
      />
      <Field
        id={`${prefix}-to`}
        type="date"
        label={optional('catalogue.rules.field.effectiveTo')}
        hint={t('catalogue.rules.field.effectiveToHint')}
        value={d.effectiveTo}
        onChange={(e) => set({ ...d, effectiveTo: e.target.value })}
      />
    </>
  )
}

const BLANK: RuleVersionContent = {
  permittedCategories: [],
  prescriptionRequired: false,
  controlled: false,
  sourceReference: '',
  sourceAuthority: null,
  sourceCheckedOn: null,
  effectiveFrom: '',
  effectiveTo: null,
}

function AddVersion({ p, list, onDone }: { p: Product; list: RuleVersionList; onDone: () => void }) {
  const t = useT()
  // Filled in from the approved version in force, never from a draft or a suspended one (security review of
  // PR B), starting today: the source must be checked again. With none in force it starts blank.
  const [d, setD] = useState<RuleDraft>(() => {
    const inForce = list.versions.find((v) => v.id === list.inForceId && v.status === 'Approved') ?? BLANK
    return { ...draftOf(inForce), sourceCheckedOn: '', effectiveFrom: list.today, effectiveTo: '' }
  })
  const add = useChange(
    async () => {
      const content = contentOf(d)
      const problem = ruleVersionProblems(content, list.today)[0]
      if (problem) throw problemError(problem)
      return catalogue.addRule(p.id, content)
    },
    productKeys(p.id),
    onDone,
  )
  return (
    <form className="mb-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => add.mutate(undefined))}>
      <p className="text-sm sm:col-span-2">{t('catalogue.rules.addNote')}</p>
      <RuleFields prefix="nr" d={d} set={setD} today={list.today} />
      <div className="sm:col-span-2">
        <ErrorAlert error={add.error} />
      </div>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={add.isPending}>
          {t('catalogue.rules.add')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}

function EditVersion({ p, v, list, onDone }: { p: Product; v: RuleVersionView; list: RuleVersionList; onDone: () => void }) {
  const t = useT()
  // What the form was opened from: only what the user changed from it is sent, naming that revision.
  const [opened] = useState(() => ({ content: contentOf(draftOf(v)), revision: v.revision }))
  const stale = opened.revision !== v.revision
  const [d, setD] = useState<RuleDraft>(() => draftOf(v))
  const save = useChange(
    async () => {
      if (stale) throw CHANGED
      const next = contentOf(d)
      const problem = ruleVersionProblems(next, list.today)[0]
      if (problem) throw problemError(problem)
      const change = Object.fromEntries(
        Object.entries(next).filter(([k, val]) => JSON.stringify(val) !== JSON.stringify(opened.content[k as keyof RuleVersionContent])),
      ) as Partial<RuleVersionContent>
      return catalogue.updateRule(p.id, v.id, { ...change, revision: opened.revision })
    },
    productKeys(p.id),
    onDone,
  )
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={onSubmit(() => save.mutate(undefined))}>
      <p className="text-sm sm:col-span-2">{t('catalogue.rules.editNote')}</p>
      <RuleFields prefix={`er-${v.id}`} d={d} set={setD} today={list.today} />
      <div className="sm:col-span-2">
        <ErrorAlert error={stale ? CHANGED : save.error} />
      </div>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={stale || save.isPending}>
          {t('common.save')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}
