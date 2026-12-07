/**
 * Screen-test harness: the real router and query client, with `fetch` answered by per-test routes.
 * Every request is recorded so a test can check exactly what the screen sent to the API.
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { act, cleanup, configure, render } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import { setLanguage } from '../i18n/index.ts'
import type { Me } from '../lib/api.ts'
import { makeApp } from '../router.tsx'

export const P1 = { id: '00000000-0000-4000-8000-000000000001', code: 'MLG', name: 'Malangali' }
export const P2 = { id: '00000000-0000-4000-8000-000000000002', code: 'MBY', name: 'Mbeya' }

export const me = (over: Partial<Me> = {}): Me => ({
  user: { id: 'u1', name: 'Rehema Joseph', username: 'hola.cashier01' },
  organizationId: 'o1',
  roles: ['Cashier'],
  assignments: [{ role: 'Cashier', premisesId: P1.id }],
  mfa: { required: false, enabled: false },
  passwordChangeRequired: false,
  sessionExpiresAt: '2026-12-07T00:00:00Z',
  ...over,
})

export const owner = (over: Partial<Me> = {}) =>
  me({ user: { id: 'owner1', name: 'Isaac Kilasi', username: 'hola.owner01' }, roles: ['Owner'], assignments: [{ role: 'Owner', premisesId: null }], mfa: { required: true, enabled: true }, ...over })

export const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export type Call = { path: string; method: string; body: unknown; contentType: string | undefined }
type Handler = (method: string, body: unknown) => Response
export const routes: Record<string, Handler> = {}
export const calls: Call[] = []

// Whole-app renders can take more than the default 1 s on a busy machine (CI, turbo running packages together).
configure({ asyncUtilTimeout: 5000 })

// The router restores scroll position; jsdom does not implement scrolling.
window.scrollTo = () => {}

beforeEach(async () => {
  localStorage.clear()
  await setLanguage('en')
  calls.length = 0
  for (const k of Object.keys(routes)) delete routes[k]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
      calls.push({ path, method, body, contentType: (init.headers as Record<string, string> | undefined)?.['Content-Type'] })
      const h = routes[path]
      return h ? h(method, body) : json(404, { error: { code: 'not_found', message: 'Not found' } })
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

export async function open(path: string) {
  const { queryClient, router } = makeApp({ history: createMemoryHistory({ initialEntries: [path] }), retry: 0 })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  await act(() => router.load())
  return Object.assign(router, { queryClient })
}

export const signedInAs = (m: Me, premises: Array<{ id: string; code: string; name: string }> = [P1]) => {
  routes['/v1/me'] = () => json(200, m)
  routes['/v1/organization/premises'] = () => json(200, premises)
}

export const posted = (path: string) => calls.filter((c) => c.path === path && c.method !== 'GET')
