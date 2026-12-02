import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { migrationChecksum } from './migrate.ts'

const migrationsDir = new URL('../migrations/', import.meta.url)

describe('migrationChecksum', () => {
  it('is the same for CRLF and LF copies of a migration (Windows vs Linux checkout)', () => {
    const lf = 'create table t (\n  id int\n);\n'
    expect(migrationChecksum(lf.replace(/\n/g, '\r\n'))).toBe(migrationChecksum(lf))
  })

  it('still changes when the content changes', () => {
    expect(migrationChecksum('select 1;\n')).not.toBe(migrationChecksum('select 2;\n'))
  })

  it('migrations are checked out with LF line endings (migrations/.gitattributes)', async () => {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const body = await readFile(new URL(file, migrationsDir), 'utf8')
      expect(body.includes('\r\n'), `${file} has CRLF line endings`).toBe(false)
    }
  })
})
