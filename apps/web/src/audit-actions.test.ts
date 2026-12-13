import { describe, expect, it } from 'vitest'
import { en } from './i18n/en.ts'
import { sw } from './i18n/sw.ts'
import { actionKey, AUDIT_ACTIONS } from './lib/audit.ts'

/**
 * Every action the API writes to the audit chain is in the audit screen's filter, with English and Kiswahili
 * labels (decided 8 Dec 2026; AC-27). AUDIT_ACTIONS is kept by hand, so this reads the API's source and fails
 * when a module adds an action the filter does not know.
 */

// The API's source as text (Vite reads it at test time; nothing from the API is bundled into the back office).
const sources = import.meta.glob(['../../api/src/**/*.ts', '!../../api/src/**/*.test.ts', '!../../api/src/test-support/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

/**
 * Dotted literals in the API that are not audit-chain actions. Add one here only with the reason.
 * - app.organization_id: the tenant setting withTenant() sets.
 * - auth.lockout, auth.unlock: sign-in events for the structured log (AuthAudit), not the chain (decided 8 Dec 2026).
 */
const NOT_ACTIONS = new Set(['app.organization_id', 'auth.lockout', 'auth.unlock'])

function apiActions(): string[] {
  const found = new Set<string>()
  for (const text of Object.values(sources)) {
    // Any quote style: 'x.y', "x.y" or `x.y` (a template literal with no substitution).
    for (const m of text.matchAll(/(['"`])([a-z_]+\.[a-z_]+)\1/g)) if (!NOT_ACTIONS.has(m[2]!)) found.add(m[2]!)
  }
  return [...found].sort()
}

const label = (messages: object, action: string) => {
  const [group, key] = actionKey(action).split('.') as [string, string]
  return (messages as Record<string, Record<string, unknown>>)[group]?.[key]
}

describe('audit filter (AC-27): every action the API writes', () => {
  it('reads the API source (sanity: the glob found the audit service and known actions)', () => {
    expect(Object.keys(sources).some((f) => f.endsWith('modules/audit/service.ts'))).toBe(true)
    expect(apiActions()).toContain('catalogue.assortment_added')
  })

  it('is in AUDIT_ACTIONS', () => {
    const known = new Set<string>(AUDIT_ACTIONS)
    expect(apiActions().filter((a) => !known.has(a))).toEqual([])
  })

  it('has an English and a Kiswahili label', () => {
    const missing = AUDIT_ACTIONS.flatMap((a) => [
      ...(typeof label(en, a) === 'string' ? [] : [`en ${a}`]),
      ...(typeof label(sw, a) === 'string' ? [] : [`sw ${a}`]),
    ])
    expect(missing).toEqual([])
  })
})
