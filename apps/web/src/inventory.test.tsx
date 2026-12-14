import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { darToday } from './lib/labels.ts'
import type { BatchDetail, InventoryRow } from './lib/inventory.ts'
import { json, me, open, owner, P1, posted, routes, signedInAs } from './test/harness.tsx'

/** Step 2.5 PR C1 (decided 15 Dec 2026): the stock, batch and opening stock screens. */

const I = '/v1/inventory'
const SHELF = { id: '22222222-2222-4222-8222-000000000001', name: 'Front shelf', kind: 'Dispensary', sellable: true }
const QUAR = { id: '22222222-2222-4222-8222-000000000002', name: 'Quarantine cage', kind: 'Quarantine', sellable: false }
const BACK = { id: '22222222-2222-4222-8222-000000000003', name: 'Back store', kind: 'Store', sellable: true }
const PRODUCT = { id: '33333333-3333-4333-8333-000000000001', productNumber: 7, genericName: 'Demo Paracetamol', strength: '500 mg', dosageForm: 'Tablet', baseUnit: 'tablet', demo: true }
const batchId = (n: number) => `44444444-4444-4444-8444-00000000000${n}`
const addDays = (days: number) => new Date(Date.parse(`${darToday()}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

const row = (n: number, batchNumber: string, expiry: string, location: typeof SHELF, buckets: InventoryRow['buckets'], status: InventoryRow['batch']['status'] = 'Available'): InventoryRow => ({
  product: PRODUCT,
  batch: { id: batchId(n), batchNumber, expiry, status },
  location,
  onHand: buckets ? buckets.physical : null,
  reserved: buckets ? buckets.reserved : null,
  buckets,
  hiddenForCount: buckets === null,
})
const b = (physical: number, available: number, reserved: number, quarantined: number, expired: number) => ({ physical, available, reserved, quarantined, expired })

const ROWS = [
  row(1, 'B-OK', '2099-01-31', SHELF, b(50, 45, 5, 0, 0)),
  row(2, 'B-EXP', '2020-01-31', SHELF, b(7, 0, 0, 0, 7)),
  row(3, 'B-NEAR', addDays(30), SHELF, b(10, 10, 0, 0, 0)),
  row(4, 'B-Q', '2099-01-31', QUAR, b(4, 0, 0, 4, 0)),
  row(5, 'B-HID', '2099-01-31', BACK, null),
]

const gm = () => me({ user: { id: 'gm1', name: 'Neema Kweka', username: 'hola.gm01' }, roles: ['General Manager'], assignments: [{ role: 'General Manager', premisesId: P1.id }], mfa: { required: true, enabled: true } })
const pic = () => me({ user: { id: 'ph1', name: 'Faraja Mushi', username: 'hola.pic01' }, roles: ['Superintendent / PIC'], assignments: [{ role: 'Superintendent / PIC', premisesId: P1.id }], mfa: { required: true, enabled: true } })
const credential = (valid: boolean) => ({
  id: 'c1',
  userId: 'ph1',
  premisesId: P1.id,
  designation: 'Pharmacist',
  registrationNumber: 'DEMO-1',
  issuingAuthority: 'Fictional council (demo)',
  expiry: valid ? '2099-12-31' : '2020-12-31',
  status: 'Verified',
  valid,
  verifiedBy: 'owner1',
  verifiedAt: '2026-12-01T08:00:00.000Z',
  evidenceDocumentId: null,
  createdAt: '2026-12-01T08:00:00.000Z',
})

function stockApi(rows = ROWS) {
  routes[`${I}/premises/${P1.id}`] = () => json(200, { premises: { id: P1.id, name: P1.name }, at: '2026-12-15T08:00:00.000Z', rows })
  routes[`/v1/organization/premises/${P1.id}/locations`] = () =>
    json(200, [SHELF, QUAR, BACK].map((l) => ({ ...l, premisesId: P1.id, warehouseId: null })))
}
const credentialsOf = (userId: string, list: unknown[]) => {
  routes[`/v1/credentials?userId=${userId}`] = () => json(200, list)
}
const rowOf = async (batchNumber: string) => (await screen.findByText(batchNumber)).closest('tr')! as HTMLElement
const cells = (tr: HTMLElement) => within(tr).getAllByRole('cell').map((c) => c.textContent ?? '')

describe('the Stock screen (AC-07)', () => {
  it('shows the five columns as the API gives them: an expired batch under Expired, every row adds up, near expiry flagged', async () => {
    signedInAs(gm())
    stockApi()
    credentialsOf('gm1', [])
    await open('/inventory')
    expect(await screen.findByRole('columnheader', { name: 'Physical' })).toBeTruthy()
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent)
    const col = (name: string) => headers.indexOf(name)
    for (const name of ['Physical', 'Available', 'Reserved', 'Quarantined', 'Expired']) expect(col(name)).toBeGreaterThan(-1)
    const expired = cells(await rowOf('B-EXP'))
    expect([expired[col('Physical')], expired[col('Available')], expired[col('Expired')]]).toEqual(['7', '0', '7'])
    expect(within(await rowOf('B-EXP')).getByText('Expired', { selector: 'span' })).toBeTruthy()
    for (const n of ['B-OK', 'B-EXP', 'B-NEAR', 'B-Q']) {
      const c = cells(await rowOf(n)).map((x) => x)
      const [p, a, r, q, e] = ['Physical', 'Available', 'Reserved', 'Quarantined', 'Expired'].map((h) => Number(c[col(h)]))
      expect(a! + r! + q! + e!, n).toBe(p)
    }
    expect(within(await rowOf('B-NEAR')).getByText('Expires soon')).toBeTruthy()
    expect(within(await rowOf('B-OK')).queryByText('Expires soon')).toBeNull()
  })

  it('a location under count is locked: no quantities, no actions', async () => {
    signedInAs(gm())
    stockApi()
    credentialsOf('gm1', [])
    await open('/inventory')
    const hidden = await rowOf('B-HID')
    expect(within(hidden).getByText('Counting in progress')).toBeTruthy()
    expect(cells(hidden).join(' ')).not.toMatch(/\d+\s*$/)
    expect(within(hidden).queryByRole('button')).toBeNull()
  })

  it('filters by location and to stock that is not sellable', async () => {
    signedInAs(gm())
    stockApi()
    credentialsOf('gm1', [])
    await open('/inventory')
    await rowOf('B-OK')
    fireEvent.click(screen.getByLabelText('Not sellable only'))
    expect(screen.queryByText('B-OK')).toBeNull()
    expect(screen.getByText('B-EXP')).toBeTruthy()
    expect(screen.getByText('B-Q')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Not sellable only'))
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: QUAR.id } })
    expect(screen.queryByText('B-OK')).toBeNull()
    expect(screen.getByText('B-Q')).toBeTruthy()
  })

  it('a Cashier reads stock but has no actions, no opening stock and no batch pages', async () => {
    signedInAs(me())
    stockApi()
    credentialsOf('u1', [])
    await open('/inventory')
    expect(await screen.findByRole('link', { name: 'Inventory' })).toBeTruthy()
    const ok = await rowOf('B-OK')
    expect(within(ok).queryByRole('button')).toBeNull()
    expect(within(ok).queryByRole('link', { name: 'B-OK' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Opening stock' })).toBeNull()
  })

  it('moves stock to quarantine with a reason; a retry after a failure reuses the same idempotency key', async () => {
    signedInAs(gm())
    stockApi()
    credentialsOf('gm1', [])
    let attempt = 0
    routes[`${I}/postings`] = () => (++attempt === 1 ? json(503, { error: { code: 'posting_retry', message: 'Try again' } }) : json(201, { postingId: 'p1', replayed: false }))
    await open('/inventory')
    fireEvent.click(within(await rowOf('B-OK')).getByRole('button', { name: 'Move to quarantine' }))
    fireEvent.change(screen.getByLabelText('Quarantine location'), { target: { value: QUAR.id } })
    fireEvent.change(screen.getByLabelText('Quantity (tablet)'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Packs look damp' } })
    fireEvent.click(screen.getByRole('button', { name: 'Move' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(posted(`${I}/postings`)).toHaveLength(2))
    const [first, second] = posted(`${I}/postings`).map((c) => c.body as { idempotencyKey: string; document: unknown })
    expect(second!.idempotencyKey).toBe(first!.idempotencyKey)
    expect(first!.document).toEqual({ kind: 'quarantine', reason: 'Packs look damp', from: SHELF.id, to: QUAR.id, lines: [{ batchId: batchId(1), quantity: 5 }] })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Move' })).toBeNull())
  })
})

describe('releasing stock from quarantine (the pharmacist in charge, decided 14 Dec 2026)', () => {
  it('a PIC without a valid verified Pharmacist credential here sees Release disabled, with the reason', async () => {
    signedInAs(pic())
    stockApi()
    credentialsOf('ph1', [credential(false)])
    await open('/inventory')
    const release = within(await rowOf('B-Q')).getByRole('button', { name: 'Release' }) as HTMLButtonElement
    await waitFor(() => expect(release.disabled).toBe(true))
    expect(within(await rowOf('B-Q')).getByText('Needs your verified Pharmacist credential at this premises')).toBeTruthy()
  })

  it('a PIC with one releases back to a sellable location', async () => {
    signedInAs(pic())
    stockApi()
    credentialsOf('ph1', [credential(true)])
    routes[`${I}/postings`] = () => json(201, { postingId: 'p2', replayed: false })
    await open('/inventory')
    const release = within(await rowOf('B-Q')).getByRole('button', { name: 'Release' }) as HTMLButtonElement
    await waitFor(() => expect(release.disabled).toBe(false))
    fireEvent.click(release)
    fireEvent.change(screen.getByLabelText('Sellable location'), { target: { value: SHELF.id } })
    fireEvent.change(screen.getByLabelText('Quantity (tablet)'), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Checked, packs dry' } })
    fireEvent.click(screen.getByRole('button', { name: 'Release stock' }))
    await waitFor(() => expect(posted(`${I}/postings`)).toHaveLength(1))
    expect((posted(`${I}/postings`)[0]!.body as { document: unknown }).document).toEqual({
      kind: 'release',
      reason: 'Checked, packs dry',
      from: QUAR.id,
      to: SHELF.id,
      lines: [{ batchId: batchId(4), quantity: 4 }],
    })
  })

  it('a blocked batch is released only once it is Available again; a recalled one never goes back on sale (compliance check of C1)', async () => {
    signedInAs(pic())
    stockApi([row(6, 'B-SUSP', '2099-01-31', QUAR, b(3, 0, 0, 3, 0), 'Quarantined'), row(7, 'B-REC', '2099-01-31', QUAR, b(2, 0, 0, 2, 0), 'Recalled')])
    credentialsOf('ph1', [credential(true)])
    await open('/inventory')
    expect(await within(await rowOf('B-SUSP')).findByText('The batch is Quarantined: make it Available on the batch page first')).toBeTruthy()
    expect((within(await rowOf('B-SUSP')).getByRole('button', { name: 'Release' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(await rowOf('B-REC')).getByText('Recalled, damaged or expired: this stock does not go back on sale')).toBeTruthy()
    expect((within(await rowOf('B-REC')).getByRole('button', { name: 'Release' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('a General Manager has no Release button', async () => {
    signedInAs(gm())
    stockApi()
    credentialsOf('gm1', [])
    await open('/inventory')
    expect(within(await rowOf('B-Q')).queryByRole('button', { name: 'Release' })).toBeNull()
  })
})

describe('the batch page', () => {
  const detail = (over: Partial<BatchDetail> = {}): BatchDetail => ({
    id: batchId(4),
    productId: PRODUCT.id,
    batchNumber: 'B-Q',
    expiry: '2099-01-31',
    status: 'Quarantined',
    statusReason: 'Supplier query',
    statusChangedAt: '2026-12-14T09:00:00.000Z',
    createdAt: '2026-12-01T08:00:00.000Z',
    holdings: [
      { premisesId: P1.id, warehouseId: null, locationId: QUAR.id, locationName: QUAR.name, onHand: 4, hiddenForCount: false },
      { premisesId: P1.id, warehouseId: null, locationId: BACK.id, locationName: BACK.name, onHand: null, hiddenForCount: true },
    ],
    history: [
      { fromStatus: null, toStatus: 'Available', changedBy: 'gm1', reason: null, reference: null, credentialIds: null, changedAt: '2026-12-01T08:00:00.000Z' },
      { fromStatus: 'Available', toStatus: 'Quarantined', changedBy: 'ph1', reason: 'Supplier query', reference: null, credentialIds: null, changedAt: '2026-12-14T09:00:00.000Z' },
    ],
    ...over,
  })

  it('holdings at a location under count are locked, as on the Stock screen; the history is listed', async () => {
    signedInAs(gm())
    credentialsOf('gm1', [])
    routes[`${I}/batches/${batchId(4)}`] = () => json(200, detail())
    await open(`/inventory/batches/${batchId(4)}`)
    const locked = (await screen.findByText(BACK.name)).closest('tr')! as HTMLElement
    expect(within(locked).getByText('Counting in progress')).toBeTruthy()
    expect(cells(locked).join(' ')).not.toMatch(/\d/)
    expect(cells((await screen.findByText(QUAR.name)).closest('tr')! as HTMLElement)).toContain('4')
    expect(screen.getAllByText('Supplier query').length).toBeGreaterThan(0)
  })

  it('a PIC without a valid credential cannot unblock (shown why); recalling it sends the status they saw', async () => {
    signedInAs(pic())
    credentialsOf('ph1', [credential(false)])
    routes[`${I}/batches/${batchId(4)}`] = () => json(200, detail())
    routes[`${I}/batches/${batchId(4)}/status`] = () => json(200, { batch: { ...detail(), status: 'Recalled' }, replayed: false })
    await open(`/inventory/batches/${batchId(4)}`)
    fireEvent.change(await screen.findByLabelText('New status'), { target: { value: 'Available' } })
    expect(await screen.findByText('Needs the pharmacist in charge, with a verified Pharmacist credential, at every premises holding this batch')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Change status' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('New status'), { target: { value: 'Recalled' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Manufacturer recall' } })
    fireEvent.change(screen.getByLabelText('Notice reference (optional)'), { target: { value: 'TMDA-2026-001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Change status' }))
    await waitFor(() => expect(posted(`${I}/batches/${batchId(4)}/status`)).toHaveLength(1))
    expect(posted(`${I}/batches/${batchId(4)}/status`)[0]!.body).toEqual(
      expect.objectContaining({ from: 'Quarantined', to: 'Recalled', reason: 'Manufacturer recall', reference: 'TMDA-2026-001', idempotencyKey: expect.any(String) }),
    )
  })

  it('a General Manager reads the batch but cannot change its status', async () => {
    signedInAs(gm())
    credentialsOf('gm1', [])
    routes[`${I}/batches/${batchId(4)}`] = () => json(200, detail())
    await open(`/inventory/batches/${batchId(4)}`)
    await screen.findByText(QUAR.name)
    expect(screen.queryByLabelText('New status')).toBeNull()
  })
})

describe('opening stock, in packs (decided 15 Dec 2026)', () => {
  it('3 boxes of 100 show as 300 tablets before posting; the batch is created, then 300 base units are posted', async () => {
    signedInAs(owner(), [P1])
    stockApi()
    credentialsOf('owner1', [])
    routes['/v1/catalogue/products?q=para'] = () =>
      json(200, [{ ...PRODUCT, brandName: null, category: 'Medicine', lifecycle: 'Active', packs: [{ code: 'TAB', label: 'Tablet', factor: 1, gtin: null, internalCode: 'P7-TAB' }, { code: 'BOX', label: 'Box', factor: 100, gtin: null, internalCode: 'P7-BOX' }] }])
    routes[`${I}/batches`] = () => json(201, { batch: { id: batchId(9), productId: PRODUCT.id, batchNumber: 'NEW-1', expiry: '2028-06-30', status: 'Available', statusReason: null, statusChangedAt: null, createdAt: '2026-12-15T08:00:00.000Z' }, created: true })
    routes[`${I}/postings`] = () => json(201, { postingId: 'p9', replayed: false })
    await open('/inventory/opening-stock')
    fireEvent.change(await screen.findByLabelText('Find a product'), { target: { value: 'para' } })
    fireEvent.click(await screen.findByRole('button', { name: /Demo Paracetamol/ }))
    fireEvent.change(screen.getByLabelText('Batch number'), { target: { value: 'NEW-1' } })
    fireEvent.change(screen.getByLabelText('Expiry'), { target: { value: '2028-06-30' } })
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: SHELF.id } })
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'BOX' } })
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '3' } })
    expect(screen.getByText('Total: 300 tablet')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Post opening stock' }))
    await waitFor(() => expect(posted(`${I}/postings`)).toHaveLength(1))
    expect(posted(`${I}/batches`)[0]!.body).toEqual({ productId: PRODUCT.id, batchNumber: 'NEW-1', expiry: '2028-06-30' })
    expect((posted(`${I}/postings`)[0]!.body as { document: unknown }).document).toEqual({ kind: 'opening_stock', lines: [{ batchId: batchId(9), locationId: SHELF.id, quantity: 300 }] })
    expect(await screen.findByText('Opening stock posted.')).toBeTruthy()
  })

  it('a quantity that is not a whole number of packs is not posted', async () => {
    signedInAs(owner(), [P1])
    stockApi()
    credentialsOf('owner1', [])
    routes['/v1/catalogue/products?q=para'] = () => json(200, [{ ...PRODUCT, brandName: null, category: 'Medicine', lifecycle: 'Active', packs: [{ code: 'TAB', label: 'Tablet', factor: 1, gtin: null, internalCode: 'P7-TAB' }] }])
    await open('/inventory/opening-stock')
    fireEvent.change(await screen.findByLabelText('Find a product'), { target: { value: 'para' } })
    fireEvent.click(await screen.findByRole('button', { name: /Demo Paracetamol/ }))
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2.5' } })
    expect((screen.getByRole('button', { name: 'Post opening stock' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
