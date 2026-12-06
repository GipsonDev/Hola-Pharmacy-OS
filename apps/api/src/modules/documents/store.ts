/**
 * Where evidence files are kept (Step 1.5 PR B, decided 6 Dec 2026): a local folder in development,
 * S3-compatible storage at deployment (same interface). Keys are made by the server
 * ("<organization id>/<document id>"), never taken from a request.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'

export interface DocumentStore {
  /** Stores new bytes under a key; refuses to overwrite. */
  put(key: string, bytes: Buffer): Promise<void>
  /** The bytes, or null when there is nothing under the key. */
  get(key: string): Promise<Buffer | null>
  /** Removes a key (cleanup after a failed write); no error when absent. */
  remove(key: string): Promise<void>
}

const KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/

function checkKey(key: string) {
  if (!KEY.test(key)) throw new Error('Invalid document key')
}

/** Files under `dir` (DOCUMENTS_DIR). In production only on a persistent, backed-up volume, until the S3 store exists. */
export function localDocumentStore(dir: string): DocumentStore {
  const root = resolve(dir)
  const pathOf = (key: string) => {
    checkKey(key)
    const p = resolve(join(root, key))
    if (!p.startsWith(root + sep)) throw new Error('Invalid document key')
    return p
  }
  return {
    async put(key, bytes) {
      const p = pathOf(key)
      await mkdir(dirname(p), { recursive: true })
      await writeFile(p, bytes, { flag: 'wx' })
    },
    async get(key) {
      try {
        return await readFile(pathOf(key))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
    },
    async remove(key) {
      await rm(pathOf(key), { force: true })
    },
  }
}

/** In memory, for tests. */
export function memoryDocumentStore(): DocumentStore & { keys(): string[] } {
  const files = new Map<string, Buffer>()
  return {
    async put(key, bytes) {
      checkKey(key)
      if (files.has(key)) throw new Error('Document key exists')
      files.set(key, Buffer.from(bytes))
    },
    async get(key) {
      checkKey(key)
      return files.get(key) ?? null
    },
    async remove(key) {
      files.delete(key)
    },
    keys: () => [...files.keys()],
  }
}
