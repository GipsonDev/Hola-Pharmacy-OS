import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { setLanguage } from './i18n/index.ts'
import type { AssortmentList, AssortmentRow, PriceEntryView, PriceList, Product, ProductSummary } from './lib/catalogue.ts'
import type { Premises } from './lib/org.ts'
import { json, me, open, owner, P1, posted, routes, signedInAs } from './test/harness.tsx'

const C = '/v1/catalogue'
const ID = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const TODAY = '2026-12-08'
const RANGE = `${C}/premises/${P1.id}/assortment`
const PRICES = `${C}/products/${ID}/prices`
const BOX = 'k-box'
const TAB = 'k-tab'

const gm = () =>
  me({ user: { id: 'gm1', name: 'Asha Mwakalinga', username: 'hola.gm01' }, roles: ['General Manager'], assignments: [{ role: 'General Manager', premisesId: P1.id }], mfa: { required: true, enabled: true } })

const product = (over: Partial<Product> = {}): Product => ({
  id: ID,
  productNumber: 1,
  genericName: 'Paracetamol',
  brandName: null,
  strength: '500 mg',
  dosageForm: 'Tablet',
  route: 'Oral',
  manufacturer: null,
  registrationReference: null,
  category: 'Medicine',
  storage: null,
  baseUnit: 'tablet',
  lifecycle: 'Active',
  demo: false,
  revision: 5,
  createdBy: 'owner1',
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-01T08:00:00.000Z',
  reviewedBy: null,
  reviewedAt: null,
  approvedBy: null,
  approvedAt: null,
  suspendedBy: null,
  suspendedAt: null,
  suspendedAs: null,
  taxCode: 'D',
  taxCodeConfirmedBy: null,
  taxCodeConfirmedAt: null,
  packs: [
    { id: BOX, code: 'BOX', label: 'Box', factor: 100, gtin: null, internalCode: 'P000001-BOX', retiredOn: null, createdAt: '2026-12-01T08:00:00.000Z' },
    { id: TAB, code: 'TAB', label: 'Tablet', factor: 1, gtin: null, internalCode: 'P000001-TAB', retiredOn: null, createdAt: '2026-12-01T08:00:00.000Z' },
  ],
  allowed: { edit: true, editClinical: false, addPack: true, moves: [], setTaxCode: true },
  ...over,
})

let n = 0
const entry = (over: Partial<PriceEntryView> = {}): PriceEntryView => ({
  id: `e${++n}`,
  premisesId: null,
  productId: ID,
  packId: BOX,
  priceTzs: 8000,
  followsOrganization: false,
  effectiveFrom: '2026-12-01',
  status: 'Active',
  createdAt: `2026-12-01T08:00:${String(n).padStart(2, '0')}.000Z`,
  reason: null,
  createdBy: 'owner1',
  cancelledBy: null,
  cancelledAt: null,
  ...over,
})

/** A product page with its rights, rules (none) and prices. */
function productPage(p: Product, prices: Omit<PriceList, 'today'>, rights = { edit: true, approver: false, owner: true }) {
  routes[`${C}/rights`] = () => json(200, rights)
  routes[`${C}/products/${ID}`] = () => json(200, p)
  routes[`${C}/products/${ID}/rule-versions`] = () => json(200, { versions: [], inForceId: null, today: TODAY })
  routes[PRICES] = (method) => (method === 'POST' ? json(201, entry()) : json(200, { ...prices, today: TODAY }))
}

const row = (over: Partial<AssortmentRow> = {}): AssortmentRow => ({
  id: 'a1',
  premisesId: P1.id,
  productId: ID,
  active: true,
  minQty: 100,
  reorderPoint: 200,
  maxQty: 1000,
  revision: 3,
  createdBy: 'gm1',
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedBy: null,
  updatedAt: '2026-12-01T08:00:00.000Z',
  authorizedBy: null,
  authorizedAt: null,
  authorizationCredentialId: null,
  authorizedRuleVersionId: null,
  authorizedRuleVersion: null,
  needsAuthorization: false,
  authorizationTarget: null,
  awaitingAuthorization: false,
  product: {
    productNumber: 1,
    genericName: 'Paracetamol',
    brandName: null,
    strength: '500 mg',
    dosageForm: 'Tablet',
    category: 'Medicine',
    lifecycle: 'Active',
    demo: false,
    baseUnit: 'tablet',
    taxCode: 'D',
    taxCodeConfirmed: false,
  },
  packs: [
    { id: BOX, code: 'BOX', label: 'Box', factor: 100 },
    { id: TAB, code: 'TAB', label: 'Tablet', factor: 1 },
  ],
  warning: null,
  ...over,
})

const premises: Premises = {
  id: P1.id,
  legalEntityId: 'le1',
  code: P1.code,
  name: P1.name,
  category: 'Retail Pharmacy',
  status: 'Active',
  licenceStatus: 'Verified',
  licenceNumber: 'PC-2026-001',
  licenceExpiry: '2027-06-30',
  picAssignment: null,
  picUserId: null,
  licenceEvidenceDocumentId: null,
  licenceVerifiedBy: null,
  licenceVerifiedAt: null,
  sellingEnabled: false,
  sellingChangedBy: null,
  sellingChangedAt: null,
  region: 'Iringa',
}

/** A premises page whose range is `list`. */
function rangePage(list: Omit<AssortmentList, 'premises' | 'today'>) {
  routes[`/v1/organization/premises/${P1.id}`] = () => json(200, premises)
  routes[RANGE] = (method) =>
    method === 'POST' ? json(201, row()) : json(200, { ...list, premises: { id: P1.id, code: P1.code, name: P1.name, category: 'Retail Pharmacy' }, today: TODAY })
  routes[`${RANGE}/${ID}`] = () => json(200, row())
}

const region = (name: string) => screen.findByRole('region', { name })
const manage = { manage: true, prices: true, organizationPrices: false, authorize: false }

describe('tax code on the product page (Step 2.3 PR B, ADR 0008)', () => {
  it('shows a provisional code; the Owner changes and confirms it, naming the revision seen', async () => {
    signedInAs(owner())
    productPage(product(), { entries: [], allowed: { organization: true } })
    routes[`${C}/products/${ID}/tax-code`] = () => json(200, product({ taxCode: 'A', taxCodeConfirmedBy: 'owner1', taxCodeConfirmedAt: '2026-12-08T09:00:00.000Z', revision: 6 }))
    await open(`/catalogue/${ID}`)
    const tax = await region('Tax code')
    expect(within(tax).getByText('D: exempt')).toBeTruthy()
    expect(within(tax).getByText('Provisional')).toBeTruthy()
    fireEvent.click(within(tax).getByRole('button', { name: 'Change or confirm' }))
    fireEvent.change(within(tax).getByLabelText('Tax code'), { target: { value: 'A' } })
    expect((within(tax).getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    expect(within(tax).getByText('A changed code stays provisional unless you confirm it now.')).toBeTruthy()
    fireEvent.click(within(tax).getByRole('checkbox'))
    fireEvent.click(within(tax).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(posted(`${C}/products/${ID}/tax-code`)).toHaveLength(1))
    expect(posted(`${C}/products/${ID}/tax-code`)[0]!.body).toEqual({ taxCode: 'A', confirmed: true, revision: 5 })
  })

  it('a cashier reads the tax code and prices but changes nothing', async () => {
    signedInAs(me())
    productPage(product({ allowed: { edit: false, editClinical: false, addPack: false, moves: [], setTaxCode: false } }), { entries: [entry()], allowed: { organization: false } }, { edit: false, approver: false, owner: false })
    await open(`/catalogue/${ID}`)
    const tax = await region('Tax code')
    expect(within(tax).queryByRole('button')).toBeNull()
    const prices = await region('Prices')
    expect((await within(prices).findByText('Box:')).closest('li')!.textContent).toBe('Box: TZS 8,000')
    // The tablet has no organization price: it is not sold until it has one.
    expect(within(prices).getByText('No price: this pack cannot be sold until it has one.')).toBeTruthy()
    expect(within(prices).queryByRole('button')).toBeNull()
  })
})

describe('organization prices on the product page (Step 2.3 PR B, V2.1 §3)', () => {
  it('the Owner sets an organization price: whole shillings only, from today or later', async () => {
    signedInAs(owner())
    productPage(product(), { entries: [], allowed: { organization: true } })
    await open(`/catalogue/${ID}`)
    const prices = await region('Prices')
    fireEvent.click(await within(prices).findByRole('button', { name: 'Set organization price' }))
    expect((within(prices).getByLabelText('Applies from') as HTMLInputElement).value).toBe(TODAY)
    // A mistyped amount is caught before sending, in the API's words.
    fireEvent.change(within(prices).getByLabelText('Price (TZS)'), { target: { value: '80000000000' } })
    fireEvent.click(within(prices).getByRole('button', { name: 'Set price' }))
    expect(await within(prices).findByText('This price is too high: check the amount')).toBeTruthy()
    expect(posted(PRICES)).toHaveLength(0)
    fireEvent.change(within(prices).getByLabelText('Price (TZS)'), { target: { value: '8000' } })
    fireEvent.change(within(prices).getByLabelText(/^Reason/), { target: { value: 'New supplier price' } })
    fireEvent.click(within(prices).getByRole('button', { name: 'Set price' }))
    await waitFor(() => expect(posted(PRICES)).toHaveLength(1))
    expect(posted(PRICES)[0]!.body).toEqual({ packId: BOX, premisesId: null, priceTzs: 8000, followsOrganization: false, effectiveFrom: TODAY, reason: 'New supplier price' })
  })

  it('the history shows which entry is in force, replaced or scheduled; only a scheduled one can be cancelled', async () => {
    signedInAs(owner())
    const old = entry({ priceTzs: 7000, effectiveFrom: '2026-11-01' })
    const current = entry({ priceTzs: 8000, effectiveFrom: '2026-12-01' })
    const next = entry({ priceTzs: 8500, effectiveFrom: '2027-01-01' })
    productPage(product(), { entries: [old, current, next], allowed: { organization: true } })
    routes[`${PRICES}/${next.id}/cancel`] = () => json(200, { ...next, status: 'Cancelled' })
    await open(`/catalogue/${ID}`)
    const prices = await region('Prices')
    const table = await within(prices).findByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => within(r).getAllByRole('cell')[4]!.textContent)).toEqual(['Scheduled', 'In force', 'Replaced'])
    expect(within(table).getAllByRole('button', { name: 'Cancel price' })).toHaveLength(1)
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Cancel price' }))
    expect(within(prices).getByText('Cancel the price of TZS 8,500 for Box, due to start on 1 Jan 2027? It will never apply.')).toBeTruthy()
    fireEvent.click(within(prices).getAllByRole('button', { name: 'Cancel price' }).at(-1)!)
    await waitFor(() => expect(posted(`${PRICES}/${next.id}/cancel`)).toHaveLength(1))
  })
})

describe('a premises range and its prices (Step 2.3 PR B)', () => {
  it('shows stock levels, today\'s price of each pack and where it comes from, and why a product still cannot be sold', async () => {
    signedInAs(gm())
    rangePage({
      rows: [row({ warning: 'range_no_rule_version' })],
      prices: [entry({ packId: BOX, priceTzs: 8000 }), entry({ premisesId: P1.id, packId: BOX, priceTzs: 7500, effectiveFrom: '2026-12-05' })],
      allowed: manage,
    })
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    expect(await within(range).findByText('min 100 · reorder at 200 · max 1000 (tablet)')).toBeTruthy()
    expect(within(range).getByText('No approved sale rule is in force: it cannot be sold here yet.')).toBeTruthy()
    const cells = within(range).getAllByRole('cell')
    expect(cells[2]!.textContent).toBe('Box: TZS 7,500 (this premises)Tablet: no price')
    // In the range, but its rule stops the sale: never shown as a green (sellable) badge.
    expect(within(range).getByText('In range').className).not.toMatch(/bg-accent/)
  })

  it('a Draft product in the range is in range, never shown as sellable (compliance review of PR B)', async () => {
    signedInAs(gm())
    rangePage({ rows: [row({ product: { ...row().product, lifecycle: 'Draft' } })], prices: [], allowed: manage })
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    const badge = await within(range).findByText('In range')
    expect(badge.className).not.toMatch(/bg-accent/)
    expect(within(range).getByText('Draft')).toBeTruthy()
  })

  it('a General Manager adds a product found in the catalogue, with stock levels', async () => {
    signedInAs(gm())
    rangePage({ rows: [row()], prices: [], allowed: manage })
    const found: ProductSummary[] = [
      { id: ID, productNumber: 1, genericName: 'Paracetamol', brandName: null, strength: '500 mg', dosageForm: 'Tablet', category: 'Medicine', lifecycle: 'Active', demo: false, baseUnit: 'tablet', packs: [] },
      { id: OTHER, productNumber: 2, genericName: 'Amoxicillin', brandName: 'Amoxil', strength: '250 mg', dosageForm: 'Capsule', category: 'Medicine', lifecycle: 'Active', demo: false, baseUnit: 'capsule', packs: [] },
    ]
    routes[`${C}/products?q=amo`] = () => json(200, found)
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    fireEvent.click(await within(range).findByRole('button', { name: 'Add product' }))
    fireEvent.change(within(range).getByLabelText('Find a product'), { target: { value: 'amo' } })
    fireEvent.click(within(range).getByRole('button', { name: 'Find' }))
    // Paracetamol is already in the range: only Amoxicillin is offered.
    const pick = (await within(range).findByLabelText('Product')) as HTMLSelectElement
    expect([...pick.options].map((o) => o.textContent)).toEqual(['Amoxicillin 250 mg Capsule (Amoxil)'])
    fireEvent.change(within(range).getByLabelText(/^Minimum/), { target: { value: '50' } })
    fireEvent.change(within(range).getByLabelText(/^Maximum/), { target: { value: '20' } })
    fireEvent.click(within(range).getAllByRole('button', { name: 'Add product' }).at(-1)!)
    expect(await within(range).findByText(/^Stock levels must be in order/)).toBeTruthy()
    expect(posted(RANGE)).toHaveLength(0)
    fireEvent.change(within(range).getByLabelText(/^Maximum/), { target: { value: '500' } })
    fireEvent.click(within(range).getAllByRole('button', { name: 'Add product' }).at(-1)!)
    await waitFor(() => expect(posted(RANGE)).toHaveLength(1))
    expect(posted(RANGE)[0]!.body).toEqual({ productId: OTHER, minQty: 50, reorderPoint: null, maxQty: 500 })
  })

  it('changing stock levels sends only what changed; stopping the sale names the revision seen', async () => {
    signedInAs(gm())
    rangePage({ rows: [row()], prices: [], allowed: manage })
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    const actions = await within(range).findByRole('group', { name: 'Paracetamol 500 mg Tablet' })
    fireEvent.click(within(actions).getByRole('button', { name: 'Stock levels' }))
    fireEvent.change(within(range).getByLabelText(/^Reorder at/), { target: { value: '250' } })
    fireEvent.click(within(range).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(posted(`${RANGE}/${ID}`)).toHaveLength(1))
    expect(posted(`${RANGE}/${ID}`)[0]!.body).toEqual({ reorderPoint: 250, revision: 3 })
    fireEvent.click(await within(range).findByRole('button', { name: 'Take out of range' }))
    expect(within(range).getByText(/It can no longer be sold here/)).toBeTruthy()
    fireEvent.click(within(range).getAllByRole('button', { name: 'Take out of range' }).at(-1)!)
    await waitFor(() => expect(posted(`${RANGE}/${ID}`)).toHaveLength(2))
    expect(posted(`${RANGE}/${ID}`)[1]!.body).toEqual({ active: false, revision: 3 })
  })

  it('a premises goes back to the organization price, and may cancel its own scheduled price', async () => {
    signedInAs(gm())
    const scheduled = entry({ premisesId: P1.id, priceTzs: 9000, effectiveFrom: '2026-12-24' })
    rangePage({ rows: [row()], prices: [entry(), scheduled], allowed: manage })
    routes[PRICES] = () => json(201, entry())
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    fireEvent.click(await within(range).findByRole('button', { name: 'Price' }))
    expect(within(range).getByText('Box: TZS 9,000 · 24 Dec 2026')).toBeTruthy()
    fireEvent.click(within(range).getByLabelText('Use the organization price'))
    expect(within(range).queryByLabelText('Price (TZS)')).toBeNull()
    fireEvent.click(within(range).getByRole('button', { name: 'Set price' }))
    await waitFor(() => expect(posted(PRICES)).toHaveLength(1))
    expect(posted(PRICES)[0]!.body).toEqual({ packId: BOX, premisesId: P1.id, priceTzs: null, followsOrganization: true, effectiveFrom: TODAY, reason: null })
  })

  it('staff who may not manage the range read it, and it reads in Kiswahili', async () => {
    signedInAs(me({ user: { id: 'ph1', name: 'Faraja Mushi', username: 'hola.pic01' }, roles: ['Superintendent / PIC'], assignments: [{ role: 'Superintendent / PIC', premisesId: P1.id }], mfa: { required: true, enabled: true } }))
    rangePage({ rows: [row({ active: false })], prices: [], allowed: { manage: false, prices: false, organizationPrices: false, authorize: false } })
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    expect(await within(range).findByText('Not in range')).toBeTruthy()
    expect(within(range).queryByRole('button')).toBeNull()
    await act(() => setLanguage('sw'))
    const sw = await region('Bidhaa na bei za tawi')
    expect(within(sw).getByText('Haiko kwenye orodha')).toBeTruthy()
  })
})

describe('AC-31: prescription and controlled medicines wait for the pharmacist in charge (Step 2.3 PR C, provisional)', () => {
  const pic = () =>
    me({ user: { id: 'ph1', name: 'Faraja Mushi', username: 'hola.pic01' }, roles: ['Superintendent / PIC'], assignments: [{ role: 'Superintendent / PIC', premisesId: P1.id }], mfa: { required: true, enabled: true } })
  const readOnly = { manage: false, prices: false, organizationPrices: false }
  const target = { id: 'rv2', version: 2, prescriptionRequired: true, controlled: false }
  const waiting = () => row({ needsAuthorization: true, authorizationTarget: target, awaitingAuthorization: true })
  const authorized = (more: Partial<ReturnType<typeof row>> = {}) =>
    row({
      needsAuthorization: true,
      authorizationTarget: target,
      authorizedBy: 'ph1',
      authorizedAt: '2026-12-08T07:00:00.000Z',
      authorizationCredentialId: 'cred1',
      authorizedRuleVersionId: 'rv2',
      authorizedRuleVersion: 2,
      ...more,
    })

  it('one awaiting authorization says so and is never shown as sellable; a General Manager cannot authorize', async () => {
    signedInAs(gm())
    rangePage({ rows: [waiting()], prices: [], allowed: manage })
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    expect(await within(range).findByText('Awaiting pharmacist authorization')).toBeTruthy()
    expect(within(range).getByText('In range').className).not.toMatch(/bg-accent/)
    expect(within(range).queryByRole('button', { name: 'Authorize' })).toBeNull()
    expect(within(range).queryByRole('button', { name: 'Decline' })).toBeNull()
  })

  it('the pharmacist in charge authorizes only after attesting, naming the rule version and the revision seen', async () => {
    signedInAs(pic())
    rangePage({ rows: [waiting()], prices: [], allowed: { ...readOnly, authorize: true } })
    routes[`${RANGE}/${ID}/authorize`] = () => json(200, authorized({ revision: 4 }))
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    fireEvent.click(await within(range).findByRole('button', { name: 'Authorize' }))
    expect(within(range).getByText(/I hold the Superintendent \/ PIC role at Malangali and a valid Pharmacist credential recorded there/)).toBeTruthy()
    expect(within(range).getByText(/a prescription medicine under rule version 2/)).toBeTruthy()
    const confirm = within(range).getAllByRole('button', { name: 'Authorize' }).at(-1)! as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.click(within(range).getByRole('checkbox'))
    fireEvent.click(confirm)
    await waitFor(() => expect(posted(`${RANGE}/${ID}/authorize`)).toHaveLength(1))
    expect(posted(`${RANGE}/${ID}/authorize`)[0]!.body).toEqual({ revision: 3, attested: true })
  })

  it('one authorized under an earlier rule version waits again under the new one (AC-31)', async () => {
    signedInAs(pic())
    rangePage({
      rows: [authorized({ authorizationTarget: { ...target, id: 'rv3', version: 3, controlled: true }, awaitingAuthorization: true })],
      prices: [],
      allowed: { ...readOnly, authorize: true },
    })
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    expect(await within(range).findByText('Awaiting pharmacist authorization')).toBeTruthy()
    expect(within(range).getByText(/^Previously authorized by you · .* · under rule version 2, which no longer applies$/i)).toBeTruthy()
    expect(within(range).queryByRole('button', { name: 'Withdraw authorization' })).toBeNull()
    fireEvent.click(within(range).getByRole('button', { name: 'Authorize' }))
    expect(within(range).getByText(/a controlled medicine under rule version 3/)).toBeTruthy()
  })

  it('the pharmacist in charge withdraws an authorization with a reason; it stays in the range', async () => {
    signedInAs(pic())
    rangePage({ rows: [authorized()], prices: [], allowed: { ...readOnly, authorize: true } })
    routes[`${RANGE}/${ID}/withdraw`] = () => json(200, row({ needsAuthorization: true, authorizationTarget: target, awaitingAuthorization: true, revision: 4 }))
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    fireEvent.click(await within(range).findByRole('button', { name: 'Withdraw authorization' }))
    expect(within(range).getByText(/It stays in the range but cannot be sold here/)).toBeTruthy()
    fireEvent.change(within(range).getByLabelText(/^Reason/), { target: { value: 'Licence condition changed' } })
    fireEvent.click(within(range).getAllByRole('button', { name: 'Withdraw authorization' }).at(-1)!)
    await waitFor(() => expect(posted(`${RANGE}/${ID}/withdraw`)).toHaveLength(1))
    expect(posted(`${RANGE}/${ID}/withdraw`)[0]!.body).toEqual({ revision: 3, reason: 'Licence condition changed' })
  })

  it('a General Manager cannot withdraw an authorization', async () => {
    signedInAs(gm())
    rangePage({ rows: [authorized()], prices: [], allowed: manage })
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    expect(await within(range).findByText(/^Authorized by/)).toBeTruthy()
    expect(within(range).queryByRole('button', { name: 'Withdraw authorization' })).toBeNull()
  })

  it('the pharmacist declines with a reason; the product leaves the range', async () => {
    signedInAs(pic())
    rangePage({ rows: [waiting()], prices: [], allowed: { ...readOnly, authorize: true } })
    routes[`${RANGE}/${ID}/decline`] = () => json(200, row({ needsAuthorization: true, active: false, revision: 4 }))
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    fireEvent.click(await within(range).findByRole('button', { name: 'Decline' }))
    expect(within(range).getByText(/It leaves the range at Malangali/)).toBeTruthy()
    fireEvent.change(within(range).getByLabelText(/^Reason/), { target: { value: 'Not for this branch' } })
    fireEvent.click(within(range).getAllByRole('button', { name: 'Decline' }).at(-1)!)
    await waitFor(() => expect(posted(`${RANGE}/${ID}/decline`)).toHaveLength(1))
    expect(posted(`${RANGE}/${ID}/decline`)[0]!.body).toEqual({ revision: 3, reason: 'Not for this branch' })
  })

  it('an authorized one shows who authorized it, when and under which rule version, in Kiswahili too', async () => {
    signedInAs(pic())
    rangePage({ rows: [authorized()], prices: [], allowed: { ...readOnly, authorize: true } })
    await open(`/premises/${P1.id}`)
    const range = await region('Range and prices')
    expect(await within(range).findByText(/^Authorized by you · .* · rule version 2$/i)).toBeTruthy()
    expect(within(range).queryByText('Awaiting pharmacist authorization')).toBeNull()
    expect(within(range).queryByRole('button', { name: 'Authorize' })).toBeNull()
    await act(() => setLanguage('sw'))
    const sw = await region('Bidhaa na bei za tawi')
    expect(within(sw).getByText(/^Imeidhinishwa na wewe · .* · toleo la kanuni 2$/i)).toBeTruthy()
  })
})
