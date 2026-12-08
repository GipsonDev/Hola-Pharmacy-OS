/**
 * Database-level guarantees for POS terminals (migration 0003, ADR 0004 §2).
 * Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
 */
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { ensureApiLoginRole } from './roles.ts'
import { withTenant } from './index.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = postgres(url, { max: 1, onnotice: () => {} })
const roleUrl = (name: string, password: string) => {
  const u = new URL(url)
  u.username = name
  u.password = password
  return u.toString()
}
let api: postgres.Sql
let outsider: postgres.Sql
const ids: Record<string, string> = {}
const KEY = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) }
const hash = (s: string) => createHash('sha256').update(s).digest('hex')

async function terminalWithCode(org: 'a' | 'b', code: string, expiresIn = '15 minutes') {
  const [t] = await owner`insert into terminals (organization_id, premises_id, register_code, label, created_by)
    values (${ids[`org_${org}`]!}, ${ids[`prem_${org}`]!}, 'R1', 'Counter 1', ${ids[`user_${org}`]!}) returning id`
  await owner`insert into terminal_enrolment_codes (organization_id, terminal_id, code_hash, expires_at, created_by)
    values (${ids[`org_${org}`]!}, ${t!.id}, ${hash(code)}, now() + ${expiresIn}::interval, ${ids[`user_${org}`]!})`
  return t!.id as string
}

beforeAll(async () => {
  await ensureApiLoginRole(owner, roleUrl('hola_api_termtest', 'hola_api_termtest_pw'))
  api = postgres(roleUrl('hola_api_termtest', 'hola_api_termtest_pw'), { max: 1, onnotice: () => {} })
  await owner.unsafe(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'hola_outsider_termtest') then
        create role hola_outsider_termtest login password 'hola_outsider_termtest_pw';
      end if;
    end $$;
    grant usage on schema public, auth to hola_outsider_termtest;`)
  outsider = postgres(roleUrl('hola_outsider_termtest', 'hola_outsider_termtest_pw'), { max: 1, onnotice: () => {} })
  for (const org of ['a', 'b'] as const) {
    const [o] = await owner`insert into organizations (name) values (${'Terminal org ' + org}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'T' + randomUUID().slice(0, 6)}, 'P', 'Retail Pharmacy') returning id`
    const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, 'Manager') returning id`
    Object.assign(ids, { [`org_${org}`]: o!.id, [`prem_${org}`]: p!.id, [`user_${org}`]: u!.id })
  }
})

afterAll(async () => {
  await api.end()
  await outsider.end()
  await owner.end()
})

describe('pre-tenant terminal functions (ADR 0004 condition a)', () => {
  for (const fn of ['app_redeem_enrolment', 'app_terminal_auth']) {
    it(`${fn}: SECURITY DEFINER, fixed search_path, executable by hola_app only`, async () => {
      const [p] = await owner`select prosecdef, proconfig from pg_proc where proname = ${fn}`
      expect(p!.prosecdef).toBe(true)
      expect(p!.proconfig).toContain('search_path=pg_catalog, public, auth')
      const grantees = (await owner`
        select grantee::regrole::text as g from pg_proc p, aclexplode(p.proacl) a
        where p.proname = ${fn} and a.privilege_type = 'EXECUTE'`).map((r) => r.g)
      expect(grantees).toContain('hola_app')
      expect(grantees).not.toContain('-') // PUBLIC
    })
  }

  it('a role without the grant cannot call either function', async () => {
    await expect(outsider`select * from app_terminal_auth(${randomUUID()})`).rejects.toThrow(/permission denied/)
    await expect(outsider`select * from app_redeem_enrolment(${'x'}, ${outsider.json(KEY)})`).rejects.toThrow(/permission denied/)
  })

  it('redeems a code once, activates the terminal, and refuses reuse or expiry', async () => {
    const code = 'CODE' + randomUUID()
    const terminalId = await terminalWithCode('a', code)
    const [first] = await api`select * from app_redeem_enrolment(${hash(code)}, ${api.json(KEY)})`
    expect(first).toMatchObject({ terminal_id: terminalId, organization_id: ids.org_a, premises_id: ids.prem_a })
    expect(await api`select * from app_redeem_enrolment(${hash(code)}, ${api.json(KEY)})`).toHaveLength(0) // single use
    const [auth] = await api`select status, public_key from app_terminal_auth(${terminalId})`
    expect(auth).toMatchObject({ status: 'active', public_key: KEY })

    const old = 'OLD' + randomUUID()
    await terminalWithCode('a', old, '-1 minute')
    expect(await api`select * from app_redeem_enrolment(${hash(old)}, ${api.json(KEY)})`).toHaveLength(0) // expired
  })

  it('app_terminal_auth reveals only organization, premises, status and public key', async () => {
    const terminalId = await terminalWithCode('b', 'B' + randomUUID())
    const [row] = await api`select * from app_terminal_auth(${terminalId})`
    expect(Object.keys(row!).sort()).toEqual(['organization_id', 'premises_id', 'public_key', 'status'])
  })
})

describe('terminal tables', () => {
  it('AC-01: terminals and their codes are row-level secured', async () => {
    const terminalB = await terminalWithCode('b', 'RLS' + randomUUID())
    expect(await withTenant(api, ids.org_a!, (tx) => tx`select id from terminals where id = ${terminalB}`)).toHaveLength(0)
    expect(await withTenant(api, ids.org_a!, (tx) => tx`select id from terminal_enrolment_codes where terminal_id = ${terminalB}`)).toHaveLength(0)
    expect(await api`select id from terminals`).toHaveLength(0) // no tenant: nothing
  })

  it('terminals are revoked, never deleted, by the API role', async () => {
    const terminalA = await terminalWithCode('a', 'DEL' + randomUUID())
    await expect(withTenant(api, ids.org_a!, (tx) => tx`delete from terminals where id = ${terminalA}`)).rejects.toThrow(/permission denied/)
  })
})

describe('terminal lifecycle hardening (migration 0004)', () => {
  it('the API role can only register a pending terminal and only write the revocation fields', async () => {
    await expect(
      withTenant(api, ids.org_a!, (tx) => tx`insert into terminals (organization_id, premises_id, register_code, label, created_by, status, public_key)
        values (${ids.org_a!}, ${ids.prem_a!}, 'R9', 'Sneaky', ${ids.user_a!}, 'active', ${JSON.stringify(KEY)}::jsonb)`),
    ).rejects.toThrow(/permission denied/)
    const [t] = await withTenant(api, ids.org_a!, (tx) => tx`insert into terminals (organization_id, premises_id, register_code, label, created_by)
      values (${ids.org_a!}, ${ids.prem_a!}, 'R9', 'Counter 9', ${ids.user_a!}) returning id, status`)
    expect(t!.status).toBe('pending')
    await expect(withTenant(api, ids.org_a!, (tx) => tx`update terminals set public_key = ${JSON.stringify(KEY)}::jsonb where id = ${t!.id}`)).rejects.toThrow(/permission denied/)
    await expect(withTenant(api, ids.org_a!, (tx) => tx`update terminal_enrolment_codes set used_at = null`)).rejects.toThrow(/permission denied/)
  })

  it('a terminal cannot be registered at another organization\'s premises', async () => {
    await expect(
      withTenant(api, ids.org_a!, (tx) => tx`insert into terminals (organization_id, premises_id, register_code, label, created_by)
        values (${ids.org_a!}, ${ids.prem_b!}, 'R1', 'Wrong premises', ${ids.user_a!})`),
    ).rejects.toThrow(/another organization/)
  })

  it('even the owner role cannot re-activate a revoked terminal, change its key or reuse a code', async () => {
    const code = 'LIFE' + randomUUID()
    const terminalId = await terminalWithCode('a', code)
    await api`select * from app_redeem_enrolment(${hash(code)}, ${api.json(KEY)})`
    await expect(owner`update terminals set public_key = ${owner.json({ ...KEY, x: 'C'.repeat(43) })} where id = ${terminalId}`).rejects.toThrow(/key never changes/)
    await expect(owner`update terminals set status = 'pending' where id = ${terminalId}`).rejects.toThrow(/cannot go back to pending/)
    await expect(owner`update terminal_enrolment_codes set used_at = null where terminal_id = ${terminalId}`).rejects.toThrow(/used once/)
    await owner`update terminals set status = 'revoked', revoked_at = now(), revoked_by = ${ids.user_a!}, revoked_reason = 'test' where id = ${terminalId}`
    await expect(owner`update terminals set status = 'active', revoked_at = null, revoked_by = null, revoked_reason = null where id = ${terminalId}`).rejects.toThrow(
      /stays revoked/,
    )
  })

  it('a code for a terminal revoked before enrolment cannot be redeemed', async () => {
    const code = 'REVP' + randomUUID()
    const terminalId = await terminalWithCode('a', code)
    await withTenant(api, ids.org_a!, (tx) => tx`update terminals set status = 'revoked', revoked_at = now(), revoked_by = ${ids.user_a!}, revoked_reason = 'never used' where id = ${terminalId}`)
    expect(await api`select * from app_redeem_enrolment(${hash(code)}, ${api.json(KEY)})`).toHaveLength(0)
    const [t] = await owner`select status, public_key from terminals where id = ${terminalId}`
    expect(t).toEqual({ status: 'revoked', public_key: null })
  })
})

describe('migration 0005: enrolment codes and user status history', () => {
  it('codes are only issued for a pending terminal of the same organization, for at most 15 minutes', async () => {
    const [tb] = await owner`insert into terminals (organization_id, premises_id, register_code, label, created_by)
      values (${ids.org_b!}, ${ids.prem_b!}, 'R1', 'B counter', ${ids.user_b!}) returning id`
    // org A's row pointing at org B's terminal
    await expect(owner`insert into terminal_enrolment_codes (organization_id, terminal_id, code_hash, expires_at, created_by)
      values (${ids.org_a!}, ${tb!.id}, ${hash('X' + randomUUID())}, now() + interval '10 minutes', ${ids.user_a!})`).rejects.toThrow(/same organization/)
    // too long
    await expect(owner`insert into terminal_enrolment_codes (organization_id, terminal_id, code_hash, expires_at, created_by)
      values (${ids.org_b!}, ${tb!.id}, ${hash('Y' + randomUUID())}, now() + interval '2 hours', ${ids.user_b!})`).rejects.toThrow(/at most 15 minutes/)
    // not pending any more
    await owner`update terminals set status = 'revoked', revoked_at = now(), revoked_by = ${ids.user_b!}, revoked_reason = 'test' where id = ${tb!.id}`
    await expect(owner`insert into terminal_enrolment_codes (organization_id, terminal_id, code_hash, expires_at, created_by)
      values (${ids.org_b!}, ${tb!.id}, ${hash('Z' + randomUUID())}, now() + interval '10 minutes', ${ids.user_b!})`).rejects.toThrow(/pending terminal/)
  })

  it('redeeming still works and keeps its privileges after the redefinition', async () => {
    const code = 'R5' + randomUUID()
    const terminalId = await terminalWithCode('a', code)
    const [r] = await api`select * from app_redeem_enrolment(${hash(code)}, ${api.json(KEY)})`
    expect(r!.terminal_id).toBe(terminalId)
    await expect(outsider`select * from app_redeem_enrolment(${'x'}, ${outsider.json(KEY)})`).rejects.toThrow(/permission denied/)
  })

  it('records every status change of a user, and the API role cannot write the history itself', async () => {
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids.org_a!}, 'History') returning id`
    await owner`update users set status = 'Suspended' where id = ${u!.id}`
    await owner`update users set full_name = 'History renamed' where id = ${u!.id}` // not a status change
    await owner`update users set status = 'Active' where id = ${u!.id}`
    const history = await withTenant(api, ids.org_a!, (tx) => tx`select status from user_status_changes where user_id = ${u!.id} order by changed_at, id`)
    expect(history.map((h) => h.status)).toEqual(['Active', 'Suspended', 'Active'])
    await expect(
      withTenant(api, ids.org_a!, (tx) => tx`insert into user_status_changes (organization_id, user_id, status) values (${ids.org_a!}, ${u!.id}, 'Active')`),
    ).rejects.toThrow(/permission denied/)
    expect(await withTenant(api, ids.org_b!, (tx) => tx`select 1 from user_status_changes where user_id = ${u!.id}`)).toHaveLength(0) // AC-01
  })
})

describe('migration 0007', () => {
  it('a new user\'s status history starts at the server time, whatever created_at says', async () => {
    const [u] = await owner`insert into users (organization_id, full_name, created_at) values (${ids.org_a!}, 'Backdated', now() - interval '30 days') returning id`
    const [h] = await owner`select changed_at > now() - interval '1 minute' as recent from user_status_changes where user_id = ${u!.id}`
    expect(h!.recent).toBe(true)
  })

  it('reused-id conflicts are kept and cannot be changed by the API role', async () => {
    const grants = await owner`select privilege_type from information_schema.role_table_grants where grantee = 'hola_app' and table_name = 'offline_sync_conflicts' order by 1`
    expect(grants.map((g) => g.privilege_type)).toEqual(['INSERT', 'SELECT'])
  })
})
