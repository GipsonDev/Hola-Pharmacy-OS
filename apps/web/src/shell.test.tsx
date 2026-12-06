import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from './i18n/index.ts'
import type { Me } from './lib/api.ts'
import { makeApp } from './router.tsx'

const P1 = { id: '00000000-0000-4000-8000-000000000001', code: 'MLG', name: 'Malangali' }
const P2 = { id: '00000000-0000-4000-8000-000000000002', code: 'MBY', name: 'Mbeya' }

const me = (over: Partial<Me> = {}): Me => ({
  user: { id: 'u1', name: 'Rehema Joseph', username: 'hola.cashier01' },
  organizationId: 'o1',
  roles: ['Cashier'],
  assignments: [{ role: 'Cashier', premisesId: P1.id }],
  mfa: { required: false, enabled: false },
  passwordChangeRequired: false,
  sessionExpiresAt: '2026-12-07T00:00:00Z',
  ...over,
})

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type Handler = (method: string, body: unknown) => Response
let routes: Record<string, Handler>
let calls: Array<{ path: string; method: string; body: unknown }>

// The router restores scroll position; jsdom does not implement scrolling.
window.scrollTo = () => {}

beforeEach(async () => {
  localStorage.clear()
  await setLanguage('en')
  calls = []
  routes = {}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ path, method, body })
      const h = routes[path]
      return h ? h(method, body) : json(404, { error: { code: 'not_found', message: 'Not found' } })
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function open(path: string) {
  const { queryClient, router } = makeApp({ history: createMemoryHistory({ initialEntries: [path] }), retry: 0 })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  await act(() => router.load())
  return Object.assign(router, { queryClient })
}

const signedInAs = (m: Me, premises = [P1]) => {
  routes['/v1/me'] = () => json(200, m)
  routes['/v1/organization/premises'] = () => json(200, premises)
}

describe('sign-in', () => {
  it('signed out, every page leads to sign-in', async () => {
    routes['/v1/me'] = () => json(401, { error: { code: 'unauthenticated', message: 'Sign in required' } })
    const router = await open('/audit')
    expect(router.state.location.pathname).toBe('/sign-in')
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
  })

  it('a right password for an MFA user goes to the code step; a wrong one says so without detail', async () => {
    routes['/v1/me'] = () => json(401, { error: { code: 'unauthenticated', message: '' } })
    let attempt = 0
    routes['/v1/auth/sign-in/username'] = () =>
      ++attempt === 1 ? json(401, { code: 'INVALID_USERNAME_OR_PASSWORD', message: 'Invalid username or password' }) : json(200, { twoFactorRedirect: true })
    const router = await open('/sign-in')
    fireEvent.change(await screen.findByLabelText('Login'), { target: { value: ' HOLA.owner01 ' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Wrong login or password/)

    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'right-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('heading', { name: 'Two-step verification' })).toBeTruthy()
    expect(router.state.location.pathname).toBe('/sign-in/verify')
    expect(calls.find((c) => c.path === '/v1/auth/sign-in/username')?.body).toEqual({ username: 'HOLA.owner01', password: 'wrong-password' })
  })

  it('a password set by someone else must be changed before anything else', async () => {
    signedInAs(me({ passwordChangeRequired: true, mfa: { required: true, enabled: false } }))
    const router = await open('/')
    expect(router.state.location.pathname).toBe('/setup/password')
    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'given-password' } })
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'short' } })
    fireEvent.change(screen.getByLabelText('New password again'), { target: { value: 'short' } })
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/at least 10 characters/)
    expect(calls.some((c) => c.path === '/v1/auth/change-password')).toBe(false)
  })

  it('a role that needs MFA without it is sent to set it up', async () => {
    signedInAs(me({ roles: ['Owner'], assignments: [{ role: 'Owner', premisesId: null }], mfa: { required: true, enabled: false } }))
    const router = await open('/people')
    expect(router.state.location.pathname).toBe('/setup/two-step')
    expect(await screen.findByRole('heading', { name: 'Set up two-step verification' })).toBeTruthy()
  })
})

describe('the shell', () => {
  it('counter staff see only the overview, fixed to their one premises (AC-02)', async () => {
    signedInAs(me())
    await open('/')
    const nav = await screen.findByRole('navigation', { name: 'Main menu' })
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Overview'])
    const selector = (await screen.findByLabelText('Premises')) as HTMLSelectElement
    expect(selector.disabled).toBe(true)
    expect(selector.value).toBe(P1.id)
    expect(await screen.findByText('Working at: MLG · Malangali')).toBeTruthy()
  })

  it('a section the role cannot use is not offered, and says so if opened directly', async () => {
    signedInAs(me())
    await open('/audit')
    expect(await screen.findByText('Your role does not give access to this page.')).toBeTruthy()
  })

  it('staff with two premises choose between those only; a premises from elsewhere is never offered', async () => {
    signedInAs(me({ assignments: [{ role: 'Cashier', premisesId: P1.id }, { role: 'General Manager', premisesId: P2.id }] }), [
      P1,
      P2,
      { id: '00000000-0000-4000-8000-000000000003', code: 'DSM', name: 'Dar es Salaam' },
    ])
    await open('/')
    const selector = (await screen.findByLabelText('Premises')) as HTMLSelectElement
    await screen.findByRole('option', { name: 'MBY · Mbeya' })
    expect(selector.disabled).toBe(false)
    expect([...selector.options].map((o) => o.textContent)).toEqual(['Choose a premises', 'MLG · Malangali', 'MBY · Mbeya'])
    fireEvent.change(selector, { target: { value: P2.id } })
    expect(await screen.findByText('Working at: MBY · Mbeya')).toBeTruthy()
    expect(localStorage.getItem('hola.premises.u1')).toBe(P2.id)
  })

  it('an Owner sees every section and can pick any premises', async () => {
    signedInAs(me({ roles: ['Owner'], assignments: [{ role: 'Owner', premisesId: null }], mfa: { required: true, enabled: true } }), [P1, P2])
    await open('/organization')
    const nav = await screen.findByRole('navigation', { name: 'Main menu' })
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Overview', 'Organization setup', 'People', 'Audit log'])
    expect(await screen.findByRole('heading', { name: 'Organization setup' })).toBeTruthy()
    expect(((await screen.findByLabelText('Premises')) as HTMLSelectElement).disabled).toBe(false)
  })

  it('switching to Kiswahili changes every visible string, and is remembered', async () => {
    signedInAs(me({ roles: ['Owner'], assignments: [{ role: 'Owner', premisesId: null }], mfa: { required: true, enabled: true } }), [P1, P2])
    await open('/')
    await screen.findByRole('navigation', { name: 'Main menu' })
    const before = document.body.textContent
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'sw' } })
    const nav = await screen.findByRole('navigation', { name: 'Menyu kuu' })
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Muhtasari', 'Mipangilio ya shirika', 'Wafanyakazi', 'Kumbukumbu za ukaguzi'])
    expect(document.documentElement.lang).toBe('sw')
    expect(localStorage.getItem('hola.language')).toBe('sw')
    // No English text from the shell is left (names, codes and the product name are not translated).
    for (const english of ['Overview', 'Organization setup', 'People', 'Audit log', 'Back office', 'Choose a premises', 'Welcome', 'Workspace'])
      expect(document.body.textContent, english).not.toContain(english)
    expect(before).toContain('Overview')
  })

  it('a session that ends without sign-out forgets everything cached for that person (security review 1.8A)', async () => {
    signedInAs(me(), [P1])
    const app = await open('/')
    await screen.findByText('Working at: MLG · Malangali')
    expect(app.queryClient.getQueryData(['premises', 'mine'])).toEqual([P1])
    // The session expires; the next request answers 401.
    routes['/v1/me'] = () => json(401, { error: { code: 'unauthenticated', message: '' } })
    routes['/v1/organization/premises'] = () => json(401, { error: { code: 'unauthenticated', message: '' } })
    await act(() => app.queryClient.refetchQueries({ queryKey: ['premises', 'mine'] }))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
    expect(app.state.location.pathname).toBe('/sign-in')
    expect(app.queryClient.getQueryData(['premises', 'mine'])).toBeUndefined()
  })

  it('a wrong code while setting up two-step verification is not taken for an ended session', async () => {
    signedInAs(me({ roles: ['Owner'], assignments: [{ role: 'Owner', premisesId: null }], mfa: { required: true, enabled: false } }))
    routes['/v1/auth/two-factor/enable'] = () =>
      json(200, { totpURI: 'otpauth://totp/Hola%20Pharmacy%20OS:x?secret=JBSWY3DPEHPK3PXP&issuer=Hola%20Pharmacy%20OS', backupCodes: ['aaaa-1111', 'bbbb-2222'] })
    routes['/v1/auth/two-factor/verify-totp'] = () => json(401, { code: 'INVALID_CODE', message: 'Invalid code' })
    const app = await open('/setup/two-step')
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'my-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Begin' }))
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Code from the app'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/did not work/)
    expect(app.state.location.pathname).toBe('/setup/two-step')
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeTruthy()
  })

  it('signing out ends the session and returns to sign-in', async () => {
    signedInAs(me())
    routes['/v1/auth/sign-out'] = () => {
      routes['/v1/me'] = () => json(401, { error: { code: 'unauthenticated', message: '' } })
      return json(200, { success: true })
    }
    const router = await open('/')
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
    expect(router.state.location.pathname).toBe('/sign-in')
    expect(calls.some((c) => c.path === '/v1/auth/sign-out' && c.method === 'POST')).toBe(true)
  })
})
