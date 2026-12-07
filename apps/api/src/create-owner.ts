/**
 * Creates an organization's first Owner (see modules/setup/first-owner.ts):
 *
 *   pnpm --filter @hola/api create-owner --organization "Hola Pharmacy" --login-code hola --name "Asha Mwakalinga" --staff-number owner01 [--email asha@example.com]
 *
 * The password is asked for at a hidden prompt (twice), so it is never in the command line or the shell
 * history. Whoever runs this knows it: the Owner must change it at first sign-in, then set up two-step
 * verification. Needs DATABASE_URL (the database owner), API_DATABASE_URL (the API's role) and
 * BETTER_AUTH_SECRET, read from .env like the API.
 */
import { userInfo } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createDb, drizzleDb } from '@hola/db'
import { configureAuditKeys, loadAuditKeys } from './modules/audit/keys.ts'
import type { AuthAudit } from './modules/identity/audit.ts'
import { createAuth } from './modules/identity/auth.ts'
import { identityRepository } from './modules/identity/repository.ts'
import { createFirstOwner, SetupError } from './modules/setup/first-owner.ts'

try {
  process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url))) // local development
} catch {
  // no .env file: use the environment as given
}

const usage =
  'Usage: pnpm --filter @hola/api create-owner --organization "<name>" --login-code <code> --name "<Owner name>" --staff-number <number> [--email <email>]'

/** Reads a line without echoing it. Needs a terminal: refusing beats reading a password from a pipe or file. */
function hiddenPrompt(question: string): Promise<string> {
  const stdin = process.stdin
  if (!stdin.isTTY) throw new SetupError('Run this in a terminal: the password is asked for at a hidden prompt')
  process.stdout.write(question)
  stdin.setRawMode(true)
  stdin.resume()
  stdin.setEncoding('utf8')
  return new Promise((resolve, reject) => {
    let value = ''
    const done = (err?: Error) => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off('data', onData)
      stdin.off('end', onEnd)
      stdin.off('close', onEnd)
      process.stdout.write('\n')
      if (err) reject(err)
      else resolve(value)
    }
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done()
        if (ch === '\u0003' || ch === '\u0004') return done(new SetupError('Cancelled'))
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1)
        else if (ch >= ' ') value += ch
      }
    }
    // The terminal closing or ending input cancels, rather than leaving the prompt waiting forever.
    const onEnd = () => done(new SetupError('Cancelled: the input ended'))
    stdin.on('data', onData)
    stdin.on('end', onEnd)
    stdin.on('close', onEnd)
  })
}

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new SetupError(`${name} is not set (see .env.example)`)
  return value
}

async function main() {
  const { values } = parseArgs({
    options: {
      organization: { type: 'string' },
      'login-code': { type: 'string' },
      name: { type: 'string' },
      'staff-number': { type: 'string' },
      email: { type: 'string' },
    },
  })
  if (!values.organization || !values['login-code'] || !values.name || !values['staff-number']) throw new SetupError(usage)

  const production = process.env.NODE_ENV === 'production'
  configureAuditKeys(loadAuditKeys(production))
  const owner = createDb(required('DATABASE_URL'), { max: 2 }).client
  const api = createDb(required('API_DATABASE_URL'), { max: 2 }).client
  try {
    const password = await hiddenPrompt('Password for the Owner (at least 10 characters; they change it at first sign-in): ')
    if ((await hiddenPrompt('The same password again: ')) !== password) throw new SetupError('The two passwords are different')
    const breachedPasswordCheck = production || process.env.AUTH_BREACHED_PASSWORD_CHECK === 'on'
    const repo = identityRepository(api)
    // Identity events go to the structured log (stdout JSON), as the API logs them (security review).
    const audit: AuthAudit = { record: (event) => console.log(JSON.stringify({ audit: event })) }
    const auth = createAuth(
      {
        secret: required('BETTER_AUTH_SECRET'),
        baseURL: process.env.BETTER_AUTH_URL ?? `http://localhost:${process.env.API_PORT ?? 3001}`,
        trustedOrigins: [],
        rateLimit: false,
        breachedPasswordCheck,
      },
      { db: drizzleDb(api), repo, audit },
    )
    const r = await createFirstOwner(
      { owner, identity: { auth, repo, audit }, breachedPasswordCheck },
      {
        organizationName: values.organization,
        loginCode: values['login-code'],
        fullName: values.name,
        staffNumber: values['staff-number'],
        email: values.email ?? null,
        password,
        operator: userInfo().username,
      },
    )
    console.log(`${r.organizationCreated ? 'Created' : 'Completed'} the Owner of organization ${r.organizationId}.`)
    console.log(`Sign in as ${r.login}: you will choose a new password, then set up two-step verification.`)
  } finally {
    await owner.end()
    await api.end()
  }
}

main().catch((e) => {
  console.error(e instanceof SetupError ? e.message : e)
  process.exit(1)
})
