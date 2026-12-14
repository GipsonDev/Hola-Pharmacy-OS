# Offline Sync

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 11. Offline-first architecture and synchronization

 11.1 Principle
 Offline-first means durable local capture with controlled eventual synchronization. It does not make terminal stock globally
 authoritative or mean every operation is permitted offline.

     Component                                   Responsibility

     PWA shell                                   Load core POS screens and cached reference data; show connectivity and sync.

     Local database                              Persist terminal cache, drafts and immutable pending events transactionally.

     Device identity/sequence                    Unique terminal ID, UUIDv7/event ID and monotonic local sequence.

     Sync outbox                                 Event type, schema version, payload, actor, terminal, timestamp, sequence and retry state.

     Central API                                 Authenticate, validate permissions/rules, deduplicate and post canonical events.

     Reconciliation service                      Detect conflicts, sequence gaps, duplicate replay and negative projected stock.

     Sync Centre                                 Show pending, accepted, rejected, conflicted and action-required events.

 11.2 Authoritative data
 Local cache is a bounded snapshot, not enterprise inventory truth. Server owns canonical posted ledger. Offline sales are
 durable local events and become centrally posted after validation and reconciliation.

 11.3 Offline permission matrix
     Operation                                              Offline policy

     Browse cached catalogue/prices                         Allowed within cache age policy; show last update.

     Ordinary POS sale                                      Allowed only for eligible products/authorized users within limits; queue immutable event.

     Restricted medicine / prescription sale                Default deny unless approved professional/regulatory policy explicitly defines offline flow.

     Receiving / transfer dispatch                          Default online-only; offline draft capture only.

     Transfer receipt scan                                  May capture evidence; stock is unavailable centrally until accepted.

     Adjustment / write-off / disposal                      Online approval by default.

     User, role, classification, price changes              Online-only.

     Fiscal confirmation / payment callback                 Never fabricate offline confirmation.

 11.4 Event replay and conflicts
  • Every mutation has unique event ID/idempotency key; duplicate replay returns original outcome.

  • Server processing is transactional: validate → persist event → post ledger/financial effects → return result.

  • Preserve per-terminal sequence and detect missing sequence gaps.

  • Never use blind balance overwrite or last-write-wins for stock.

  • Schema-version events so pending events survive app upgrades.

 Conflicts include duplicate event, stale price, revoked user, suspended product, expired/recalled batch, insufficient stock,
 sequence gap, invalid UoM, branch mismatch and fiscal failure. Classify outcomes as accepted, accepted-with-exception,
 rejected-before-commit or human-review-required. Never silently discard.

 11.5 Power loss and telemetry
  • Commit local sale durably before showing locally saved.

  • Recover interrupted checkout to one committed event or recoverable draft, never a partial/duplicate posting.

  • Test browser restart, device reboot, storage quota and local DB corruption.

  • Status: Online/Synced; Offline/Local queue safe; Syncing (N pending); Action required (N); last sync time.

  • Use UPS/power protection for fixed counters and network equipment.

## As built (Phase 2 Step 2.4 PR B, decided 14 Dec 2026)

Sync replay re-checks each line of a replayed sale (`saleLineIssues`, packages/rules; called by `decideSale`). Any issue sends the sale to **review_required**, never rejected: it happened at the counter, and it is kept (non-negotiable 11). The reasons name the line ("Line 1: …").

| Fact | Judged at | Why |
|---|---|---|
| Rule version in force and the premises type it permits (AC-05) | the time of the sale | Rule versions are dated, so the server knows what applied then |
| The line names that rule version | the time of the sale | The counter must have used the right version |
| A prescription or controlled medicine sold offline, with no approved offline policy (§11.3 offline matrix: default deny) | the time of the sale | The counter must not sell it offline; the reason asks for pharmacist review |
| The batch had already expired when sold, from the start of its expiry day in Dar es Salaam (AC-07) | the time of the sale | Expiry is a date |
| Product lifecycle Active | replay | Not kept with history: a product suspended or withdrawn while the counter was offline is looked at |
| The rule version used is suspended now | replay | Only its current status is kept; the reason says "suspended now", never that the counter sold under a suspension |
| The premises stocks the product; a restricted one is authorized in the range under the version used (AC-31) | replay | Kept only as they are now |
| The batch is recalled, quarantined or blocked now (AC-07) | replay | A recall must reach sales made before it was known |
| Product, batch and pack belong together; base units = pack quantity × factor (AC-09) | replay | Pack factors are frozen once a product is approved, so now equals then |

- A product or batch the server does not know, or one of another organization, also goes to review (decided 14 Dec 2026).
- The facts come from the catalogue (`saleProductFacts`) and inventory (`batchFacts`) services, at the terminal's premises; sync never reads their tables.
- Every replayed sale is judged as made offline. Before Step 4.1: either an online sale never goes through the sync path, or the event records that it was made online, with the professional approval reference, and replay checks it.
- Not yet:
  - AC-21 (a restricted sale blocked when the cached rule or authorization is older than the approved age) needs the event to carry the age of the counter's cache; Phase 5.
  - The professional authority behind a restricted line (once an offline or online restricted flow exists, replay checks the approver's credential at that premises at the time of the sale).
  - Who resolves a review item with a restricted-medicine line: only a holder of a verified, unexpired credential at that premises (non-negotiable 6; review queue, Phase 5).
  - Whether the batch was held at this premises, the line price against the price at the time of the sale, stock, and posting the sale to the ledger (`postReplayedSale`, Phase 4/5).
  - Reasons are English only; the Sync Centre needs them in Kiswahili too (reason codes with parameters).
