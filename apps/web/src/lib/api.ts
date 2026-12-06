import type { AppRole } from '@hola/domain'
import i18next from '../i18n/index.ts'

/** An error the API answered with. `code` is stable; the screen picks the words from it. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly path = '',
  ) {
    super(message)
  }
}

/**
 * Same-origin JSON requests (the dev server proxies /v1 to the API). The session cookie goes with
 * every request; the browser adds the Origin header the API's CSRF guard checks on writes.
 */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', 'Accept-Language': i18next.language }
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers,
    credentials: 'same-origin',
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
  const text = await res.text()
  const data: unknown = text ? safeJson(text) : null
  if (!res.ok) {
    // Our routes answer { error: { code, message } }; Better Auth answers { code, message }.
    const d = (data ?? {}) as { error?: { code?: string; message?: string }; code?: string; message?: string }
    const code = d.error?.code ?? d.code ?? `http_${res.status}`
    throw new ApiError(res.status, code, d.error?.message ?? d.message ?? res.statusText, path)
  }
  return data as T
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export type Me = {
  user: { id: string; name: string; username: string | null }
  organizationId: string
  roles: AppRole[]
  assignments: Array<{ role: AppRole; premisesId: string | null }>
  mfa: { required: boolean; enabled: boolean }
  passwordChangeRequired: boolean
  sessionExpiresAt: string
}

export type PremisesSummary = { id: string; code: string; name: string }

export const auth = {
  /** `twoFactorRedirect` means the password was right and a TOTP code is needed next. */
  signIn: (username: string, password: string) =>
    api<{ twoFactorRedirect?: boolean }>('/v1/auth/sign-in/username', { body: { username, password } }),
  verifyTotp: (code: string) => api<unknown>('/v1/auth/two-factor/verify-totp', { body: { code } }),
  verifyBackupCode: (code: string) => api<unknown>('/v1/auth/two-factor/verify-backup-code', { body: { code } }),
  enableMfa: (password: string) => api<{ totpURI: string; backupCodes: string[] }>('/v1/auth/two-factor/enable', { body: { password } }),
  changePassword: (currentPassword: string, newPassword: string) =>
    api<unknown>('/v1/auth/change-password', { body: { currentPassword, newPassword, revokeOtherSessions: true } }),
  signOut: () => api<unknown>('/v1/auth/sign-out', { body: {} }),
}

/** The signed-in caller, or null when there is no session. */
export async function fetchMe(): Promise<Me | null> {
  try {
    return await api<Me>('/v1/me')
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null
    throw e
  }
}

export const fetchPremises = () => api<PremisesSummary[]>('/v1/organization/premises')
