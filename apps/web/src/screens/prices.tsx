import { TAX_CODES, type TaxCode } from '@hola/domain'
import { canCancelPrice, canManagePrices, organizationPrice, priceEntryState, priceProblems, type PriceEntryState } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { useT } from '../i18n/index.ts'
import { ApiError, fetchPremises } from '../lib/api.ts'
import { ASSORTMENTS, catalogue, pricesKey, productKeys, tzs, type NewPrice, type PriceEntryView, type Product } from '../lib/catalogue.ts'
import { darTime, useLabels } from '../lib/labels.ts'
import { access, useMe } from '../lib/premises.tsx'
import { problemError, useWho } from './catalogue.tsx'
import { dayText } from './rule-versions.tsx'

/**
 * A product's tax code and prices (Phase 2 Step 2.3; ADR 0008; decided 8 Dec 2026). Tax codes and the
 * organization price list are the Owner's; a premises' own prices are set on that premises' page. The API
 * decides who may do what and refuses anything else; these screens only offer what it allows.
 */

/** The product changed (another user, another tab) while a form was open: check it again first. */
const CHANGED = new ApiError(409, 'product_changed', '')

const STATE_TONE: Record<PriceEntryState, 'good' | 'warn' | 'neutral' | 'bad'> = { current: 'good', scheduled: 'warn', replaced: 'neutral', cancelled: 'bad' }

// ——— Tax code ———

export function TaxSection({ p }: { p: Product }) {
  const t = useT()
  const labels = useLabels()
  const who = useWho()
  const [opened, setOpened] = useState<{ revision: number } | null>(null)
  const [code, setCode] = useState<TaxCode>(p.taxCode)
  const [confirmed, setConfirmed] = useState(false)
  const stale = opened !== null && opened.revision !== p.revision
  const save = useChange(
    () => {
      if (!opened || stale) return Promise.reject(CHANGED)
      return catalogue.setTaxCode(p.id, { taxCode: code, confirmed, revision: opened.revision })
    },
    [...productKeys(p.id), ASSORTMENTS],
    () => setOpened(null),
  )
  const isConfirmed = p.taxCodeConfirmedBy !== null
  return (
    <Section
      title={t('catalogue.tax.title')}
      intro={t('catalogue.tax.intro')}
      actions={
        p.allowed.setTaxCode && opened === null ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              save.reset()
              setCode(p.taxCode)
              setConfirmed(isConfirmed)
              setOpened({ revision: p.revision })
            }}
          >
            {t('catalogue.tax.change')}
          </Button>
        ) : null
      }
    >
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{labels.taxCode(p.taxCode)}</span>
        <Badge tone={isConfirmed ? 'good' : 'warn'}>{t(isConfirmed ? 'catalogue.tax.confirmed' : 'catalogue.tax.provisional')}</Badge>
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {isConfirmed ? t('catalogue.tax.confirmedBy', { who: who(p.taxCodeConfirmedBy), when: darTime(p.taxCodeConfirmedAt) }) : t('catalogue.tax.provisionalNote')}
      </p>
      {opened !== null ? (
        <form className="mt-3 grid gap-3 rounded-lg border border-input p-3" onSubmit={onSubmit(() => save.mutate(undefined))}>
          <SelectField id="tax-code" label={t('catalogue.tax.field')} value={code} onChange={(e) => {
              // A different code is confirmed only by a deliberate tick for that code (security review of PR B).
              setCode(e.target.value as TaxCode)
              setConfirmed(false)
            }}>
            {TAX_CODES.map((c) => (
              <option key={c} value={c}>
                {labels.taxCode(c)}
              </option>
            ))}
          </SelectField>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>{t('catalogue.tax.confirm')}</span>
          </label>
          {code !== p.taxCode && !confirmed ? <p className="text-xs text-muted-foreground">{t('catalogue.tax.changeNote')}</p> : null}
          <ErrorAlert error={stale ? CHANGED : save.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={stale || save.isPending}>
              {t('common.save')}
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

// ——— Price form (organization price here; a premises' own price on its page) ———

export type PriceDraft = { packId: string; price: string; from: string; reason: string }

/** The entry to send, checked first by the rule the API uses (priceProblems). */
export function priceOf(d: PriceDraft, premisesId: string | null, today: string, followsOrganization = false): NewPrice {
  const raw = d.price.trim()
  const priceTzs = followsOrganization ? null : raw === '' ? 0 : Number(raw)
  if (priceTzs !== null) {
    const problem = priceProblems({ priceTzs, effectiveFrom: d.from }, today)[0]
    if (problem) throw problemError(problem)
  } else if (d.from < today) {
    throw problemError('price_effective_from_past')
  }
  return { packId: d.packId, premisesId, priceTzs, followsOrganization, effectiveFrom: d.from, reason: d.reason.trim() || null }
}

export function PriceFields({
  prefix,
  d,
  set,
  packs,
  today,
  withPrice = true,
}: {
  prefix: string
  d: PriceDraft
  set: (d: PriceDraft) => void
  packs: ReadonlyArray<{ id: string; label: string }>
  today: string
  withPrice?: boolean
}) {
  const t = useT()
  return (
    <>
      <SelectField id={`${prefix}-pack`} label={t('catalogue.prices.field.pack')} required value={d.packId} onChange={(e) => set({ ...d, packId: e.target.value })}>
        {packs.map((k) => (
          <option key={k.id} value={k.id}>
            {k.label}
          </option>
        ))}
      </SelectField>
      {withPrice ? (
        <Field
          id={`${prefix}-price`}
          label={t('catalogue.prices.field.price')}
          hint={t('catalogue.prices.field.priceHint')}
          type="number"
          inputMode="numeric"
          required
          min={1}
          step={1}
          value={d.price}
          onChange={(e) => set({ ...d, price: e.target.value })}
        />
      ) : null}
      <Field
        id={`${prefix}-from`}
        type="date"
        label={t('catalogue.prices.field.from')}
        hint={t('catalogue.prices.field.fromHint')}
        required
        min={today}
        value={d.from}
        onChange={(e) => set({ ...d, from: e.target.value })}
      />
      <Field
        id={`${prefix}-reason`}
        label={`${t('catalogue.prices.field.reason')} (${t('common.optional')})`}
        hint={t('catalogue.prices.field.reasonHint')}
        maxLength={200}
        value={d.reason}
        onChange={(e) => set({ ...d, reason: e.target.value })}
      />
    </>
  )
}

/** "TZS 8,000", or the words for an entry that sends a premises back to the organization price. */
export function usePriceText() {
  const t = useT()
  return (e: Pick<PriceEntryView, 'priceTzs' | 'followsOrganization'>) => (e.followsOrganization || e.priceTzs === null ? t('catalogue.prices.follows') : tzs(e.priceTzs))
}

/** Asks before cancelling a price that has not started yet. */
export function CancelPrice({ productId, e, packLabel, onDone }: { productId: string; e: PriceEntryView; packLabel: string; onDone: () => void }) {
  const t = useT()
  const priceText = usePriceText()
  const cancel = useChange(() => catalogue.cancelPrice(productId, e.id), [pricesKey(productId), ASSORTMENTS], onDone)
  return (
    <div className="mt-3 grid gap-3 rounded-lg border border-input p-3">
      <p className="text-sm">{t('catalogue.prices.cancelNote', { price: priceText(e), pack: packLabel, from: dayText(e.effectiveFrom) })}</p>
      <ErrorAlert error={cancel.error} />
      <div className="flex gap-2">
        <Button type="button" disabled={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
          {t('catalogue.prices.cancel')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('catalogue.prices.keep')}
        </Button>
      </div>
    </div>
  )
}

// ——— Prices on the product page ———

export function PricesSection({ p }: { p: Product }) {
  const t = useT()
  const who = useWho()
  const me = useMe()
  const priceText = usePriceText()
  const list = useQuery({ queryKey: pricesKey(p.id), queryFn: () => catalogue.prices(p.id) })
  const places = useQuery({ queryKey: ['premises', 'mine'], queryFn: fetchPremises })
  const [adding, setAdding] = useState(false)
  const [cancelling, setCancelling] = useState<string | null>(null)
  const data = list.data
  const inUse = p.packs.filter((k) => k.retiredOn === null).sort((a, b) => b.factor - a.factor)
  const packLabel = (id: string) => p.packs.find((k) => k.id === id)?.label ?? '—'
  const where = (premisesId: string | null) => {
    if (premisesId === null) return t('catalogue.prices.organization')
    const s = places.data?.find((x) => x.id === premisesId)
    return s ? `${s.code} · ${s.name}` : premisesId.slice(0, 8)
  }
  const mayCancel = (e: PriceEntryView) => data !== undefined && canCancelPrice(e, data.today) && canManagePrices(access(me), e.premisesId)
  // Newest first: what changes next and what applies now are at the top.
  const history = [...(data?.entries ?? [])].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.createdAt.localeCompare(a.createdAt))
  const target = history.find((e) => e.id === cancelling)
  const live = p.lifecycle !== 'Withdrawn'
  return (
    <Section
      title={t('catalogue.prices.title')}
      intro={t('catalogue.prices.intro')}
      actions={
        data?.allowed.organization && live && inUse.length && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('catalogue.prices.add')}
          </Button>
        ) : null
      }
    >
      {list.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      <ErrorAlert error={list.error} />
      {data ? (
        <>
          <h3 className="mb-1 text-sm font-semibold">{t('catalogue.prices.today')}</h3>
          <ul className="mb-4 grid gap-1 text-sm">
            {inUse.map((k) => {
              const now = organizationPrice(data.entries, { packId: k.id, day: data.today })
              return (
                <li key={k.id}>
                  <span className="font-medium">{k.label}:</span> {now ? tzs(now.priceTzs) : <span className="text-muted-foreground">{t('catalogue.prices.none')}</span>}
                </li>
              )
            })}
          </ul>
          {adding ? <AddOrganizationPrice p={p} today={data.today} onDone={() => setAdding(false)} /> : null}
          <h3 className="mb-1 mt-2 text-sm font-semibold">{t('catalogue.prices.history')}</h3>
          {history.length === 0 ? <Empty /> : null}
          {history.length ? (
            <Table>
              <thead>
                <tr>
                  <th>{t('catalogue.prices.pack')}</th>
                  <th>{t('catalogue.prices.where')}</th>
                  <th>{t('catalogue.prices.price')}</th>
                  <th>{t('catalogue.prices.from')}</th>
                  <th>{t('catalogue.prices.state')}</th>
                  <th>{t('catalogue.prices.setBy')}</th>
                  <th aria-hidden />
                </tr>
              </thead>
              <tbody>
                {history.map((e) => {
                  const state = priceEntryState(data.entries, e, data.today)
                  return (
                    <tr key={e.id}>
                      <td>{packLabel(e.packId)}</td>
                      <td>{where(e.premisesId)}</td>
                      <td>{priceText(e)}</td>
                      <td>{dayText(e.effectiveFrom)}</td>
                      <td>
                        <Badge tone={STATE_TONE[state]}>{t(`catalogue.prices.states.${state}`)}</Badge>
                      </td>
                      <td className="text-xs">
                        {who(e.createdBy)} · {darTime(e.createdAt)}
                        {e.reason ? <span className="block text-muted-foreground">{e.reason}</span> : null}
                      </td>
                      <td>
                        {mayCancel(e) && cancelling === null ? (
                          <Button size="sm" variant="ghost" onClick={() => setCancelling(e.id)}>
                            {t('catalogue.prices.cancel')}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </Table>
          ) : null}
          {target ? <CancelPrice productId={p.id} e={target} packLabel={packLabel(target.packId)} onDone={() => setCancelling(null)} /> : null}
        </>
      ) : null}
    </Section>
  )
}

function AddOrganizationPrice({ p, today, onDone }: { p: Product; today: string; onDone: () => void }) {
  const t = useT()
  const packs = p.packs.filter((k) => k.retiredOn === null).sort((a, b) => b.factor - a.factor)
  const [d, setD] = useState<PriceDraft>({ packId: packs[0]?.id ?? '', price: '', from: today, reason: '' })
  const add = useChange(async () => catalogue.addPrice(p.id, priceOf(d, null, today)), [pricesKey(p.id), ASSORTMENTS], onDone)
  return (
    <form className="mb-4 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => add.mutate(undefined))}>
      <p className="text-sm sm:col-span-2">{t('catalogue.prices.addNote')}</p>
      <PriceFields prefix="op" d={d} set={setD} packs={packs} today={today} />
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
  )
}
