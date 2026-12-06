/**
 * Database-level guarantees for the organization structure (migration 0008, Step 1.4).
 * Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { ensureApiLoginRole } from './roles.ts'
import { withTenant } from './index.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = postgres(url, { max: 1, onnotice: () => {} })
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_orgtest'
apiUrl.password = 'hola_api_orgtest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 1, onnotice: () => {} })
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Org structure ' + org}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'O' + randomUUID().slice(0, 6)}, 'P', 'Retail Pharmacy') returning id`
    const [w] = await owner`insert into warehouses (organization_id, legal_entity_id, name) values (${o!.id}, ${le!.id}, 'W') returning id`
    Object.assign(ids, { [`org_${org}`]: o!.id, [`le_${org}`]: le!.id, [`prem_${org}`]: p!.id, [`wh_${org}`]: w!.id })
  }
})

afterAll(async () => {
  await api.end()
  await owner.end()
})

const asA = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) => withTenant(api, ids.org_a!, work)

describe('selling and licence verification are not the API\'s to set (Step 1.6 owns them)', () => {
  it('new premises start with selling off and licence evidence required; the API cannot set either', async () => {
    const [p] = await asA((tx) => tx`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${ids.org_a!}, ${ids.le_a!}, ${'N' + randomUUID().slice(0, 6)}, 'New', 'ADDO') returning selling_enabled, licence_status::text as licence_status`)
    expect(p).toEqual({ selling_enabled: false, licence_status: 'Evidence required' })
    await expect(asA((tx) => tx`insert into premises (organization_id, legal_entity_id, code, name, category, selling_enabled)
      values (${ids.org_a!}, ${ids.le_a!}, ${'S' + randomUUID().slice(0, 6)}, 'Sneaky', 'ADDO', true)`)).rejects.toThrow(/permission denied/)
    // Step 1.6 grants the column; the activation trigger refuses a premises that is not ready.
    await expect(asA((tx) => tx`update premises set selling_enabled = true where id = ${ids.prem_a!}`)).rejects.toThrow(/not ready/)
    await expect(asA((tx) => tx`update premises set licence_status = 'Verified' where id = ${ids.prem_a!}`)).rejects.toThrow(/verified with evidence/)
    await expect(asA((tx) => tx`update premises set category = 'Wholesale Pharmacy' where id = ${ids.prem_a!}`)).rejects.toThrow(/permission denied/)
    await expect(asA((tx) => tx`update warehouses set authorization_status = 'Verified' where id = ${ids.wh_a!}`)).rejects.toThrow(/permission denied/)
  })

  it('the API cannot verify a credential without a verifier and evidence, create one Verified, or delete one (0012)', async () => {
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids.org_a!}, 'Pharmacist (demo)') returning id`
    const [cred] = await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry)
      values (${ids.org_a!}, ${u!.id}, ${ids.prem_a!}, 'Pharmacist', 'DEMO-1', 'Fictional council (demo)', 'Pending verification', '2030-12-31') returning id`
    expect(await asA((tx) => tx`select status from professional_credentials where id = ${cred!.id}`)).toEqual([{ status: 'Pending verification' }])
    await expect(asA((tx) => tx`update professional_credentials set status = 'Verified' where id = ${cred!.id}`)).rejects.toThrow(/professional_credentials_verified_complete/)
    await expect(asA((tx) => tx`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry)
      values (${ids.org_a!}, ${u!.id}, ${ids.prem_a!}, 'Pharmacist', 'DEMO-2', 'X', 'Verified', '2030-12-31')`)).rejects.toThrow(/permission denied/)
    await expect(asA((tx) => tx`delete from professional_credentials where id = ${cred!.id}`)).rejects.toThrow(/permission denied/)
  })

  it('a licence edited after verification needs verifying again, on every path; a verified licence has a number and expiry', async () => {
    const verified = async () => {
      const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category, licence_status, licence_number, licence_expiry, pic_assignment, selling_enabled)
        values (${ids.org_a!}, ${ids.le_a!}, ${'V' + randomUUID().slice(0, 6)}, 'V', 'ADDO', 'Verified', 'L-1', '2026-12-31', 'PIC (demo)', true) returning id`
      return p!.id as string
    }
    const state = async (id: string) => (await owner`select licence_status::text as s, selling_enabled as selling from premises where id = ${id}`)[0]
    // Even the migration owner, not just the API.
    const a = await verified()
    await owner`update premises set licence_expiry = null where id = ${a}`
    expect(await state(a)).toEqual({ s: 'Pending verification', selling: false })
    // Re-verifying is its own step after the edit (the activation flow, Step 1.6). A row trigger cannot
    // tell "set to Verified again" from "left alone", so editing and re-verifying in one statement resets.
    const b = await verified()
    await owner`update premises set licence_expiry = '2028-12-31', licence_status = 'Verified' where id = ${b}`
    expect(await state(b)).toEqual({ s: 'Pending verification', selling: false })
    await owner`update premises set licence_status = 'Verified', selling_enabled = true where id = ${b}`
    expect(await state(b)).toEqual({ s: 'Verified', selling: true })
    // A statement that moves the status somewhere else keeps where it put it.
    const c = await verified()
    await owner`update premises set licence_expiry = '2025-01-01', licence_status = 'Expired / suspended' where id = ${c}`
    expect(await state(c)).toEqual({ s: 'Expired / suspended', selling: false })
    await expect(owner`insert into premises (organization_id, legal_entity_id, code, name, category, licence_status)
      values (${ids.org_a!}, ${ids.le_a!}, ${'N' + randomUUID().slice(0, 6)}, 'N', 'ADDO', 'Verified')`).rejects.toThrow(/premises_verified_licence_complete/)
  })

  it('structure is never deleted by the API', async () => {
    for (const table of ['premises', 'legal_entities', 'warehouses', 'stock_locations'])
      await expect(asA((tx) => tx.unsafe(`delete from ${table} where false`))).rejects.toThrow(/permission denied/)
  })
})

describe('a warehouse cannot be a selling premises (Step 1.4)', () => {
  it('a sellable location in a warehouse is refused, for every role', async () => {
    await expect(owner`insert into stock_locations (organization_id, warehouse_id, name, kind, sellable)
      values (${ids.org_a!}, ${ids.wh_a!}, 'Shelf', 'Store', true)`).rejects.toThrow(/stock_locations_warehouse_not_sellable/)
    const [l] = await asA((tx) => tx`insert into stock_locations (organization_id, warehouse_id, name, kind, sellable)
      values (${ids.org_a!}, ${ids.wh_a!}, 'Shelf', 'Store', false) returning id`)
    await expect(asA((tx) => tx`update stock_locations set sellable = true where id = ${l!.id}`)).rejects.toThrow(/stock_locations_warehouse_not_sellable/)
  })
})

describe('AC-01: structure only points inside its own organization', () => {
  it('premises and warehouses refuse another organization\'s legal entity; locations another\'s premises or warehouse', async () => {
    await expect(owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${ids.org_a!}, ${ids.le_b!}, ${'X' + randomUUID().slice(0, 6)}, 'X', 'ADDO')`).rejects.toThrow(/another organization/)
    await expect(owner`insert into warehouses (organization_id, legal_entity_id, name) values (${ids.org_a!}, ${ids.le_b!}, 'X')`).rejects.toThrow(/another organization/)
    await expect(owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${ids.org_a!}, ${ids.prem_b!}, 'X', 'Store')`).rejects.toThrow(/another organization/)
    await expect(owner`insert into stock_locations (organization_id, warehouse_id, name, kind, sellable) values (${ids.org_a!}, ${ids.wh_b!}, 'X', 'Store', false)`).rejects.toThrow(
      /another organization/,
    )
  })
})

describe('audit hash chain', () => {
  it('one position per organization, and the audit table cannot be truncated', async () => {
    // Rolled back: these are not real records, and the audit verify command walks every chain (Step 1.7).
    let duplicate: unknown
    await owner
      .begin(async (t) => {
        const row = (s: postgres.TransactionSql, pos: number) => s`insert into audit_events (organization_id, chain_position, action, entity_type, entity_id, record_hash, hash_key_id)
          values (${ids.org_b!}, ${pos}, 'test', 'test', 'x', 'h', 'hmac-test-key-id')`
        await row(t, 1)
        duplicate = await t.savepoint((s) => row(s, 1)).catch((e: Error) => e)
        throw new Error('rollback')
      })
      .catch((e: Error) => {
        if (e.message !== 'rollback') throw e
      })
    expect(String(duplicate)).toMatch(/audit_events_chain_unique/)
    await expect(owner`truncate audit_events`).rejects.toThrow(/append-only/)
  })
})
