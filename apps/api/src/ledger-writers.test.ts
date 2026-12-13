import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The posting service is the only code path that writes the stock ledger (Phase 2 Step 2.4). The database
 * enforces it (migration 0023: the API's role cannot insert movements, postings or balances; only post_stock and
 * reverse_stock_posting can), and this test keeps the code honest: only modules/inventory/posting.ts may call
 * those functions, and no source writes the ledger tables directly. Tests and migrations are not scanned.
 */

const root = fileURLToPath(new URL('../../..', import.meta.url))
const SCANNED = ['apps/api/src', 'packages/db/src', 'packages/rules/src', 'packages/domain/src']
const POSTING_SERVICE = 'apps/api/src/modules/inventory/posting.ts'

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

const files = SCANNED.flatMap((d) => sources(join(root, d))).map((path) => ({ file: relative(root, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }))

describe('only the posting service writes the stock ledger', () => {
  it('scans the source (sanity: the posting service is found)', () => {
    expect(files.some((f) => f.file === POSTING_SERVICE)).toBe(true)
    expect(files.length).toBeGreaterThan(20)
  })

  it('no code writes inventory_movements, stock_postings or stock_balances directly', () => {
    const direct = /\b(insert\s+into|update|delete\s+from|truncate)\s+(public\.)?(inventory_movements|stock_postings|stock_balances)\b/i
    // Drizzle's query builder too: db.insert(inventoryMovements), .update(stockBalances), ...
    const drizzle = /\.(insert|update|delete)\(\s*(schema\.)?(inventoryMovements|stockPostings|stockBalances)\s*\)/
    expect(files.filter((f) => direct.test(f.text) || drizzle.test(f.text)).map((f) => f.file)).toEqual([])
  })

  it('only the posting service calls post_stock and reverse_stock_posting', () => {
    expect(files.filter((f) => /\b(post_stock|reverse_stock_posting)\s*\(/.test(f.text)).map((f) => f.file)).toEqual([POSTING_SERVICE])
  })
})
