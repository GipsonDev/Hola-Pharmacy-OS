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
