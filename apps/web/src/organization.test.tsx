import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { setLanguage } from './i18n/index.ts'
import type { Me } from './lib/api.ts'
import type { Premises, Readiness } from './lib/org.ts'
import { json, me, open, owner, P1, posted, routes, signedInAs } from './test/harness.tsx'

const base = `/v1/organization/premises/${P1.id}`

const premises = (over: Partial<Premises> = {}): Premises => ({
  id: P1.id,
  legalEntityId: 'le1',
  code: P1.code,
  name: P1.name,
  category: 'Retail Pharmacy',
  status: 'Active',
  licenceStatus: 'Pending verification',
  licenceNumber: 'PC-2026-001',
  licenceExpiry: '2027-06-30',
  picAssignment: null,
  picUserId: null,
  licenceEvidenceDocumentId: 'doc-1',
  licenceVerifiedBy: null,
  licenceVerifiedAt: null,
  sellingEnabled: false,
  sellingChangedBy: null,
  sellingChangedAt: null,
  region: 'Iringa',
  ...over,
})

const notReady: Readiness = {
  premisesId: P1.id,
  ready: false,
  sellingEnabled: false,
  items: [
    { key: 'licence', ready: false, code: 'licence_not_verified', fix: 'verify_licence' },
    { key: 'pic', ready: false, code: 'pic_not_named', fix: 'name_pic' },
    { key: 'credential', ready: false, code: 'pic_credential_missing', fix: 'name_pic' },
    { key: 'selling', ready: false, code: 'selling_disabled', fix: 'enable_selling' },
  ],
  sellingBlockers: [{ code: 'licence_not_verified' }, { code: 'pic_not_named' }, { code: 'pic_credential_missing' }],
}

const ready: Readiness = {
  ...notReady,
  ready: true,
  sellingEnabled: true,
  items: notReady.items.map((i) => ({ ...i, ready: true, code: null, fix: null })),
  sellingBlockers: [],
}

/** A premises page with its API: premises, readiness, locations and (empty) register. */
function premisesApi(p: Premises, r: Readiness = notReady) {
  routes[base] = () => json(200, p)
  routes[`${base}/readiness`] = () => json(200, r)
  routes[`/v1/catalogue/premises/${P1.id}/assortment`] = () =>
    json(200, { premises: { id: P1.id, code: P1.code, name: P1.name, category: 'Retail Pharmacy' }, rows: [], prices: [], today: '2026-12-08', allowed: { manage: false, prices: false, organizationPrices: false } })
  routes[`${base}/locations`] = () => json(200, [{ id: 'l1', premisesId: P1.id, warehouseId: null, name: 'Front shelf', kind: 'Store', sellable: true }])
  routes[`${base}/obligations`] = (method, body) =>
    method === 'POST'
      ? json(201, { id: 'ob2', premisesId: P1.id, ...(body as object), status: 'Open', state: 'Upcoming', note: null, completedBy: null, completedAt: null })
      : json(200, {
          obligations: [{ id: 'ob1', premisesId: P1.id, kind: 'Inspection', title: 'TMDA inspection', dueOn: '2026-12-20', status: 'Open', state: 'Due soon', note: null, completedBy: null, completedAt: null }],
          reminders: [],
        })
}

const verifierAt = (premisesId: string, over: Partial<Me> = {}) =>
  me({
    user: { id: 'pharm1', name: 'Neema Mhando', username: 'hola.pharm01' },
    roles: ['Superintendent / PIC'],
    assignments: [{ role: 'Superintendent / PIC', premisesId }],
    mfa: { required: true, enabled: true },
    ...over,
  })

const gm = () =>
  me({ user: { id: 'gm1', name: 'Asha Mwakalinga', username: 'hola.gm01' }, roles: ['General Manager'], assignments: [{ role: 'General Manager', premisesId: P1.id }], mfa: { required: true, enabled: true } })

const section = async (name: string) => screen.findByRole('region', { name })

describe('premises activation screens (AC-03)', () => {
  it('a premises that is not ready shows why, and selling cannot be switched on', async () => {
    signedInAs(owner())
    premisesApi(premises())
    routes['/v1/people/users'] = () => json(200, [])
    await open(`/premises/${P1.id}`)
    const activation = await section('Activation')
    expect(await within(activation).findByText('Not ready to sell')).toBeTruthy()
    expect(within(activation).getAllByText('The licence has not been verified by a pharmacist').length).toBeGreaterThan(0)
    expect((within(activation).getByRole('button', { name: 'Switch selling on' }) as HTMLButtonElement).disabled).toBe(true)
    // An Owner is not a pharmacist: no verification, but they may suspend the licence.
    expect(within(activation).queryByRole('button', { name: 'Verify licence' })).toBeNull()
    expect(within(activation).getByRole('button', { name: 'Mark expired or suspended' })).toBeTruthy()
  })

  it('an Owner names the PIC only from those holding the Superintendent / PIC role there today', async () => {
    signedInAs(owner())
    premisesApi(premises())
    routes['/v1/people/users'] = () =>
      json(200, [
        { id: 'pharm1', fullName: 'Neema Mhando', status: 'Active', assignments: [{ id: 'a1', role: 'Superintendent / PIC', premisesId: P1.id, effectiveFrom: '2026-01-01', effectiveTo: null }] },
        { id: 'cash1', fullName: 'Rehema Joseph', status: 'Active', assignments: [{ id: 'a2', role: 'Cashier', premisesId: P1.id, effectiveFrom: '2026-01-01', effectiveTo: null }] },
        { id: 'pharm2', fullName: 'Suspended Pharmacist', status: 'Suspended', assignments: [{ id: 'a3', role: 'Superintendent / PIC', premisesId: P1.id, effectiveFrom: '2026-01-01', effectiveTo: null }] },
      ])
    routes[`${base}/pic`] = () => {
      const named = premises({ picUserId: 'pharm1', picAssignment: 'Neema Mhando' })
      routes[base] = () => json(200, named)
      return json(200, named)
    }
    await open(`/premises/${P1.id}`)
    const choice = (await screen.findByLabelText('Choose who holds the Superintendent / PIC role here')) as HTMLSelectElement
    await within(choice).findByRole('option', { name: 'Neema Mhando' })
    expect([...choice.options].map((o) => o.textContent)).toEqual(['—', 'Neema Mhando'])
    fireEvent.change(choice, { target: { value: 'pharm1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Name as PIC' }))
    expect(await screen.findByText('Neema Mhando', { selector: 'span.font-medium' })).toBeTruthy()
    expect(posted(`${base}/pic`).map((c) => c.body)).toEqual([{ userId: 'pharm1' }])
  })

  it('a pharmacist verifier confirms the licence exactly as shown, after ticking that they checked the evidence', async () => {
    signedInAs(verifierAt(P1.id))
    premisesApi(premises({ picUserId: 'someone-else', picAssignment: 'Another Pharmacist' }))
    routes['/v1/credentials/authority?premisesId=' + P1.id] = () => json(200, { premisesId: P1.id, restrictedDispensing: false, verifiesCredentials: true })
    routes[`${base}/licence/verify`] = () => json(200, premises({ licenceStatus: 'Verified' }))
    await open(`/premises/${P1.id}`)
    // Verification attests to the document looked at: not before the evidence was downloaded here.
    const verifyButton = (await screen.findByRole('button', { name: 'Verify licence' })) as HTMLButtonElement
    expect(verifyButton.disabled).toBe(true)
    expect(screen.getByText('Download and open the evidence first: you verify the document you looked at.')).toBeTruthy()
    fireEvent.click(screen.getByText('Download evidence'))
    fireEvent.click(verifyButton)
    const confirm = screen.getByRole('button', { name: 'Confirm verification' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    const form = within(confirm.closest('form')!)
    expect(form.getByText('PC-2026-001')).toBeTruthy()
    expect(form.getByText('MLG · Malangali')).toBeTruthy()
    fireEvent.click(form.getByRole('checkbox'))
    expect(form.getByRole('checkbox').closest('label')!.textContent).toBe(
      'I opened the licence document for MLG · Malangali. Its licence number, expiry date and premises match the details above, and I verify it as a pharmacist.',
    )
    fireEvent.click(confirm)
    await waitFor(() => expect(posted(`${base}/licence/verify`)).toHaveLength(1))
    expect(posted(`${base}/licence/verify`)[0]!.body).toEqual({ licenceNumber: 'PC-2026-001', licenceExpiry: '2027-06-30', evidenceDocumentId: 'doc-1' })
    expect(screen.queryByText(/The licence changed while you were checking it/)).toBeNull()
  })

  it('evidence replaced while the verifier checks it closes the form: nothing unseen is verified (security review 1.8B)', async () => {
    signedInAs(verifierAt(P1.id))
    premisesApi(premises({ picUserId: 'someone-else' }))
    routes['/v1/credentials/authority?premisesId=' + P1.id] = () => json(200, { premisesId: P1.id, restrictedDispensing: false, verifiesCredentials: true })
    const app = await open(`/premises/${P1.id}`)
    fireEvent.click(await screen.findByText('Download evidence'))
    fireEvent.click(screen.getByRole('button', { name: 'Verify licence' }))
    expect(screen.getByRole('button', { name: 'Confirm verification' })).toBeTruthy()
    // Meanwhile the GM attaches new evidence; the page reloads the premises (e.g. on window focus).
    routes[base] = () => json(200, premises({ picUserId: 'someone-else', licenceEvidenceDocumentId: 'doc-2' }))
    await act(() => app.queryClient.invalidateQueries({ queryKey: ['premises', P1.id] }))
    expect(await screen.findByText(/The licence changed while you were checking it/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm verification' })).toBeNull()
    // The new document has not been opened here: verifying needs a fresh download.
    expect((screen.getByRole('button', { name: 'Verify licence' }) as HTMLButtonElement).disabled).toBe(true)
    expect(posted(`${base}/licence/verify`)).toEqual([])
  })

  it('selling switched on while the gate refuses sales is never shown as selling (compliance review 1.8B)', async () => {
    signedInAs(owner(), [P1])
    const lapsed = premises({ licenceStatus: 'Verified', picUserId: 'pharm1', picAssignment: 'Neema Mhando', sellingEnabled: true })
    const blocked: Readiness = {
      ...ready,
      ready: false,
      items: ready.items.map((i) => (i.key === 'credential' ? { ...i, ready: false, code: 'pic_credential_missing', fix: 'verify_pic_credential' } : i)),
      sellingBlockers: [{ code: 'pic_credential_missing' }],
    }
    premisesApi(lapsed, blocked)
    routes['/v1/people/users'] = () => json(200, [])
    routes['/v1/organization/premises'] = () => json(200, [lapsed])
    await open('/premises')
    expect(await screen.findByText('On, cannot sell')).toBeTruthy()
    expect(screen.queryByText('On')).toBeNull()

    fireEvent.click(screen.getByRole('link', { name: /Open/ }))
    const activation = await section('Activation')
    expect(await within(activation).findByText('Selling is switched on, but this premises cannot sell:')).toBeTruthy()
    expect(within(activation).queryByText('Selling is on.')).toBeNull()
    const sellingItem = within(activation).getByText('Selling switched on').closest('li')!
    expect(sellingItem.querySelector('.lucide-circle-check')).toBeNull()
  })

  it('the named PIC cannot verify their own premises\' licence, even as a verifier', async () => {
    signedInAs(verifierAt(P1.id))
    premisesApi(premises({ picUserId: 'pharm1', picAssignment: 'Neema Mhando' }))
    routes['/v1/credentials/authority?premisesId=' + P1.id] = () => json(200, { premisesId: P1.id, restrictedDispensing: true, verifiesCredentials: true })
    await open(`/premises/${P1.id}`)
    expect(await screen.findByText("The named pharmacist-in-charge cannot verify their own premises' licence.")).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Verify licence' })).toBeNull()
  })

  it('a Superintendent / PIC who is not a verifier is not offered verification', async () => {
    signedInAs(verifierAt(P1.id))
    premisesApi(premises())
    routes['/v1/credentials/authority?premisesId=' + P1.id] = () => json(200, { premisesId: P1.id, restrictedDispensing: false, verifiesCredentials: false })
    await open(`/premises/${P1.id}`)
    await section('Activation')
    await screen.findByText('Licence verified')
    expect(screen.queryByRole('button', { name: 'Verify licence' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mark expired or suspended' })).toBeNull()
  })

  it('a General Manager switches selling off only with a reason, which goes to the API', async () => {
    signedInAs(gm())
    premisesApi(premises({ licenceStatus: 'Verified', picUserId: 'pharm1', picAssignment: 'Neema Mhando', sellingEnabled: true }), ready)
    routes[`${base}/selling/disable`] = () => json(200, premises({ sellingEnabled: false }))
    await open(`/premises/${P1.id}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Switch selling off' }))
    const submit = screen.getByRole('button', { name: 'Switch selling off' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Stock count' } })
    fireEvent.click(submit)
    await screen.findByText('Ready to sell')
    expect(posted(`${base}/selling/disable`).map((c) => c.body)).toEqual([{ reason: 'Stock count' }])
  })

  it('when the API refuses to switch selling on, the screen says why', async () => {
    signedInAs(gm())
    premisesApi(premises({ licenceStatus: 'Verified', picUserId: 'pharm1' }), { ...ready, ready: false, sellingEnabled: false })
    routes[`${base}/selling/enable`] = () =>
      json(409, { error: { code: 'premises_not_ready', message: 'x', reasons: [{ code: 'pic_credential_missing', message: 'x' }] } })
    await open(`/premises/${P1.id}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Switch selling on' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Selling cannot be switched on: the premises is not ready: The pharmacist-in-charge has no verified, unexpired credential here of the required designation',
    )
  })

  it('a General Manager attaches licence evidence as the raw file', async () => {
    signedInAs(gm())
    premisesApi(premises({ licenceStatus: 'Evidence required', licenceEvidenceDocumentId: null }))
    routes[`${base}/licence-evidence`] = () => json(201, premises())
    await open(`/premises/${P1.id}`)
    const file = new File(['%PDF-1.4'], 'licence.pdf', { type: 'application/pdf' })
    fireEvent.change(await screen.findByLabelText('Attach evidence'), { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: 'Attach evidence' }))
    await waitFor(() => expect(posted(`${base}/licence-evidence`)).toHaveLength(1))
    const [upload] = posted(`${base}/licence-evidence`)
    expect(upload?.contentType).toBe('application/pdf')
    expect(upload?.body).toBe(file)
  })

  it('a file the API would refuse is not sent; new evidence on a verified licence comes with a warning', async () => {
    signedInAs(gm())
    premisesApi(premises({ licenceStatus: 'Verified', picUserId: 'pharm1' }), ready)
    await open(`/premises/${P1.id}`)
    expect(await screen.findByText('Attaching new evidence sends the verified licence back for verification and switches selling off.')).toBeTruthy()
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'licence.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('Attach evidence'), { target: { files: [big] } })
    fireEvent.click(screen.getByRole('button', { name: 'Attach evidence' }))
    expect((await screen.findByRole('alert')).textContent).toBe('The file is larger than 10 MB')
    expect(posted(`${base}/licence-evidence`)).toEqual([])
  })
})

describe('Compliance Register', () => {
  it('the premises\' Superintendent / PIC keeps the register: add an obligation, mark one done', async () => {
    signedInAs(verifierAt(P1.id))
    premisesApi(premises())
    routes['/v1/credentials/authority?premisesId=' + P1.id] = () => json(200, { premisesId: P1.id, restrictedDispensing: false, verifiesCredentials: false })
    routes['/v1/organization/obligations/ob1/complete'] = () =>
      json(200, { id: 'ob1', premisesId: P1.id, kind: 'Inspection', title: 'TMDA inspection', dueOn: '2026-12-20', status: 'Done', state: 'Done', note: 'Passed', completedBy: 'pharm1', completedAt: '2026-12-06T09:00:00.000Z' })
    await open(`/premises/${P1.id}`)
    const register = await section('Compliance Register')
    expect(await within(register).findByText('TMDA inspection')).toBeTruthy()
    expect(within(register).getByText('Due soon')).toBeTruthy()

    fireEvent.click(within(register).getByRole('button', { name: 'Mark done' }))
    fireEvent.change(within(register).getByLabelText('Note (optional)'), { target: { value: ' Passed ' } })
    fireEvent.click(within(register).getAllByRole('button', { name: 'Mark done' })[0]!)
    await screen.findByText('TMDA inspection')
    expect(posted('/v1/organization/obligations/ob1/complete').map((c) => c.body)).toEqual([{ note: 'Passed' }])

    fireEvent.click(within(register).getByRole('button', { name: 'Add obligation' }))
    fireEvent.change(within(register).getByLabelText('What'), { target: { value: 'Fire safety check' } })
    fireEvent.change(within(register).getByLabelText('Due'), { target: { value: '2027-01-15' } })
    fireEvent.click(within(register).getAllByRole('button', { name: 'Add obligation' }).at(-1)!)
    await screen.findByText('TMDA inspection')
    expect(posted(`${base}/obligations`).map((c) => c.body)).toEqual([{ kind: 'Inspection', title: 'Fire safety check', dueOn: '2027-01-15' }])
  })

  it('a Cashier has no premises screens', async () => {
    signedInAs(me())
    await open(`/premises/${P1.id}`)
    expect(await screen.findByText('Your role does not give access to this page.')).toBeTruthy()
    expect(posted(`${base}/readiness`)).toEqual([])
  })
})

describe('organization setup', () => {
  it('an Owner adds a legal entity; a General Manager only reads', async () => {
    signedInAs(owner())
    let entities: Array<{ id: string; legalName: string; tin: string | null }> = [{ id: 'le1', legalName: 'Hola Pharmacy Ltd', tin: '100-200-300' }]
    routes['/v1/organization/legal-entities'] = (method, body) => {
      if (method === 'POST') {
        entities = [...entities, { id: 'le2', ...(body as { legalName: string; tin: string | null }) }]
        return json(201, entities.at(-1))
      }
      return json(200, entities)
    }
    routes['/v1/organization/warehouses'] = () => json(200, [])
    await open('/organization')
    const le = await section('Legal entities')
    expect(await within(le).findByText('Hola Pharmacy Ltd')).toBeTruthy()
    fireEvent.click(within(le).getByRole('button', { name: 'Add legal entity' }))
    fireEvent.change(within(le).getByLabelText('Legal name'), { target: { value: 'Hola Wholesale Ltd' } })
    fireEvent.click(within(le).getByRole('button', { name: 'Add' }))
    expect(await within(le).findByText('Hola Wholesale Ltd')).toBeTruthy()
    expect(posted('/v1/organization/legal-entities').map((c) => c.body)).toEqual([{ legalName: 'Hola Wholesale Ltd', tin: null }])
  })

  it('a General Manager sees the structure without the buttons to change it', async () => {
    signedInAs(gm())
    routes['/v1/organization/legal-entities'] = () => json(200, [{ id: 'le1', legalName: 'Hola Pharmacy Ltd', tin: null }])
    routes['/v1/organization/warehouses'] = () => json(200, [{ id: 'w1', legalEntityId: 'le1', name: 'Central store', authorizationStatus: 'Evidence required' }])
    await open('/organization')
    expect(await screen.findByText('Central store')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add legal entity' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add warehouse' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  })
})

describe('Kiswahili on the premises screens', () => {
  it('labels shared with the API (licence status, category, readiness) follow the language switch', async () => {
    signedInAs(owner())
    premisesApi(premises())
    routes['/v1/people/users'] = () => json(200, [])
    await open(`/premises/${P1.id}`)
    await screen.findByText('Not ready to sell')
    await act(() => setLanguage('sw'))
    expect(await screen.findByText('Halijawa tayari kuuza')).toBeTruthy()
    expect(screen.getByText('Inasubiri uthibitisho')).toBeTruthy()
    expect(screen.getByText('Famasia ya rejareja')).toBeTruthy()
    expect(screen.getAllByText('Leseni haijathibitishwa na mfamasia').length).toBeGreaterThan(0)
    for (const english of ['Activation', 'Pending verification', 'Retail pharmacy', 'Compliance Register', 'Stock locations', 'Details'])
      expect(document.body.textContent, english).not.toContain(english)
  })
})
