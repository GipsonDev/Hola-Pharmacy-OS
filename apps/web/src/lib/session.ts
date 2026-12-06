import { queryOptions } from '@tanstack/react-query'
import { ApiError, fetchMe, type Me } from './api.ts'

export const meQuery = queryOptions({ queryKey: ['me'], queryFn: fetchMe, staleTime: 60_000, retry: false })

/**
 * Where a session must go next. A password someone else chose is replaced first, then two-step
 * verification is set up if the role needs it; the API refuses everything else until both are done.
 */
export type Stage = 'signed-out' | 'change-password' | 'enrol-mfa' | 'ready'

export function stageOf(me: Me | null): Stage {
  if (!me) return 'signed-out'
  if (me.passwordChangeRequired) return 'change-password'
  if (me.mfa.required && !me.mfa.enabled) return 'enrol-mfa'
  return 'ready'
}

/**
 * What an API error says about the session: `ended` (a 401 while someone was signed in: expired,
 * revoked or suspended), `stage` (it must finish a password change or MFA set-up first), or null.
 * The sign-in endpoints' own 401s (a wrong password or code, also during MFA set-up) are answered by
 * their screens, and a 401 while signed out changes nothing.
 */
export function sessionChanged(e: unknown, signedIn: boolean): 'ended' | 'stage' | null {
  if (!(e instanceof ApiError)) return null
  if (e.status === 401) return signedIn && !e.path.startsWith('/v1/auth/') ? 'ended' : null
  if (e.status === 403 && (e.code === 'mfa_enrolment_required' || e.code === 'password_change_required')) return 'stage'
  return null
}

export const STAGE_PATH = {
  'signed-out': '/sign-in',
  'change-password': '/setup/password',
  'enrol-mfa': '/setup/two-step',
  ready: '/',
} as const satisfies Record<Stage, string>
