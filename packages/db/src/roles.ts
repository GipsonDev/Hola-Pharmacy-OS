/**
 * Creates (or updates) the API's login role and grants it hola_app (migration 0002).
 * The API must connect as this role, never as the migration owner: superusers and
 * BYPASSRLS roles skip row-level security.
 *
 * Run per environment after migrations: `pnpm db:roles`. Reads the owner connection from
 * DATABASE_URL and the API's user name and password from API_DATABASE_URL.
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import postgres from 'postgres'

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/

export async function ensureApiLoginRole(owner: postgres.Sql, apiDatabaseUrl: string): Promise<string> {
  const url = new URL(apiDatabaseUrl)
  const role = decodeURIComponent(url.username)
  const password = decodeURIComponent(url.password)
  if (!ROLE_NAME.test(role)) throw new Error(`API role name must match ${ROLE_NAME}`)
  if (password.length < 12) throw new Error('API role password must be at least 12 characters')

  const [exists] = await owner`select 1 from pg_roles where rolname = ${role}`
  const [{ ddl }] = (await owner`
    select format(${exists ? 'alter role %I with login password %L nosuperuser nobypassrls' : 'create role %I with login password %L nosuperuser nobypassrls'}, ${role}::text, ${password}::text) as ddl
  `) as unknown as [{ ddl: string }]
  await owner.unsafe(ddl)
  const [{ grant }] = (await owner`select format('grant hola_app to %I', ${role}::text) as grant`) as unknown as [{ grant: string }]
  await owner.unsafe(grant)

  const [check] = await owner`select rolsuper, rolbypassrls from pg_roles where rolname = ${role}`
  if (check?.rolsuper || check?.rolbypassrls) throw new Error(`Role ${role} must not be superuser or bypass RLS`)
  return role
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)))
  } catch {
    // no .env file: the checks below report what is missing
  }
  const ownerUrl = process.env.DATABASE_URL
  const apiUrl = process.env.API_DATABASE_URL
  if (!ownerUrl || !apiUrl) throw new Error('DATABASE_URL (owner) and API_DATABASE_URL (API login) must be set')
  const owner = postgres(ownerUrl, { max: 1, onnotice: () => {} })
  try {
    const role = await ensureApiLoginRole(owner, apiUrl)
    console.log(`API login role "${role}" is ready (member of hola_app, no superuser, no BYPASSRLS)`)
  } finally {
    await owner.end()
  }
}
