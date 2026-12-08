/**
 * Applies SQL migrations in filename order, once each, inside a transaction.
 * SQL files in ../migrations are the source of truth for the schema.
 * Never edit a migration that has been applied anywhere: add a new file.
 */
import { readdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import postgres from 'postgres'

const dir = fileURLToPath(new URL('../migrations/', import.meta.url))

/**
 * Checksum of a migration's content with line endings normalised to LF, so a
 * Windows checkout (CRLF) and a Linux checkout (LF) of the same file agree.
 */
export function migrationChecksum(body: string): string {
  return createHash('sha256').update(body.replace(/\r\n/g, '\n')).digest('hex')
}

export async function migrate(databaseUrl: string, log: (s: string) => void = console.log): Promise<string[]> {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} })
  const applied: string[] = []
  try {
    await sql`create table if not exists schema_migrations (
      name text primary key, checksum text not null, applied_at timestamptz not null default now()
    )`
    const done = new Map((await sql`select name, checksum from schema_migrations`).map((r) => [r.name as string, r.checksum as string]))
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
    for (const file of files) {
      const body = await readFile(dir + file, 'utf8')
      const checksum = migrationChecksum(body)
      const previous = done.get(file)
      if (previous) {
        if (previous !== checksum) throw new Error(`Migration ${file} was edited after it was applied. Add a new migration instead.`)
        continue
      }
      await sql.begin(async (tx) => {
        await tx.unsafe(body)
        await tx`insert into schema_migrations (name, checksum) values (${file}, ${checksum})`
      })
      applied.push(file)
      log(`applied ${file}`)
    }
    return applied
  } finally {
    await sql.end()
  }
}

// pathToFileURL keeps this working on Windows paths (C:\...)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) {
    // Fall back to the repo's .env for local development
    try {
      process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)))
    } catch {
      // no .env file: the check below reports the missing variable
    }
  }
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set')
  const applied = await migrate(url)
  console.log(applied.length ? `${applied.length} migration(s) applied` : 'Database is up to date')
}
