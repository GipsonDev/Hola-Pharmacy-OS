import { PRODUCT_CATEGORIES, PRODUCT_LIFECYCLES, type ProductCategory, type ProductLifecycle } from '@hola/domain'
import { canSeeStaff, gtinProblem, packLadder, packProblems, PACK_CODE_PATTERN } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronRight, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, ReasonForm, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Alert } from '../components/ui/card.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { useT } from '../i18n/index.ts'
import { ApiError } from '../lib/api.ts'
import {
  catalogue,
  CATALOGUE_LIST,
  lifecycleTone,
  productKey,
  productKeys,
  productTitle,
  type CataloguePack,
  type NewPack,
  type Product,
  type ProductDetails,
} from '../lib/catalogue.ts'
import { darTime, useLabels } from '../lib/labels.ts'
import { people, PEOPLE_LIST } from '../lib/people.ts'
import { access, useMe } from '../lib/premises.tsx'
import { PricesSection, TaxSection } from './prices.tsx'
import { RulesSection } from './rule-versions.tsx'

/**
 * The master catalogue (Phase 2 Step 2.1, AC-09): products, their box → strip → tablet packs, and the
 * lifecycle Draft → Reviewed → Approved → Active. Every staff member reads it; the API decides who
 * changes what (`allowed` on each product) and these screens only offer what it allows.
 */

const PACK_CODE = PACK_CODE_PATTERN.source.replace(/^\^|\$$/g, '')
const RIGHTS = ['catalogue', 'rights']
export const useRights = () => useQuery({ queryKey: RIGHTS, queryFn: catalogue.rights })

/** A problem found before sending, in the same words the API would use. */
export const problemError = (code: string) => new ApiError(400, code, '')
/** The product changed (another user, another tab) while a form was open: check it again first. */
const CHANGED = new ApiError(409, 'product_changed', '')

export function LifecycleBadge({ lifecycle }: { lifecycle: ProductLifecycle }) {
  const labels = useLabels()
  return <Badge tone={lifecycleTone(lifecycle)}>{labels.lifecycle(lifecycle)}</Badge>
}

export function DemoBadge() {
  const t = useT()
  return (
    <Badge tone="warn" title={t('catalogue.demoNote')}>
      {t('catalogue.demo')}
    </Badge>
  )
}

/** "1 Box = 10 Strips · 1 Strip = 10 Tablets" */
export function PackLine({ packs }: { packs: ReadonlyArray<Pick<CataloguePack, 'code' | 'label' | 'factor'>> }) {
  const t = useT()
  const ladder = packLadder(packs)
  if (ladder.length === 0) return <span className="text-muted-foreground">—</span>
  if (ladder.length === 1) return <span>{t('catalogue.baseOnly', { pack: ladder[0]!.label })}</span>
  return (
    <span>
      {ladder
        .filter((s) => s.contains)
        .map((s) => t('catalogue.contains', { pack: s.label, count: s.contains!.count, inner: ladder.find((n) => n.code === s.contains!.code)!.label }))
        .join(' · ')}
    </span>
  )
}

// ——— List ———

export function CatalogueList() {
  const t = useT()
  const labels = useLabels()
  const rights = useRights()
  const [q, setQ] = useState('')
  const [lifecycle, setLifecycle] = useState<ProductLifecycle | ''>('')
  const [search, setSearch] = useState({ q: '', lifecycle: '' as ProductLifecycle | '' })
  const list = useQuery({ queryKey: [...CATALOGUE_LIST, search], queryFn: () => catalogue.list(search.q, search.lifecycle) })
  const [adding, setAdding] = useState(false)
  return (
    <div className="grid gap-5">
      <Section
        title={t('catalogue.products')}
        actions={
          rights.data?.edit && !adding ? (
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              {t('catalogue.add')}
            </Button>
          ) : null
        }
      >
        <form role="search" className="mb-4 grid gap-3 sm:grid-cols-[1fr_200px_auto]" onSubmit={onSubmit(() => setSearch({ q, lifecycle }))}>
          <Field id="cat-q" label={t('catalogue.search')} hint={t('catalogue.searchHint')} maxLength={60} value={q} onChange={(e) => setQ(e.target.value)} />
          <SelectField id="cat-state" label={t('catalogue.lifecycle')} value={lifecycle} onChange={(e) => setLifecycle(e.target.value as ProductLifecycle | '')}>
            <option value="">{t('audit.any')}</option>
            {PRODUCT_LIFECYCLES.map((l) => (
              <option key={l} value={l}>
                {labels.lifecycle(l)}
              </option>
            ))}
          </SelectField>
          <div className="self-start sm:pt-6">
            <Button type="submit" variant="outline">
              {t('catalogue.find')}
            </Button>
          </div>
        </form>
        {list.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
        <ErrorAlert error={list.error} />
        {list.data?.length === 0 ? <Empty /> : null}
        {list.data?.length ? (
          <Table>
            <thead>
              <tr>
                <th>{t('catalogue.number')}</th>
                <th>{t('catalogue.product')}</th>
                <th>{t('catalogue.category')}</th>
                <th>{t('catalogue.packs')}</th>
                <th>{t('catalogue.lifecycle')}</th>
                <th aria-hidden />
              </tr>
            </thead>
            <tbody>
              {list.data.map((p) => (
                <tr key={p.id}>
                  <td className="font-mono text-xs">P{String(p.productNumber).padStart(6, '0')}</td>
                  <td>
                    <span className="font-medium">{productTitle(p)}</span>
                    {p.brandName ? <span className="block text-xs text-muted-foreground">{p.brandName}</span> : null}
                  </td>
                  <td>{labels.productCategory(p.category)}</td>
                  <td className="text-xs">
                    <PackLine packs={p.packs} />
                  </td>
                  <td>
                    <span className="flex flex-wrap gap-1">
                      <LifecycleBadge lifecycle={p.lifecycle} />
                      {p.demo ? <DemoBadge /> : null}
                    </span>
                  </td>
                  <td>
                    <Link to="/catalogue/$productId" params={{ productId: p.id }} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                      {t('common.open')}
                      <span className="sr-only"> {productTitle(p)}</span>
                      <ChevronRight aria-hidden className="size-4" />
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : null}
        {adding ? <AddProduct onDone={() => setAdding(false)} /> : null}
      </Section>
    </div>
  )
}

// ——— Details form (create and edit) ———

type DetailsDraft = Record<keyof ProductDetails, string>
const EMPTY_DETAILS: DetailsDraft = {
  genericName: '',
  brandName: '',
  strength: '',
  dosageForm: '',
  route: '',
  manufacturer: '',
  registrationReference: '',
  category: 'Medicine',
  storage: '',
  baseUnit: '',
}
const draftOf = (p: ProductDetails): DetailsDraft => ({
  genericName: p.genericName,
  brandName: p.brandName ?? '',
  strength: p.strength ?? '',
  dosageForm: p.dosageForm ?? '',
  route: p.route ?? '',
  manufacturer: p.manufacturer ?? '',
  registrationReference: p.registrationReference ?? '',
  category: p.category,
  storage: p.storage ?? '',
  baseUnit: p.baseUnit,
})
const detailsOf = (d: DetailsDraft): ProductDetails => {
  const opt = (v: string) => v.trim() || null
  return {
    genericName: d.genericName.trim(),
    brandName: opt(d.brandName),
    strength: opt(d.strength),
    dosageForm: opt(d.dosageForm),
    route: opt(d.route),
    manufacturer: opt(d.manufacturer),
    registrationReference: opt(d.registrationReference),
    category: d.category as ProductCategory,
    storage: opt(d.storage),
    baseUnit: d.baseUnit.trim(),
  }
}

/** Fixed once a product is approved (packages/rules CLINICAL_FIELDS; the database enforces it too). */
const CLINICAL: ReadonlyArray<keyof ProductDetails> = ['genericName', 'strength', 'dosageForm', 'route', 'baseUnit', 'registrationReference', 'manufacturer', 'category']
const MAX: Record<keyof ProductDetails, number> = {
  genericName: 120,
  brandName: 120,
  strength: 60,
  dosageForm: 60,
  route: 60,
  manufacturer: 120,
  registrationReference: 60,
  category: 30,
  storage: 120,
  baseUnit: 30,
}

function DetailsFields({ prefix, d, set, clinicalLocked }: { prefix: string; d: DetailsDraft; set: (k: keyof ProductDetails, v: string) => void; clinicalLocked: boolean }) {
  const t = useT()
  const labels = useLabels()
  const field = (k: Exclude<keyof ProductDetails, 'category'>, required = false) => (
    <Field
      key={k}
      id={`${prefix}-${k}`}
      label={required ? t(`catalogue.field.${k}`) : `${t(`catalogue.field.${k}`)} (${t('common.optional')})`}
      {...(k === 'baseUnit' ? { hint: t('catalogue.baseUnitHint') } : k === 'genericName' ? { hint: t('catalogue.genericNameHint') } : {})}
      required={required}
      maxLength={MAX[k]}
      disabled={clinicalLocked && CLINICAL.includes(k)}
      value={d[k]}
      onChange={(e) => set(k, e.target.value)}
    />
  )
  return (
    <>
      {field('genericName', true)}
      {field('brandName')}
      {field('strength')}
      {field('dosageForm')}
      {field('route')}
      {field('baseUnit', true)}
      <SelectField id={`${prefix}-category`} label={t('catalogue.field.category')} required disabled={clinicalLocked} value={d.category} onChange={(e) => set('category', e.target.value)}>
        {PRODUCT_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {labels.productCategory(c)}
          </option>
        ))}
      </SelectField>
      {field('manufacturer')}
      {field('registrationReference')}
      {field('storage')}
    </>
  )
}

// ——— Pack rows ———

type PackDraft = { code: string; label: string; factor: string; gtin: string }
const STARTER_PACKS: PackDraft[] = [{ code: '', label: '', factor: '1', gtin: '' }]
const packOf = (r: PackDraft): NewPack => ({ code: r.code.trim().toUpperCase(), label: r.label.trim(), factor: Number(r.factor), gtin: r.gtin === '' ? null : r.gtin })

/** The first problem with these packs, checked by the same rule the API uses (packProblems, gtinProblem). */
function packError(packs: NewPack[]): ApiError | null {
  const p = packProblems(packs)[0]
  if (p) return problemError(p.code)
  for (const k of packs) {
    const g = k.gtin === null ? null : gtinProblem(k.gtin)
    if (g) return problemError(g)
  }
  return null
}

function PackFields({ prefix, row, set, factorLocked }: { prefix: string; row: PackDraft; set: (r: PackDraft) => void; factorLocked?: boolean }) {
  const t = useT()
  return (
    <>
      <Field
        id={`${prefix}-code`}
        label={t('catalogue.pack.code')}
        hint={t('catalogue.pack.codeHint')}
        required
        pattern={PACK_CODE}
        maxLength={12}
        autoComplete="off"
        value={row.code}
        onChange={(e) => set({ ...row, code: e.target.value.toUpperCase() })}
      />
      <Field id={`${prefix}-label`} label={t('catalogue.pack.label')} required maxLength={60} value={row.label} onChange={(e) => set({ ...row, label: e.target.value })} />
      <Field
        id={`${prefix}-factor`}
        label={t('catalogue.pack.factor')}
        hint={t('catalogue.pack.factorHint')}
        type="number"
        required
        min={1}
        step={1}
        disabled={factorLocked}
        value={row.factor}
        onChange={(e) => set({ ...row, factor: e.target.value })}
      />
      <Field
        id={`${prefix}-gtin`}
        label={`${t('catalogue.pack.gtin')} (${t('common.optional')})`}
        hint={t('catalogue.pack.gtinHint')}
        inputMode="numeric"
        maxLength={14}
        autoComplete="off"
        value={row.gtin}
        onChange={(e) => set({ ...row, gtin: e.target.value })}
      />
    </>
  )
}

// ——— Create ———

function AddProduct({ onDone }: { onDone: () => void }) {
  const t = useT()
  const navigate = useNavigate()
  const [d, setD] = useState<DetailsDraft>(EMPTY_DETAILS)
  const [rows, setRows] = useState<PackDraft[]>(STARTER_PACKS)
  const packs = rows.map(packOf)
  const add = useChange(
    async () => {
      const problem = packError(packs)
      if (problem) throw problem
      return catalogue.create({ ...detailsOf(d), packs })
    },
    [CATALOGUE_LIST],
    (p) => void navigate({ to: '/catalogue/$productId', params: { productId: p.id } }),
  )
  const preview = packProblems(packs).length === 0
  return (
    <form className="mt-4 grid gap-4 rounded-lg border border-input p-4" onSubmit={onSubmit(() => add.mutate(undefined))}>
      <p className="text-sm">{t('catalogue.addNote')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <DetailsFields prefix="np" d={d} set={(k, v) => setD({ ...d, [k]: v })} clinicalLocked={false} />
      </div>
      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-semibold">{t('catalogue.packs')}</legend>
        <p className="text-xs text-muted-foreground">{t('catalogue.packsNote', { unit: d.baseUnit.trim() || t('catalogue.baseUnitFallback') })}</p>
        {rows.map((r, i) => (
          <div key={i} className="grid items-start gap-3 rounded-md border p-3 sm:grid-cols-[1fr_1.5fr_1fr_1.5fr_auto]">
            <PackFields prefix={`np-pack-${i}`} row={r} set={(next) => setRows(rows.map((x, j) => (j === i ? next : x)))} />
            <div className="self-start sm:pt-6">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={rows.length === 1}
                onClick={() => setRows(rows.filter((_, j) => j !== i))}
                aria-label={t('catalogue.pack.removeRow', { n: i + 1 })}
                title={t('catalogue.pack.removeRow', { n: i + 1 })}
              >
                <Trash2 aria-hidden />
              </Button>
            </div>
          </div>
        ))}
        <div>
          <Button type="button" size="sm" variant="outline" disabled={rows.length >= 8} onClick={() => setRows([...rows, { code: '', label: '', factor: '', gtin: '' }])}>
            <Plus aria-hidden />
            {t('catalogue.pack.addRow')}
          </Button>
        </div>
        <p className="text-sm" aria-live="polite">
          <span className="font-medium">{t('catalogue.packLine')}: </span>
          {preview ? <PackLine packs={packs} /> : <span className="text-muted-foreground">{t('catalogue.packLineIncomplete')}</span>}
        </p>
      </fieldset>
      <ErrorAlert error={add.error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={add.isPending}>
          {t('catalogue.add')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}

// ——— Product page ———

/** Names of staff, when the caller may see them (Owner, General Manager); otherwise "you" or a short id. */
export function useWho() {
  const t = useT()
  const me = useMe()
  const canSee = canSeeStaff(access(me))
  const staff = useQuery({ queryKey: PEOPLE_LIST, queryFn: people.list, enabled: canSee })
  const names = new Map((staff.data ?? []).map((u) => [u.id, u.fullName]))
  return (id: string | null) => (id === null ? '—' : id === me.user.id ? t('catalogue.you') : (names.get(id) ?? id.slice(0, 8)))
}

export function ProductDetail({ productId }: { productId: string }) {
  const t = useT()
  const product = useQuery({ queryKey: productKey(productId), queryFn: () => catalogue.get(productId) })
  if (product.isPending) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
  if (product.error) return <ErrorAlert error={product.error} />
  const p = product.data
  return (
    <div className="grid gap-5">
      <ProductHeader p={p} />
      <LifecycleSection p={p} />
      <RulesSection p={p} />
      <DetailsSection p={p} />
      <PacksSection p={p} />
      <PricesSection p={p} />
      <TaxSection p={p} />
    </div>
  )
}

function ProductHeader({ p }: { p: Product }) {
  const t = useT()
  return (
    <div>
      <Link to="/catalogue" className="text-sm font-medium text-primary hover:underline">
        ← {t('nav.catalogue')}
      </Link>
      <h2 className="mt-2 text-xl font-semibold">{productTitle(p)}</h2>
      <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span className="font-mono text-xs">P{String(p.productNumber).padStart(6, '0')}</span>
        {p.brandName ? <span>{p.brandName}</span> : null}
        <LifecycleBadge lifecycle={p.lifecycle} />
        {p.demo ? <DemoBadge /> : null}
      </p>
      {p.demo ? <p className="mt-2 text-xs text-muted-foreground">{t('catalogue.demoNote')}</p> : null}
    </div>
  )
}

const MOVE_LABEL: Record<string, string> = {
  'Draft>Reviewed': 'catalogue.move.review',
  'Reviewed>Draft': 'catalogue.move.sendBack',
  'Reviewed>Approved': 'catalogue.move.approve',
  'Approved>Active': 'catalogue.move.activate',
  'Active>Suspended': 'catalogue.move.suspend',
  'Suspended>Active': 'catalogue.move.reactivate',
}
const moveLabel = (from: ProductLifecycle, to: ProductLifecycle) => MOVE_LABEL[`${from}>${to}`] ?? (to === 'Withdrawn' ? 'catalogue.move.withdraw' : 'catalogue.move.other')
/** Moves that must say why (as the API's NEEDS_REASON). */
const NEEDS_REASON: ReadonlySet<ProductLifecycle> = new Set(['Draft', 'Suspended', 'Withdrawn'])

function LifecycleSection({ p }: { p: Product }) {
  const t = useT()
  const who = useWho()
  // The move names the revision the user had in front of them when they chose it, never a later refetch
  // (security review of PR B): the API then refuses it if the product changed meanwhile.
  const [opened, setOpened] = useState<{ to: ProductLifecycle; revision: number } | null>(null)
  const to = opened?.to ?? null
  const stale = opened !== null && opened.revision !== p.revision
  const [checked, setChecked] = useState(false)
  const move = useChange((b: { to: ProductLifecycle; revision: number; reason?: string }) => catalogue.move(p.id, b), productKeys(p.id), () => {
    setOpened(null)
    setChecked(false)
  })
  const sameReviewer = p.reviewedBy !== null && p.reviewedBy === p.approvedBy
  const history: Array<[string, string | null, string | null]> = [
    ['catalogue.history.created', p.createdBy, p.createdAt],
    ['catalogue.history.reviewed', p.reviewedBy, p.reviewedAt],
    ['catalogue.history.approved', p.approvedBy, p.approvedAt],
    ['catalogue.history.suspended', p.suspendedBy, p.suspendedAt],
  ]
  const choose = (next: ProductLifecycle) => {
    move.reset()
    setChecked(false)
    setOpened({ to: next, revision: p.revision })
  }
  return (
    <Section title={t('catalogue.lifecycleTitle')} intro={t('catalogue.lifecycleIntro')}>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
        {history
          .filter(([, , at]) => at !== null)
          .map(([key, by, at]) => (
            <div key={key} className="contents">
              <dt className="text-muted-foreground">{t(key)}</dt>
              <dd>
                {who(by)} · {darTime(at)}
                {key === 'catalogue.history.suspended' && p.suspendedAs ? (
                  <span className="text-muted-foreground"> ({t(p.suspendedAs === 'Pharmacist' ? 'catalogue.suspendedAsPharmacist' : 'catalogue.suspendedAsOwner')})</span>
                ) : null}
              </dd>
            </div>
          ))}
      </dl>
      {sameReviewer ? (
        <p className="mt-3">
          <Badge tone="warn">{t('catalogue.sameReviewer')}</Badge> <span className="text-xs text-muted-foreground">{t('catalogue.sameReviewerNote')}</span>
        </p>
      ) : null}
      {p.lifecycle !== 'Active' ? <p className="mt-3 text-sm">{t(`catalogue.state.${p.lifecycle}`)}</p> : null}
      {p.allowed.moves.length && to === null ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {p.allowed.moves.map((m) => (
            <Button key={m} size="sm" variant={m === 'Withdrawn' || m === 'Suspended' || m === 'Draft' ? 'outline' : 'default'} onClick={() => choose(m)}>
              {t(moveLabel(p.lifecycle, m))}
            </Button>
          ))}
        </div>
      ) : null}
      {to !== null && NEEDS_REASON.has(to) ? (
        <ReasonForm
          id="move-reason"
          label={t(moveLabel(p.lifecycle, to))}
          note={t(`catalogue.confirm.${to}`)}
          pending={move.isPending}
          error={stale ? CHANGED : move.error}
          onCancel={() => setOpened(null)}
          onConfirm={(reason) => move.mutate({ to, revision: opened!.revision, reason })}
        />
      ) : null}
      {to !== null && !NEEDS_REASON.has(to) ? (
        <form className="mt-3 grid gap-3 rounded-lg border border-input p-3" onSubmit={onSubmit(() => move.mutate({ to, revision: opened!.revision }))}>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            <span>{t(`catalogue.confirm.${to}`, { product: productTitle(p) })}</span>
          </label>
          <ErrorAlert error={stale ? CHANGED : move.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={!checked || stale || move.isPending}>
              {t(moveLabel(p.lifecycle, to))}
            </Button>
            <Button type="button" variant="outline" onClick={() => setOpened(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : null}
    </Section>
  )
}

function DetailsSection({ p }: { p: Product }) {
  const t = useT()
  const labels = useLabels()
  // What the form was opened from: only fields the user changed from it are sent (security review of PR B).
  const [base, setBase] = useState<{ details: ProductDetails; revision: number } | null>(null)
  const editing = base !== null
  const setEditing = (on: boolean) => setBase(on ? { details: detailsOf(draftOf(p)), revision: p.revision } : null)
  const stale = base !== null && base.revision !== p.revision
  const [d, setD] = useState<DetailsDraft>(() => draftOf(p))
  const save = useChange(
    () => {
      if (!base || stale) throw CHANGED
      const next = detailsOf(d)
      const before = base.details
      // Only what changed is sent: a frozen field left as it was is not a change.
      const change = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== before[k as keyof ProductDetails]))
      return catalogue.update(p.id, change)
    },
    productKeys(p.id),
    () => setEditing(false),
  )
  const rows: Array<[keyof ProductDetails, string | null]> = [
    ['genericName', p.genericName],
    ['brandName', p.brandName],
    ['strength', p.strength],
    ['dosageForm', p.dosageForm],
    ['route', p.route],
    ['baseUnit', p.baseUnit],
    ['category', labels.productCategory(p.category)],
    ['manufacturer', p.manufacturer],
    ['registrationReference', p.registrationReference],
    ['storage', p.storage],
  ]
  const frozen = !p.allowed.editClinical
  return (
    <Section
      title={t('catalogue.details')}
      {...(frozen && p.lifecycle !== 'Withdrawn' ? { intro: t('catalogue.frozenNote') } : {})}
      actions={
        p.allowed.edit && !editing ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              save.reset()
              setD(draftOf(p))
              setEditing(true)
            }}
          >
            {t('common.edit')}
          </Button>
        ) : null
      }
    >
      {editing ? (
        <form className="grid gap-3" onSubmit={onSubmit(() => save.mutate(undefined))}>
          {p.lifecycle === 'Reviewed' ? <Alert>{t('catalogue.editReviewedWarning')}</Alert> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <DetailsFields prefix="pd" d={d} set={(k, v) => setD({ ...d, [k]: v })} clinicalLocked={frozen} />
          </div>
          <ErrorAlert error={stale ? CHANGED : save.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={stale || save.isPending}>
              {t('common.save')}
            </Button>
            <Button type="button" variant="outline" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{t(`catalogue.field.${k}`)}</dt>
              <dd>{v ?? <span className="text-muted-foreground">—</span>}</dd>
            </div>
          ))}
        </dl>
      )}
    </Section>
  )
}

function PacksSection({ p }: { p: Product }) {
  const t = useT()
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [retiring, setRetiring] = useState<string | null>(null)
  const inUse = p.packs.filter((k) => k.retiredOn === null)
  const retired = p.packs.filter((k) => k.retiredOn !== null)
  const ladder = packLadder(inUse)
  const retire = useChange((b: { packId: string; reason: string }) => catalogue.retirePack(p.id, b.packId, b.reason), productKeys(p.id), () => setRetiring(null))
  const busy = adding || editing !== null || retiring !== null
  return (
    <Section
      title={t('catalogue.packs')}
      intro={t('catalogue.packsIntro', { unit: p.baseUnit })}
      actions={
        p.allowed.addPack && !busy ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('catalogue.pack.add')}
          </Button>
        ) : null
      }
    >
      <p className="mb-3 text-sm">
        <span className="font-medium">{t('catalogue.packLine')}: </span>
        <PackLine packs={inUse} />
      </p>
      {inUse.length === 0 ? <Empty /> : null}
      {inUse.length ? (
        <Table>
          <thead>
            <tr>
              <th>{t('catalogue.pack.code')}</th>
              <th>{t('catalogue.pack.label')}</th>
              <th>{t('catalogue.pack.factor')}</th>
              <th>{t('catalogue.pack.holds')}</th>
              <th>{t('catalogue.pack.gtin')}</th>
              <th>{t('catalogue.pack.internalCode')}</th>
              <th aria-hidden />
            </tr>
          </thead>
          <tbody>
            {ladder.map((s) => {
              const k = inUse.find((x) => x.code === s.code)!
              const inner = s.contains ? inUse.find((x) => x.code === s.contains!.code) : null
              return (
                <tr key={k.id}>
                  <td className="font-mono text-xs">{k.code}</td>
                  <td>{k.label}</td>
                  <td>
                    {k.factor} {p.baseUnit}
                  </td>
                  <td>{s.contains && inner ? `${s.contains.count} × ${inner.label}` : t('catalogue.pack.base')}</td>
                  <td className="font-mono text-xs">{k.gtin ?? <span className="font-sans text-muted-foreground">—</span>}</td>
                  <td className="font-mono text-xs">{k.internalCode}</td>
                  <td className="whitespace-nowrap">
                    {p.allowed.edit && !busy ? (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(k.id)}>
                          {t('common.edit')}
                          <span className="sr-only"> {k.label}</span>
                        </Button>
                        {k.factor !== 1 ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              retire.reset()
                              setRetiring(k.id)
                            }}
                          >
                            {t('catalogue.pack.retire')}
                            <span className="sr-only"> {k.label}</span>
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      ) : null}
      {editing ? <EditPack p={p} packId={editing} onDone={() => setEditing(null)} /> : null}
      {retiring ? (
        <ReasonForm
          id="retire-reason"
          label={t('catalogue.pack.retire')}
          note={t('catalogue.pack.retireNote', { pack: inUse.find((k) => k.id === retiring)?.label ?? '' })}
          pending={retire.isPending}
          error={retire.error}
          onCancel={() => setRetiring(null)}
          onConfirm={(reason) => retire.mutate({ packId: retiring, reason })}
        />
      ) : null}
      {adding ? <AddPack p={p} onDone={() => setAdding(false)} /> : null}
      {retired.length ? (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-muted-foreground">{t('catalogue.pack.retiredTitle', { count: retired.length })}</summary>
          <ul className="mt-2 grid gap-1">
            {retired.map((k) => (
              <li key={k.id}>
                <span className="font-mono text-xs">{k.internalCode}</span> · {k.label} · {k.factor} {p.baseUnit} · {t('catalogue.pack.retiredOn', { day: k.retiredOn })}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  )
}

function EditPack({ p, packId, onDone }: { p: Product; packId: string; onDone: () => void }) {
  const t = useT()
  // The pack and revision as they were when the editor opened: changes are measured against these,
  // so a refetch never makes the form resend an old GTIN or label (security review of PR B).
  const [opened] = useState(() => ({ pack: p.packs.find((k) => k.id === packId)!, revision: p.revision }))
  const pack = opened.pack
  const stillInUse = p.packs.some((k) => k.id === packId && k.retiredOn === null)
  const stale = !stillInUse || opened.revision !== p.revision
  const [row, setRow] = useState<PackDraft>({ code: pack.code, label: pack.label, factor: String(pack.factor), gtin: pack.gtin ?? '' })
  const save = useChange(
    async () => {
      if (stale) throw CHANGED
      const next = packOf(row)
      const others = p.packs.filter((k) => k.retiredOn === null && k.id !== pack.id)
      const problem = packError([...others.map((k) => ({ code: k.code, label: k.label, factor: k.factor, gtin: null })), next])
      if (problem) throw problem
      const change: { label?: string; gtin?: string | null; factor?: number } = {}
      if (next.label !== pack.label) change.label = next.label
      if (next.gtin !== pack.gtin) change.gtin = next.gtin
      if (next.factor !== pack.factor) change.factor = next.factor
      return catalogue.updatePack(p.id, pack.id, change)
    },
    productKeys(p.id),
    onDone,
  )
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => save.mutate(undefined))}>
      <p className="text-sm sm:col-span-2">{t('catalogue.pack.editNote', { pack: pack.label })}</p>
      {p.lifecycle === 'Reviewed' ? <Alert className="sm:col-span-2">{t('catalogue.editReviewedWarning')}</Alert> : null}
      <PackFields prefix="ep" row={row} set={(r) => setRow({ ...r, code: pack.code })} factorLocked={!p.allowed.editClinical} />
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

function AddPack({ p, onDone }: { p: Product; onDone: () => void }) {
  const t = useT()
  const [row, setRow] = useState<PackDraft>({ code: '', label: '', factor: '', gtin: '' })
  const add = useChange(
    async () => {
      const next = packOf(row)
      const inUse = p.packs.filter((k) => k.retiredOn === null)
      const problem = packError([...inUse.map((k) => ({ code: k.code, label: k.label, factor: k.factor, gtin: null })), next])
      if (problem) throw problem
      return catalogue.addPack(p.id, next)
    },
    productKeys(p.id),
    onDone,
  )
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => add.mutate(undefined))}>
      <p className="text-sm sm:col-span-2">{t('catalogue.pack.addNote', { unit: p.baseUnit })}</p>
      <PackFields prefix="ap" row={row} set={setRow} />
      <div className="sm:col-span-2">
        <ErrorAlert error={add.error} />
      </div>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={add.isPending}>
          {t('catalogue.pack.add')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}
