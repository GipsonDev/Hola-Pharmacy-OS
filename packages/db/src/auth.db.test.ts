/**
 * Database-level guarantees for authentication (migration 0002, ADR 0004).
 * Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { ensureApiLoginRole } from './roles.ts'
import { withTenant } from './index.ts'
import { breakGlassUnlockOwner } from './break-glass.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = postgres(url, { max: 1, onnotice: () => {} })
const withRole = (name: string, password: string) => {
  const u = new URL(url)
  u.username = name
  u.password = password
  return postgres(u.toString(), { max: 1, onnotice: () => {} })
}

let api: postgres.Sql
let outsider: postgres.Sql
const ids: Record<string, string> = {}

beforeAll(async () => {
  const apiUrl = new URL(url)
  apiUrl.username = 'hola_api_dbtest'
  apiUrl.password = 'hola_api_dbtest_pw'
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = withRole('hola_api_dbtest', 'hola_api_dbtest_pw')

  // A login role that is NOT a member of hola_app.
  await owner.unsafe(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'hola_outsider_dbtest') then
        create role hola_outsider_dbtest login password 'hola_outsider_dbtest_pw';
      end if;
    end $$;
    grant usage on schema public, auth to hola_outsider_dbtest;
  `)
  outsider = withRole('hola_outsider_dbtest', 'hola_outsider_dbtest_pw')

  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Auth org ' + org}) returning id`
    ids[`org_${org}`] = o!.id
    const authId = randomUUID()
    await owner`insert into auth."user" (id, name, email) values (${authId}, ${'User ' + org}, ${`u-${authId}@staff.hola.invalid`})`
    const [u] = await owner`insert into users (organization_id, full_name, auth_user_id) values (${o!.id}, ${'User ' + org}, ${authId}) returning id`
    ids[`auth_${org}`] = authId
    ids[`user_${org}`] = u!.id
  }
})

afterAll(async () => {
  await api.end()
  await outsider.end()
  await owner.end()
})

describe('app_login_context (ADR 0004 condition a)', () => {
  it('is SECURITY DEFINER with a fixed search_path', async () => {
    const [fn] = await owner`
      select prosecdef, proconfig from pg_proc where proname = 'app_login_context'`
    expect(fn!.prosecdef).toBe(true)
    expect(fn!.proconfig).toContain('search_path=pg_catalog, public, auth')
  })

  it('PUBLIC cannot execute it; only hola_app is granted', async () => {
    const grantees = await owner`
      select grantee::regrole::text as grantee
      from pg_proc p, aclexplode(p.proacl) a
      where p.proname = 'app_login_context' and a.privilege_type = 'EXECUTE'`
    const names = grantees.map((g) => g.grantee)
    expect(names).toContain('hola_app')
    expect(names).not.toContain('-') // '-' is PUBLIC in regrole output
    expect(names).not.toContain('hola_outsider_dbtest')
  })

  it('a role without the grant cannot call it', async () => {
    await expect(outsider`select * from app_login_context(${ids.auth_a!})`).rejects.toThrow(/permission denied/)
  })

  it('the API role can call it and gets only its own row, three columns', async () => {
    const rows = await api`select * from app_login_context(${ids.auth_a!})`
    expect(rows).toHaveLength(1)
    expect(Object.keys(rows[0]!).sort()).toEqual(['organization_id', 'status', 'user_id'])
    expect(rows[0]!.organization_id).toBe(ids.org_a)
    expect(await api`select * from app_login_context(${randomUUID()})`).toHaveLength(0)
  })
})

describe('API database role', () => {
  it('is not superuser and cannot bypass row-level security', async () => {
    const [me] = await api`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`
    expect(me).toEqual({ rolsuper: false, rolbypassrls: false })
  })

  it('AC-01: still sees only its tenant in users, even with the auth link', async () => {
    const seen = await withTenant(api, ids.org_a!, (tx) => tx`select id from users where id in (${ids.user_a!}, ${ids.user_b!})`)
    expect(seen.map((r) => r.id)).toEqual([ids.user_a])
    expect(await api`select id from users where id = ${ids.user_b!}`).toHaveLength(0) // no tenant set: nothing
  })

  it('cannot read or write the migrator bookkeeping', async () => {
    await expect(api`select * from schema_migrations`).rejects.toThrow(/permission denied/)
  })
})

describe('hola_app privileges (review of Step 1.2, finding 6)', () => {
  it('AC-01: organizations are row-level secured too', async () => {
    const seen = await withTenant(api, ids.org_a!, (tx) => tx`select id from organizations where id in (${ids.org_a!}, ${ids.org_b!})`)
    expect(seen.map((r) => r.id)).toEqual([ids.org_a])
    expect(await api`select id from organizations`).toHaveLength(0) // no tenant: nothing
    const renamed = await withTenant(api, ids.org_a!, (tx) => tx`update organizations set name = name where id = ${ids.org_b!} returning id`)
    expect(renamed).toHaveLength(0)
  })

  it('posts ledger rows only through post_stock, never changes them; balances move only through movements', async () => {
    const org = ids.org_a!
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${org}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${org}, ${le!.id}, ${'P' + randomUUID().slice(0, 6)}, 'P', 'Retail Pharmacy') returning id`
    const [loc] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${org}, ${p!.id}, 'Main', 'Store') returning id`
    const [prod] = await owner`insert into master_products (organization_id, generic_name, base_unit) values (${org}, 'Demo product', 'tablet') returning id`
    const [batch] = await owner`insert into stock_batches (organization_id, product_id, batch_number, expiry)
      values (${org}, ${prod!.id}, 'DEMO-1', '2028-06-30') returning id`
    const key = randomUUID()

    // Migration 0023: the API role writes the ledger only through post_stock.
    await expect(
      withTenant(api, org, (tx) => tx`
        insert into inventory_movements (organization_id, movement_type, location_id, batch_id, quantity, reason,
          source_document_type, source_document_id, actor_user_id, idempotency_key, occurred_at)
        values (${org}, 'purchase_receipt', ${loc!.id}, ${batch!.id}, 7, 'test', 'test', ${key}, ${ids.user_a!}, ${key}, now())`),
    ).rejects.toThrow(/permission denied/)
    const lines = [{ movement_type: 'purchase_receipt', location_id: loc!.id, batch_id: batch!.id, quantity: 7 }]
    const [posted] = await withTenant(api, org, (tx) => tx`select posting_id from post_stock(${key}, 'purchase_receipt', 'test', ${ids.user_a!}, null, null, false, ${tx.json(lines)})`)
    const [mv] = await owner`select id from inventory_movements where posting_id = ${posted!.posting_id}`
    const [bal] = await withTenant(api, org, (tx) => tx`select on_hand from stock_balances where batch_id = ${batch!.id}`)
    expect(Number(bal!.on_hand)).toBe(7) // the SECURITY DEFINER trigger still projects the balance

    await expect(withTenant(api, org, (tx) => tx`update inventory_movements set quantity = 1 where id = ${mv!.id}`)).rejects.toThrow(/permission denied/)
    await expect(withTenant(api, org, (tx) => tx`delete from inventory_movements where id = ${mv!.id}`)).rejects.toThrow(/permission denied/)
    await expect(withTenant(api, org, (tx) => tx`delete from audit_events`)).rejects.toThrow(/permission denied/)
    await expect(withTenant(api, org, (tx) => tx`update stock_balances set on_hand = 999 where batch_id = ${batch!.id}`)).rejects.toThrow(/permission denied/)
    await expect(withTenant(api, org, (tx) => tx`insert into stock_balances (organization_id, location_id, batch_id, on_hand)
      values (${org}, ${loc!.id}, ${batch!.id}, 1)`)).rejects.toThrow(/permission denied/)
  })

  it('the balance trigger runs with a fixed search_path', async () => {
    const [fn] = await owner`select prosecdef, proconfig from pg_proc where proname = 'apply_movement_to_balance'`
    expect(fn!.prosecdef).toBe(true)
    expect(fn!.proconfig).toContain('search_path=pg_catalog, public')
  })
})

describe('db:roles guards (review of Step 1.2, finding 9)', () => {
  const urlFor = (name: string) => {
    const u = new URL(url)
    u.username = name
    u.password = 'long-enough-password'
    return u.toString()
  }

  it('refuses to touch the migration owner', async () => {
    const [me] = await owner`select current_user as name`
    await expect(ensureApiLoginRole(owner, urlFor(me!.name))).rejects.toThrow(/migration owner/)
    const [still] = await owner`select rolsuper or rolbypassrls as privileged from pg_roles where rolname = current_user`
    expect(still!.privileged).toBe(true)
  })

  it('refuses a superuser role and a role that owns objects', async () => {
    await owner.unsafe(`
      do $$ begin
        if not exists (select from pg_roles where rolname = 'hola_super_dbtest') then create role hola_super_dbtest superuser; end if;
        if not exists (select from pg_roles where rolname = 'hola_owner_dbtest') then create role hola_owner_dbtest; end if;
      end $$;
      create table if not exists owned_by_owner_dbtest (id int);
      alter table owned_by_owner_dbtest owner to hola_owner_dbtest;
    `)
    await expect(ensureApiLoginRole(owner, urlFor('hola_super_dbtest'))).rejects.toThrow(/superuser or BYPASSRLS/)
    await expect(ensureApiLoginRole(owner, urlFor('hola_owner_dbtest'))).rejects.toThrow(/owns database objects/)
  })

  it('stores the password as a SCRAM verifier and the role can sign in', async () => {
    const [r] = await owner`select rolpassword like 'SCRAM-SHA-256$%' as scram from pg_authid where rolname = 'hola_api_dbtest'`
    expect(r!.scram).toBe(true)
    const [one] = await api`select 1 as ok`
    expect(one!.ok).toBe(1)
  })
})

describe('re-review of Step 1.2 (N1, N2, N4)', () => {
  const stockFor = async (org: string) => {
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${org}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${org}, ${le!.id}, ${'Q' + randomUUID().slice(0, 6)}, 'Q', 'Retail Pharmacy') returning id`
    const [loc] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${org}, ${p!.id}, 'Main', 'Store') returning id`
    const [prod] = await owner`insert into master_products (organization_id, generic_name, base_unit) values (${org}, 'Demo', 'tablet') returning id`
    const [batch] = await owner`insert into stock_batches (organization_id, product_id, batch_number, expiry)
      values (${org}, ${prod!.id}, ${'B' + randomUUID().slice(0, 6)}, '2028-06-30') returning id`
    return { location: loc!.id as string, batch: batch!.id as string }
  }

  it('N1 (AC-01): the stock views apply row-level security to the caller', async () => {
    const b = await stockFor(ids.org_b!)
    await owner`insert into stock_balances (organization_id, location_id, batch_id, on_hand) values (${ids.org_b!}, ${b.location}, ${b.batch}, -3)`
    for (const view of ['negative_stock_exceptions', 'stock_balance_drift'])
      expect(await api.unsafe(`select * from ${view}`)).toHaveLength(0) // no tenant: nothing
    const asA = await withTenant(api, ids.org_a!, (tx) => tx`select organization_id from negative_stock_exceptions`)
    expect(asA.every((r) => r.organization_id === ids.org_a)).toBe(true)
    const asB = await withTenant(api, ids.org_b!, (tx) => tx`select batch_id from negative_stock_exceptions`)
    expect(asB.map((r) => r.batch_id)).toContain(b.batch)
  })

  it('N2 (AC-01): a movement naming another organization\'s location or batch is refused', async () => {
    const b = await stockFor(ids.org_b!)
    const lines = [{ movement_type: 'purchase_receipt', location_id: b.location, batch_id: b.batch, quantity: 5 }]
    await expect(
      withTenant(api, ids.org_a!, (tx) => tx`select * from post_stock(${randomUUID()}, 'purchase_receipt', 'test', ${ids.user_a!}, null, null, false, ${tx.json(lines)})`),
    ).rejects.toThrow(/another organization/)
    const [bal] = await owner`select count(*)::int as n from stock_balances where batch_id = ${b.batch}`
    expect(bal!.n).toBe(0)
  })

  it('N4: db:roles refuses hola_app itself, roles in other groups, and non-ASCII passwords', async () => {
    const u = (name: string, password = 'long-enough-password') => {
      const x = new URL(url)
      x.username = name
      x.password = password
      return x.toString()
    }
    await expect(ensureApiLoginRole(owner, u('hola_app'))).rejects.toThrow(/group role/)
    const [me] = await owner`select current_user as name`
    await owner.unsafe(`
      do $$ begin
        if not exists (select from pg_roles where rolname = 'hola_member_dbtest') then create role hola_member_dbtest login; end if;
      end $$;`)
    await owner.unsafe(`grant "${me!.name}" to hola_member_dbtest`)
    try {
      await expect(ensureApiLoginRole(owner, u('hola_member_dbtest'))).rejects.toThrow(/member of roles other than hola_app/)
    } finally {
      await owner.unsafe(`revoke "${me!.name}" from hola_member_dbtest`) // never leave a member of the owner role behind
    }
    await expect(ensureApiLoginRole(owner, u('hola_api_dbtest', 'pässwörd-long-enough'))).rejects.toThrow(/printable ASCII/)
  })
})

describe('Owner break-glass (decided 2 Dec 2026)', () => {
  const email = (org: 'a' | 'b') => `u-${ids[`auth_${org}`]}@staff.hola.invalid`

  it('refuses accounts that are not Owners, and short reasons', async () => {
    await expect(breakGlassUnlockOwner(owner, { login: email('a'), reason: 'Owner locked out, identity confirmed', operator: 'test' })).rejects.toThrow(/Owner accounts only/)
    await expect(breakGlassUnlockOwner(owner, { login: email('a'), reason: 'short', operator: 'test' })).rejects.toThrow(/at least 10/)
  })

  it('clears an Owner\'s password, recovery and TOTP locks and logs who, when and why', async () => {
    await owner`insert into role_assignments (organization_id, user_id, role) values (${ids.org_b!}, ${ids.user_b!}, 'Owner')`
    const authB = ids.auth_b!
    await owner`insert into auth.login_failure (user_id, failed_count, locked_until) values (${authB}, 5, now() + interval '15 minutes')`
    await owner`insert into auth.mfa_recovery_failure (user_id, failed_count, locked_until) values (${authB}, 5, now() + interval '1 hour')`
    const r = await breakGlassUnlockOwner(owner, { login: email('b'), reason: 'Owner locked out by repeated attempts, identity confirmed in person', operator: 'ops-test' })
    expect(r.userId).toBe(ids.user_b)
    expect(await owner`select 1 from auth.login_failure where user_id = ${authB}`).toHaveLength(0)
    expect(await owner`select 1 from auth.mfa_recovery_failure where user_id = ${authB}`).toHaveLength(0)
    const [log] = await owner`select reason, operator, database_role, organization_id from auth.break_glass_log where id = ${r.logId}`
    expect(log).toMatchObject({ operator: 'ops-test', organization_id: ids.org_b })
  })

  it('the API role cannot read or change the break-glass log', async () => {
    await expect(api`select * from auth.break_glass_log`).rejects.toThrow(/permission denied/)
    await expect(api`delete from auth.break_glass_log`).rejects.toThrow(/permission denied/)
  })
})

describe('fourth review of Step 1.2', () => {
  it('the API role cannot change an organization\'s login code, but can rename its own organization', async () => {
    await owner`update organizations set login_code = ${'a' + randomUUID().slice(0, 8).replace(/-/g, '')} where id = ${ids.org_a!} and login_code is null`
    await expect(withTenant(api, ids.org_a!, (tx) => tx`update organizations set login_code = 'stolen' where id = ${ids.org_a!}`)).rejects.toThrow(/permission denied/)
    const renamed = await withTenant(api, ids.org_a!, (tx) => tx`update organizations set name = name || '' where id = ${ids.org_a!} returning id`)
    expect(renamed).toHaveLength(1)
  })

  it('a login code never changes once set, even for the owner role', async () => {
    const [o] = await owner`insert into organizations (name) values ('Login code org') returning id`
    const code = 'lc' + randomUUID().replace(/-/g, '').slice(0, 8)
    await owner`update organizations set login_code = ${code} where id = ${o!.id}` // first set: allowed
    await expect(owner`update organizations set login_code = ${code + 'x'} where id = ${o!.id}`).rejects.toThrow(/cannot change once set/)
    await expect(owner`update organizations set login_code = null where id = ${o!.id}`).rejects.toThrow(/cannot change once set/)
  })

  it('AC-01: a reversal of another organization\'s movement is refused', async () => {
    const stock = async (org: string) => {
      const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${org}, 'LE') returning id`
      const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${org}, ${le!.id}, ${'R' + randomUUID().slice(0, 6)}, 'R', 'Retail Pharmacy') returning id`
      const [loc] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${org}, ${p!.id}, 'Main', 'Store') returning id`
      const [prod] = await owner`insert into master_products (organization_id, generic_name, base_unit) values (${org}, 'Demo', 'tablet') returning id`
      const [batch] = await owner`insert into stock_batches (organization_id, product_id, batch_number, expiry)
        values (${org}, ${prod!.id}, ${'R' + randomUUID().slice(0, 6)}, '2028-06-30') returning id`
      return { location: loc!.id as string, batch: batch!.id as string }
    }
    const b = await stock(ids.org_b!)
    const lines = [{ movement_type: 'purchase_receipt', location_id: b.location, batch_id: b.batch, quantity: 4 }]
    const [postedB] = await withTenant(api, ids.org_b!, (tx) => tx`select posting_id from post_stock(${randomUUID()}, 'purchase_receipt', 'test', ${ids.user_b!}, null, null, false, ${tx.json(lines)})`)
    // Migration 0023: reversals go through reverse_stock_posting, which finds postings in the session's organization only.
    await expect(
      withTenant(api, ids.org_a!, (tx) => tx`select * from reverse_stock_posting(${randomUUID()}, ${postedB!.posting_id}, ${ids.user_a!}, 'Posted in error')`),
    ).rejects.toThrow(/No such posting/)
    expect(Number((await owner`select on_hand from stock_balances where batch_id = ${b.batch}`)[0]!.on_hand)).toBe(4)
  })

  it('break-glass refuses a suspended Owner and clears the Owner\'s TOTP lock', async () => {
    const login = `u-${ids.auth_b}@staff.hola.invalid`
    await owner`update users set status = 'Suspended' where id = ${ids.user_b!}`
    try {
      await expect(breakGlassUnlockOwner(owner, { login, reason: 'Owner locked out, identity confirmed', operator: 'test' })).rejects.toThrow(/suspended/)
    } finally {
      await owner`update users set status = 'Active' where id = ${ids.user_b!}`
    }
    await owner`insert into auth.two_factor (id, secret, backup_codes, user_id, failed_verification_count, locked_until)
      values (${randomUUID()}, 'x', 'x', ${ids.auth_b!}, 10, now() + interval '15 minutes')`
    await breakGlassUnlockOwner(owner, { login, reason: 'Owner locked out of TOTP, identity confirmed', operator: 'test' })
    const [tf] = await owner`select failed_verification_count, locked_until from auth.two_factor where user_id = ${ids.auth_b!}`
    expect(tf).toEqual({ failed_verification_count: 0, locked_until: null })
  })
})
