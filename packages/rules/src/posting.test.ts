import { describe, expect, it } from 'vitest'
import { canPostStock, movementLines, postingProblems, MAX_POSTING_LINES, type PostingFacts, type StockDocument } from './posting.ts'

/**
 * Stock documents become ledger movements in whole base units (spec §7.1, Phase 2 Step 2.4). The posting service
 * and the database both check them; these are the business checks the API runs first.
 */

const at = new Date('2026-12-14T09:00:00Z') // 12:00 in Dar es Salaam
const facts: PostingFacts = {
  locations: new Map([
    ['store', { kind: 'Store', sellable: true, site: 'p1' }],
    ['disp', { kind: 'Dispensary', sellable: true, site: 'p1' }],
    ['quar', { kind: 'Quarantine', sellable: false, site: 'p1' }],
    ['transit', { kind: 'In transit', sellable: false, site: 'p1' }],
    ['quar2', { kind: 'Quarantine', sellable: false, site: 'p2' }],
  ]),
  batches: new Map([
    ['ok', { status: 'Available', expiry: '2028-06-30' }],
    ['expired', { status: 'Available', expiry: '2026-12-14' }],
    ['recalled', { status: 'Recalled', expiry: '2028-06-30' }],
    ['quarantined', { status: 'Quarantined', expiry: '2028-06-30' }],
  ]),
}
const codes = (doc: StockDocument) => postingProblems(doc, facts, at).map((p) => p.code)

describe('movementLines: each document posts signed whole base units', () => {
  it('a receipt and opening stock add; a sale takes away', () => {
    expect(movementLines({ kind: 'purchase_receipt', lines: [{ batchId: 'ok', locationId: 'store', quantity: 100 }] })).toEqual([
      { movementType: 'purchase_receipt', locationId: 'store', batchId: 'ok', quantity: 100 },
    ])
    expect(movementLines({ kind: 'opening_stock', lines: [{ batchId: 'ok', locationId: 'store', quantity: 40 }] })).toEqual([
      { movementType: 'adjustment', locationId: 'store', batchId: 'ok', quantity: 40 },
    ])
    expect(movementLines({ kind: 'sale', lines: [{ batchId: 'ok', locationId: 'disp', quantity: 20 }] })).toEqual([
      { movementType: 'sale', locationId: 'disp', batchId: 'ok', quantity: -20 },
    ])
  })

  it('an adjustment keeps its sign', () => {
    expect(movementLines({ kind: 'adjustment', reason: 'Found in back room', lines: [{ batchId: 'ok', locationId: 'store', quantity: -3 }] })).toEqual([
      { movementType: 'adjustment', locationId: 'store', batchId: 'ok', quantity: -3 },
    ])
  })

  it('quarantine and release move stock between two locations as two lines of one posting', () => {
    expect(movementLines({ kind: 'quarantine', reason: 'Damaged packaging', from: 'store', to: 'quar', lines: [{ batchId: 'ok', quantity: 5 }] })).toEqual([
      { movementType: 'quarantine', locationId: 'store', batchId: 'ok', quantity: -5 },
      { movementType: 'quarantine', locationId: 'quar', batchId: 'ok', quantity: 5 },
    ])
    expect(movementLines({ kind: 'release', reason: 'Checked, fine', from: 'quar', to: 'store', lines: [{ batchId: 'ok', quantity: 5 }] })).toEqual([
      { movementType: 'release', locationId: 'quar', batchId: 'ok', quantity: -5 },
      { movementType: 'release', locationId: 'store', batchId: 'ok', quantity: 5 },
    ])
  })

  it('AC-09: a sale of one box and three tablets from the same batch keeps two lines on that batch, in base units', () => {
    // The counter converts each pack to base units (uom.baseUnits) before posting: 1 box of 20 and 3 tablets.
    const lines = movementLines({
      kind: 'sale',
      lines: [
        { batchId: 'ok', locationId: 'disp', quantity: 20 },
        { batchId: 'ok', locationId: 'disp', quantity: 3 },
      ],
    })
    expect(lines.map((l) => [l.batchId, l.quantity])).toEqual([
      ['ok', -20],
      ['ok', -3],
    ])
  })
})

describe('postingProblems', () => {
  it('a valid document has none', () => {
    expect(codes({ kind: 'purchase_receipt', lines: [{ batchId: 'ok', locationId: 'store', quantity: 100 }] })).toEqual([])
    expect(codes({ kind: 'sale', lines: [{ batchId: 'ok', locationId: 'disp', quantity: 1 }] })).toEqual([])
  })

  it('quantities are whole base units: positive, or non-zero for an adjustment; never fractional or too large', () => {
    for (const quantity of [0, -1, 1.5, Number.NaN, 2 ** 31]) {
      expect(codes({ kind: 'purchase_receipt', lines: [{ batchId: 'ok', locationId: 'store', quantity }] })).toEqual(['quantity_invalid'])
    }
    expect(codes({ kind: 'adjustment', reason: 'Recount', lines: [{ batchId: 'ok', locationId: 'store', quantity: 0 }] })).toEqual(['quantity_invalid'])
    expect(codes({ kind: 'adjustment', reason: 'Recount', lines: [{ batchId: 'ok', locationId: 'store', quantity: -4 }] })).toEqual([])
  })

  it('a document has 1 to MAX_POSTING_LINES lines', () => {
    expect(codes({ kind: 'purchase_receipt', lines: [] })).toEqual(['lines_invalid'])
    const many = Array.from({ length: MAX_POSTING_LINES + 1 }, () => ({ batchId: 'ok', locationId: 'store', quantity: 1 }))
    expect(codes({ kind: 'purchase_receipt', lines: many })).toEqual(['lines_invalid'])
  })

  it('an adjustment, quarantine or release needs a reason of 3 to 200 characters', () => {
    expect(codes({ kind: 'adjustment', reason: ' x ', lines: [{ batchId: 'ok', locationId: 'store', quantity: 1 }] })).toEqual(['reason_required'])
    expect(codes({ kind: 'quarantine', reason: 'a'.repeat(201), from: 'store', to: 'quar', lines: [{ batchId: 'ok', quantity: 1 }] })).toEqual(['reason_required'])
  })

  it('names only known locations and batches', () => {
    expect(codes({ kind: 'purchase_receipt', lines: [{ batchId: 'nope', locationId: 'store', quantity: 1 }] })).toEqual(['batch_unknown'])
    expect(codes({ kind: 'purchase_receipt', lines: [{ batchId: 'ok', locationId: 'nope', quantity: 1 }] })).toEqual(['location_unknown'])
  })

  it('no adjustment in a quarantine location: stock leaves it only by a release (Step 2.5 reviews)', () => {
    expect(codes({ kind: 'adjustment', reason: 'Recount', lines: [{ batchId: 'ok', locationId: 'quar', quantity: -1 }] })).toEqual(['location_not_allowed'])
    expect(codes({ kind: 'adjustment', reason: 'Recount', lines: [{ batchId: 'ok', locationId: 'quar', quantity: 1 }] })).toEqual(['location_not_allowed'])
  })

  it('stock is never received into an in-transit location', () => {
    expect(codes({ kind: 'purchase_receipt', lines: [{ batchId: 'ok', locationId: 'transit', quantity: 1 }] })).toEqual(['location_not_allowed'])
    expect(codes({ kind: 'opening_stock', lines: [{ batchId: 'ok', locationId: 'transit', quantity: 1 }] })).toEqual(['location_not_allowed'])
  })

  it('AC-07: a sale takes only an available, unexpired batch from a sellable location', () => {
    for (const batchId of ['expired', 'recalled', 'quarantined']) {
      expect([batchId, codes({ kind: 'sale', lines: [{ batchId, locationId: 'disp', quantity: 1 }] })]).toEqual([batchId, ['batch_not_sellable']])
    }
    expect(codes({ kind: 'sale', lines: [{ batchId: 'ok', locationId: 'quar', quantity: 1 }] })).toEqual(['location_not_allowed'])
  })

  it('quarantine moves from a sellable location into a quarantine location; release the other way, only for a sellable batch', () => {
    const q = (from: string, to: string) => codes({ kind: 'quarantine', reason: 'Damaged packaging', from, to, lines: [{ batchId: 'ok', quantity: 1 }] })
    expect(q('store', 'quar')).toEqual([])
    expect(q('store', 'disp')).toEqual(['location_not_allowed'])
    expect(q('quar', 'quar')).toEqual(['location_not_allowed'])
    // Never between sites: that is a transfer.
    expect(q('store', 'quar2')).toEqual(['location_not_allowed'])
    const r = (batchId: string, from = 'quar', to = 'store') =>
      codes({ kind: 'release', reason: 'Checked by the pharmacist', from, to, lines: [{ batchId, quantity: 1 }] })
    expect(r('ok')).toEqual([])
    expect(r('ok', 'store', 'disp')).toEqual(['location_not_allowed'])
    // An expired or recalled batch never goes back to sellable stock.
    expect(r('expired')).toEqual(['batch_not_sellable'])
    expect(r('recalled')).toEqual(['batch_not_sellable'])
  })

  it('reports the line of each problem', () => {
    const p = postingProblems({ kind: 'purchase_receipt', lines: [{ batchId: 'ok', locationId: 'store', quantity: 1 }, { batchId: 'ok', locationId: 'store', quantity: 0 }] }, facts, at)
    expect(p).toEqual([{ code: 'quantity_invalid', line: 2 }])
  })
})

describe('canPostStock: who may post each document (decided 14 Dec 2026)', () => {
  const at = (role: string, premisesId: string | null) => ({ userId: 'u', assignments: [{ role: role as never, premisesId }] })
  it('approvers adjust, open stock, release and reverse at their own premises; the Owner anywhere', () => {
    for (const kind of ['adjustment', 'opening_stock', 'reversal'] as const) {
      expect([kind, canPostStock(at('General Manager', 'p1'), kind, 'p1')]).toEqual([kind, true])
      expect([kind, canPostStock(at('Superintendent / PIC', 'p1'), kind, 'p1')]).toEqual([kind, true])
      expect([kind, canPostStock(at('Owner', null), kind, 'p1')]).toEqual([kind, true])
      expect([kind, canPostStock(at('General Manager', 'p2'), kind, 'p1')]).toEqual([kind, false])
      expect([kind, canPostStock(at('Inventory Officer', 'p1'), kind, 'p1')]).toEqual([kind, false])
      expect([kind, canPostStock(at('Cashier', 'p1'), kind, 'p1')]).toEqual([kind, false])
    }
  })

  it('release is never by role alone: canReleaseStock (the pharmacist in charge with a credential there) decides', () => {
    expect(canPostStock(at('Owner', null), 'release', 'p1')).toBe(false)
    expect(canPostStock(at('Superintendent / PIC', 'p1'), 'release', 'p1')).toBe(false)
  })

  it('the Inventory Officer also receives and quarantines; a Cashier posts nothing here', () => {
    for (const kind of ['purchase_receipt', 'quarantine'] as const) {
      expect(canPostStock(at('Inventory Officer', 'p1'), kind, 'p1')).toBe(true)
      expect(canPostStock(at('Cashier', 'p1'), kind, 'p1')).toBe(false)
    }
  })

  it('a sale is never posted through this (the sale flow posts it, Phase 4); a warehouse is the Owner\'s', () => {
    expect(canPostStock(at('Owner', null), 'sale', 'p1')).toBe(false)
    expect(canPostStock(at('Owner', null), 'purchase_receipt', null)).toBe(true)
    expect(canPostStock(at('General Manager', 'p1'), 'purchase_receipt', null)).toBe(false)
  })
})
