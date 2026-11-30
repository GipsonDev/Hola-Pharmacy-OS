import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { TerminalDb } from './local-db.ts'
import { dexieTerminalStore } from './outbox.ts'

const draft = {
  terminalId: 'MLG-T01',
  premisesId: 'mlg',
  registerShiftId: 'shift-1',
  actorUserId: 'u1',
  occurredAt: '2026-11-30T09:00:00Z',
  lines: [{ productId: 'p1', batchId: 'b1', packCode: 'STRIP', packQuantity: 1, baseUnits: 10, unitPrice: 3000, ruleVersion: 1 }],
  discount: 0,
  discountReason: null,
  total: 3000,
  tenders: [{ method: 'Cash' as const, amount: 3000, claimedReference: null }],
}

let n = 0
const fresh = () => {
  const db = new TerminalDb(`test-${++n}`)
  return { db, store: dexieTerminalStore(db) }
}

describe('terminal outbox', () => {
  it('assigns gap-free sequences and unique event ids', async () => {
    const { store } = fresh()
    const a = await store.commitSale(draft)
    const b = await store.commitSale(draft)
    expect([a.sequence, b.sequence]).toEqual([1, 2])
    expect(a.eventId).not.toBe(b.eventId)
  })

  it('survives a restart: committed sales are still pending after reopening (AC-19)', async () => {
    const { db, store } = fresh()
    await store.commitSale(draft)
    db.close()
    const reopened = new TerminalDb(db.name)
    const pending = await dexieTerminalStore(reopened).pending()
    expect(pending).toHaveLength(1)
    expect(pending[0]!.event.total).toBe(3000)
  })

  it('a failed commit leaves no event and does not consume a sequence (AC-24)', async () => {
    const { db, store } = fresh()
    await expect(
      db.transaction('rw', db.outbox, db.meta, async () => {
        await store.commitSale(draft)
        throw new Error('power cut')
      }),
    ).rejects.toThrow('power cut')
    expect(await store.pending()).toHaveLength(0)
    expect((await store.commitSale(draft)).sequence).toBe(1)
  })

  it('tracks results for the Sync Centre', async () => {
    const { store } = fresh()
    const a = await store.commitSale(draft)
    await store.commitSale(draft)
    await store.markResult(a.eventId, 'accepted')
    expect(await store.counts()).toMatchObject({ pending: 1, accepted: 1 })
  })
})
