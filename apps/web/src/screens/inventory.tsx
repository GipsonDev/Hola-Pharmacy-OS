import type { BatchStatus } from '@hola/domain'
import {
  batchMoveAllowed,
  canChangeBatchStatus,
  canCreateBatch,
  canPostStock,
  canReadBatch,
  canReleaseStock,
  expiryState,
  type StaffAccess,
} from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Lock } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Empty, ErrorAlert, onSubmit, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { Input, Label } from '../components/ui/input.tsx'
import { useT } from '../i18n/index.ts'
import { catalogue, type ProductSummary } from '../lib/catalogue.ts'
import { INVENTORY, batchKey, inventory, inventoryKey, type BatchDetail, type InventoryRow } from '../lib/inventory.ts'
import { darTime, darToday, useLabels } from '../lib/labels.ts'
import { org, type StockLocation } from '../lib/org.ts'
import { credentials, type Credential } from '../lib/people.ts'
import { access, useMe, usePremises } from '../lib/premises.tsx'

/**
 * Inventory screens (Phase 2 Step 2.5 PR C1, decided 15 Dec 2026): stock by batch and location, a batch's page, and
 * opening stock. What the screens offer follows the same rules as the API (packages/rules); the API still decides
 * every change. Quantities at a location the caller is counting arrive hidden and are shown locked.
 */

const STATUSES: ReadonlyArray<BatchStatus> = ['Available', 'Quarantined', 'Suspended', 'Recalled', 'Damaged']
const newKey = () => crypto.randomUUID()

/** The caller's own credentials (as on the Overview), for the pharmacist-in-charge checks the screens show. */
function useMyCredentials(userId: string): Credential[] {
  return useQuery({ queryKey: ['credentials', userId], queryFn: () => credentials.ofUser(userId) }).data ?? []
}
const holdsRoleAt = (s: StaffAccess, role: string, premisesId: string) => s.assignments.some((a) => a.role === role && a.premisesId === premisesId)

function premisesLocations(premisesId: string) {
  return { queryKey: ['locations', premisesId], queryFn: () => org.locations({ premisesId }) }
}

export function InventoryTabs() {
  const t = useT()
  const me = useMe()
  const { selected } = usePremises()
  const s = access(me)
  const opening = selected !== null && canCreateBatch(s) && canPostStock(s, 'opening_stock', selected.id)
  const tab = 'rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-secondary'
  return (
    <nav aria-label={t('inventory.tabs.label')} className="mb-4 flex gap-1">
      <Link to="/inventory" activeOptions={{ exact: true }} className={tab} activeProps={{ className: 'bg-accent text-accent-foreground', 'aria-current': 'page' }}>
        {t('inventory.tabs.stock')}
      </Link>
      {opening ? (
        <Link to="/inventory/opening-stock" className={tab} activeProps={{ className: 'bg-accent text-accent-foreground', 'aria-current': 'page' }}>
          {t('inventory.tabs.openingStock')}
        </Link>
      ) : null}
    </nav>
  )
}

function ExpiryCell({ expiry }: { expiry: string }) {
  const t = useT()
  const state = expiryState(expiry, darToday())
  return (
    <>
      {expiry}{' '}
      {state === 'expired' ? <Badge tone="bad">{t('inventory.expired')}</Badge> : state === 'near' ? <Badge tone="warn">{t('inventory.expiresSoon')}</Badge> : null}
    </>
  )
}

const isProblem = (r: InventoryRow) => r.batch.status !== 'Available' || r.location.kind === 'Quarantine' || expiryState(r.batch.expiry, darToday()) === 'expired'

/** The stock of the selected premises, by batch and location (AC-07). */
export function StockScreen() {
  const t = useT()
  const { selected } = usePremises()
  if (!selected) return <p className="text-sm text-muted-foreground">{t('inventory.noPremises')}</p>
  return <StockTable key={selected.id} premisesId={selected.id} />
}

function StockTable({ premisesId }: { premisesId: string }) {
  const t = useT()
  const labels = useLabels()
  const me = useMe()
  const s = access(me)
  const creds = useMyCredentials(me.user.id)
  const stock = useQuery({ queryKey: inventoryKey(premisesId), queryFn: () => inventory.premises(premisesId) })
  const locations = useQuery(premisesLocations(premisesId))
  const [locationId, setLocationId] = useState('')
  const [problemsOnly, setProblemsOnly] = useState(false)
  const [q, setQ] = useState('')
  const [acting, setActing] = useState<{ key: string; kind: 'quarantine' | 'release' } | null>(null)

  const canQuarantine = canPostStock(s, 'quarantine', premisesId)
  const isPic = holdsRoleAt(s, 'Superintendent / PIC', premisesId)
  const mayRelease = canReleaseStock(s, creds, premisesId, darToday())
  const readBatch = canReadBatch(s)
  const rows = (stock.data?.rows ?? []).filter(
    (r) =>
      (!locationId || r.location.id === locationId) &&
      (!problemsOnly || isProblem(r)) &&
      (!q.trim() || `${r.product.genericName} ${r.product.strength ?? ''} ${r.batch.batchNumber}`.toLowerCase().includes(q.trim().toLowerCase())),
  )
  const anyActions = canQuarantine || isPic

  return (
    <Section title={t('inventory.tabs.stock')} {...(stock.data?.at ? { intro: darTime(stock.data.at) } : {})}>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <SelectField id="inv-location" label={t('inventory.location')} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
          <option value="">{t('inventory.allLocations')}</option>
          {(locations.data ?? []).map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectField>
        <Field id="inv-find" label={t('inventory.find')} value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} />
          {t('inventory.problemsOnly')}
        </label>
      </div>
      <ErrorAlert error={stock.error} />
      {stock.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      {stock.data && rows.length === 0 ? <Empty /> : null}
      {rows.length ? (
        <Table>
          <thead>
            <tr>
              <th>{t('inventory.product')}</th>
              <th>{t('inventory.batch')}</th>
              <th>{t('inventory.expiry')}</th>
              <th>{t('inventory.location')}</th>
              <th>{t('inventory.physical')}</th>
              <th>{t('inventory.available')}</th>
              <th>{t('inventory.reserved')}</th>
              <th>{t('inventory.quarantined')}</th>
              <th>{t('inventory.expired')}</th>
              {anyActions ? <th>{t('inventory.actions')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const key = `${r.batch.id}:${r.location.id}`
              const final = r.batch.status === 'Recalled' || r.batch.status === 'Damaged' || expiryState(r.batch.expiry, darToday()) === 'expired'
              const blocked = final || r.batch.status !== 'Available'
              const physical = r.buckets?.physical ?? 0
              const showQuarantine = canQuarantine && !r.hiddenForCount && r.location.kind !== 'Quarantine' && physical > 0
              const showRelease = isPic && !r.hiddenForCount && r.location.kind === 'Quarantine' && physical > 0
              const why = !showRelease
                ? null
                : !mayRelease
                  ? t('inventory.needsCredential')
                  : final
                    ? t('inventory.finalBatch')
                    : blocked
                      ? t('inventory.blockedBatch', { status: labels.batchStatus(r.batch.status) })
                      : null
              return (
                <Rows key={key}>
                  <tr>
                    <td>
                      {r.product.genericName} {r.product.strength ?? ''}
                      {r.product.demo ? (
                        <>
                          {' '}
                          <Badge>{t('inventory.demo')}</Badge>
                        </>
                      ) : null}
                    </td>
                    <td>
                      {readBatch ? (
                        <Link to="/inventory/batches/$batchId" params={{ batchId: r.batch.id }} className="underline">
                          {r.batch.batchNumber}
                        </Link>
                      ) : (
                        r.batch.batchNumber
                      )}
                      {r.batch.status !== 'Available' ? (
                        <>
                          {' '}
                          <Badge tone="bad">{labels.batchStatus(r.batch.status)}</Badge>
                        </>
                      ) : null}
                    </td>
                    <td>
                      <ExpiryCell expiry={r.batch.expiry} />
                    </td>
                    <td>
                      {r.location.name}
                      {!r.location.sellable ? (
                        <>
                          {' '}
                          <Badge>{t('inventory.notForSale')}</Badge>
                        </>
                      ) : null}
                      {r.onHand !== null && r.onHand < 0 ? (
                        <>
                          {' '}
                          <Badge tone="bad">{t('inventory.belowZero', { n: r.onHand })}</Badge>
                        </>
                      ) : null}
                    </td>
                    {r.buckets === null ? (
                      <td colSpan={5} title={t('inventory.countingNote')}>
                        <span className="inline-flex items-center gap-1 text-muted-foreground">
                          <Lock aria-hidden className="size-3.5" />
                          {t('inventory.counting')}
                        </span>
                      </td>
                    ) : (
                      <>
                        <td>{r.buckets.physical}</td>
                        <td>{r.buckets.available}</td>
                        <td>{r.buckets.reserved}</td>
                        <td>{r.buckets.quarantined}</td>
                        <td>{r.buckets.expired}</td>
                      </>
                    )}
                    {anyActions ? (
                      <td className="whitespace-nowrap">
                        {showQuarantine ? (
                          <Button size="sm" variant="ghost" onClick={() => setActing({ key, kind: 'quarantine' })}>
                            {t('inventory.toQuarantine')}
                          </Button>
                        ) : null}
                        {showRelease ? (
                          <>
                            <Button size="sm" variant="ghost" disabled={why !== null} onClick={() => setActing({ key, kind: 'release' })}>
                              {t('inventory.release')}
                            </Button>
                            {why ? <span className="block text-xs text-muted-foreground">{why}</span> : null}
                          </>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                  {acting?.key === key && !r.hiddenForCount ? (
                    <tr>
                      <td colSpan={anyActions ? 10 : 9}>
                        <MoveForm
                          row={r}
                          kind={acting.kind}
                          premisesId={premisesId}
                          locations={(locations.data ?? []).filter((l) => (acting.kind === 'quarantine' ? l.kind === 'Quarantine' : l.sellable && l.kind !== 'In transit'))}
                          onDone={() => setActing(null)}
                        />
                      </td>
                    </tr>
                  ) : null}
                </Rows>
              )
            })}
          </tbody>
        </Table>
      ) : null}
    </Section>
  )
}

const Rows = ({ children }: { children: ReactNode }) => <>{children}</>

/** Moves stock of one batch into quarantine, or releases it from there (the pharmacist in charge). */
function MoveForm({ row, kind, premisesId, locations, onDone }: { row: InventoryRow; kind: 'quarantine' | 'release'; premisesId: string; locations: StockLocation[]; onDone: () => void }) {
  const t = useT()
  // One key per attempt at this move: a retry after a failure sends the same key, so it never posts twice.
  const [key] = useState(newKey)
  const [to, setTo] = useState('')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  const change = useChange(
    () => inventory.post(key, { kind, reason: reason.trim(), from: row.location.id, to, lines: [{ batchId: row.batch.id, quantity: Number(qty) }] }),
    [inventoryKey(premisesId), INVENTORY],
    onDone,
  )
  const n = Number(qty)
  const ok = to !== '' && Number.isSafeInteger(n) && n > 0 && reason.trim().length >= 3
  if (kind === 'quarantine' && locations.length === 0) return <p className="text-sm">{t('inventory.noQuarantine')}</p>
  return (
    <form className="grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-3" onSubmit={onSubmit(() => change.mutate(undefined))}>
      <SelectField id={`move-to-${row.batch.id}`} label={t(kind === 'quarantine' ? 'inventory.quarantineTo' : 'inventory.releaseTo')} required value={to} onChange={(e) => setTo(e.target.value)}>
        <option value="">{t('inventory.choose')}</option>
        {locations
          .filter((l) => l.id !== row.location.id)
          .map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
      </SelectField>
      <Field
        id={`move-qty-${row.batch.id}`}
        label={t('inventory.quantityIn', { unit: row.product.baseUnit })}
        type="number"
        min={1}
        step={1}
        max={row.buckets?.physical ?? undefined}
        required
        value={qty}
        onChange={(e) => setQty(e.target.value)}
      />
      <Field id={`move-reason-${row.batch.id}`} label={t('common.reason')} hint={t('common.reasonHint')} required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="flex gap-2 sm:col-span-3">
        <Button type="submit" disabled={!ok || change.isPending}>
          {t(kind === 'quarantine' ? 'inventory.move' : 'inventory.releaseStock')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
      <div className="sm:col-span-3">
        <ErrorAlert error={change.error} />
      </div>
    </form>
  )
}

/** One batch: its status, where it is held (locked where the caller is counting) and its status history. */
export function BatchScreen({ batchId }: { batchId: string }) {
  const t = useT()
  const labels = useLabels()
  const me = useMe()
  const { options } = usePremises()
  const batch = useQuery({ queryKey: batchKey(batchId), queryFn: () => inventory.batch(batchId) })
  const product = useQuery({ queryKey: ['catalogue', 'product', batch.data?.productId ?? ''], queryFn: () => catalogue.get(batch.data!.productId), enabled: !!batch.data })
  if (batch.error) return <ErrorAlert error={batch.error} />
  if (!batch.data) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
  const b = batch.data
  const premisesName = (id: string | null) => (id ? (options.find((p) => p.id === id)?.name ?? '—') : t('inventory.warehouse'))
  return (
    <div className="grid gap-5">
      <Section title={t('inventory.batchTitle', { number: b.batchNumber })} {...(product.data ? { intro: `${product.data.genericName} ${product.data.strength ?? ''}${product.data.demo ? ` · ${t('inventory.demo')}` : ''}` } : {})}>
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-muted-foreground">{t('inventory.expiry')}</dt>
            <dd>
              <ExpiryCell expiry={b.expiry} />
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t('inventory.status')}</dt>
            <dd>
              <Badge tone={b.status !== 'Available' ? 'bad' : expiryState(b.expiry, darToday()) === 'expired' ? 'neutral' : 'good'}>{labels.batchStatus(b.status)}</Badge>
              {b.statusChangedAt ? <span className="ml-1 text-xs text-muted-foreground">{t('inventory.since', { when: darTime(b.statusChangedAt) })}</span> : null}
              {b.statusReason ? <span className="block text-xs">{b.statusReason}</span> : null}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t('inventory.created', { when: '' }).trim()}</dt>
            <dd>{darTime(b.createdAt)}</dd>
          </div>
        </dl>
      </Section>
      <Section title={t('inventory.holdings')} intro={t('inventory.holdingsIntro')}>
        {b.holdings.length === 0 ? (
          <Empty />
        ) : (
          <Table>
            <thead>
              <tr>
                <th>{t('inventory.premises')}</th>
                <th>{t('inventory.location')}</th>
                <th>{t('inventory.onHand')}</th>
              </tr>
            </thead>
            <tbody>
              {b.holdings.map((h) => (
                <tr key={h.locationId}>
                  <td>{premisesName(h.premisesId)}</td>
                  <td>{h.locationName}</td>
                  <td>
                    {h.hiddenForCount ? (
                      <span className="inline-flex items-center gap-1 text-muted-foreground" title={t('inventory.countingNote')}>
                        <Lock aria-hidden className="size-3.5" />
                        {t('inventory.counting')}
                      </span>
                    ) : (
                      h.onHand
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Section>
      <StatusChange batch={b} />
      <Section title={t('inventory.history')}>
        <Table>
          <thead>
            <tr>
              <th>{t('inventory.when')}</th>
              <th>{t('inventory.change')}</th>
              <th>{t('common.reason')}</th>
              <th>{t('inventory.reference')}</th>
              <th>{t('inventory.by')}</th>
            </tr>
          </thead>
          <tbody>
            {b.history.map((h, i) => (
              <tr key={i}>
                <td>{darTime(h.changedAt)}</td>
                <td>{h.fromStatus ? `${labels.batchStatus(h.fromStatus)} → ${labels.batchStatus(h.toStatus)}` : labels.batchStatus(h.toStatus)}</td>
                <td>{h.reason ?? '—'}</td>
                <td>{h.reference ?? '—'}</td>
                <td>{h.changedBy === me.user.id ? t('inventory.you') : h.changedBy ? <span className="font-mono text-xs">{h.changedBy.slice(0, 8)}</span> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Section>
    </div>
  )
}

/** Changes a batch's status (organization-wide), offering only the moves the caller may make (canChangeBatchStatus). */
function StatusChange({ batch }: { batch: BatchDetail }) {
  const t = useT()
  const labels = useLabels()
  const me = useMe()
  const s = access(me)
  const creds = useMyCredentials(me.user.id)
  const today = darToday()
  const holding = { premises: [...new Set(batch.holdings.flatMap((h) => (h.premisesId ? [h.premisesId] : [])))].sort(), warehouse: batch.holdings.some((h) => h.warehouseId !== null) }
  // Unblocking needs the pharmacist in charge (role AND credential) at every holding premises: offered to whoever
  // holds the role there, and shown disabled, with the reason, without the credential.
  const picEverywhere = holding.premises.length > 0 && holding.premises.every((p) => holdsRoleAt(s, 'Superintendent / PIC', p))
  const choices = STATUSES.filter((to) => batchMoveAllowed(batch.status, to)).map((to) => ({
    to,
    allowed: canChangeBatchStatus(s, creds, batch.status, to, holding, today),
    offered: canChangeBatchStatus(s, creds, batch.status, to, holding, today) || (to === 'Available' && picEverywhere && !holding.warehouse),
  }))
  const [key, setKey] = useState(newKey)
  const [to, setTo] = useState<BatchStatus | ''>('')
  const [reason, setReason] = useState('')
  const [reference, setReference] = useState('')
  const [done, setDone] = useState(false)
  const change = useChange(
    () => inventory.changeStatus(batch.id, { idempotencyKey: key, from: batch.status, to: to as BatchStatus, reason: reason.trim(), reference: reference.trim() || null }),
    [batchKey(batch.id), INVENTORY],
    () => {
      setKey(newKey())
      setTo('')
      setReason('')
      setReference('')
      setDone(true)
    },
  )
  const offered = choices.filter((c) => c.offered)
  if (offered.length === 0) return null
  const chosen = choices.find((c) => c.to === to)
  const blockedWhy = chosen && !chosen.allowed ? t('inventory.needsCredentialEverywhere') : null
  return (
    <Section title={t('inventory.changeStatus')} intro={t('inventory.changeIntro')}>
      <form className="grid gap-3 sm:grid-cols-3" onSubmit={onSubmit(() => change.mutate(undefined))}>
        <SelectField
          id="batch-to"
          label={t('inventory.newStatus')}
          required
          value={to}
          onChange={(e) => {
            setTo(e.target.value as BatchStatus | '')
            setDone(false)
          }}
        >
          <option value="">{t('inventory.choose')}</option>
          {offered.map((c) => (
            <option key={c.to} value={c.to}>
              {labels.batchStatus(c.to)}
            </option>
          ))}
        </SelectField>
        <Field id="batch-reason" label={t('common.reason')} hint={t('common.reasonHint')} required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        <Field id="batch-reference" label={t('inventory.noticeReference')} maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />
        <div className="grid gap-2 sm:col-span-3">
          {to === 'Available' ? <p className="text-xs text-muted-foreground">{t('inventory.unblockNote')}</p> : null}
          {blockedWhy ? <p className="text-sm">{blockedWhy}</p> : null}
          <ErrorAlert error={change.error} />
          {done ? <p className="text-sm">{t('inventory.statusChanged')}</p> : null}
          <div>
            <Button type="submit" disabled={!chosen || !chosen.allowed || reason.trim().length < 3 || change.isPending}>
              {t('inventory.changeStatus')}
            </Button>
          </div>
        </div>
      </form>
    </Section>
  )
}

/** Opening stock at the selected premises, entered in base units or in packs; posted in base units only. */
export function OpeningStockScreen() {
  const t = useT()
  const me = useMe()
  const { selected } = usePremises()
  if (!selected) return <p className="text-sm text-muted-foreground">{t('inventory.noPremises')}</p>
  const s = access(me)
  if (!canCreateBatch(s) || !canPostStock(s, 'opening_stock', selected.id)) return <p className="text-sm text-muted-foreground">{t('pages.forbidden')}</p>
  return <OpeningStockForm key={selected.id} premisesId={selected.id} />
}

function OpeningStockForm({ premisesId }: { premisesId: string }) {
  const t = useT()
  const locations = useQuery(premisesLocations(premisesId))
  const [q, setQ] = useState('')
  const search = useQuery({ queryKey: ['catalogue', 'search', q.trim()], queryFn: () => catalogue.list(q, ''), enabled: q.trim().length >= 2 })
  const [product, setProduct] = useState<ProductSummary | null>(null)
  const [key, setKey] = useState(newKey)
  const [batchNumber, setBatchNumber] = useState('')
  const [expiry, setExpiry] = useState('')
  const [locationId, setLocationId] = useState('')
  const [unit, setUnit] = useState('')
  const [qty, setQty] = useState('')
  const [done, setDone] = useState(false)

  const units = product ? [...(product.packs.some((p) => p.factor === 1) ? [] : [{ code: '', label: product.baseUnit, factor: 1 }]), ...product.packs] : []
  const factor = units.find((u) => u.code === unit)?.factor ?? units[0]?.factor ?? 1
  const n = Number(qty)
  const whole = qty !== '' && Number.isSafeInteger(n) && n > 0
  const total = whole ? n * factor : null
  const ready = product !== null && batchNumber.trim() !== '' && expiry !== '' && locationId !== '' && total !== null && Number.isSafeInteger(total)

  const post = useChange(
    async () => {
      const { batch } = await inventory.createBatch({ productId: product!.id, batchNumber: batchNumber.trim(), expiry })
      return inventory.post(key, { kind: 'opening_stock', lines: [{ batchId: batch.id, locationId, quantity: total! }] })
    },
    [inventoryKey(premisesId), INVENTORY],
    () => {
      setKey(newKey())
      setBatchNumber('')
      setExpiry('')
      setQty('')
      setDone(true)
    },
  )

  return (
    <Section title={t('inventory.tabs.openingStock')} intro={t('inventory.openingIntro')}>
      <div className="grid gap-4">
        {product ? (
          <p className="text-sm">
            <span className="font-medium">
              {product.genericName} {product.strength ?? ''}
            </span>{' '}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setProduct(null)
                setUnit('')
              }}
            >
              {t('inventory.changeProduct')}
            </Button>
          </p>
        ) : (
          <div className="grid gap-2">
            <Field id="open-find" label={t('inventory.find')} value={q} onChange={(e) => setQ(e.target.value)} />
            {search.data?.length === 0 ? <p className="text-sm text-muted-foreground">{t('inventory.noResults')}</p> : null}
            <ul className="grid gap-1">
              {(search.data ?? []).map((p) => (
                <li key={p.id}>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setProduct(p)
                      setUnit(p.packs.find((k) => k.factor === 1)?.code ?? '')
                      setDone(false)
                    }}
                  >
                    {p.genericName} {p.strength ?? ''}
                    {p.demo ? <Badge className="ml-1">{t('inventory.demo')}</Badge> : null}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {product ? (
          <form className="grid gap-3 sm:grid-cols-3" onSubmit={onSubmit(() => post.mutate(undefined))}>
            <Field id="open-batch" label={t('inventory.batchNumber')} required maxLength={40} value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} />
            <div className="grid gap-1">
              <Field id="open-expiry" label={t('inventory.expiry')} type="date" required value={expiry} onChange={(e) => setExpiry(e.target.value)} />
              {expiry && expiryState(expiry, darToday()) === 'expired' ? <p className="text-xs text-[#b75000]">{t('inventory.pastExpiry')}</p> : null}
            </div>
            <SelectField id="open-location" label={t('inventory.location')} required value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">{t('inventory.choose')}</option>
              {(locations.data ?? [])
                .filter((l) => l.kind !== 'In transit')
                .map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
            </SelectField>
            <SelectField id="open-unit" label={t('inventory.unit')} value={unit} onChange={(e) => setUnit(e.target.value)}>
              {units.map((u) => (
                <option key={u.code || 'base'} value={u.code}>
                  {u.factor === 1 ? u.label : t('inventory.packOf', { label: u.label, factor: u.factor, unit: product.baseUnit })}
                </option>
              ))}
            </SelectField>
            <div className="grid gap-2">
              <Label htmlFor="open-qty">{t('inventory.quantity')}</Label>
              <Input id="open-qty" type="number" min={1} step={1} required value={qty} onChange={(e) => setQty(e.target.value)} />
            </div>
            <div className="grid content-end gap-1 pb-2 text-sm">
              {total !== null ? <p className="font-medium">{t('inventory.total', { n: total, unit: product.baseUnit })}</p> : qty !== '' ? <p>{t('inventory.wholePacks')}</p> : null}
            </div>
            <div className="grid gap-2 sm:col-span-3">
              <ErrorAlert error={post.error} />
              {done ? <p className="text-sm">{t('inventory.openingPosted')}</p> : null}
              <div>
                <Button type="submit" disabled={!ready || post.isPending}>
                  {t('inventory.postOpening')}
                </Button>
              </div>
            </div>
          </form>
        ) : null}
      </div>
    </Section>
  )
}
