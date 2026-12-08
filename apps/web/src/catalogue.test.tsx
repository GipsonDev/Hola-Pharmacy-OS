import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { setLanguage } from './i18n/index.ts'
import type { Product, ProductSummary } from './lib/catalogue.ts'
import { calls, json, me, open, owner, P1, posted, routes, signedInAs } from './test/harness.tsx'

const C = '/v1/catalogue'
const ID = '11111111-1111-4111-8111-111111111111'

const packs = [
  { id: 'k1', code: 'TAB', label: 'Tablet', factor: 1, gtin: null, internalCode: 'P000001-TAB', retiredOn: null, createdAt: '2026-12-08T08:00:00.000Z' },
  { id: 'k2', code: 'STRIP', label: 'Strip', factor: 10, gtin: null, internalCode: 'P000001-STRIP', retiredOn: null, createdAt: '2026-12-08T08:00:00.000Z' },
  { id: 'k3', code: 'BOX', label: 'Box', factor: 100, gtin: '4006381333931', internalCode: 'P000001-BOX', retiredOn: null, createdAt: '2026-12-08T08:00:00.000Z' },
]

const product = (over: Partial<Product> = {}): Product => ({
  id: ID,
  productNumber: 1,
  genericName: 'Demo Paracetamol',
  brandName: null,
  strength: '500 mg',
  dosageForm: 'Tablet',
  route: 'Oral',
  manufacturer: null,
  registrationReference: null,
  category: 'Medicine',
  storage: null,
  baseUnit: 'tablet',
  lifecycle: 'Draft',
  demo: false,
  revision: 3,
  createdBy: 'owner1',
  createdAt: '2026-12-08T08:00:00.000Z',
  updatedAt: '2026-12-08T08:00:00.000Z',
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
  packs,
  allowed: { edit: true, editClinical: true, addPack: true, moves: ['Withdrawn'], setTaxCode: false },
  ...over,
})

const summary = (p: Product): ProductSummary => ({
  id: p.id,
  productNumber: p.productNumber,
  genericName: p.genericName,
  brandName: p.brandName,
  strength: p.strength,
  dosageForm: p.dosageForm,
  category: p.category,
  lifecycle: p.lifecycle,
  demo: p.demo,
  baseUnit: p.baseUnit,
  packs: p.packs.map(({ code, label, factor, gtin, internalCode }) => ({ code, label, factor, gtin, internalCode })),
})

const rights = (edit: boolean, approver = false) => {
  routes[`${C}/rights`] = () => json(200, { edit, approver, owner: !approver && edit })
}

const pharmacist = () =>
  me({ user: { id: 'ph1', name: 'Faraja Mushi', username: 'hola.pic01' }, roles: ['Superintendent / PIC'], assignments: [{ role: 'Superintendent / PIC', premisesId: P1.id }], mfa: { required: true, enabled: true } })

/** A product page whose lifecycle moves are answered by `after`. */
function productApi(p: Product, after?: (body: unknown) => Product) {
  routes[`${C}/products/${ID}`] = () => json(200, p)
  routes[`${C}/products/${ID}/lifecycle`] = (_m, body) => json(200, after ? after(body) : p)
  routes[`${C}/products/${ID}/rule-versions`] = () => json(200, { versions: [], inForceId: null, today: '2026-12-08' })
}

describe('catalogue screens (Step 2.1, AC-09)', () => {
  it('every staff member reads the catalogue: state, demo label and the pack line; a cashier cannot add', async () => {
    signedInAs(me())
    rights(false)
    routes[`${C}/products`] = () => json(200, [summary(product({ demo: true }))])
    await open('/catalogue')
    const row = (await screen.findByText('Demo Paracetamol 500 mg Tablet', { selector: '.font-medium' })).closest('tr')!
    expect(within(row).getByText('Draft')).toBeTruthy()
    expect(within(row).getByText('Demo')).toBeTruthy()
    expect(within(row).getByText('1 Box = 10 × Strip · 1 Strip = 10 × Tablet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull()
  })

  it('searches by name, GTIN or internal code, and by state', async () => {
    signedInAs(me())
    rights(false)
    routes[`${C}/products`] = () => json(200, [])
    routes[`${C}/products?q=4006381333931&lifecycle=Active`] = () => json(200, [summary(product({ lifecycle: 'Active' }))])
    await open('/catalogue')
    fireEvent.change(await screen.findByLabelText('Search'), { target: { value: ' 4006381333931 ' } })
    fireEvent.change(screen.getByLabelText('State'), { target: { value: 'Active' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByText('Demo Paracetamol 500 mg Tablet', { selector: '.font-medium' })).toBeTruthy()
  })

  it('adds a product with its pack rows; the pack line shows how it breaks, and a GTIN is sent exactly as typed', async () => {
    signedInAs(owner())
    rights(true)
    routes[`${C}/products`] = (method) => (method === 'POST' ? json(201, product()) : json(200, []))
    productApi(product())
    await open('/catalogue')
    fireEvent.click(await screen.findByRole('button', { name: 'Add product' }))
    fireEvent.change(screen.getByLabelText('Generic name'), { target: { value: ' Demo Paracetamol ' } })
    fireEvent.change(screen.getByLabelText(/^Strength/), { target: { value: '500 mg' } })
    fireEvent.change(screen.getByLabelText('Base unit'), { target: { value: 'tablet' } })
    fireEvent.change(document.getElementById('np-pack-0-code')!, { target: { value: 'tab' } })
    fireEvent.change(document.getElementById('np-pack-0-label')!, { target: { value: 'Tablet' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add a pack' }))
    fireEvent.change(document.getElementById('np-pack-1-code')!, { target: { value: 'BOX' } })
    fireEvent.change(document.getElementById('np-pack-1-label')!, { target: { value: 'Box' } })
    fireEvent.change(document.getElementById('np-pack-1-factor')!, { target: { value: '100' } })
    fireEvent.change(document.getElementById('np-pack-1-gtin')!, { target: { value: '04006381333931' } })
    expect(screen.getByText('1 Box = 100 × Tablet')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add product' }))
    await waitFor(() => expect(posted(`${C}/products`)).toHaveLength(1))
    expect(posted(`${C}/products`)[0]!.body).toEqual({
      genericName: 'Demo Paracetamol',
      brandName: null,
      strength: '500 mg',
      dosageForm: null,
      route: null,
      manufacturer: null,
      registrationReference: null,
      category: 'Medicine',
      storage: null,
      baseUnit: 'tablet',
      packs: [
        { code: 'TAB', label: 'Tablet', factor: 1, gtin: null },
        { code: 'BOX', label: 'Box', factor: 100, gtin: '04006381333931' },
      ],
    })
    expect(await screen.findByRole('region', { name: 'Packs' })).toBeTruthy()
  })

  it('refuses a factor of 2.5 or packs that do not break whole, before sending anything (AC-09)', async () => {
    signedInAs(owner())
    rights(true)
    routes[`${C}/products`] = () => json(200, [])
    await open('/catalogue')
    fireEvent.click(await screen.findByRole('button', { name: 'Add product' }))
    fireEvent.change(screen.getByLabelText('Generic name'), { target: { value: 'Demo' } })
    fireEvent.change(screen.getByLabelText('Base unit'), { target: { value: 'tablet' } })
    fireEvent.change(document.getElementById('np-pack-0-code')!, { target: { value: 'TAB' } })
    fireEvent.change(document.getElementById('np-pack-0-label')!, { target: { value: 'Tablet' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add a pack' }))
    fireEvent.change(document.getElementById('np-pack-1-code')!, { target: { value: 'BOX' } })
    fireEvent.change(document.getElementById('np-pack-1-label')!, { target: { value: 'Box' } })
    fireEvent.change(document.getElementById('np-pack-1-factor')!, { target: { value: '2.5' } })
    expect(screen.getByText('Complete the packs to see how they break down.')).toBeTruthy()
    fireEvent.submit(document.getElementById('np-pack-1-factor')!.closest('form')!)
    expect(await screen.findByText(/0 or 2.5 is not allowed/)).toBeTruthy()
    expect(posted(`${C}/products`)).toHaveLength(0)
  })

  it('a pharmacist approves the revision they looked at, after confirming; the same reviewer is flagged', async () => {
    signedInAs(pharmacist())
    rights(true, true)
    const reviewed = product({ lifecycle: 'Reviewed', reviewedBy: 'ph1', reviewedAt: '2026-12-08T09:00:00.000Z', allowed: { edit: true, editClinical: true, addPack: true, moves: ['Approved', 'Draft', 'Withdrawn'], setTaxCode: false } })
    productApi(reviewed, () => ({ ...reviewed, lifecycle: 'Approved', approvedBy: 'ph1', approvedAt: '2026-12-08T10:00:00.000Z', revision: 4 }))
    await open(`/catalogue/${ID}`)
    const lifecycle = await screen.findByRole('region', { name: 'Review and approval' })
    fireEvent.click(within(lifecycle).getByRole('button', { name: 'Approve' }))
    const confirm = within(lifecycle).getByRole('button', { name: 'Approve' })
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(lifecycle).getByRole('checkbox'))
    routes[`${C}/products/${ID}`] = () => json(200, { ...reviewed, lifecycle: 'Approved', approvedBy: 'ph1', approvedAt: '2026-12-08T10:00:00.000Z', revision: 4, allowed: { edit: true, editClinical: false, addPack: true, moves: ['Withdrawn'], setTaxCode: false } })
    fireEvent.click(confirm)
    await waitFor(() => expect(posted(`${C}/products/${ID}/lifecycle`)).toHaveLength(1))
    expect(posted(`${C}/products/${ID}/lifecycle`)[0]!.body).toEqual({ to: 'Approved', revision: 3 })
    expect(await screen.findByText('Reviewed and approved by the same person')).toBeTruthy()
    expect(within(lifecycle).getAllByText(/^You ·/)).toHaveLength(2)
  })

  it('a product that changes while a form is open is not approved or saved from the old view (security review of PR B)', async () => {
    signedInAs(pharmacist())
    rights(true, true)
    const reviewed = product({ lifecycle: 'Reviewed', reviewedBy: 'ph1', reviewedAt: '2026-12-08T09:00:00.000Z', allowed: { edit: true, editClinical: true, addPack: true, moves: ['Approved', 'Draft', 'Withdrawn'], setTaxCode: false } })
    productApi(reviewed)
    const app = await open(`/catalogue/${ID}`)
    const lifecycle = await screen.findByRole('region', { name: 'Review and approval' })
    fireEvent.click(within(lifecycle).getByRole('button', { name: 'Approve' }))
    fireEvent.click(within(lifecycle).getByRole('checkbox'))
    const details = await screen.findByRole('region', { name: 'Details' })
    fireEvent.click(within(details).getByRole('button', { name: 'Edit' }))
    // Someone else changes the brand meanwhile; the page refetches (window focus, another change).
    routes[`${C}/products/${ID}`] = () => json(200, { ...reviewed, brandName: 'Other brand', revision: 4 })
    await act(() => app.queryClient.invalidateQueries())
    await waitFor(() => expect(screen.getAllByText(/This product changed since you opened it/)).toHaveLength(2))
    expect((within(lifecycle).getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(details).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    expect(posted(`${C}/products/${ID}/lifecycle`)).toHaveLength(0)
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0)
  })

  it('withdrawing needs a reason', async () => {
    signedInAs(owner())
    rights(true)
    productApi(product())
    await open(`/catalogue/${ID}`)
    const lifecycle = await screen.findByRole('region', { name: 'Review and approval' })
    fireEvent.click(within(lifecycle).getByRole('button', { name: 'Withdraw' }))
    const submit = within(lifecycle).getByRole('button', { name: 'Withdraw' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.change(within(lifecycle).getByLabelText('Reason'), { target: { value: 'Duplicate entry' } })
    fireEvent.click(submit)
    await waitFor(() => expect(posted(`${C}/products/${ID}/lifecycle`)).toHaveLength(1))
    expect(posted(`${C}/products/${ID}/lifecycle`)[0]!.body).toEqual({ to: 'Withdrawn', revision: 3, reason: 'Duplicate entry' })
  })

  it('after approval the Owner sees the product but cannot edit it; a pharmacist edits only what is not frozen', async () => {
    const approved = { lifecycle: 'Approved' as const, approvedBy: 'ph1', approvedAt: '2026-12-08T10:00:00.000Z' }
    signedInAs(owner())
    rights(true)
    productApi(product({ ...approved, allowed: { edit: false, editClinical: false, addPack: false, moves: ['Active', 'Withdrawn'], setTaxCode: false } }))
    await open(`/catalogue/${ID}`)
    const details = await screen.findByRole('region', { name: 'Details' })
    expect(within(details).getByText(/the clinical and regulatory details and pack sizes are fixed/)).toBeTruthy()
    expect(within(details).queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(within(await screen.findByRole('region', { name: 'Packs' })).queryByRole('button', { name: /Retire/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Make Active' })).toBeTruthy()
  })

  it('a pharmacist editing an approved product changes the storage only; frozen fields are locked and not sent', async () => {
    signedInAs(pharmacist())
    rights(true, true)
    routes[`${C}/products/${ID}`] = (method) =>
      method === 'PATCH'
        ? json(200, product())
        : json(200, product({ lifecycle: 'Approved', allowed: { edit: true, editClinical: false, addPack: true, moves: ['Withdrawn'], setTaxCode: false } }))
    await open(`/catalogue/${ID}`)
    const details = await screen.findByRole('region', { name: 'Details' })
    fireEvent.click(within(details).getByRole('button', { name: 'Edit' }))
    expect((within(details).getByLabelText('Generic name') as HTMLInputElement).disabled).toBe(true)
    expect((within(details).getByLabelText('Category') as HTMLSelectElement).disabled).toBe(true)
    fireEvent.change(within(details).getByLabelText(/^Storage/), { target: { value: 'Below 25 °C' } })
    fireEvent.click(within(details).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1))
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ storage: 'Below 25 °C' })
  })

  it('shows the pack table largest first, with what each pack holds and its internal code', async () => {
    signedInAs(me())
    rights(false)
    productApi(product({ allowed: { edit: false, editClinical: false, addPack: false, moves: [], setTaxCode: false } }))
    await open(`/catalogue/${ID}`)
    const table = within(await screen.findByRole('region', { name: 'Packs' })).getByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => within(r).getAllByRole('cell')[0]!.textContent)).toEqual(['BOX', 'STRIP', 'TAB'])
    expect(within(rows[0]!).getByText('10 × Strip')).toBeTruthy()
    expect(within(rows[0]!).getByText('4006381333931')).toBeTruthy()
    expect(within(rows[2]!).getByText('Base unit')).toBeTruthy()
  })

  it('reads in Kiswahili', async () => {
    signedInAs(me())
    rights(false)
    routes[`${C}/products`] = () => json(200, [summary(product({ demo: true }))])
    await open('/catalogue')
    await screen.findByText('Demo Paracetamol 500 mg Tablet', { selector: '.font-medium' })
    await act(() => setLanguage('sw'))
    expect(await screen.findByRole('heading', { name: 'Orodha ya bidhaa', level: 1 })).toBeTruthy()
    const row = within(screen.getByRole('table'))
    expect(row.getByText('Rasimu')).toBeTruthy()
    expect(row.getByText('Mfano wa kubuni')).toBeTruthy()
    expect(row.getByText('Box 1 = 10 × Strip · Strip 1 = 10 × Tablet')).toBeTruthy()
  })
})
