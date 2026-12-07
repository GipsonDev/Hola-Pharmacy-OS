/**
 * Verifies every organization's audit chain (Phase 1 Step 1.7):
 *
 *   pnpm --filter @hola/api audit:verify [--org <id>]... [--checkpoint]
 *
 * Connects with DATABASE_URL (the migration owner; listing all organizations needs a role that bypasses
 * row-level security, otherwise name them with --org). Needs the same AUDIT_HMAC_KEY (and earlier keys)
 * as the API. Prints one line per organization with the head position and hash: keep that output outside
 * the database, so removing records at the end of the chain cannot go unnoticed. With --checkpoint, also
 * records each verified head as a checkpoint. Exits 1 if any chain is broken.
 */
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createDb, withTenant } from '@hola/db'
import { configureAuditKeys, loadAuditKeys, usesDevelopmentKey } from './modules/audit/keys.ts'
import { recordCheckpoint, verifyAuditChain, type ChainReport } from './modules/audit/service.ts'

try {
  process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url))) // local development
} catch {
  // no .env file: use the environment as given
}

const { values } = parseArgs({ options: { org: { type: 'string', multiple: true }, checkpoint: { type: 'boolean', default: false } } })
const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set (see .env.example)')
  process.exit(2)
}
const keys = loadAuditKeys(process.env.NODE_ENV === 'production')
configureAuditKeys(keys)
if (usesDevelopmentKey(keys)) console.warn('AUDIT_HMAC_KEY is not set: verifying with the development key')
if (keys.allowPlainSha256) console.warn('AUDIT_ALLOW_PLAIN_SHA256=true: records from before migration 0017 are accepted (development only)')

const { client } = createDb(url, { max: 1 })
let broken = 0
try {
  const orgs: Array<{ id: string; name: string }> = values.org?.length
    ? values.org.map((id) => ({ id, name: '' }))
    : ((await client`select id, name from organizations order by created_at`) as unknown as Array<{ id: string; name: string }>)
  if (orgs.length === 0) {
    // An empty list is only trustworthy from a role that sees past row-level security: otherwise the
    // organizations may exist but be hidden, and "nothing to verify" would be a false all-clear.
    const [role] = (await client`select rolsuper or rolbypassrls as sees_all from pg_roles where rolname = current_user`) as unknown as Array<{ sees_all: boolean }>
    if (!role?.sees_all) {
      console.error('No organizations visible: this role cannot list them past row-level security. Name them with --org <id>.')
      process.exit(2)
    }
    console.log('OK     no organizations: nothing to verify')
  }
  for (const org of orgs) {
    const report: ChainReport = await withTenant(client, org.id, async (t) =>
      values.checkpoint ? (await recordCheckpoint(t, org.id, null)).report : verifyAuditChain(t, org.id),
    )
    const label = `${org.id}${org.name ? ` (${org.name})` : ''}`
    if (report.ok) {
      const head = report.head ? `head ${report.head.position} ${report.head.hash}` : 'empty'
      console.log(`OK     ${label}: ${report.length} records, ${head}, ${report.checkpoints} checkpoint(s)`)
    } else {
      broken++
      console.log(`BROKEN ${label}: ${report.reason} at position ${report.brokenAt} (${report.length} records verified before it)`)
    }
  }
} finally {
  await client.end()
}
process.exit(broken ? 1 : 0)
