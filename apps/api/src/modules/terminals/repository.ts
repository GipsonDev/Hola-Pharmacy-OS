/**
 * Data access for terminals. Tenant tables through withTenant(); the two lookups before a
 * tenant is known go through SECURITY DEFINER functions (migration 0003, condition a).
 *
 * The API's client is shared with Drizzle, which replaces the driver's date and JSON
 * converters with pass-through ones: pass dates and JSON as text with an explicit cast, and
 * parse JSON results.
 */
import { withTenant, type Sql } from '@hola/db'

export type TerminalRow = {
  id: string
  organizationId: string
  premisesId: string
  registerCode: string
  label: string
  status: 'pending' | 'active' | 'revoked'
  enrolledAt: Date | null
  revokedAt: Date | null
}

const toRow = (r: Record<string, unknown>): TerminalRow => ({
  id: r.id as string,
  organizationId: r.organization_id as string,
  premisesId: r.premises_id as string,
  registerCode: r.register_code as string,
  label: r.label as string,
  status: r.status as TerminalRow['status'],
  enrolledAt: asDate(r.enrolled_at),
  revokedAt: asDate(r.revoked_at),
})
/** Timestamps arrive as text on the Drizzle-shared client (see the note above). */
const asDate = (v: unknown): Date | null => (v == null ? null : v instanceof Date ? v : new Date(String(v)))

export function terminalsRepository(sql: Sql) {
  return {
    async premisesExists(organizationId: string, premisesId: string): Promise<boolean> {
      const rows = await withTenant(sql, organizationId, (tx) => tx`select 1 from premises where id = ${premisesId}`)
      return rows.length === 1
    },

    async createWithCode(input: {
      organizationId: string
      premisesId: string
      registerCode: string
      label: string
      createdBy: string
      codeHash: string
      expiresAt: Date
    }): Promise<TerminalRow> {
      return withTenant(sql, input.organizationId, async (tx) => {
        const [t] = await tx`
          insert into terminals (organization_id, premises_id, register_code, label, created_by)
          values (${input.organizationId}, ${input.premisesId}, ${input.registerCode}, ${input.label}, ${input.createdBy})
          returning *`
        await tx`
          insert into terminal_enrolment_codes (organization_id, terminal_id, code_hash, expires_at, created_by)
          values (${input.organizationId}, ${t!.id}, ${input.codeHash}, ${input.expiresAt.toISOString()}::timestamptz, ${input.createdBy})`
        return toRow(t!)
      })
    },

    /** Single-use code redemption (SECURITY DEFINER): null if unknown, used, expired or not pending. */
    async redeemEnrolment(codeHash: string, publicKey: object): Promise<{ terminalId: string; organizationId: string; premisesId: string } | null> {
      const [r] = await sql`select * from app_redeem_enrolment(${codeHash}, ${JSON.stringify(publicKey)}::jsonb)`
      return r ? { terminalId: r.terminal_id, organizationId: r.organization_id, premisesId: r.premises_id } : null
    },

    /** Status and public key before the tenant is known (SECURITY DEFINER). */
    async authInfo(terminalId: string): Promise<{ organizationId: string; premisesId: string; status: string; publicKey: JsonWebKey | null } | null> {
      const [r] = await sql`select * from app_terminal_auth(${terminalId})`
      const raw = r?.public_key as string | JsonWebKey | null | undefined
      const publicKey = raw == null ? null : typeof raw === 'string' ? (JSON.parse(raw) as JsonWebKey) : raw
      return r ? { organizationId: r.organization_id, premisesId: r.premises_id, status: r.status, publicKey } : null
    },

    async createChallenge(terminalId: string, nonce: string, ttlSeconds: number): Promise<string> {
      // Housekeeping: spent and expired challenges are of no use to anyone.
      await sql`delete from auth.terminal_challenge where terminal_id = ${terminalId} and (used_at is not null or expires_at <= now())`
      const [r] = await sql`
        insert into auth.terminal_challenge (terminal_id, nonce, expires_at)
        values (${terminalId}, ${nonce}, now() + make_interval(secs => ${ttlSeconds}))
        returning id`
      return r!.id as string
    },

    /** Uses up a challenge atomically: returns its nonce once, if unexpired and for this terminal. */
    async consumeChallenge(challengeId: string, terminalId: string): Promise<string | null> {
      const [r] = await sql`
        update auth.terminal_challenge set used_at = now()
        where id = ${challengeId} and terminal_id = ${terminalId} and used_at is null and expires_at > now()
        returning nonce`
      return (r?.nonce as string | undefined) ?? null
    },

    async deleteChallenges(terminalId: string): Promise<void> {
      await sql`delete from auth.terminal_challenge where terminal_id = ${terminalId}`
    },

    /** Inside the caller's tenant: RLS makes other organizations' terminals invisible. */
    async get(organizationId: string, terminalId: string): Promise<TerminalRow | null> {
      const [r] = await withTenant(sql, organizationId, (tx) => tx`select * from terminals where id = ${terminalId}`)
      return r ? toRow(r) : null
    },

    async revoke(organizationId: string, terminalId: string, by: string, reason: string): Promise<TerminalRow | null> {
      const [r] = await withTenant(
        sql,
        organizationId,
        (tx) => tx`
          update terminals set status = 'revoked', revoked_at = now(), revoked_by = ${by}, revoked_reason = ${reason}
          where id = ${terminalId} and status <> 'revoked'
          returning *`,
      )
      return r ? toRow(r) : null
    },
  }
}

export type TerminalsRepository = ReturnType<typeof terminalsRepository>
