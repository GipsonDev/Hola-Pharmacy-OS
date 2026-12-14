import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from './schema.ts'
import * as authSchema from './auth-schema.ts'

export * as schema from './schema.ts'
export * as authSchema from './auth-schema.ts'
export { migrate, migrationChecksum } from './migrate.ts'
export { ensureApiLoginRole, ensureJobsLoginRole } from './roles.ts'
export { breakGlassUnlockOwner } from './break-glass.ts'

export type Sql = postgres.Sql
export type TransactionSql = postgres.TransactionSql

/**
 * Drizzle over an existing client, so the app and Better Auth share one connection pool.
 * NOTE: Drizzle replaces the client's date and JSON converters with pass-through ones. In raw
 * SQL on this client, pass dates as ISO strings and JSON as JSON.stringify(...) with an explicit
 * cast (::timestamptz, ::jsonb), and parse JSON results yourself.
 */
export function drizzleDb(client: postgres.Sql) {
  return drizzle(client, { schema: { ...schema, ...authSchema } })
}

export function createDb(databaseUrl: string, options: postgres.Options<Record<string, never>> = {}) {
  const client = postgres(databaseUrl, { onnotice: () => {}, ...options })
  return { db: drizzleDb(client), client }
}

export type Db = ReturnType<typeof drizzleDb>

/**
 * Runs `work` in a transaction scoped to one organization. Row-level security
 * uses app.organization_id, so every tenant query MUST go through this.
 * The organization comes from the authenticated session, never from the request body.
 */
export async function withTenant<T>(
  client: postgres.Sql,
  organizationId: string,
  work: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return (await client.begin(async (tx) => {
    await tx`select set_config('app.organization_id', ${organizationId}, true)`
    return work(tx)
  })) as T
}
