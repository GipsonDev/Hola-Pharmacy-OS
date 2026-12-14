# Inventory Ledger

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 7. Inventory, batches and stock ledger

 7.1 Append-only ledger
 The authoritative inventory history is an immutable ledger, not an editable quantity field. A balance projection may be
 maintained for performance but must be reproducible from posted events.

     Movement                              Required behaviour

     Purchase receipt                      Increase receiving location; link goods receipt, supplier, PO and batch.

     Transfer dispatch                     Decrease source available stock and create in-transit custody.

     Transfer receipt                      Increase destination stock only for verified quantity.

     Sale / dispense                       Decrease exact batch and UoM quantity; link sale/dispensing record.

     Customer return                       Quarantine pending authorized disposition; never auto-return to sellable stock.

     Supplier return                       Decrease approved/quarantined stock; link supplier return/credit note.

     Adjustment / count variance           Reason, evidence, approval and compensating movement.

     Damage / expiry / recall / disposal   Block/quarantine stock and record resolution evidence.

 7.2 Batch model
 Capture product, manufacturer batch number, expiry/manufacture dates where available, supplier, receipt reference, source
 premises, current location, initial quantity, status, storage conditions and documents. A batch can exist at multiple locations;
 each location balance remains traceable.

 7.3 FEFO and eligibility
 FEFO is an allocation policy, not a substitute for eligibility checks. Exclude expired, recalled, quarantined, damaged,
 suspended or otherwise blocked batches. Validate outlet classification, prescription requirements and staff authorization
 before sale.

 7.4 Negative stock and counts
 The server must not silently accept negative inventory as normal. A completed offline receipt may be retained while
 reconciliation raises a negative projection exception. Resolve with investigation and a separate approved ledger movement.
 Counts record scope, counter, time, variance and approval; never overwrite historical balances.

 7.5 Recall, quarantine and cold chain
 Recall case identifies notice, affected product/batches, premises, quantities and actions. Locate and block stock, create
 quarantine tasks, record returns/disposal and reconcile all quantities. For temperature-controlled goods, store required
 range, location and observations; excursion triggers alert/quarantine and release requires authorized decision.

## As built (Phase 2 Step 2.4 PR A, decided 14 Dec 2026)

- **Base units only:** stock is kept in whole base units (spec §6.4). A pack is converted with its factor before it reaches the ledger, so breaking a box is not a movement, and a sale in any pack takes pack × factor base units from the batch it was taken from (AC-09). Counting sealed packs separately is a Release 2 item.
- **One way in:** the database functions `post_stock` and `reverse_stock_posting` (migration 0023) are the only way to write `inventory_movements`, apart from approving a stock count (`approve_stock_count`, migration 0026), which posts through `post_stock_core`, the body `post_stock` wraps; the app cannot call `post_stock_core` itself. The API's role has no insert grant on movements, postings or balances; it may only execute these functions, which run as their owner with a fixed search path and are not executable by PUBLIC. In the API, only the posting service (`apps/api/src/modules/inventory/posting.ts`) calls `post_stock` and `reverse_stock_posting`, and only the count service (`counts.ts`) approves a count; a test fails if any other source does, or writes the ledger tables directly.
- **Tenancy:** the organization comes from the session (`app_current_org()`), never from a parameter; a call with no organization is refused. The actor must be an active user of that organization; every location and batch must belong to it. These refusals have their own error code (HLT01), so a missing grant still shows as a server error.
- **One posting per business document** (`stock_postings`, append-only): the request's idempotency key is claimed before anything is written. The same key and content again returns the original posting and posts nothing (AC-18), also when two identical requests arrive at the same time. The same key with different content is refused (409 `idempotency_key_reused`). A repeat is answered before anything else is checked again, so a retry gets the original posting even if its actor has been suspended since. Movements are numbered within their posting (`posting_id`, `line_no`); two lines on the same batch and location are allowed (one box and three tablets).
- **Documents in PR A:** opening stock, purchase receipt (without cost: cost comes with goods receipts in Phase 3, as the line's total in whole TZS), adjustment, quarantine and release (one posting of two lines that net to zero per batch, within one premises or warehouse: between sites is a transfer). Adjustments, quarantine and release need a reason of 3–200 characters, in the API and the database. The database checks each movement type's direction. A sale is never posted through `postStock`: the sale flow (Phase 4) runs the sale gates (premises activation, eligibility, professional authority) and posts it itself.
- **Who may post (decided 14 Dec 2026, `canPostStock`):** the role must be held at that premises, or be the Owner's. Adjustment, opening stock, release from quarantine and reversal: Owner, General Manager or Superintendent / PIC (the `stock.adjust` approvers). Purchase receipt and quarantine: those and the Inventory Officer. A Cashier posts nothing here. A warehouse is the Owner's for now. Routes may add stricter rules (counts need approval, Step 2.5).
- **Checks before posting** (`postingProblems`, packages/rules): whole base units; 1–500 lines; reasons of 3–200 characters; known locations and batches; never into an in-transit location; a sale takes only an available, unexpired batch from a sellable location (AC-07); quarantine goes from sellable stock into a quarantine location, release the other way and only for a sellable batch. The batches and locations are read `FOR SHARE`, so a recall cannot commit between the check and the posting. The service's input is parsed strictly at its boundary. A repeat of a request already posted skips these checks: the original outcome stands.
- **No negative stock online:** the balances a posting touches are locked in one order, and a posting that would take one below zero is refused (409 `insufficient_stock`); of two outflows on the last unit at the same time, one succeeds. Only a replayed offline sale (`postReplayedSale`, used by sync replay from Phase 4) may go below zero and keep the counter's time, and only for a sale event the server recorded (`offline_sync_events`: the posting's key is the event id, with the same time, actor and premises). Its actor may have been suspended since the sale: sync replay judges the actor at the time of the sale. The shortfall shows in `negative_stock_exceptions` (§7.4). Every other posting happens at the server's time. Sync replay posts one event per transaction and writes its audit after posting; a deadlock or serialization failure is answered 503 `posting_retry` with nothing posted.
- **Corrections (AC-14):** a posting is reversed whole, once, with a reason: every line, linked to the line it reverses. A sale is never reversed this way (a return or a void corrects it, Phase 4). A reversal is never reversed (post the right movement instead), and a reversal that would take a balance below zero is refused (correct it with an adjustment). Movements and postings are never changed or deleted, not even by the database owner.
- **Batches:** a batch's product, number and expiry never change once created; the API may change only its status (Step 2.5). Batches are never deleted.
- **Audit (AC-27):** `inventory.posted` and `inventory.reversed` (with the reason), entity `stock_posting`, written in the same transaction.
- **Projection:** a property test posts random receipts, sales, moves and reversals and checks that every balance equals the sum of its movements and `stock_balance_drift` is empty.
- **Not yet:** routes (each document's route comes with the step that owns it: counts in Step 2.5, receipts in Phase 3, sales in Phase 4).

## As built (Phase 2 Step 2.4 PR B, decided 14 Dec 2026)

- **Nightly ledger check:** `pnpm --filter @hola/api ledger:check`, run from cron or a systemd timer (no job queue yet; ADR 0001 note; docs/operations/ledger-check.md).
  - Each organization is checked through `withTenant()` for drift (`stock_balance_drift`) and negative balances (`negative_stock_exceptions`), as the jobs' own login role. That role is a member of `hola_app` and `hola_jobs`, never BYPASSRLS.
  - `hola_jobs` may only list organization ids (`ledger_check_organizations()`, migration 0024). The API's role cannot.
  - Each run is recorded in `ledger_check_runs` (append-only: ok, problems with counts, or failed).
  - Problems are logged as errors with counts only. The exit code is 0 for ok, 1 for problems, 2 for failed.
- **Sync replay** re-checks each replayed sale line's product and batch (spec 09, "As built (Step 2.4 PR B)").

## As built (Phase 2 Step 2.5 PR A, decided 14 Dec 2026, provisional until the superintendent pharmacist signs off)

- **Batches:** a batch is a product's manufacturer batch number and expiry, organization-wide, with no cost until goods receipts (Phase 3).
  - Created by an approver (Owner, General Manager, Superintendent / PIC) or an Inventory Officer.
  - One batch per product and number: the same number and expiry again returns the batch; the same number with another expiry is refused (`batch_expiry_mismatch`).
  - A batch's product (of its own organization), number and expiry never change, and a new batch starts Available (migration 0025).
- **Batch status is organization-wide** and moves only as allowed (`batchMoveAllowed`, enforced by the database):
  - Available → Quarantined, Suspended, Recalled or Damaged;
  - Quarantined → Available, Recalled or Damaged;
  - Suspended → Available or Recalled;
  - Recalled and Damaged are final (the recall workflow, Phase 3, handles what follows).
- **Who may change it** (`canChangeBatchStatus`; narrowed after the reviews):
  - **Block (quarantine, suspend, damage) or recall the whole batch:** the Owner, or the Superintendent / PIC at a premises holding it. A batch held only at a warehouse, or nowhere, is blocked or recalled by the Owner only. Anyone else with a doubt about stock at their premises moves it to a quarantine location.
  - **Release or un-suspend:** the pharmacist in charge (Superintendent / PIC role there AND their own valid, verified Pharmacist credential recorded there) at **every** premises holding stock of it, or at some premises if none holds it. The database checks this too.
  - **Warehouses:** a batch with stock at a warehouse is not unblocked until warehouses have a responsible pharmacist.
- **How a status changes:**
  - Only through the database function `change_batch_status`, which always names the actor (never a stale one), the status the user saw (a stale form is refused, `batch_changed`), a reason (3–200 characters) and, for a recall or regulator notice, its reference.
  - Each change carries an idempotency key: a repeat with the same key returns the batch as it is and changes nothing, even if the batch changed again in between; the same key for another change is refused.
  - Every change is kept in `stock_batch_status_changes` with its time; an unblock also records the actor's valid Pharmacist credentials at the premises holding the batch then.
  - Batches that existed before 0025 start their history with a row marked as such.
- **Stock leaves a quarantine location only by a release**, by the pharmacist in charge at that premises with their own credential there (`canReleaseStock`), checked in the API and in `post_stock`, and only for an Available, unexpired batch.
  - Reversing a quarantine posting counts as a release, with the same checks.
  - The database enforces the direction: a quarantine moves stock from a sellable location into a quarantine location, a release the other way.
  - No adjustment is accepted in a quarantine location.
  - Nothing is released at a warehouse yet.
- **Opening stock** (owner's review of PR #37): once per batch and location, unless that posting was reversed, and never at a premises after its first sale, a recorded offline sale included. Opening stock takes the premises' lock alone and sales share it, so the two never pass each other (error `opening_stock_not_allowed`).
- **Locks:** a posting or reversal locks the batches it touches (then the balances), so a batch's status cannot change underneath.
- **Inventory** (`GET /v1/inventory/premises/:id`, any staff member who may view the premises): every balance by batch and location, with the five columns of V2.1 §12. Physical = Available + Reserved + Quarantined + Expired on every row (`locationBuckets`, AC-07):
  - stock in a quarantine location is Quarantined (expired stock there too, for now: a pharmacist question);
  - a blocked batch is Quarantined everywhere;
  - an expired batch is Expired;
  - a negative balance shows physical 0 (an exception to resolve, §7.4).
- **Routes** (`/v1/inventory`):
  - batches: create; read with where it is held, with quantities, and its history (for whoever may create batches); change status;
  - stock documents through the posting service: opening stock, adjustment, quarantine, release, and the reversal of a posting.

  Receipts (Phase 3) and sales (Phase 4) are not posted here. A repeat of a posting is answered only to someone who may post it.
- **Audit:** `inventory.batch_created`, `inventory.batch_status_changed` (with the reference and where it was held, with quantities), `inventory.posted`, `inventory.reversed`.
- **AC-15 (recall), partly:** a batch is blocked across premises and located (holdings with quantities, kept in the audit at the change), and a notice reference is recorded. The resolution workflow (returns, disposal, reconciling quantities) is Phase 3.
- **Batch detail** shows holdings at the premises the caller may see; the Owner sees every premises and warehouse.
- **Known limits:**
  - an actor's Active status is read without locking the user row, so a change racing a suspension can commit (security review L3);
  - who may block or recall a whole batch (Owner, PIC at a holding premises) is checked by the API against holdings read just before; unblocking is re-checked under the lock by the database, and an error is always towards blocking (compliance re-check N3);
  - a retried status change is checked against who may make it with the batch's holdings as they are now, so a retry after the holdings changed may be refused although the change was applied (as for postings: answered only to someone who may make it now);
  - two requests with one opening-stock key, with a sale committing between them, may give the second a refusal instead of the replay (a client retrying while the first is still in flight);
  - opening stock is refused at a premises with a recorded offline sale, but an offline sale made before an opening stock and synced after it, or still unsynced, cannot be known; and the premises of a recorded sale event is as the counter claimed it (compliance re-check N5, security re-check N6).

## As built (Phase 2 Step 2.5 PR B: stock counts, decided 14 Dec 2026)

- **A count sheet per location** of a premises (migration 0026), one open (Open or Submitted) per location at a time.
  - Opened by an Inventory Officer, PharmTech, General Manager or Superintendent / PIC at that premises, or the Owner (`canCountAt`).
  - Opening lists every batch with stock there, with the balance then. A batch found that the sheet did not list is added when counted.
  - A repeat of the same open request returns the sheet.
- **Blind, enforced in the API** (tightened after the reviews):
  - the expected quantity, the balance at count and the variance are shown to an approver at that premises who took no part, once the count is submitted or rejected; to anyone who may view the premises once it is approved; and to nobody for a cancelled count;
  - while a count at a location is undecided, the inventory read and batch holdings hide that location's quantities from everyone who took part or could count there; once it is submitted, an approver who took no part sees them (while it is open, approvers who could still count are blind too);
  - the audit records keep the counted figures only.
- **Each line** keeps the counted quantity (whole base units, zero or more), who counted it and when, the ledger balance at that moment, and whether that batch and location moved since the sheet was opened (a movement posted since, or a balance no longer what the sheet listed: flagged, so the approver can ask for a recount). Every figure ever entered is kept in `stock_count_entries`: a recount never erases who counted first.
  - The variance is counted minus the balance when it was counted, so sales during the count do not distort it.
  - A line can be counted again until the sheet is submitted.
- **Submitting:** a sheet is submitted when every line is counted (zero if nothing is there). No line changes after that.
- **Who counts:** an Inventory Officer, PharmTech, General Manager or Superintendent / PIC at that premises, or the Owner, checked in the API and the database. A sheet has at most 500 lines (split a larger location).
- **Approval:** a second person with an approver role at that premises (General Manager, Superintendent / PIC, or the Owner) approves or rejects it, never anyone who opened, submitted or ever entered a figure on it, the Owner included (`canApproveCount`, and the database).
  - **A variance needs a reason** (3–200 characters), kept with the count and on the posting (spec §7.1).
  - **The pharmacist in charge** (role and own valid Pharmacist credential there) approves a count with a variance at a quarantine location or on a batch that is not Available (decided 14 Dec 2026, provisional).
  - **Posting:** approval posts the variances as one `stock_count` posting of `count_variance` movements, once per count. Only an approval can: `post_stock` refuses `stock_count`, and the posting is made by `post_stock_core`, which the app cannot call. A count with no variance posts nothing.
  - **Never reversed:** a count's posting is never reversed (a wrong count is corrected by a new count).
  - **Recount:** an approval is refused when a movement made before a line was counted reached the server only after it (an offline sale synced late: the count already saw it), and when it would take a balance below zero (stock sold since the count). Recording a line waits for any posting in flight on that batch and location, and approval locks the count's batches and balances before checking, so a sync still in flight is waited for and seen.
  - The idempotency key prefix `stock_count:` is the approval's own: no other posting or reversal may use it.
  - **Terminals not synced:** while a count is open or submitted, its view lists each active terminal at that premises with when the server last received an event from it, and flags any that has sent nothing since the sheet was opened (a sale made offline during the count may still arrive). It is a warning, not a block; the approval's answer keeps the list as it was, and its audit record names the flagged terminals. A terminal that made no sale sends nothing, so a flag means "check", not "sales are waiting".
  - Rejecting needs a reason and posts nothing.
  - An open sheet is cancelled, with a reason, by whoever opened it or an approver there.
- **Counts never edit history:** a decided count never changes; counts and lines are never deleted. The app reads the count tables and changes them only through the database functions.
- **Audit:** `inventory.count_opened`, `count_submitted`, `count_approved` (with the posting), `count_rejected` and `count_cancelled` (with the reason).
- **Routes** (`/v1/inventory`): `POST /counts`, `GET /counts/:id`, `GET /premises/:id/counts`, `POST /counts/:id/lines`, `/submit`, `/approve`, `/reject`, `/cancel`.
- **Known limits:**
  - someone can read the inventory before a sheet is opened; the audit log (Owner, GM) still holds batch holdings and postings from which balances can be rebuilt;
  - a line entry has no idempotency key: a stale retry can record an earlier figure again (it is kept in the entries, and the approver sees who counted what);
  - an offline sale made before a line was counted that syncs only **after** the count was approved is deducted twice (the count already saw it, and the count cannot be reversed): stock shows too low until the next count, and nothing flags it yet. Sync replay is to post the sale with an automatic correction linked to it and to the count, accepted with an exception and flagged for review (backlog, Phase 4). Until then the approver is warned about terminals that have not synced (below);
  - a terminal's clock may run up to 5 minutes fast (the sync allowance), which can hide such a late sale from the recount check.
- **Not yet:** counts at a warehouse (no premises); the condition of stock found (damaged, expired) and per-line reason codes (backlog); the count screens (PR C).

## As built (Phase 2 Step 2.5 PR C1: inventory screens, decided 15 Dec 2026)

- **Inventory section** in the back office for staff assigned to a premises and the Owner (`backOfficeSections`), at the premises chosen in the selector. The API checks every read and change.
- **Stock screen:** one row per product, batch and location, with the five columns exactly as the API gives them (physical = available + reserved + quarantined + expired). Badges mark an expired batch, one expiring within 90 days (`EXPIRY_WARNING_DAYS`, the same horizon as the licence and credential reminders), a blocked batch, a non-sellable location and a balance below zero. Filters: location, not sellable only (blocked, expired, or in a quarantine location), product search.
  - A location the caller is counting shows "Counting in progress", with no quantities and no actions.
  - **Move to quarantine** (to a quarantine location, with a quantity and a reason): for the roles `canPostStock` allows. **Release** from a quarantine location: offered to the Superintendent / PIC there, disabled with the reason when their own Pharmacist credential there is not valid and verified; when the batch is Quarantined or Suspended (make it Available on the batch page first); or when it is Recalled, Damaged or expired (it never goes back on sale). One idempotency key per attempt: a retry after a failure sends the same key.
- **Batch page** (for whoever may read batches): expiry, status and reason, where it is held (a location the caller is counting is listed locked, with no quantity, whenever the inventory read lists it, below zero included: the API returns it so), the status history, and a status change offering only the moves `canChangeBatchStatus` allows. Unblocking is shown to the pharmacist-in-charge role and disabled, with the reason, without a valid credential.
- **Opening stock:** find a product, enter the batch number and expiry (the same batch is returned if it exists), a location and a quantity in base units or in packs. The total in base units is shown before posting; only base units are posted. A past expiry date is warned about. Demo products are labelled. No eligibility check yet (backlog).
- **Not offered:** stock adjustments (decision pending, backlog) and reversals.
