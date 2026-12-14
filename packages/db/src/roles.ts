/**
 * Creates (or updates) the API's login role and grants it hola_app (migration 0002).
 * The API must connect as this role, never as the migration owner: superusers and
 * BYPASSRLS roles skip row-level security.
 *
 * Run per environment after migrations: `pnpm db:roles`. Reads the owner connection from
 * DATABASE_URL and the API's user name and password from API_DATABASE_URL.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import postgres from 'postgres'

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/
const SCRAM_ITERATIONS = 4096

/**
 * The SCRAM-SHA-256 verifier Postgres stores for a password (RFC 5802/7677). Sending this
 * instead of the password keeps the plaintext out of the server's statement log.
 */
export function scramSha256Verifier(password: string, salt = randomBytes(16)): string {
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, SCRAM_ITERATIONS, 32, 'sha256')
  const storedKey = createHash('sha256').update(createHmac('sha256', salted).update('Client Key').digest()).digest()
  const serverKey = createHmac('sha256', salted).update('Server Key').digest()
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`
}

export async function ensureApiLoginRole(owner: postgres.Sql, apiDatabaseUrl: string): Promise<string> {
  return ensureLoginRole(owner, apiDatabaseUrl, { label: 'API', envName: 'API_DATABASE_URL', groups: ['hola_app'] })
}

/**
 * Creates (or updates) the scheduled jobs' login role (migration 0024, Phase 2 Step 2.4 PR B): a member of
 * hola_app, so its queries run under row-level security exactly like the API's, and of hola_jobs, which may only
 * list the organizations to check (ledger_check_organizations). Never the API's role: the API must not be able
 * to list other organizations.
 */
export async function ensureJobsLoginRole(owner: postgres.Sql, jobsDatabaseUrl: string, apiDatabaseUrl: string): Promise<string> {
  const role = decodeURIComponent(new URL(jobsDatabaseUrl).username)
  if (decodeURIComponent(new URL(apiDatabaseUrl).username) === role) {
    throw new Error('JOBS_DATABASE_URL names the API role; the jobs need their own login role')
  }
  // Only a new role, or one that is already the jobs' role: never promote an existing role (an API role rotated
  // out but still in use, say) into hola_jobs (security review L1).
  const [existing] = await owner`select pg_has_role(r.oid, 'hola_jobs', 'member') as jobs from pg_roles r where r.rolname = ${role}`
  if (existing && !existing.jobs) throw new Error(`Role ${role} exists and is not the jobs' role; refusing to add it to hola_jobs`)
  return ensureLoginRole(owner, jobsDatabaseUrl, { label: 'jobs', envName: 'JOBS_DATABASE_URL', groups: ['hola_app', 'hola_jobs'] })
}

async function ensureLoginRole(
  owner: postgres.Sql,
  databaseUrl: string,
  o: { label: string; envName: string; groups: ReadonlyArray<'hola_app' | 'hola_jobs'> },
): Promise<string> {
  const url = new URL(databaseUrl)
  const role = decodeURIComponent(url.username)
  const password = decodeURIComponent(url.password)
  if (!ROLE_NAME.test(role)) throw new Error(`${o.label} role name must match ${ROLE_NAME}`)
  if (role === 'hola_app' || role === 'hola_jobs') throw new Error(`${role} is a group role; the ${o.label} needs its own login role`)
  if (password.length < 12) throw new Error(`${o.label} role password must be at least 12 characters`)
  // Postgres prepares SCRAM passwords with SASLprep; for printable ASCII that is the identity, so
  // the verifier below is exact. Refuse anything else rather than risk a mismatch.
  if (!/^[\x21-\x7e]+$/.test(password)) throw new Error(`${o.label} role password must be printable ASCII without spaces`)

  // Guards: a misconfigured URL must never demote or take over the owner.
  const [me] = await owner`select current_user as name`
  if (role === me!.name) throw new Error(`${o.envName} names the migration owner (${role}); use a separate role`)
  const [existing] = await owner`
    select r.rolsuper, r.rolbypassrls,
      exists (select 1 from pg_class c where c.relowner = r.oid)
      or exists (select 1 from pg_proc p where p.proowner = r.oid)
      or exists (select 1 from pg_namespace n where n.nspowner = r.oid) as owns_objects,
      exists (select 1 from pg_auth_members m join pg_roles g on g.oid = m.roleid
              where m.member = r.oid and not (g.rolname = any(${o.groups as string[]}::text[]))) as other_memberships
    from pg_roles r where r.rolname = ${role}`
  if (existing?.rolsuper || existing?.rolbypassrls) throw new Error(`Role ${role} is superuser or BYPASSRLS; refusing to reuse it for the ${o.label}`)
  if (existing?.owns_objects) throw new Error(`Role ${role} owns database objects; the ${o.label} role must own nothing`)
  // Membership of another role could let it SET ROLE to it (for example the owner).
  if (existing?.other_memberships) throw new Error(`Role ${role} is a member of roles other than ${o.groups.join(' and ')}; refusing to reuse it for the ${o.label}`)

  const verifier = scramSha256Verifier(password)
  const [{ ddl }] = (await owner`
    select format(${existing ? 'alter role %I with login password %L nosuperuser nobypassrls' : 'create role %I with login password %L nosuperuser nobypassrls'}, ${role}::text, ${verifier}::text) as ddl
  `) as unknown as [{ ddl: string }]
  await owner.unsafe(ddl)
  for (const group of o.groups) {
    const [{ grant }] = (await owner`select format('grant %I to %I', ${group}::text, ${role}::text) as grant`) as unknown as [{ grant: string }]
    await owner.unsafe(grant)
  }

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
    // The scheduled jobs (ledger check) have their own role, if configured (migration 0024).
    const jobsUrl = process.env.JOBS_DATABASE_URL
    if (jobsUrl) {
      const jobs = await ensureJobsLoginRole(owner, jobsUrl, apiUrl)
      console.log(`Jobs login role "${jobs}" is ready (member of hola_app and hola_jobs, no superuser, no BYPASSRLS)`)
    } else console.log('JOBS_DATABASE_URL is not set: no jobs login role (the ledger check needs one)')
  } finally {
    await owner.end()
  }
}
