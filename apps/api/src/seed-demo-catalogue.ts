/**
 * Seeds one fictional demo product with a box → strip → tablet hierarchy (see modules/setup/demo-catalogue.ts):
 *
 *   pnpm --filter @hola/api seed:demo-catalogue --login-code hola
 *
 * Needs DATABASE_URL (the database owner), read from .env like the API. Running it again changes nothing.
 */
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createDb } from '@hola/db'
import { configureAuditKeys, loadAuditKeys } from './modules/audit/keys.ts'
import { seedDemoCatalogue } from './modules/setup/demo-catalogue.ts'
import { SetupError } from './modules/setup/first-owner.ts'

try {
  process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url))) // local development
} catch {
  // no .env file: use the environment as given
}

async function main() {
  const { values } = parseArgs({ options: { 'login-code': { type: 'string' } } })
  if (!values['login-code']) throw new SetupError('Usage: pnpm --filter @hola/api seed:demo-catalogue --login-code <code>')
  if (process.env.NODE_ENV === 'production') throw new SetupError('Demo data is not seeded in production')
  const url = process.env.DATABASE_URL
  if (!url) throw new SetupError('DATABASE_URL is not set (see .env.example)')
  configureAuditKeys(loadAuditKeys(false))
  const owner = createDb(url, { max: 1 }).client
  try {
    const r = await seedDemoCatalogue(owner, { loginCode: values['login-code'] })
    console.log(r.created ? `Created the demo product ${r.productId} (Draft, labelled demo).` : `The demo product already exists: ${r.productId}.`)
    if (r.ruleVersionCreated) console.log('Added its demo rule version, waiting for review (fictional demo — pharmacist to confirm; never approved).')
    if (r.assortmentAdded) console.log(`Added it to the assortment of ${r.assortmentAdded} premises.`)
    if (r.pricesAdded) console.log(`Gave ${r.pricesAdded} pack(s) a fictional organization price.`)
  } finally {
    await owner.end()
  }
}

main().catch((e) => {
  console.error(e instanceof SetupError ? e.message : e)
  process.exit(1)
})
