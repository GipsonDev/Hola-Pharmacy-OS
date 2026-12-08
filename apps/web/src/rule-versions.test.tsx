import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { setLanguage } from './i18n/index.ts'
import type { Product, RuleVersionList, RuleVersionView } from './lib/catalogue.ts'
import { calls, json, me, open, owner, P1, posted, routes, signedInAs } from './test/harness.tsx'

const C = '/v1/catalogue'
const ID = '11111111-1111-4111-8111-111111111111'
const RULES = `${C}/products/${ID}/rule-versions`
const TODAY = '2026-12-08'

const product = (over: Partial<Product> = {}): Product => ({
  id: ID,
  productNumber: 1,
  genericName: 'Amoxicillin',
  brandName: null,
  strength: '250 mg',
  dosageForm: 'Capsule',
  route: 'Oral',
  manufacturer: null,
  registrationReference: null,
  category: 'Medicine',
  storage: null,
  baseUnit: 'capsule',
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
  packs: [{ id: 'k1', code: 'CAP', label: 'Capsule', factor: 1, gtin: null, internalCode: 'P000001-CAP', retiredOn: null, createdAt: '2026-12-01T08:00:00.000Z' }],
  allowed: { edit: true, editClinical: false, addPack: true, moves: [], setTaxCode: false },
  ...over,
})

const version = (over: Partial<RuleVersionView> = {}): RuleVersionView => ({
  id: 'v1',
  productId: ID,
  version: 1,
  status: 'Draft',
  permittedCategories: ['Retail Pharmacy'],
  prescriptionRequired: true,
  controlled: false,
  sourceReference: 'TMDA prescription list 2026',
  sourceAuthority: 'TMDA',
  sourceCheckedOn: '2026-12-07',
  effectiveFrom: TODAY,
  effectiveTo: null,
  demo: false,
  revision: 2,
  createdBy: 'ph1',
  createdAt: '2026-12-08T07:00:00.000Z',
  updatedAt: '2026-12-08T07:00:00.000Z',
  submittedBy: null,
  submittedAt: null,
  approvedBy: null,
  approvedAt: null,
  suspendedBy: null,
  suspendedAt: null,
  allowed: { edit: true, moves: ['Pending review'] },
  ...over,
})

const pharmacist = () =>
  me({ user: { id: 'ph1', name: 'Faraja Mushi', username: 'hola.pic01' }, roles: ['Superintendent / PIC'], assignments: [{ role: 'Superintendent / PIC', premisesId: P1.id }], mfa: { required: true, enabled: true } })

/** A product page whose rule versions are `list`; `rights` as the API gives them. */
function page(list: Omit<RuleVersionList, 'today'>, rights = { edit: true, approver: true, owner: false }, p = product()) {
  routes[`${C}/rights`] = () => json(200, rights)
  routes[`${C}/products/${ID}`] = () => json(200, p)
  routes[RULES] = (method) => (method === 'POST' ? json(201, version()) : json(200, { ...list, today: TODAY }))
}

const rulesRegion = () => screen.findByRole('region', { name: 'Sale rules' })
const card = async (n: number) => within(await rulesRegion()).findByRole('article', { name: `Version ${n}` })

describe('sale rule versions on the product page (Step 2.2 PR B, AC-05, AC-06)', () => {
  it('a pharmacist approves after confirming what the version says; self-approval is warned and then flagged', async () => {
    signedInAs(pharmacist())
    const pending = version({ status: 'Pending review', submittedBy: 'ph1', submittedAt: '2026-12-08T08:00:00.000Z', allowed: { edit: false, moves: ['Approved', 'Draft'] } })
    page({ versions: [pending], inForceId: null })
    routes[`${RULES}/v1/status`] = () => json(200, pending)
    await open(`/catalogue/${ID}`)
    const region = await rulesRegion()
    expect(await within(region).findByText('No approved version is in force today: this product cannot be sold at any premises.')).toBeTruthy()
    const v1 = await card(1)
    fireEvent.click(within(v1).getByRole('button', { name: 'Approve' }))
    expect(within(v1).getByText(/You submitted this version/)).toBeTruthy()
    // The attestation names what is confirmed: the facts are repeated next to the checkbox.
    const form = within(v1).getByRole('checkbox').closest('form')!
    expect(within(form).getByText('Retail pharmacy')).toBeTruthy()
    expect(within(form).getByText('Prescription required')).toBeTruthy()
    expect(within(form).getByText('TMDA prescription list 2026 · issued by TMDA · checked 7 Dec 2026')).toBeTruthy()
    expect(within(form).getByText(/version 1 of Amoxicillin 250 mg Capsule matches its source, and that from 8 Dec 2026/)).toBeTruthy()
    const approve = within(form).getByRole('button', { name: 'Approve' }) as HTMLButtonElement
    expect(approve.disabled).toBe(true)
    fireEvent.click(within(form).getByRole('checkbox'))
    const approved = { ...pending, status: 'Approved' as const, approvedBy: 'ph1', approvedAt: '2026-12-08T09:00:00.000Z', revision: 3, allowed: { edit: false, moves: ['Suspended' as const] } }
    routes[RULES] = () => json(200, { versions: [approved], inForceId: 'v1', today: TODAY })
    fireEvent.click(approve)
    await waitFor(() => expect(posted(`${RULES}/v1/status`)).toHaveLength(1))
    expect(posted(`${RULES}/v1/status`)[0]!.body).toEqual({ to: 'Approved', revision: 2 })
    expect(await within(region).findByText('In force today: version 1.')).toBeTruthy()
    expect(within(region).getByText('Submitted and approved by the same person')).toBeTruthy()
  })

  it('warns, and does not offer approval, when it would cancel an approved version scheduled to start later', async () => {
    signedInAs(pharmacist())
    const scheduled = version({ id: 'v1', version: 1, status: 'Approved', effectiveFrom: '2027-01-01', approvedBy: 'ph2', approvedAt: '2026-12-01T09:00:00.000Z', allowed: { edit: false, moves: ['Suspended'] } })
    const pending = version({ id: 'v2', version: 2, status: 'Pending review', submittedBy: 'ph2', submittedAt: '2026-12-08T08:00:00.000Z', allowed: { edit: false, moves: ['Approved', 'Draft'] } })
    page({ versions: [pending, scheduled], inForceId: null })
    await open(`/catalogue/${ID}`)
    const v2 = await card(2)
    fireEvent.click(within(v2).getByRole('button', { name: 'Approve' }))
    expect(within(v2).getByText(/Approving this would cancel version 1, approved to start on 1 Jan 2027/)).toBeTruthy()
    fireEvent.click(within(v2).getByRole('checkbox'))
    expect((within(v2).getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
    expect(posted(`${RULES}/v2/status`)).toHaveLength(0)
  })

  it('suspending needs a reason and blocks the sale until a new version is approved', async () => {
    signedInAs(owner())
    const approved = version({ status: 'Approved', approvedBy: 'ph1', approvedAt: '2026-12-08T09:00:00.000Z', submittedBy: 'owner1', allowed: { edit: false, moves: ['Suspended'] } })
    page({ versions: [approved], inForceId: 'v1' }, { edit: true, approver: false, owner: true })
    routes[`${RULES}/v1/status`] = () => json(200, approved)
    await open(`/catalogue/${ID}`)
    const v1 = await card(1)
    fireEvent.click(within(v1).getByRole('button', { name: 'Suspend' }))
    expect(within(v1).getByText(/stops selling at every premises/)).toBeTruthy()
    const submit = within(v1).getByRole('button', { name: 'Suspend' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.change(within(v1).getByLabelText('Reason'), { target: { value: 'TMDA reclassified it' } })
    routes[RULES] = () => json(200, { versions: [{ ...approved, status: 'Suspended', suspendedBy: 'owner1', suspendedAt: '2026-12-08T10:00:00.000Z', allowed: { edit: false, moves: [] } }], inForceId: 'v1', today: TODAY })
    fireEvent.click(submit)
    await waitFor(() => expect(posted(`${RULES}/v1/status`)).toHaveLength(1))
    expect(posted(`${RULES}/v1/status`)[0]!.body).toEqual({ to: 'Suspended', revision: 2, reason: 'TMDA reclassified it' })
    expect(await screen.findByText('Version 1 is suspended: this product cannot be sold at any premises until a new version is approved.')).toBeTruthy()
  })

  it('a new version is filled in from the latest one, starts today, and is checked before sending', async () => {
    signedInAs(owner())
    const approved = version({ status: 'Approved', allowed: { edit: false, moves: ['Suspended'] } })
    page({ versions: [approved], inForceId: 'v1' }, { edit: true, approver: false, owner: true })
    await open(`/catalogue/${ID}`)
    const region = await rulesRegion()
    fireEvent.click(await within(region).findByRole('button', { name: 'New version' }))
    expect((within(region).getByLabelText('Retail pharmacy') as HTMLInputElement).checked).toBe(true)
    expect((within(region).getByLabelText('Applies from') as HTMLInputElement).value).toBe(TODAY)
    expect((within(region).getByLabelText(/^Source last checked on/) as HTMLInputElement).value).toBe('')
    fireEvent.click(within(region).getByLabelText('Retail pharmacy'))
    fireEvent.click(within(region).getByRole('button', { name: 'New version' }))
    expect(await within(region).findByText('Choose at least one premises type that may sell it')).toBeTruthy()
    expect(posted(RULES)).toHaveLength(0)
    fireEvent.click(within(region).getByLabelText('ADDO (accredited drug dispensing outlet)'))
    fireEvent.click(within(region).getByLabelText('Retail pharmacy'))
    fireEvent.click(within(region).getByLabelText('Prescription required'))
    fireEvent.change(within(region).getByLabelText(/^Source last checked on/), { target: { value: TODAY } })
    fireEvent.click(within(region).getByRole('button', { name: 'New version' }))
    await waitFor(() => expect(posted(RULES)).toHaveLength(1))
    expect(posted(RULES)[0]!.body).toEqual({
      permittedCategories: ['Retail Pharmacy', 'ADDO'],
      prescriptionRequired: false,
      controlled: false,
      sourceReference: 'TMDA prescription list 2026',
      sourceAuthority: 'TMDA',
      sourceCheckedOn: TODAY,
      effectiveFrom: TODAY,
      effectiveTo: null,
    })
  })

  it('a new version never copies a suspended version: with none approved in force it starts blank (security review of PR B)', async () => {
    signedInAs(owner())
    const suspended = version({ status: 'Suspended', controlled: true, allowed: { edit: false, moves: [] } })
    page({ versions: [suspended], inForceId: 'v1' }, { edit: true, approver: false, owner: true })
    await open(`/catalogue/${ID}`)
    const region = await rulesRegion()
    fireEvent.click(await within(region).findByRole('button', { name: 'New version' }))
    expect((within(region).getByLabelText('Retail pharmacy') as HTMLInputElement).checked).toBe(false)
    expect((within(region).getByLabelText('Controlled medicine') as HTMLInputElement).checked).toBe(false)
    expect((within(region).getByLabelText('Source reference') as HTMLInputElement).value).toBe('')
  })

  it('editing a Draft sends only what changed, with the revision it was opened from', async () => {
    signedInAs(owner())
    page({ versions: [version()], inForceId: null }, { edit: true, approver: false, owner: true })
    routes[`${RULES}/v1`] = () => json(200, version())
    await open(`/catalogue/${ID}`)
    const v1 = await card(1)
    fireEvent.click(within(v1).getByRole('button', { name: 'Edit' }))
    fireEvent.click(within(v1).getByLabelText('Controlled medicine'))
    fireEvent.click(within(v1).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1))
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ controlled: true, revision: 2 })
  })

  it('a Draft is not submitted without the source authority (spec §3.4 source register)', async () => {
    signedInAs(owner())
    page({ versions: [version({ sourceAuthority: null })], inForceId: null }, { edit: true, approver: false, owner: true })
    await open(`/catalogue/${ID}`)
    const v1 = await card(1)
    expect(within(v1).getByText('TMDA prescription list 2026 · issued by not given · checked 7 Dec 2026')).toBeTruthy()
    fireEvent.click(within(v1).getByRole('button', { name: 'Submit for review' }))
    fireEvent.click(within(v1).getByRole('checkbox'))
    fireEvent.click(within(v1).getByRole('button', { name: 'Submit for review' }))
    expect(await within(v1).findByText(/Name the authority that issued the source/)).toBeTruthy()
    expect(posted(`${RULES}/v1/status`)).toHaveLength(0)
  })

  it('a version that changes while the approval is open cannot be approved from the old view', async () => {
    signedInAs(pharmacist())
    const pending = version({ status: 'Pending review', submittedBy: 'ph2', allowed: { edit: false, moves: ['Approved', 'Draft'] } })
    page({ versions: [pending], inForceId: null })
    const app = await open(`/catalogue/${ID}`)
    const v1 = await card(1)
    fireEvent.click(within(v1).getByRole('button', { name: 'Approve' }))
    fireEvent.click(within(v1).getByRole('checkbox'))
    routes[RULES] = () => json(200, { versions: [{ ...pending, status: 'Draft', revision: 3, allowed: { edit: true, moves: ['Pending review'] } }], inForceId: null, today: TODAY })
    await act(() => app.queryClient.invalidateQueries())
    expect(await within(v1).findByText(/This rule version changed since you opened it/)).toBeTruthy()
    expect((within(v1).getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('a cashier reads the rules but changes nothing; it reads in Kiswahili', async () => {
    signedInAs(me())
    const approved = version({ status: 'Approved', controlled: true, allowed: { edit: false, moves: [] } })
    page({ versions: [approved], inForceId: 'v1' }, { edit: false, approver: false, owner: false })
    await open(`/catalogue/${ID}`)
    const region = await rulesRegion()
    const v1 = await card(1)
    expect(within(v1).getByText(/Controlled: the pharmacist in charge at the premises/)).toBeTruthy()
    expect(within(region).queryByRole('button')).toBeNull()
    await act(() => setLanguage('sw'))
    const sw = await screen.findByRole('region', { name: 'Kanuni za uuzaji' })
    expect(within(sw).getByText('Linalotumika leo: toleo 1.')).toBeTruthy()
    expect(within(sw).getByText('Imeidhinishwa')).toBeTruthy()
    expect(within(sw).getByText('Famasia ya rejareja')).toBeTruthy()
  })
})
