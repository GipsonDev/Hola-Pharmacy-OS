import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { setLanguage } from './i18n/index.ts'
import type { AuditEvent } from './lib/audit.ts'
import { calls, json, me, open, owner, P1, posted, routes, signedInAs } from './test/harness.tsx'

const event = (over: Partial<AuditEvent> = {}): AuditEvent => ({
  chainPosition: 12,
  occurredAt: '2026-12-06T07:30:00.000Z',
  actorUserId: 'owner1',
  actorRole: 'Owner',
  premisesId: P1.id,
  terminalId: null,
  action: 'premises.selling_disabled',
  entityType: 'premises',
  entityId: P1.id,
  reason: 'Stocktake',
  correlationId: 'req-1',
  recordHash: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  keyed: true,
  ...over,
})

const staff = [{ id: 'owner1', fullName: 'Isaac Kilasi', email: null, status: 'Active', login: 'hola.owner01', assignments: [] }]

function auditApi(pages: Record<string, { events: AuditEvent[]; nextBefore: number | null }>) {
  for (const [q, page] of Object.entries(pages)) routes[`/v1/audit/events?${q}`] = () => json(200, page)
  routes['/v1/people/users'] = () => json(200, staff)
}

const gm = () =>
  me({ user: { id: 'gm1', name: 'Asha Mwakalinga', username: 'hola.gm01' }, roles: ['General Manager'], assignments: [{ role: 'General Manager', premisesId: P1.id }], mfa: { required: true, enabled: true } })

describe('audit log screen (AC-27)', () => {
  it('lists events newest first with who, what, where and why, and pages back', async () => {
    signedInAs(owner())
    auditApi({
      'limit=50': { events: [event()], nextBefore: 12 },
      'limit=50&before=12': { events: [event({ chainPosition: 3, action: 'user.created', entityType: 'user', reason: null, premisesId: null })], nextBefore: null },
    })
    await open('/audit')
    const row = (await screen.findByText('Selling switched off', { selector: 'td' })).closest('tr')!
    expect(within(row).getByText('Isaac Kilasi')).toBeTruthy()
    expect(within(row).getByText('MLG')).toBeTruthy()
    expect(within(row).getByText('Stocktake')).toBeTruthy()
    expect(within(row).getByText('#12')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show older events' }))
    expect(await screen.findByText('Person added', { selector: 'td' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show older events' })).toBeNull()
  })

  it('filters go to the API, and the export follows them', async () => {
    signedInAs(owner())
    auditApi({
      'limit=50': { events: [event()], nextBefore: null },
      [`premisesId=${P1.id}&action=role.assigned&from=2026-12-01&limit=50`]: { events: [event({ action: 'role.assigned' })], nextBefore: null },
    })
    await open('/audit')
    await screen.findByText('Selling switched off', { selector: 'td' })
    fireEvent.change(document.getElementById('af-premises')!, { target: { value: P1.id } })
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'role.assigned' } })
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(await screen.findByText('Role given', { selector: 'td' })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Export CSV/ }).getAttribute('href')).toBe(`/v1/audit/events.csv?premisesId=${P1.id}&action=role.assigned&from=2026-12-01`)
  })

  it('an Owner verifies the chain and sees it is intact', async () => {
    signedInAs(owner())
    auditApi({ 'limit=50': { events: [event()], nextBefore: null } })
    routes['/v1/audit/verify'] = () => json(200, { ok: true, length: 12, head: { position: 12, hash: event().recordHash }, keyedFrom: 1, checkpoints: 2 })
    await open('/audit')
    fireEvent.click(await screen.findByRole('button', { name: 'Verify the chain' }))
    expect(await screen.findByText('The chain is intact: 12 records verified.')).toBeTruthy()
    expect(screen.getByText(event().recordHash)).toBeTruthy()
    expect(posted('/v1/audit/verify')).toHaveLength(1)
  })

  it('a broken chain says where and why, in plain words', async () => {
    signedInAs(owner())
    auditApi({ 'limit=50': { events: [], nextBefore: null } })
    routes['/v1/audit/verify'] = () => json(200, { ok: false, brokenAt: 7, reason: 'hash', length: 6 })
    await open('/audit')
    fireEvent.click(await screen.findByRole('button', { name: 'Verify the chain' }))
    expect(await screen.findByText(/The chain is broken at record #7: a record was changed\. 6 records before it verified\. Report this to the Owner at once\./)).toBeTruthy()
  })

  it('a checkpoint on a broken chain is refused with the reason', async () => {
    signedInAs(owner())
    auditApi({ 'limit=50': { events: [], nextBefore: null } })
    routes['/v1/audit/checkpoints'] = () => json(409, { error: { code: 'audit_chain_broken', message: 'x' } })
    await open('/audit')
    fireEvent.click(await screen.findByRole('button', { name: 'Record a checkpoint' }))
    expect(await screen.findByText(/The audit log failed verification; no checkpoint was recorded/)).toBeTruthy()
  })

  it('a General Manager reads their premises\' events but cannot verify, checkpoint or export', async () => {
    signedInAs(gm())
    auditApi({ 'limit=50': { events: [event()], nextBefore: null } })
    await open('/audit')
    expect(await screen.findByText('Newest first: events recorded at your premises.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Verify the chain' })).toBeNull()
    expect(screen.queryByRole('link', { name: /Export CSV/ })).toBeNull()
    expect(calls.some((c) => c.path.startsWith('/v1/audit/events.csv'))).toBe(false)
  })

  it('actions and record kinds follow the language switch', async () => {
    signedInAs(owner())
    auditApi({ 'limit=50': { events: [event()], nextBefore: null } })
    await open('/audit')
    await screen.findByText('Selling switched off', { selector: 'td' })
    await act(() => setLanguage('sw'))
    expect(await screen.findByText('Uuzaji umezimwa', { selector: 'td' })).toBeTruthy()
    expect(screen.getAllByText('Tawi').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Hakiki mnyororo' })).toBeTruthy()
    await waitFor(() => expect(screen.getByText('Stocktake')).toBeTruthy())
  })
})
