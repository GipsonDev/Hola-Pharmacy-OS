import { assortmentProblems, canCancelPrice, resolvePrice, type AssortmentLevels } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, ReasonForm, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { useT } from '../i18n/index.ts'
import { ApiError } from '../lib/api.ts'
import { darTime } from '../lib/labels.ts'
import {
  ASSORTMENTS,
  assortmentKey,
  catalogue,
  pricesKey,
  productTitle,
  tzs,
  type AssortmentList,
  type AssortmentRow,
} from '../lib/catalogue.ts'
import type { Premises } from '../lib/org.ts'
import { DemoBadge, LifecycleBadge, problemError, useWho } from './catalogue.tsx'
import { CancelPrice, priceOf, PriceFields, usePriceText, type PriceDraft } from './prices.tsx'
import { dayText } from './rule-versions.tsx'

/**
 * A premises' range and prices (Phase 2 Step 2.3; decided 8 Dec 2026): the products it sells, their stock
 * levels, and today's price of each pack. A product not in the range is not sold here, and a pack without
 * a price is not sold. The Owner, or the premises' General Manager, manages both; the API decides
 * (`allowed`) and refuses anything else. A prescription or controlled medicine also waits for the pharmacist in
 * charge there to authorize it (Step 2.3 PR C, V2.1 §17, AC-31, provisional).
 */

/** The range entry changed (another user, another tab) while a form was open: check it again first. */
const CHANGED = new ApiError(409, 'assortment_changed', '')

type Panel = { kind: 'levels' | 'active' | 'price' | 'authorize' | 'decline' | 'withdraw'; productId: string; revision: number }

export function RangeSection({ premises }: { premises: Premises }) {
  const t = useT()
  const list = useQuery({ queryKey: assortmentKey(premises.id), queryFn: () => catalogue.assortment(premises.id) })
  const [adding, setAdding] = useState(false)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [filter, setFilter] = useState('')
  const data = list.data
  const needle = filter.trim().toLowerCase()
  const rows = (data?.rows ?? []).filter(
    (r) => !needle || [productTitle(r.product), r.product.brandName ?? '', `P${String(r.product.productNumber).padStart(6, '0')}`].some((s) => s.toLowerCase().includes(needle)),
  )
  const row = panel ? data?.rows.find((r) => r.productId === panel.productId) : undefined
  const open = (kind: Panel['kind'], r: AssortmentRow) => setPanel({ kind, productId: r.productId, revision: r.revision })
  const busy = adding || panel !== null
  return (
    <Section
      title={t('range.title')}
      intro={t('range.intro')}
      actions={
        data?.allowed.manage && !busy ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('range.add')}
          </Button>
        ) : null
      }
    >
      {list.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      <ErrorAlert error={list.error} />
      {data ? (
        <>
          {adding ? <AddToRange list={data} onDone={() => setAdding(false)} /> : null}
          {data.rows.length > 0 ? (
            <div className="mb-3 max-w-sm">
              <Field id={`range-filter-${premises.id}`} label={t('range.filter')} maxLength={60} value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
          ) : null}
          {rows.length === 0 ? <Empty /> : null}
          {rows.length ? (
            <Table>
              <thead>
                <tr>
                  <th>{t('range.product')}</th>
                  <th>{t('range.levels')}</th>
                  <th>{t('range.price')}</th>
                  <th>{t('range.status')}</th>
                  <th aria-hidden />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <RangeRow key={r.id} r={r} list={data} actions={!busy} open={open} />
                ))}
              </tbody>
            </Table>
          ) : null}
          {panel && row ? (
            panel.kind === 'levels' ? (
              <EditLevels list={data} r={row} revision={panel.revision} onDone={() => setPanel(null)} />
            ) : panel.kind === 'active' ? (
              <ToggleActive list={data} r={row} revision={panel.revision} onDone={() => setPanel(null)} />
            ) : panel.kind === 'authorize' ? (
              <AuthorizeInRange list={data} r={row} revision={panel.revision} onDone={() => setPanel(null)} />
            ) : panel.kind === 'decline' ? (
              <DeclineInRange list={data} r={row} revision={panel.revision} onDone={() => setPanel(null)} />
            ) : panel.kind === 'withdraw' ? (
              <WithdrawInRange list={data} r={row} revision={panel.revision} onDone={() => setPanel(null)} />
            ) : (
              <PremisesPrice list={data} r={row} onDone={() => setPanel(null)} />
            )
          ) : null}
        </>
      ) : null}
    </Section>
  )
}

function RangeRow({ r, list, actions, open }: { r: AssortmentRow; list: AssortmentList; actions: boolean; open: (kind: Panel['kind'], r: AssortmentRow) => void }) {
  const t = useT()
  const who = useWho()
  const title = productTitle(r.product)
  const set = (v: number | null) => (v === null ? t('range.notSet') : String(v))
  // A prescription or controlled medicine not yet authorized here, under the rule version that applies, by the
  // pharmacist in charge (AC-31). The API decides; a new approved version means waiting again.
  const awaiting = r.awaitingAuthorization
  const authorized = r.active && r.authorizedBy !== null
  const hasLevels = r.minQty !== null || r.reorderPoint !== null || r.maxQty !== null
  return (
    <tr>
      <td>
        <Link to="/catalogue/$productId" params={{ productId: r.productId }} className="font-medium text-primary hover:underline">
          {title}
        </Link>
        {r.product.brandName ? <span className="block text-xs text-muted-foreground">{r.product.brandName}</span> : null}
        <span className="mt-1 flex flex-wrap gap-1">
          {r.product.lifecycle !== 'Active' ? <LifecycleBadge lifecycle={r.product.lifecycle} /> : null}
          {r.product.demo ? <DemoBadge /> : null}
        </span>
        {r.warning && r.active ? (
          <span className="mt-1 block text-xs">
            <Badge tone="warn">{t(`range.warning.${r.warning}`)}</Badge>
          </span>
        ) : null}
      </td>
      <td className="text-xs">
        {hasLevels ? t('range.levelsLine', { min: set(r.minQty), reorder: set(r.reorderPoint), max: set(r.maxQty), unit: r.product.baseUnit }) : t('range.notSet')}
      </td>
      <td className="text-xs">
        <ul className="grid gap-0.5">
          {r.packs.map((k) => {
            const now = resolvePrice(list.prices, { packId: k.id, premisesId: list.premises.id, day: list.today })
            return (
              <li key={k.id}>
                <span className="font-medium">{k.label}:</span>{' '}
                {now ? (
                  <>
                    {tzs(now.priceTzs)} <span className="text-muted-foreground">({t(`range.source.${now.source}`)})</span>
                  </>
                ) : (
                  <Badge tone="bad">{t('range.noPrice')}</Badge>
                )}
              </li>
            )
          })}
        </ul>
      </td>
      <td>
        {/* In range only allows a sale; green only when nothing known stops it (compliance review of PR B). */}
        <Badge tone={r.active && r.product.lifecycle === 'Active' && r.warning === null && !awaiting ? 'good' : 'neutral'}>{t(r.active ? 'range.stocked' : 'range.notStocked')}</Badge>
        {awaiting ? (
          <span className="mt-1 block">
            <Badge tone="warn">{t('range.awaiting')}</Badge>
          </span>
        ) : null}
        {authorized ? (
          <span className="mt-1 block text-xs text-muted-foreground">
            {/* Waiting again under a newer rule version: the earlier authorization no longer covers the sale (compliance review). */}
            {t(awaiting ? 'range.previouslyAuthorizedBy' : 'range.authorizedBy', { who: who(r.authorizedBy!), when: darTime(r.authorizedAt), version: r.authorizedRuleVersion ?? '' })}
          </span>
        ) : null}
      </td>
      <td>
        {actions ? (
          <div className="flex flex-col items-start gap-1" aria-label={title} role="group">
            {list.allowed.manage ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => open('levels', r)}>
                  {t('range.editLevels')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => open('active', r)}>
                  {t(r.active ? 'range.stop' : 'range.start')}
                </Button>
              </>
            ) : null}
            {list.allowed.authorize && awaiting ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => open('authorize', r)}>
                  {t('range.authorize')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => open('decline', r)}>
                  {t('range.decline')}
                </Button>
              </>
            ) : null}
            {list.allowed.authorize && authorized && !awaiting ? (
              <Button size="sm" variant="ghost" onClick={() => open('withdraw', r)}>
                {t('range.withdraw')}
              </Button>
            ) : null}
            {list.allowed.prices && r.packs.length && r.product.lifecycle !== 'Withdrawn' ? (
              <Button size="sm" variant="ghost" onClick={() => open('price', r)}>
                {t('range.setPrice')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </td>
    </tr>
  )
}

// ——— Stock levels ———

type LevelsDraft = { min: string; reorder: string; max: string }
const draftOf = (l: AssortmentLevels): LevelsDraft => ({ min: l.minQty?.toString() ?? '', reorder: l.reorderPoint?.toString() ?? '', max: l.maxQty?.toString() ?? '' })
const num = (s: string) => (s.trim() === '' ? null : Number(s.trim()))
/** The levels to send, checked first by the rule the API uses (assortmentProblems). */
function levelsOf(d: LevelsDraft): AssortmentLevels {
  const l = { minQty: num(d.min), reorderPoint: num(d.reorder), maxQty: num(d.max) }
  const problem = assortmentProblems(l)[0]
  if (problem) throw problemError(problem)
  return l
}

function LevelFields({ prefix, d, set, unit }: { prefix: string; d: LevelsDraft; set: (d: LevelsDraft) => void; unit: string }) {
  const t = useT()
  const hint = t('range.field.hint', { unit })
  const field = (k: keyof LevelsDraft, label: string) => (
    <Field
      id={`${prefix}-${k}`}
      label={`${t(label)} (${t('common.optional')})`}
      hint={hint}
      type="number"
      inputMode="numeric"
      min={0}
      step={1}
      value={d[k]}
      onChange={(e) => set({ ...d, [k]: e.target.value })}
    />
  )
  return (
    <>
      {field('min', 'range.field.min')}
      {field('reorder', 'range.field.reorder')}
      {field('max', 'range.field.max')}
    </>
  )
}

function EditLevels({ list, r, revision, onDone }: { list: AssortmentList; r: AssortmentRow; revision: number; onDone: () => void }) {
  const t = useT()
  const [d, setD] = useState<LevelsDraft>(() => draftOf(r))
  const stale = r.revision !== revision
  const save = useChange(
    async () => {
      if (stale) throw CHANGED
      const next = levelsOf(d)
      // Only what changed is sent, naming the revision the form was opened from.
      const change = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== r[k as keyof AssortmentLevels])) as Partial<AssortmentLevels>
      return catalogue.updateAssortment(list.premises.id, r.productId, { ...change, revision })
    },
    [ASSORTMENTS],
    onDone,
  )
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-3" onSubmit={onSubmit(() => save.mutate(undefined))}>
      <p className="text-sm sm:col-span-3">{t('range.levelsNote', { product: productTitle(r.product), unit: r.product.baseUnit })}</p>
      <LevelFields prefix={`lv-${r.id}`} d={d} set={setD} unit={r.product.baseUnit} />
      <div className="sm:col-span-3">
        <ErrorAlert error={stale ? CHANGED : save.error} />
      </div>
      <div className="flex gap-2 sm:col-span-3">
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

function ToggleActive({ list, r, revision, onDone }: { list: AssortmentList; r: AssortmentRow; revision: number; onDone: () => void }) {
  const t = useT()
  const stale = r.revision !== revision
  // The change is what the user saw when they chose it: stop if it was sold here, start if it was not.
  const [to] = useState(() => !r.active)
  const save = useChange(
    async () => {
      if (stale) throw CHANGED
      return catalogue.updateAssortment(list.premises.id, r.productId, { active: to, revision })
    },
    [ASSORTMENTS],
    onDone,
  )
  const label = t(to ? 'range.start' : 'range.stop')
  return (
    <div className="mt-3 grid gap-3 rounded-lg border border-input p-3">
      <p className="text-sm">{t(to ? 'range.startNote' : 'range.stopNote', { product: productTitle(r.product), premises: list.premises.name })}</p>
      <ErrorAlert error={stale ? CHANGED : save.error} />
      <div className="flex gap-2">
        <Button type="button" disabled={stale || save.isPending} onClick={() => save.mutate(undefined)}>
          {label}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  )
}

// ——— The pharmacist in charge authorizes, declines or withdraws (AC-31) ———

function AuthorizeInRange({ list, r, revision, onDone }: { list: AssortmentList; r: AssortmentRow; revision: number; onDone: () => void }) {
  const t = useT()
  const [checked, setChecked] = useState(false)
  const stale = r.revision !== revision
  // The attestation names the rule version it is given under; it is recorded with the authorization.
  const target = r.authorizationTarget
  const save = useChange(
    async () => {
      if (stale) throw CHANGED
      return catalogue.authorizeInRange(list.premises.id, r.productId, { revision, attested: true })
    },
    [ASSORTMENTS],
    onDone,
  )
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3" onSubmit={onSubmit(() => save.mutate(undefined))}>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        <span>
          {t('range.authorizeNote', {
            product: productTitle(r.product),
            premises: list.premises.name,
            version: target?.version ?? '',
            requires: t(target?.controlled ? 'range.requires.controlled' : 'range.requires.prescription'),
          })}
        </span>
      </label>
      <ErrorAlert error={stale ? CHANGED : save.error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={!checked || stale || save.isPending}>
          {t('range.authorize')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}

function DeclineInRange({ list, r, revision, onDone }: { list: AssortmentList; r: AssortmentRow; revision: number; onDone: () => void }) {
  const t = useT()
  const stale = r.revision !== revision
  const save = useChange(
    async (reason: string) => {
      if (stale) throw CHANGED
      return catalogue.declineInRange(list.premises.id, r.productId, { revision, reason })
    },
    [ASSORTMENTS],
    onDone,
  )
  return (
    <ReasonForm
      id={`range-decline-${r.id}`}
      label={t('range.decline')}
      note={t('range.declineNote', { product: productTitle(r.product), premises: list.premises.name })}
      pending={save.isPending}
      disabled={stale}
      error={stale ? CHANGED : save.error}
      onCancel={onDone}
      onConfirm={(reason) => save.mutate(reason)}
    />
  )
}

function WithdrawInRange({ list, r, revision, onDone }: { list: AssortmentList; r: AssortmentRow; revision: number; onDone: () => void }) {
  const t = useT()
  const stale = r.revision !== revision
  const save = useChange(
    async (reason: string) => {
      if (stale) throw CHANGED
      return catalogue.withdrawInRange(list.premises.id, r.productId, { revision, reason })
    },
    [ASSORTMENTS],
    onDone,
  )
  return (
    <ReasonForm
      id={`range-withdraw-${r.id}`}
      label={t('range.withdraw')}
      note={t('range.withdrawNote', { product: productTitle(r.product), premises: list.premises.name })}
      pending={save.isPending}
      disabled={stale}
      error={stale ? CHANGED : save.error}
      onCancel={onDone}
      onConfirm={(reason) => save.mutate(reason)}
    />
  )
}

// ——— A premises' own price ———

function PremisesPrice({ list, r, onDone }: { list: AssortmentList; r: AssortmentRow; onDone: () => void }) {
  const t = useT()
  const priceText = usePriceText()
  const [d, setD] = useState<PriceDraft>({ packId: r.packs[0]?.id ?? '', price: '', from: list.today, reason: '' })
  const [follows, setFollows] = useState(false)
  const [cancelling, setCancelling] = useState<string | null>(null)
  const add = useChange(
    async () => catalogue.addPrice(r.productId, priceOf(d, list.premises.id, list.today, follows)),
    [ASSORTMENTS, pricesKey(r.productId)],
    onDone,
  )
  const packIds = new Set(r.packs.map((k) => k.id))
  const scheduled = list.prices.filter((e) => e.premisesId === list.premises.id && packIds.has(e.packId) && canCancelPrice(e, list.today))
  const packLabel = (id: string) => r.packs.find((k) => k.id === id)?.label ?? '—'
  const target = scheduled.find((e) => e.id === cancelling)
  return (
    <div className="mt-3 grid gap-3 rounded-lg border border-input p-3">
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={onSubmit(() => add.mutate(undefined))}>
        <p className="text-sm sm:col-span-2">{t('range.priceNote', { product: productTitle(r.product) })}</p>
        <fieldset className="grid gap-1 sm:col-span-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name={`price-kind-${r.id}`} checked={!follows} onChange={() => setFollows(false)} />
            {t('range.own')}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name={`price-kind-${r.id}`} checked={follows} onChange={() => setFollows(true)} />
            {t('range.followOrg')}
          </label>
        </fieldset>
        <PriceFields prefix={`pp-${r.id}`} d={d} set={setD} packs={r.packs} today={list.today} withPrice={!follows} />
        <div className="sm:col-span-2">
          <ErrorAlert error={add.error} />
        </div>
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" disabled={add.isPending}>
            {t('catalogue.prices.save')}
          </Button>
          <Button type="button" variant="outline" onClick={onDone}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
      {scheduled.length ? (
        <div>
          <h3 className="mb-1 text-sm font-semibold">{t('range.scheduled')}</h3>
          <ul className="grid gap-1 text-sm">
            {scheduled.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {packLabel(e.packId)}: {priceText(e)} · {dayText(e.effectiveFrom)}
                </span>
                {cancelling === null ? (
                  <Button size="sm" variant="ghost" onClick={() => setCancelling(e.id)}>
                    {t('catalogue.prices.cancel')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {target ? <CancelPrice productId={r.productId} e={target} packLabel={packLabel(target.packId)} onDone={() => setCancelling(null)} /> : null}
        </div>
      ) : null}
    </div>
  )
}

// ——— Add a product ———

function AddToRange({ list, onDone }: { list: AssortmentList; onDone: () => void }) {
  const t = useT()
  const [q, setQ] = useState('')
  const [search, setSearch] = useState<string | null>(null)
  const found = useQuery({ queryKey: ['catalogue', 'range-search', search], queryFn: () => catalogue.list(search ?? '', ''), enabled: search !== null })
  const inRange = new Set(list.rows.map((r) => r.productId))
  const choices = (found.data ?? []).filter((p) => p.lifecycle !== 'Withdrawn' && !inRange.has(p.id))
  const [productId, setProductId] = useState('')
  // The first match until the user picks; a picked product that drops out is never swapped for another (security review of PR B).
  const picked = productId === '' ? choices[0] : choices.find((p) => p.id === productId)
  const gone = productId !== '' && picked === undefined
  const [d, setD] = useState<LevelsDraft>({ min: '', reorder: '', max: '' })
  const add = useChange(
    async () => {
      if (!picked) throw problemError('assortment_exists')
      return catalogue.addToAssortment(list.premises.id, { productId: picked.id, ...levelsOf(d) })
    },
    [ASSORTMENTS],
    onDone,
  )
  return (
    <div className="mb-4 grid gap-3 rounded-lg border border-input p-3">
      <p className="text-sm">{t('range.addNote')}</p>
      <form
        role="search"
        className="grid gap-3 sm:grid-cols-[1fr_auto]"
        onSubmit={onSubmit(() => {
          setProductId('')
          setSearch(q.trim())
        })}
      >
        <Field id="range-q" label={t('range.search')} hint={t('range.searchHint')} maxLength={60} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="self-start sm:pt-6">
          <Button type="submit" variant="outline">
            {t('range.find')}
          </Button>
        </div>
      </form>
      {found.isFetching ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      <ErrorAlert error={found.error} />
      {found.data && (choices.length === 0 || gone) ? <p className="text-sm text-muted-foreground">{t('range.pickNone')}</p> : null}
      {picked ? (
        <form className="grid gap-3 sm:grid-cols-3" onSubmit={onSubmit(() => add.mutate(undefined))}>
          <SelectField id="range-pick" className="sm:col-span-3" label={t('range.pick')} value={picked.id} onChange={(e) => setProductId(e.target.value)}>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {productTitle(p)}
                {p.brandName ? ` (${p.brandName})` : ''}
              </option>
            ))}
          </SelectField>
          <LevelFields prefix="range-new" d={d} set={setD} unit={picked.baseUnit} />
          <div className="sm:col-span-3">
            <ErrorAlert error={add.error} />
          </div>
          <div className="flex gap-2 sm:col-span-3">
            <Button type="submit" disabled={add.isPending}>
              {t('range.add')}
            </Button>
            <Button type="button" variant="outline" onClick={onDone}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <div>
          <Button type="button" variant="outline" onClick={onDone}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </div>
  )
}
