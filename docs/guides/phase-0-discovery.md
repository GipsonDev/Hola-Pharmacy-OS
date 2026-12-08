# Phase 0 — Discovery & decisions

**Goal:** answer the questions that would be expensive to get wrong later. Mostly your work, not code. Claude Code helps you record decisions and prepare data.

**Gate G1:** all decisions below recorded in `docs/decisions/`, hardware results recorded, prototype tested with users, migration size known.

## Before you start

- Local setup done and `pnpm check` passes ([00-local-setup.md](00-local-setup.md)).

## Step 0.1 — Record the open decisions

Decide each with the person who owns it, then let Claude write them down.

| Decision | Who decides |
| --- | --- |
| Pilot premises (one retail, one ADDO, warehouse yes/no) | You + superintendent |
| TRA VFD supplier, or keep EFD at pilot counters | You + tax adviser |
| Medicine VAT treatment and tax-line rounding | Tax adviser |
| Payment aggregator (Selcom, AzamPay, ClickPesa, Pesapal…) | You |
| Hosting region (Tanzania DC or regional cloud) | You + data protection adviser |
| Accounting package for the journal export | You + accountant |
| Catalogue data steward (pharmacist) | You + superintendent |
| Performance targets (V2.1 §14) | You |

```text
I've made these Phase 0 decisions: <paste your list, one line each with the reason>.
For each, write an ADR in docs/decisions/ (next free number), update
docs/spec/20-v2.1-additions.md where it marks "Decision needed", and list any
decision still open. Don't change code.
```

**You check:** each ADR states the decision, the reason, and what it rules out.

## Step 0.2 — Hardware bake-off

Buy or borrow: two scanner models, one 80 mm receipt printer, one 50 × 25 mm label printer, a cash drawer, two counter devices (a Windows PC and an Android tablet).

```text
Help me test counter hardware with the print agent in apps/print-agent.
1. Write a short test script (docs/guides/hardware-test.md) I can follow:
   scanner input speed into a browser text field, ESC/POS test receipt,
   ZPL test label with batch and expiry, cash drawer kick, PWA install and
   persistent storage check on each device.
2. Add a minimal ESC/POS receipt and ZPL label sample under apps/print-agent/samples/
   that I can send with curl.
Don't change the agent's behaviour unless a test needs it.
```

**You check:** run every test on each device; ask Claude to record results as an ADR ("0005-counter-hardware").

## Step 0.3 — Prototype tests with users

Use the Figma Make prototype (as of Prompt 4). Sit with three cashiers and the superintendent pharmacist.

```text
Write a 30-minute usability test plan for the Hola POS prototype with tasks for a
cashier (cash sale, blocked premises, restricted medicine) and for the pharmacist
(credential check, rule review). Include what to observe and 5 follow-up questions.
Save it as docs/guides/usability-test-plan.md.
```

**You check:** after the sessions, give Claude your notes and ask it to add findings to `docs/backlog.md` under the right phase.

## Step 0.4 — Size the data migration

Export current products, stock (with batch and expiry if you have it), suppliers and customer balances from your current system to CSV.

```text
I've put exports in ./migration-samples/ (not committed). Profile them: row counts,
missing batch/expiry, duplicate products, unit/pack inconsistencies, suspicious
prices. Write docs/guides/migration-findings.md with numbers and a cleanup list.
Don't commit the data files; add migration-samples/ to .gitignore.
```

**You check:** the cleanup list is realistic; nothing with real customer data got committed.

## Gate G1 checklist

- [ ] All decisions in Step 0.1 have ADRs (or are explicitly deferred with a date)
- [ ] Hardware ADR recorded; fallback (Tauri) needed: yes/no
- [ ] Usability findings in the backlog
- [ ] Migration findings written
- [ ] Re-read `docs/spec/20-v2.1-additions.md`: no "Decision needed" left that blocks Phase 1

## Gate G1 status (2 Dec 2026)

Phase 0 is closed with deferrals so Phase 1 can start. Each deferred step is a blocker at the top of the phase that needs it in `docs/backlog.md`.

| Step | Status | Must be done before |
| --- | --- | --- |
| 0.1 Decisions | Done: ADRs 0006–0013 ([PR #5](https://github.com/GipsonDev/Hola-Pharmacy-OS/pull/5)). VAT (0008) and fiscal (0007) are provisional with review dates. The only "Decision needed" left in the V2.1 additions is the tax-line rounding rule, which does not block Phase 1. | — |
| 0.2 Hardware tests | Deferred. Script and samples ready ([hardware-test.md](hardware-test.md)); ADR 0005 written after the tests. | Phase 4, Step 4.1 (counter sale), by 5 Feb 2027 (labels moved to Release 2 on 7 Dec 2026) |
| 0.3 User sessions | Deferred. Plan ready ([usability-test-plan.md](usability-test-plan.md)). | Phase 4, Step 4.1 (counter sale) |
| 0.4 Migration data | Deferred. `migration-samples/` is gitignored and ready for the exports. | Phase 6, Step 6.4 (migration tooling) |
