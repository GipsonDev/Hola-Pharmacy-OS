# Build backlog

Phases and gates follow the roadmap. **Pilot go-live target: Monday 17 May 2027** (re-planned 7 Dec 2026 for solo pace with four items moved to Release 2; was 2 August 2027). Each task is sized for one or a few Claude Code sessions: plan → failing tests → implement → reviewer subagent → PR. Tick items as they merge.

## Pace and re-plan (Step 1.9, 7 Dec 2026)

**Measured pace (Phase 1, merged PRs #12–#25, 2–7 Dec 2026):** Steps 1.2–1.8 took 4 working days (2, 3, 6 and 7 Dec). A single-PR step (1.3–1.7) took 1.5–4 hours from plan to merge. A step split into several PRs (1.2 in three, 1.8 in four plus the first-Owner command) took about one working day. Average: about 0.6 working day per step.

**Planning assumptions for Phases 2–6:**

- Solo, about 4 working days a week, which matches the Phase 1 weeks. No work from 24 Dec 2026 to 3 Jan 2027.
- About 1 working day per step in Phases 2–4, and about 1.5 in Phase 5. That is roughly twice the Phase 1 average, because these steps touch the ledger, money and sync: more tests, two reviewers, and longer manual checks by you.
- A Phase 1 step slipped by a day at most, but a gate check or an outside dependency can slip by a week. The buffer sits at the gates.
- Phases 3 and 4 run one after the other, not in parallel, because one person builds both.

| Phase | Steps | Dates | Outside dependency on the critical path |
|---|---|---|---|
| 1 Foundation | 1.1–1.9 | gate by 11 Dec 2026 | none |
| 2 Catalogue, rules & ledger · G2 | 5 | 14 Dec 2026 – 15 Jan 2027 | none (tax codes built on provisional ADR 0008) |
| 3 Procurement & transfers | 4 (3.1, 3.2, 3.4, 3.6) | 18 Jan – 5 Feb 2027 | none |
| 4 POS & dispensing, online | 5 (4.4 reduced) | 8 Feb – 26 Feb 2027 | hardware tests and user sessions done by 5 Feb |
| 5 Offline POS & sync · G3 | 5 | 1 Mar – 31 Mar 2027 | none |
| 6 Hardening & migration | 5 | 1 Apr – 14 May 2027 | pen test booked by 1 Mar to start by 19 Apr; migration exports by 1 Apr; PDPC registration by 30 Apr; EFDs at pilot counters by 7 May |
| **Pilot go-live** | | **Mon 17 May 2027** | |

Phase 6 is the longest phase with the least code. Most of its time goes to the pen test and fixing what it finds, the restore drill, migration dry runs, and training. The go-live date depends more on these outside dates than on build pace. If the pen test cannot start by 19 Apr or PDPC registration slips past 30 Apr, go-live falls back to 7 June 2027.

**Moved to Release 2 to keep the earlier date (decided 7 Dec 2026).** These four items save about 3 weeks of build. None of them is needed to sell safely at two pilot branches:

1. **Snippe collection (was Step 4.4).** At the pilot, a mobile-money tender is a typed reference that stays Unverified (non-negotiable 10, AC-25). A manager can mark it *manually reconciled* against the merchant statement, with a reason, and that state is never shown as Verified (spec §10.2). Saves about 1.5 weeks: the signed webhooks, the status fallback and the pg-boss queue.
2. **Supplier invoices, 3-way match and payables (was Step 3.3).** Finance keeps its current process during the pilot. Goods receipt still records invoice quantity and price and flags differences. Saves about 1 week. This matches V2.1, which already lists supplier payables under Release 2.
3. **Batch labels (was Step 3.5).** Branches keep the supplier's packaging labels, and the counter uses the FEFO suggestion with an audited override. Receipt printing through the print agent moves into Step 4.1. Saves about 3 days.
4. **Recovery of queued events from a broken terminal (was in Phase 5).** During the pilot, support follows a written SOP (spec §14.4: revoke, assess pending events, recover centrally). Saves about 2 days.

**Kept in the pilot:** recalls, cold chain, transfers, shifts, the offline tests and the load test. They protect patients, stock or cash, or they are gate criteria.
Legend: **[Make]** = carried over from the Figma Make fix prompts (prototype stopped at Prompt 4).

## Already in place (initial setup)

- [x] Monorepo, CI, Docker Postgres, Claude Code config (CLAUDE.md, hooks, subagents, Playwright MCP)
- [x] `packages/rules`: premises gate, premises access, stock buckets incl. expired, FEFO, UoM, eligibility, discounts — with tests
- [x] `packages/domain`: TZS money, UUIDv7, core types, versioned `sale.committed` event schema
- [x] `packages/db`: migration 0001 (tenants, premises, people, catalogue, batches, append-only ledger, balance projection, audit hash-chain columns, sync events, RLS) with DB tests for AC-01, AC-14, AC-18
- [x] `apps/api`: Fastify app, health, `POST /v1/sync/events` with idempotent replay, sequence gaps, premises gate
- [x] `apps/pos`: PWA shell, Dexie outbox with atomic sequence (AC-19, AC-24)
- [x] `apps/print-agent`: localhost ESC/POS / ZPL relay with origin allowlist

## Phase 0 — Discovery & decisions (to 15 Jan 2027) · Gate G1

- [x] Record the Phase 0 decisions: ADRs 0006–0013 (2 Dec 2026). VAT (0008) and fiscal (0007) are provisional
- [ ] Tax adviser confirms VAT per product and the tax-line rounding rule (ADR 0008, by 28 Feb 2027)
- [ ] Review API docs of 2–3 TRA-approved VFD suppliers and choose one (ADR 0007, by 31 Mar 2027)
- [ ] Confirm with Snippe: sandbox for testing, payment expiry time (ADR 0009)
- [ ] Choose the Tanzanian data centre; set owner and date for PDPC data-controller registration, before pilot go-live (ADR 0010)
- [ ] Confirm the journal export format and columns with whoever keeps the accounts (ADR 0011)
- [ ] Name a deputy catalogue steward (ADR 0012)
- [ ] Hardware bake-off: scanners, 80 mm receipt printer, 50 × 25 mm label printer, cash drawer, two counter devices; record results in docs/decisions (deferred 2 Dec 2026: blocker at the top of Phase 4)
- [ ] Prototype tests with three cashiers and the superintendent pharmacist (Make prototype as of Prompt 4) (deferred 2 Dec 2026: blocker at the top of Phase 4)
- [ ] Export current product, stock and supplier data to size migration (deferred 2 Dec 2026: blocker at the top of Phase 6)

## Phase 1 — Foundation (steps merged 2–7 Dec 2026; gate by 11 Dec 2026)

- [x] ADR 0004: authentication (library choice, sessions, MFA for Owner, device enrolment and offline tokens) (Step 1.1, PR #11); implemented in Step 1.2 (PRs #12–#14: sign-in, MFA, lockout, sessions, POS terminal enrolment and revocation)
- [x] Postgres-backed `SyncStore` and repositories; API connects as a non-superuser role (Step 1.3, PR #15)
- [x] Re-plan with the real pace (Step 1.9, PR #26; Release 2 moves 7 Dec 2026)
- [x] **Phase 1 gate (7 Dec 2026):**
  - AC-01–AC-04: covered in rules, db, api and web tests; CI on main green with nothing skipped.
  - Audit chain: `audit:verify` passes on a freshly migrated empty database and again after every database test has run on it (36 organizations, 0 broken). Both now run in CI.
  - Sign-in with MFA and terminal enrolment and revocation: automated tests pass (identity 31, terminals 10, web shell). The manual MFA sign-in is yours to do with `create-owner`.
  - Backlog dates: re-planned for solo pace.
- [x] Organization, legal entity, premises, warehouse, stock location CRUD with audit (AC-01, AC-02). API only; screens come with the back-office shell. Kiswahili messages are drafts for native-speaker review
- [x] Users, role assignments, professional credentials with evidence upload (AC-04). PR A (users, logins, role assignments; migrations 0010–0011) and PR B (credentials and evidence; migration 0012). Decided 6 Dec 2026: a Superintendent / PIC with a verified credential verifies credentials (the Owner only the first); a GM manages staff roles at their own premises; restricted dispensing needs a Superintendent / PIC with a valid Pharmacist credential there; evidence uploads as raw bodies to a storage interface (local folder now, S3 at deployment)
- [x] Staff sign in with a password their manager set: they must change it before anything else (decided 6 Dec 2026, review of Step 1.5 PR A; migration 0011). Screens: the back office must offer the change when `/v1/me` says `passwordChangeRequired`
- [ ] Decide: when an Owner gives someone a role that needs MFA (GM, PIC, Owner, System Administrator), require a new password again and end their sessions? The first-sign-in change proves the password changed once, not who changed it: a manager who signed in first could have set one they know (re-review of Step 1.5 PR A, low) **Decided 8 Dec 2026 (recommended default, owner asked for it):** yes. Giving a role that needs MFA ends the holder's sessions and makes them set a new password and enrol MFA at their next sign-in (audited). Build it with the setup-link work below.
- [ ] Production must keep `sync.requireTerminal: true` (server.ts does): without it `/v1/sync` runs without the caller hook. Consider refusing to start without it (re-review of Step 1.5 PR A, low) **Decided 8 Dec 2026 (recommended default, owner asked for it):** the API refuses to start in production when `sync.requireTerminal` is off. Small PR before Phase 5.
- [ ] Superintendent pharmacist to confirm the credential designations (Pharmacist, Pharmaceutical Technologist, Pharmaceutical Assistant, ADDO Dispenser) and the designation the premises gate requires of the named PIC, as built in Step 1.6: a Pharmacist for retail and wholesale; for an ADDO, an ADDO Dispenser or higher (`requiredPicDesignations`, `premises_required_designations`) (Step 1.5 PR B, Step 1.6) **Provisional default from 8 Dec 2026, until the superintendent pharmacist signs off:** as built in Step 1.6.
- [ ] Decide: an organization whose only pharmacist is the Owner cannot get that credential verified (nobody verifies their own; the Owner verifies only while there is no other verifier). Options: a second pharmacist, or an external verification record (Step 1.5 PR B) **Decided 8 Dec 2026 (recommended default, owner asked for it):** an external verification record. The Owner records where they checked the credential (the Pharmacy Council register entry and the date), attaches evidence, and the credential is marked "verified by external record", audited and flagged until a second pharmacist verifies it. Build it with the verifiers' list (Phase 6 at the latest).
- [x] Step 1.6 (must, security and compliance review of Step 1.5 PR B): the premises gate's credential item requires a valid credential of the required designation, held by the named PIC at that premises (`pic_user_id`), not any verified credential there. Done in Step 1.6
- [ ] Consider limiting holders to recording credentials at premises they are assigned to (review of Step 1.5 PR B; the gate already counts only the named PIC's credential) **Decided 8 Dec 2026 (recommended default, owner asked for it):** yes. A holder records credentials only at premises where they hold a role; the Owner and GM record for anyone.
- [ ] Questions for the superintendent pharmacist (reviews of Step 1.5 PR B): (1) the Owner verifies again whenever the organization has no current verifier, e.g. after suspending the only verifier's credential (audited): accept, or require an external/regulator verification record? (2) should the gate count a credential whose holder is suspended or no longer has a role at that premises? (3) may a Superintendent / PIC at one premises verify credentials for every premises (as built)? **Provisional default from 8 Dec 2026, until the superintendent pharmacist signs off:** (1) accept the Owner re-verifying when there is no current verifier, audited and flagged, as built; (2) no: the gate does not count a credential whose holder is suspended or no longer has a role at that premises (build it if not already enforced); (3) yes, as built.
- [ ] Credential evidence storage: S3-compatible `DocumentStore` for deployment (Phase 6); production refuses to start without `DOCUMENTS_DIR` until then. Clean up uploads never attached to a credential. Before real data: check no credential is Verified without verifier and evidence, then `VALIDATE CONSTRAINT professional_credentials_verified_complete` (Step 1.5 PR B)
- [x] Premises activation and the Compliance Register (AC-03; decided 6 Dec 2026; migrations 0014–0016). The gate also needs the named PIC still in post (Active, holding the PIC role there today), at the counter and on sync replay; naming the licence's verifier as PIC sends the licence back to verification (reviews of Step 1.6). API only: readiness checklist with reasons and next steps, licence evidence upload, licence verified by a credential verifier who is not the premises' named PIC (as seen: 409 `licence_changed`), the Owner names the PIC (who must hold the PIC role there), the Owner or the premises' GM switches selling on only when ready (409 `premises_not_ready` with reasons) and off with a reason, the Owner or a verifier suspends the licence (selling stops). Obligations with a kind and due date, completed once; reminders for the licence and each valid credential at the premises expiring within 90 days. The database refuses selling at a premises that is not ready
- [x] Screens for premises activation (readiness checklist, licence evidence, naming the PIC, switching selling) and the Compliance Register, with the back-office shell (Step 1.8 PR B). Also the organization structure (legal entities, warehouses, stock locations) and the premises list and details. A Superintendent / PIC sees their premises' screens; the verifier confirms the licence number, expiry and evidence exactly as shown
- [ ] A "licences waiting for verification" list for credential verifiers (decided 6 Dec 2026: the dedicated list, later; not the role-assignment workaround). Background: how a licence verifier finds premises waiting for verification at premises they are not assigned to. The API lets any credential verifier read readiness and verify any premises' licence, but the premises list shows only assigned premises, so the screens reach only those. Options: a "licences waiting for verification" list for verifiers (new API read; preferred by the compliance review), or assign the verifying pharmacist's Superintendent / PIC role at each premises they verify (works today, but it also gives them that premises' screens and Compliance Register, makes them eligible to be named its PIC, and allows restricted dispensing there if they hold a Pharmacist credential at it) (Step 1.8 PR B)
- [ ] Ask the superintendent pharmacist: should licence verification include checking the licence against the issuing authority's public register (Pharmacy Council / TMDA), with the verifier recording where they checked? Is the verification attestation wording acceptable as a professional declaration? (compliance review of Step 1.8 PR B) **Provisional default from 8 Dec 2026, until the superintendent pharmacist signs off:** yes. The verifier records where they checked (register and reference) with the verification. The attestation wording stays as built until signed off.
- [ ] Premises details edit: the form sends only fields that differ from the copy it opened with; a field someone else changed meanwhile is not detected. Add a version check (409 on a stale edit) when premises editing grows (security review of Step 1.8 PR B, low)
- [ ] Show who verified a licence and who last switched selling (names, not ids): the screens show only when, because a Superintendent / PIC cannot list staff (Step 1.8 PR B)
- [ ] Before real data: 0009's `premises_verified_licence_complete` is still NOT VALID (development databases hold 81 Verified premises without a licence number or expiry). Re-verify those premises through the activation flow, then `VALIDATE CONSTRAINT` (Step 1.6)
- [ ] Decide: `selling_enabled` stays on when the licence passes its expiry date, the PIC's credential expires or is suspended, or the named PIC's role ends or they are suspended; the gate (counter and sync replay) already refuses sales in each case, and the readiness checklist shows why. Switch selling off by a daily job and when the PIC's role ends or they are suspended (audited), or show readiness rather than the raw flag? (Step 1.6, reviews) **Decided 8 Dec 2026 (recommended default, owner asked for it):** switch selling off automatically, audited as the system: a daily job when the licence or the PIC's credential expires, and at once when the PIC's role ends or they are suspended. Switching back on is a person's decision after the readiness checklist is clear. The gate keeps refusing in every case meanwhile.
- [ ] Questions for the superintendent pharmacist (compliance review of Step 1.6): (1) for an ADDO, may a Pharmaceutical Technologist or Assistant be the person in charge, or only an ADDO Dispenser or a Pharmacist (today all four count)? (2) an organization with no credential verifier can never get a licence verified (no Owner fallback): intended, or accept an external/regulator verification record? (3) should a GM be allowed to switch selling on (decision 3a: yes), or only the Owner? (4) when the PIC is absent or a locum covers, must selling stop, or does a recorded cover arrangement (spec §3.3) keep the premises open? **Provisional default from 8 Dec 2026, until the superintendent pharmacist signs off:** (1) all four designations count for an ADDO, as built; (2) no Owner fallback for licences, as built (the external verification record above covers credentials only); (3) a GM may switch selling on, as built (decision 3a); (4) selling stops while no PIC with a valid credential is named; a recorded cover arrangement (spec §3.3) is built later as its own step.
- [ ] Decide: may a GM attach new evidence to a suspended licence (it goes back to Pending verification; a verifier must still verify it), or only an Owner or a verifier while suspended? (security review of Step 1.6, low) **Decided 8 Dec 2026 (recommended default, owner asked for it):** yes. The licence goes back to Pending verification and a verifier must still verify it; the upload is audited.
- [ ] Licence evidence upload: permission is checked before the upload against the request's roles; re-load the caller's roles before attaching, in case they changed during the upload (security review of Step 1.6, low)
- [ ] When 0009's reverify trigger switches selling off (licence number, expiry or PIC name changed), `selling_changed_by` still names whoever last switched it; 0016 clears it only for 0014/0016's own automatic switch-offs (security review of Step 1.6, low)
- [x] Audit service writing hash-chained `audit_events` (AC-27; Step 1.7, decided 6 Dec 2026, a/a/a/a; migration 0017). The chain is keyed: new records and their before/after hashes are HMAC-SHA-256 under `AUDIT_HMAC_KEY`, which the database never holds (production refuses to start without it). Records carry the terminal and the request id (correlation id). API under `/v1/audit`: events filtered by actor, premises, action, entity and business day (Owner and System Administrator: whole organization; a GM: their premises' events); CSV export, verification (POST) and checkpoints for an Owner or System Administrator, each audited; migrations 0017–0018. `pnpm --filter @hola/api audit:verify [--org <id>] [--checkpoint]` walks every chain, prints each head and exits 1 on a break
- [x] Audit log screen (Step 1.8 PR D): events newest first with who, action, premises, record, reason and hash, paged back; filters by premises, person, action, record id and business days; for an Owner or System Administrator, verify the chain (intact, or where and why it broke), record a checkpoint, and export CSV with the same filters (each itself recorded). Action and record names in English and Kiswahili
- [ ] Audit screen: the action filter's list (`AUDIT_ACTIONS` in apps/web/src/lib/audit.ts) is kept by hand and will drift as modules add actions. Move it to @hola/domain next to the services, or test it against the actions the API writes (security review of Step 1.8 PR D, low) **Decided 8 Dec 2026 (recommended default, owner asked for it):** add a test that every action the API writes is in `AUDIT_ACTIONS` with English and Kiswahili labels.
- [ ] Reason codes: fixed lists for price override, write-off, refund and the other actions AC-27 names, designed with those actions (Phases 2 and 4); free-text reasons until then (Step 1.7, decision 4a)
- [ ] Audit chain operations before real data: keep the verify command's printed heads outside the database (e.g. a scheduled job writing them to separate storage), schedule it with `--checkpoint`, and keep `AUDIT_HMAC_KEY` in a secret store with a rotation procedure (`AUDIT_HMAC_PREVIOUS_KEYS`). Run the verify command as a dedicated role (BYPASSRLS; SELECT on `organizations`, `audit_events`, `audit_checkpoints`; INSERT on `audit_checkpoints` for `--checkpoint`), not the migration owner, so its credential cannot rewrite anything (security review of Step 1.7). Development databases: records from before 0017 are plain SHA-256 and are reported unless `AUDIT_ALLOW_PLAIN_SHA256=true`; chains broken by test runs before Step 1.7 stay broken (tests now tamper only inside rolled-back transactions): verify with `--org`, or reset the development database (Step 1.7)
- [ ] Sign-in, session and terminal events still go to the structured log (`AuthAudit`), not the hash chain: decide whether they join it (Step 1.7) **Decided 8 Dec 2026 (recommended default, owner asked for it):** terminal events (registered, enrolled, revoked) and security changes (password changed, MFA enrolled or reset, sessions ended by an Owner) join the hash chain; routine sign-ins and failed attempts stay in the structured log (volume).
- [x] Step 1.6 activation flow (done in Step 1.6): credentials are written through the credentials module (0012 re-granted them column by column), and re-verify a licence in its own statement after any licence or PIC edit: 0009's trigger resets `licence_status` to Pending verification and `selling_enabled` to false whenever the licence or PIC changes, unless the same statement moves them to a different value (setting `Verified` again in the edit statement still resets). A PIC change turns selling off but leaves the licence Verified: the activation flow must treat it as needing sign-off again. Before any real data: check no premises is Verified without a licence number and expiry, then `VALIDATE CONSTRAINT premises_verified_licence_complete` in a migration (until then such a row cannot be edited: 23514)
- [x] Back-office shell (Step 1.8 PR A): TanStack Router (routes in code), TanStack Query, Tailwind + shadcn/ui themed from the Figma prototype; sign-in, two-step code and backup code, MFA enrolment with QR code and text key, forced password change, sign-out; navigation by role (`backOfficeSections`) and a premises selector locked to assignments (`premisesChoice`, AC-02); English/Kiswahili switch, remembered per browser. Kiswahili strings are drafts for native-speaker review
- [ ] Production hosting of the back office (and POS) sends security headers: `Content-Security-Policy: default-src 'self'; img-src 'self' data:; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, so a future XSS is contained and the sign-in and MFA screens cannot be framed (security review of Step 1.8 PR A)
- [x] People screens (Step 1.8 PR C): staff list (Owner: everyone; GM: their premises' staff), add a person with their login and first role (first password must be changed at first sign-in), details, suspend and reactivate with a reason, create a login, give and end roles (`canManageUser`, `canAssignRole`, `roleAssignmentProblem`, `earliestLastDay`); professional credentials: record with evidence, edit or renew, verify (evidence downloaded first, details frozen when the form opens, closes on change; never the holder), suspend. Holders record and renew their own credentials from Overview. Suspending a named PIC or ending their PIC role warns that the premises stops selling
- [x] First-Owner setup command (approved 7 Dec 2026): `pnpm --filter @hola/api create-owner` creates the organization with its login code, the Owner and a login that must change its password, then enrol MFA; password at a hidden prompt; refused when an Owner with a login exists; a run stopped before the login completes on the next run; audited under `setup:create-owner`
- [ ] First Owner (and staff logins): whoever sets the first password can sign in before the holder does. Consider a one-time setup link instead of a known password (security review of the first-Owner command, low; same residual risk as Step 1.5 PR A) **Decided 8 Dec 2026 (recommended default, owner asked for it):** yes, one-time setup links (expire after 24 h, single use) replace known first passwords before the pilot.
- [ ] Give the database tests their own database: test runs fill the development database with organizations and logins nobody can sign in to (raised 7 Dec 2026) **Decided 8 Dec 2026 (recommended default, owner asked for it):** yes: a separate test database (`hola_test`), created and migrated by the test setup.
- [ ] Credentials: the Owner's "Verify" shows even when the organization has a verifier (the API refuses with 403). Show it only while the organization has none: needs an API read (compliance review of Step 1.8 PR C, low)
- [ ] People: a General Manager sees "Reactivate" on a suspension an Owner made (the API refuses with `suspended_by_owner`). Include who imposed the suspension in the person view to hide it (security review of Step 1.8 PR C, low)
- [ ] A verifier who is a Superintendent / PIC but not an Owner or GM cannot reach People, so cannot verify credentials from the screens: cover it with the verifiers' list (with the licence list above)
- [ ] Ask the superintendent pharmacist: should credential verification include checking the registration number against the Pharmacy Council's public register, recording where it was checked? Is the credential attestation acceptable as a professional declaration? (compliance review of Step 1.8 PR C) **Provisional default from 8 Dec 2026, until the superintendent pharmacist signs off:** yes. The verifier records where they checked the Pharmacy Council register. The attestation stays as built until signed off.
- [ ] "Viewing as" role switcher from the prototype, for demos only in non-production (not built in Step 1.8) **Decided 8 Dec 2026 (recommended default, owner asked for it):** not built: demos use separate demo logins instead (less code that could reach production).
- [ ] Back office: load Inter as a self-hosted font file (the prototype's typeface; the shell falls back to the system font until then), and split the bundle when screens grow (one 500 kB+ chunk today)

## Phase 2 — Catalogue, rules & ledger (14 Dec 2026 – 15 Jan 2027) · Gate G2

- [ ] Master products, packs with box → strip → tablet hierarchy and pack-break sales **[Make Prompt 4 done in prototype; build for real]** (AC-09)
  - [x] PR A (Step 2.1): migration 0019, catalogue rules (`packProblems`, `packLadder`, `gtinProblem`, `catalogueRights`, `lifecycleMoves`; `productEligibility` refuses a product that is not Active), API under `/v1/catalogue`, demo seed command. Decided 7 Dec 2026: one pharmacist reviews and approves as two steps; only the Owner activates; the Owner or a pharmacist suspends or withdraws (a pharmacist's suspension is lifted only by a pharmacist); clinical details and pack factors frozen from Approved on (spec 04, "As built"). The compliance review tightened the last decision: manufacturer, registration reference and category are frozen too, only a pharmacist edits an approved product (label, GTIN, brand, storage, packs), any edit sends a Reviewed product back to Draft, and a demo product is never approved
  - [x] PR B: Catalogue screens (list and search, create with pack rows and the pack line, product detail with packs, history and lifecycle actions; Demo badge; "reviewed and approved by the same person" flag; English and Kiswahili); `catalogue.*` actions in the audit screen's action filter. Every staff member with a role sees Catalogue in the menu (read-only unless the API allows more)
  - [ ] Have a native speaker check the catalogue's Kiswahili strings (draft, like the rest of sw.ts)
  - [ ] Optional: product and pack edits (PATCH) carry the revision the user saw, as lifecycle moves do, so an edit made after the last refresh is refused rather than combined (security review of PR B; today only changed fields are sent) **Decided 8 Dec 2026 (recommended default, owner asked for it):** yes, as lifecycle moves and rule versions already do.
  - [ ] From Step 2.2 on, sync replay must check the product's lifecycle (a product suspended while a counter was offline), not only the counter
  - [ ] Ask the superintendent pharmacist: is "checked against the registration and the supplier information" the right review standard, or should the reviewer confirm the TMDA register entry and record where it was checked? **Provisional default from 8 Dec 2026, until the superintendent pharmacist signs off:** the reviewer confirms the TMDA register entry and records where it was checked (added to the review step later).
  - [ ] Once a deputy steward is named (ADR 0012), require a different pharmacist to approve than the one who reviewed
  - [ ] Step 2.4: AC-09 pack-break ledger test (breaking a box gives strips/tablets of the same batch and expiry, as linked movements)
  - [ ] Ask the superintendent pharmacist (catalogue steward): are the product categories (Medicine, Medical supply, Cosmetic, Other) right; is a brand or manufacturer change a new product; do non-medicine categories need rule versions; who is the deputy? **Provisional default from 8 Dec 2026, until the superintendent pharmacist signs off:** the four categories stay; a manufacturer change is a new product (a different TMDA registration) while a brand-name change is not; every sellable product, whatever its category, needs an approved rule version (as built); the deputy is the owner's to name.
  - [ ] Sales must keep the product description and pack as sold (spec §6.5: catalogue edits never rewrite history): snapshot them on the sale line (Phase 4, Step 4.1)
- [ ] Regulatory rule versions with pharmacist approval, effective dates, source; historic sales keep their version (AC-05, AC-06)
  - [x] PR A (Step 2.2): migration 0020, rules (`ruleVersionInForce`, `ruleVersionMoves`, `ruleVersionProblems`; `productEligibility` refuses a suspended version in force), API under `/v1/catalogue/products/:id/rule-versions` and `/v1/catalogue/eligibility`, demo rule version in the seed. Decided 8 Dec 2026: the Owner or a pharmacist drafts and submits, only a pharmacist approves (may be the submitter during the pilot, flagged); a suspended version in force blocks the sale with no fallback; versions start today or later; the Owner or a pharmacist suspends (spec 04, "As built")
  - [x] PR B: Rules section on the product page (versions, draft form, submit / approve / send back / suspend, "submitted and approved by the same person" flag, Demo label; English and Kiswahili); `catalogue.rule_version_*` actions in the audit filter
  - [ ] Step 4.1: each sale line stores the rule version **id** it used (from the eligibility answer), and sync replay re-evaluates eligibility at the sale's `occurredAt`
  - [ ] Ask the superintendent pharmacist: when a temporary approved classification ends, should the previous approved version apply again automatically (today it does, unless a suspended version took effect)? Must every controlled medicine be prescription-only, and who may dispense one (the PIC only, or any pharmacist with a valid credential at the premises)? **Provisional default from 8 Dec 2026, until the superintendent pharmacist signs off:** the previous approved version applies again automatically, as built (a suspended one still blocks); every controlled medicine is also prescription-only (a rule version that is controlled must require a prescription: small rules change); only the PIC with a valid Pharmacist credential at the premises authorizes a controlled sale (Phase 4).
  - [x] PR B: the approval attestation names what the pharmacist confirms (premises types, prescription, controlled, source, dates) and shows when an approval would override a scheduled version
  - [ ] Ask the superintendent pharmacist: which further classification fields are needed (schedule, human/veterinary scope, supply restrictions, recordkeeping flags, spec §3.2), and the ADDO permitted list to load
- [ ] Premises assortment, price lists with effective dates, TRA tax codes (V2.1 §3)
  - [x] PR A (Step 2.3): migration 0021 (tax code per product, `premises_assortments`, `price_entries`), rules (`resolvePrice`, `priceProblems`, `assortmentProblems`, `defaultTaxCode`, who may manage; `productEligibility` refuses a product the premises does not stock), API under `/v1/catalogue` (tax code, prices, premises assortment; eligibility adds stocking and today's pack prices), demo seed stocks and prices the demo product. Decided 8 Dec 2026: organization price per pack with premises overrides; Owner anywhere, GM at own premises; organization prices and tax codes Owner only; entries never edited, start today or later, cancel only before start (spec 04, "As built")
  - [ ] PR B: screens: "Range and prices" per premises, the organization price list, the tax code with its provisional badge on the product page; `catalogue.assortment_*`, `catalogue.price_*`, `catalogue.tax_code_set` in the audit filter (English and Kiswahili)
  - [ ] PR C: bulk range and prices (owner's request, 8 Dec 2026): download a template (CSV; `.xlsx` if the `exceljs` dependency is approved) pre-filled with products and packs, upload, preview with problems per row (English and Kiswahili), confirm all-or-nothing, idempotent by file, audited; download the assortment and price lists. Exported cells starting with = + - @ are neutralised as in the audit export
  - [ ] Later: bulk catalogue import that creates Draft products with packs (a pharmacist still reviews and approves each, AC-09); opening-stock import by counted batch and expiry brought forward from Step 6.4 once the ledger exists (Steps 2.4–2.5); stock-on-hand export by batch and expiry
- [ ] Batches, posting service for movements, nightly drift check, counts with approval (AC-14)
- [ ] Inventory screen with Physical / Available / Reserved / Quarantined / Expired columns **[Make Prompt 8]** (AC-07)

## Phase 3 — Procurement & transfers (18 Jan – 5 Feb 2027)

- [ ] Suppliers, POs, approval (no stock effect) (AC-10)
- [ ] Goods receipt with several batches per line, GTIN scan, invoice quantity/price check **[Make Prompt 7]** (AC-10)
- [ ] Transfers with all 7 states, scan-to-verify dispatch and receipt, discrepancy resolution **[Make Prompt 9 §2]** (AC-11, AC-12, AC-13)
- [ ] Recall: block → locate across premises → quarantine/return → disposal evidence **[Make Prompt 9 §5]** (AC-15); cold-chain excursions (AC-16)

## Phase 4 — POS & dispensing, online (8 Feb – 26 Feb 2027, after Phase 3)

- [ ] **BLOCKER before Step 4.1 (counter sale):** run the Phase 0 hardware tests ([docs/guides/hardware-test.md](guides/hardware-test.md)) and record ADR 0005-counter-hardware, by 5 Feb 2027
- [ ] **BLOCKER before Step 4.1 (counter sale):** run the Phase 0 user sessions ([docs/guides/usability-test-plan.md](guides/usability-test-plan.md)) and add the findings to this backlog, by 5 Feb 2027

- [ ] Terminals in the back office and the POS, needed before Step 4.1:
  - Back office: list a premises' terminals; register one, showing its single-use enrolment code; revoke with a reason (Owner, or the GM of that premises). The API has register and revoke but no list.
  - POS: an enrolment screen that generates the device key and exchanges the code.
  - Found at the Phase 1 gate: enrolment and revocation work and are tested, but only through the API.
- [ ] POS screen: premises/register gate, eligibility badges before stock, FEFO, UoM, discounts, receipts printed through the print agent (AC-08, AC-17)
- [ ] Prescriptions: capture → PIC review with verified credential → dispensing record with batch and rule version; refusal path **[Make Prompt 5]**
- [ ] Sales history with payment status and fiscal status columns; returns to quarantine with refund separate **[Make Prompt 6]** (AC-25, AC-26)
- [ ] Split tender: cash plus typed mobile-money references that stay Unverified; manager marks a tender manually reconciled with a reason; shift totals keep them apart (AC-25) **[Make Prompt 9 §1]**
- [ ] Shifts: opening float, close and count, variance review

## Phase 5 — Offline POS & sync (1 Mar – 31 Mar 2027) · Gate G3

- [ ] Catalogue/price/rule cache with age policy; restricted items blocked when stale (AC-21)
- [ ] Sync loop with backoff, Sync Centre screen, conflict review queue (AC-22, AC-23)
- [ ] Rate-limit `POST /v1/sync/events` per terminal (security review of Step 1.3; batches carry up to 500 events)
- [ ] Server replay re-checks eligibility, batch and stock; negative projections raised as exceptions (§7.4)
- [ ] Offline login tokens, revocation on reconnect (AC-20)
- [ ] Playwright: browser restart, power cut mid-checkout, 72 h offline, 2,000-event backlog (AC-19, AC-24)

## Phase 6 — Hardening & migration (1 Apr – 14 May 2027; pilot go-live 17 May 2027)

- [ ] **BLOCKER before Step 6.4 (migration tooling):** put the current system's exports in `migration-samples/` (gitignored) and write `docs/guides/migration-findings.md` (Phase 0 step 0.4), by 1 Apr 2027

- [ ] External penetration test (book by 1 Mar 2027 to start by 19 Apr); privacy review (AC-28)
- [ ] Backup and restore drill within RPO/RTO (AC-29)
- [ ] Load test against the V2.1 targets
- [ ] Migration dry run per pilot branch; SOPs (including broken-terminal recovery and manual mobile-money reconciliation) and training in Kiswahili
- [ ] Fiscal arrangement in place for pilot counters (EFD per ADR 0007, unless replaced)
- [ ] PDPC data-controller registration done, by 30 Apr 2027 (ADR 0010)

## Release 2 — after pilot go-live (17 May – 3 Sep 2027)

- [ ] Wholesale premises, customers with verification, quotations, credit limits, invoices, partial payments, ageing **[Make Prompt 9 §4]**
- [ ] Snippe mobile-money collection behind a payment-provider adapter (USSD push, signed webhooks, status fallback, pg-boss queue) (ADR 0009; moved from Phase 4 on 7 Dec 2026)
- [ ] Snippe settlement reconciliation (daily match, fees, mismatch review queue)
- [ ] Supplier invoices, 3-way match, payables (V2.1 §5; moved from Phase 3 on 7 Dec 2026)
- [ ] Labels with expiry and per-batch internal codes, reprint audit, ZPL through the print agent **[Make Prompt 9 §3]** (moved from Phase 3 on 7 Dec 2026)
- [ ] Recover queued events from a revoked or broken terminal: manager-approved export/upload path (moved from Phase 5 on 7 Dec 2026)
- [ ] TRA VFD integration through the approved supplier; fiscal states and credit notes
- [ ] Accounting journal export; replenishment suggestions; owner dashboards with scope and freshness on every KPI (AC-30)

## Prototype polish not carried over

Layout and copy items from Make Prompt 9 §6–7 (promo card, table overflow, repeated disclaimers) apply to the prototype only. The production UI is designed fresh with the same intent: short counter copy, responsive tables, no marketing in staff views.
