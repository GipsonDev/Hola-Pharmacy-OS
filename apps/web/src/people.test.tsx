import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { setLanguage } from './i18n/index.ts'
import type { Me } from './lib/api.ts'
import { darToday } from './lib/labels.ts'
import type { Credential, Person } from './lib/people.ts'
import { calls, json, me, open, owner, P1, P2, posted, routes, signedInAs } from './test/harness.tsx'

const U = '/v1/people/users'

const cashier = (over: Partial<Person> = {}): Person => ({
  id: 'cash1',
  fullName: 'Rehema Joseph',
  email: null,
  status: 'Active',
  login: 'hola.cashier01',
  assignments: [{ id: 'a1', role: 'Cashier', premisesId: P1.id, effectiveFrom: '2026-01-01', effectiveTo: null }],
  ...over,
})

const credential = (over: Partial<Credential> = {}): Credential => ({
  id: 'c1',
  userId: 'cash1',
  premisesId: P1.id,
  designation: 'Pharmaceutical Technologist',
  registrationNumber: 'PT-1234',
  issuingAuthority: 'Pharmacy Council',
  expiry: '2028-03-31',
  status: 'Pending verification',
  valid: false,
  verifiedBy: null,
  verifiedAt: null,
  evidenceDocumentId: 'doc-9',
  createdAt: '2026-12-01T08:00:00.000Z',
  ...over,
})

/** A person's page with its API. */
function personApi(p: Person, creds: Credential[] = []) {
  routes[U] = () => json(200, [p])
  routes[`${U}/${p.id}`] = () => json(200, p)
  routes[`/v1/credentials?userId=${p.id}`] = () => json(200, creds)
}

const gm = (over: Partial<Me> = {}) =>
  me({ user: { id: 'gm1', name: 'Asha Mwakalinga', username: 'hola.gm01' }, roles: ['General Manager'], assignments: [{ role: 'General Manager', premisesId: P1.id }], mfa: { required: true, enabled: true }, ...over })

/** A General Manager who is also a pharmacist verifier (Superintendent / PIC with a valid Pharmacist credential). */
const gmVerifier = () =>
  gm({
    roles: ['General Manager', 'Superintendent / PIC'],
    assignments: [
      { role: 'General Manager', premisesId: P1.id },
      { role: 'Superintendent / PIC', premisesId: P1.id },
    ],
  })

const section = async (name: string) => screen.findByRole('region', { name })

describe('people screens', () => {
  it('an Owner sees staff with their login and roles, and opens a person', async () => {
    signedInAs(owner())
    personApi(cashier())
    await open('/people')
    expect(await screen.findByRole('cell', { name: 'Rehema Joseph' })).toBeTruthy()
    expect(screen.getByText('hola.cashier01')).toBeTruthy()
    expect(screen.getByText('Cashier')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: /Open\s*Rehema Joseph/ }))
    const roles = await section('Roles')
    expect(within(roles).getByText('MLG · Malangali')).toBeTruthy()
    expect(within(roles).getByText('No end')).toBeTruthy()
    expect(await screen.findByRole('region', { name: 'Professional credentials' })).toBeTruthy()
  })

  it('an Owner adds a person with their login and first role, exactly as entered', async () => {
    signedInAs(owner())
    personApi(cashier())
    routes[U] = (method) => (method === 'POST' ? json(201, cashier({ id: 'new1', fullName: 'Juma Said', login: 'hola.cashier02' })) : json(200, []))
    routes[`${U}/new1`] = () => json(200, cashier({ id: 'new1', fullName: 'Juma Said', login: 'hola.cashier02' }))
    routes['/v1/credentials?userId=new1'] = () => json(200, [])
    await open('/people')
    fireEvent.click(await screen.findByRole('button', { name: 'Add person' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Juma Said ' } })
    fireEvent.change(screen.getByLabelText('Staff number'), { target: { value: 'cashier02' } })
    fireEvent.change(screen.getByLabelText('First password'), { target: { value: 'a-long-first-pass' } })
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'Cashier' } })
    // One premises to choose from: chosen for them.
    expect((document.getElementById('np-premises') as HTMLSelectElement).value).toBe(P1.id)
    fireEvent.click(screen.getByRole('button', { name: 'Add person' }))
    await waitFor(() => expect(posted(U)).toHaveLength(1))
    expect(posted(U)[0]!.body).toEqual({
      fullName: 'Juma Said',
      email: null,
      staffNumber: 'cashier02',
      password: 'a-long-first-pass',
      role: 'Cashier',
      premisesId: P1.id,
      effectiveFrom: darToday(),
    })
    expect(await screen.findByRole('heading', { name: /Juma Said/ })).toBeTruthy()
  })

  it('a person saved without their login says so and links to them', async () => {
    signedInAs(owner())
    routes[U] = (method) =>
      method === 'POST' ? json(409, { error: { code: 'staff_number_taken', message: 'x', userId: 'new1' } }) : json(200, [])
    await open('/people')
    fireEvent.click(await screen.findByRole('button', { name: 'Add person' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Juma Said' } })
    fireEvent.change(screen.getByLabelText('Staff number'), { target: { value: 'cashier02' } })
    fireEvent.change(screen.getByLabelText('First password'), { target: { value: 'a-long-first-pass' } })
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'Cashier' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add person' }))
    expect(await screen.findByText(/The person and their role were saved, but the login was not/)).toBeTruthy()
    expect(screen.getByText('This staff number is already used in your organization')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open their page' }).getAttribute('href')).toBe('/people/new1')
  })

  it('a General Manager gives only roles below manager, at their own premises', async () => {
    signedInAs(gm(), [P1, P2])
    personApi(cashier())
    await open('/people')
    fireEvent.click(await screen.findByRole('button', { name: 'Add person' }))
    const role = screen.getByLabelText('Role') as HTMLSelectElement
    expect([...role.options].map((o) => o.value)).toEqual(['', 'PharmTech', 'Inventory Officer', 'Cashier'])
    fireEvent.change(role, { target: { value: 'PharmTech' } })
    expect([...(document.getElementById('np-premises') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['', P1.id])
  })

  it('nobody changes themselves: their own page offers no changes', async () => {
    const self = cashier({ id: 'gm1', fullName: 'Asha Mwakalinga', assignments: [{ id: 'g1', role: 'General Manager', premisesId: P1.id, effectiveFrom: '2026-01-01', effectiveTo: null }] })
    signedInAs(gm())
    personApi(self)
    await open('/people/gm1')
    expect(await screen.findByText('This is you. Someone else changes your details, roles and status.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Suspend' })).toBeNull()
    expect(screen.queryByRole('button', { name: /End role/ })).toBeNull()
  })

  it('suspending needs a reason, which goes to the API', async () => {
    signedInAs(owner())
    personApi(cashier())
    routes[`${U}/cash1/suspend`] = () => json(200, cashier({ status: 'Suspended' }))
    await open('/people/cash1')
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend' }))
    expect(screen.getByText('They are signed out everywhere at once and cannot sign in until reactivated.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Under investigation' } })
    fireEvent.click(within(screen.getByLabelText('Reason').closest('form')!).getByRole('button', { name: 'Suspend' }))
    await waitFor(() => expect(posted(`${U}/cash1/suspend`)).toHaveLength(1))
    expect(posted(`${U}/cash1/suspend`)[0]!.body).toEqual({ reason: 'Under investigation' })
  })

  it('suspending the named PIC warns that their premises stops selling (compliance review 1.8C)', async () => {
    const pic = cashier({ id: 'pharm1', fullName: 'Neema Mhando', assignments: [{ id: 'p1', role: 'Superintendent / PIC', premisesId: P1.id, effectiveFrom: '2026-01-01', effectiveTo: null }] })
    signedInAs(owner())
    routes['/v1/organization/premises'] = () => json(200, [{ ...P1, picUserId: 'pharm1' }])
    personApi(pic)
    await open('/people/pharm1')
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend' }))
    expect(await screen.findByText(/They are the pharmacist-in-charge at MLG · Malangali: it stops selling until a new PIC is named\./)).toBeTruthy()
  })

  it('ending a role keeps it until the end of today at the earliest', async () => {
    signedInAs(owner())
    personApi(cashier())
    routes['/v1/people/role-assignments/a1/end'] = () => json(200, { id: 'a1', role: 'Cashier', premisesId: P1.id, effectiveFrom: '2026-01-01', effectiveTo: darToday() })
    await open('/people/cash1')
    fireEvent.click(await screen.findByRole('button', { name: /End role/ }))
    const lastDay = screen.getByLabelText('Last day') as HTMLInputElement
    expect(lastDay.value).toBe(darToday())
    expect(lastDay.min).toBe(darToday())
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Moved to Mbeya' } })
    fireEvent.click(within(lastDay.closest('form')!).getByRole('button', { name: 'End role' }))
    await waitFor(() => expect(posted('/v1/people/role-assignments/a1/end')).toHaveLength(1))
    expect(posted('/v1/people/role-assignments/a1/end')[0]!.body).toEqual({ lastDay: darToday(), reason: 'Moved to Mbeya' })
  })

  it('a new role starts today at the earliest and is sent as chosen', async () => {
    signedInAs(owner())
    personApi(cashier())
    routes[`${U}/cash1/roles`] = () => json(201, { id: 'a2', role: 'PharmTech', premisesId: P1.id, effectiveFrom: darToday(), effectiveTo: null })
    await open('/people/cash1')
    fireEvent.click(await screen.findByRole('button', { name: 'Give a role' }))
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'PharmTech' } })
    expect((screen.getByLabelText('From') as HTMLInputElement).min).toBe(darToday())
    fireEvent.click(within(screen.getByLabelText('Role').closest('form')!).getByRole('button', { name: 'Give a role' }))
    await waitFor(() => expect(posted(`${U}/cash1/roles`)).toHaveLength(1))
    expect(posted(`${U}/cash1/roles`)[0]!.body).toEqual({ role: 'PharmTech', premisesId: P1.id, effectiveFrom: darToday(), effectiveTo: null })
  })
})

describe('professional credentials (spec §3.3, AC-04)', () => {
  it('a verifier confirms a credential exactly as shown, after downloading its evidence', async () => {
    signedInAs(gmVerifier())
    personApi(cashier(), [credential()])
    routes[`/v1/credentials/authority?premisesId=${P1.id}`] = () => json(200, { premisesId: P1.id, restrictedDispensing: true, verifiesCredentials: true })
    routes['/v1/credentials/c1/verify'] = () => json(200, credential({ status: 'Verified', valid: true }))
    await open('/people/cash1')
    const verify = (await screen.findByRole('button', { name: 'Verify credential' })) as HTMLButtonElement
    expect(verify.disabled).toBe(true)
    fireEvent.click(screen.getByText('Download evidence'))
    fireEvent.click(verify)
    const confirm = screen.getByRole('button', { name: 'Confirm verification' }) as HTMLButtonElement
    const form = within(confirm.closest('form')!)
    expect(form.getByText('PT-1234')).toBeTruthy()
    expect(form.getByText('Rehema Joseph')).toBeTruthy()
    expect(confirm.disabled).toBe(true)
    fireEvent.click(form.getByRole('checkbox'))
    fireEvent.click(confirm)
    await waitFor(() => expect(posted('/v1/credentials/c1/verify')).toHaveLength(1))
    expect(posted('/v1/credentials/c1/verify')[0]!.body).toEqual({
      designation: 'Pharmaceutical Technologist',
      registrationNumber: 'PT-1234',
      issuingAuthority: 'Pharmacy Council',
      expiry: '2028-03-31',
      evidenceDocumentId: 'doc-9',
    })
  })

  it('a credential changed while the verifier checks it closes the form', async () => {
    signedInAs(gmVerifier())
    personApi(cashier(), [credential()])
    routes[`/v1/credentials/authority?premisesId=${P1.id}`] = () => json(200, { premisesId: P1.id, restrictedDispensing: true, verifiesCredentials: true })
    const app = await open('/people/cash1')
    fireEvent.click(await screen.findByText('Download evidence'))
    fireEvent.click(screen.getByRole('button', { name: 'Verify credential' }))
    routes['/v1/credentials?userId=cash1'] = () => json(200, [credential({ registrationNumber: 'PT-9999' })])
    await act(() => app.queryClient.invalidateQueries({ queryKey: ['credentials', 'cash1'] }))
    expect(await screen.findByText(/The credential changed while you were checking it/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm verification' })).toBeNull()
    expect(posted('/v1/credentials/c1/verify')).toEqual([])
  })

  it('a pending credential past its expiry cannot be verified: record a new one', async () => {
    signedInAs(gmVerifier())
    personApi(cashier(), [credential({ expiry: '2026-01-31' })])
    routes[`/v1/credentials/authority?premisesId=${P1.id}`] = () => json(200, { premisesId: P1.id, restrictedDispensing: true, verifiesCredentials: true })
    await open('/people/cash1')
    expect(await screen.findByText('Pending, expired: record a new one')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Verify credential' })).toBeNull()
  })

  it('a General Manager who is not a verifier may not verify or suspend', async () => {
    signedInAs(gm())
    personApi(cashier(), [credential()])
    await open('/people/cash1')
    expect(await screen.findByText('PT-1234')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Verify credential' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Suspend credential' })).toBeNull()
  })

  it('an Owner is told they verify only while no pharmacist can', async () => {
    signedInAs(owner())
    personApi(cashier(), [credential()])
    await open('/people/cash1')
    expect(await screen.findByText('An Owner verifies only while no pharmacist in the organization can.')).toBeTruthy()
  })

  it('the holder records their own credential with its evidence, and cannot verify it', async () => {
    const holder = me({ user: { id: 'cash1', name: 'Rehema Joseph', username: 'hola.cashier01' } })
    signedInAs(holder)
    routes['/v1/credentials?userId=cash1'] = () => json(200, [credential()])
    routes['/v1/credentials/evidence'] = () => json(201, { id: 'doc-10' })
    routes['/v1/credentials'] = () => json(201, credential({ id: 'c2', evidenceDocumentId: 'doc-10' }))
    await open('/')
    const mine = await section('My professional credentials')
    expect(await within(mine).findByText('Someone else verifies your credential.')).toBeTruthy()
    expect(within(mine).queryByRole('button', { name: 'Verify credential' })).toBeNull()

    fireEvent.click(within(mine).getByRole('button', { name: 'Record credential' }))
    fireEvent.change(within(mine).getByLabelText('Designation'), { target: { value: 'Pharmacist' } })
    fireEvent.change(within(mine).getByLabelText('Registration number'), { target: { value: 'PH-777' } })
    fireEvent.change(within(mine).getByLabelText('Issuing authority'), { target: { value: 'Pharmacy Council' } })
    fireEvent.change(within(mine).getByLabelText('Expiry date'), { target: { value: '2029-01-31' } })
    const pdf = new File(['%PDF-1.4'], 'cert.pdf', { type: 'application/pdf' })
    fireEvent.change(within(mine).getByLabelText('Evidence'), { target: { files: [pdf] } })
    fireEvent.click(within(mine).getAllByRole('button', { name: 'Record credential' }).at(-1)!)
    await waitFor(() => expect(posted('/v1/credentials')).toHaveLength(1))
    expect(posted('/v1/credentials/evidence')[0]!.contentType).toBe('application/pdf')
    expect(posted('/v1/credentials')[0]!.body).toEqual({
      userId: 'cash1',
      premisesId: P1.id,
      designation: 'Pharmacist',
      registrationNumber: 'PH-777',
      issuingAuthority: 'Pharmacy Council',
      expiry: '2029-01-31',
      evidenceDocumentId: 'doc-10',
    })
  })

  it('a file the API would refuse is not uploaded', async () => {
    signedInAs(me({ user: { id: 'cash1', name: 'Rehema Joseph', username: 'hola.cashier01' } }))
    routes['/v1/credentials?userId=cash1'] = () => json(200, [])
    await open('/')
    const mine = await section('My professional credentials')
    fireEvent.click(await within(mine).findByRole('button', { name: 'Record credential' }))
    fireEvent.change(within(mine).getByLabelText('Registration number'), { target: { value: 'PH-777' } })
    fireEvent.change(within(mine).getByLabelText('Issuing authority'), { target: { value: 'Pharmacy Council' } })
    fireEvent.change(within(mine).getByLabelText('Expiry date'), { target: { value: '2029-01-31' } })
    fireEvent.change(within(mine).getByLabelText('Evidence'), { target: { files: [new File(['x'], 'cert.docx', { type: 'application/msword' })] } })
    fireEvent.click(within(mine).getAllByRole('button', { name: 'Record credential' }).at(-1)!)
    expect(await within(mine).findByText('Upload a PDF, JPEG or PNG file')).toBeTruthy()
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([])
  })

  it('the holder renewing a verified credential is warned, and only the change is sent', async () => {
    signedInAs(me({ user: { id: 'cash1', name: 'Rehema Joseph', username: 'hola.cashier01' } }))
    routes['/v1/credentials?userId=cash1'] = () => json(200, [credential({ status: 'Verified', valid: true, verifiedAt: '2026-12-02T07:00:00.000Z' })])
    routes['/v1/credentials/c1'] = () => json(200, credential({ expiry: '2030-03-31' }))
    await open('/')
    const mine = await section('My professional credentials')
    fireEvent.click(await within(mine).findByRole('button', { name: 'Edit' }))
    expect(within(mine).getByText(/This credential is verified. Saving a change sends it back for verification/)).toBeTruthy()
    fireEvent.change(within(mine).getByLabelText('Expiry date'), { target: { value: '2030-03-31' } })
    fireEvent.click(within(mine).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(posted('/v1/credentials/c1')).toHaveLength(1))
    expect(posted('/v1/credentials/c1')[0]).toMatchObject({ method: 'PATCH', body: { expiry: '2030-03-31' } })
  })

  it('people and credential labels follow the language switch', async () => {
    signedInAs(owner())
    personApi(cashier(), [credential()])
    await open('/people/cash1')
    await screen.findByText('PT-1234')
    await act(() => setLanguage('sw'))
    expect(await screen.findByRole('region', { name: 'Vyeti vya kitaaluma' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Majukumu' })).toBeTruthy()
    expect(screen.getAllByText('Mteknolojia wa Dawa').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Inasubiri uthibitisho').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Keshia').length).toBeGreaterThan(0)
  })
})
