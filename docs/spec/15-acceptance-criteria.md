# Acceptance Criteria

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 17. Acceptance criteria and test scenarios

 These are release gates for ADDO, retail and wholesale test premises. Medicine-rule cases must be reviewed by the
 client's qualified professional.

     ID        Area                   Acceptance test

     AC-01     Tenant isolation       Organization A cannot read or mutate Organization B through UI, API, exports or guessed IDs.

     AC-02     Premises scope         Cashier at A cannot transact at B by changing request payload.

     AC-03     Licence gate           Expired/suspended/unverified required licence prevents activation for regulated live operations.

     AC-04     Credential scope       Cashier cannot approve restricted dispensing; expired/unverified credential blocks dependent
                                      actions.

     AC-05     Rule version           Active classification evaluated by premises/effective date; historic sale retains applied version.

     AC-06     ADDO restriction       Medicine outside approved ADDO ruleset cannot be sold from ADDO even if in master catalogue.

     AC-07     Batch eligibility      Expired, recalled, quarantined or damaged batch excluded from sale and FEFO.

     AC-08     FEFO                   Earliest valid expiry suggested; manual override audited and permission-checked.

     AC-09     UoM                    Box/strip/tablet conversion deducts correct base units and preserves batch.

     AC-10     Goods receipt          Draft receipt has no stock effect; posted receipt adds verified quantities only.

     AC-11     Transfer dispatch      Source available stock decreases; transit increases; destination stock unchanged.

     AC-12     Partial transfer       Accepted quantity posts; shortage/damage remains open.

     AC-13     Transfer completion    Cannot complete until all quantities are resolved.

     AC-14     Ledger                 Posted movement cannot be edited/deleted; correction uses linked reversal.

     AC-15     Recall                 Affected batches located and blocked across premises with resolution workflow.

     AC-16     Cold chain             Out-of-range reading creates excursion and quarantine pending decision.

     AC-17     POS commit             Sale posts correct tender, batch, cashier, terminal, premises and time exactly once.

     AC-18     Duplicate replay       Same event submitted twice creates one business transaction.

     AC-19     Offline durability     Committed local sale survives refresh/restart and appears in Sync Centre.

     AC-20     Offline permission     Offline mode cannot change roles, classification, prices or premises permission.

     AC-21     Stale rule             Restricted sale blocked when cached rule/authorization exceeds approved age.

     AC-22     Concurrent sales       Two terminals selling last units create explicit reconciliation exception, not blind overwrite.

     AC-23     Sequence gap           Missing local sequence detected and surfaced as action required.

     AC-24     Power interruption     Checkout recovers to one committed event or recoverable draft, never partial/duplicate posting.

     AC-25     Payment verification   Manual mobile-money reference does not confirm payment without verification.

     AC-26     Fiscal status          Ordinary receipt distinct from fiscal; pending/failed visible; no false fiscal reference.

     AC-27     Audit                  Price override, write-off, refund, suspension and rule change record actor/reason/time.

     AC-28     Privacy                Users see only required personal/prescription data; logs/exports avoid unnecessary sensitive data.

     AC-29     Backup restore         Documented restore recovers database and evidence within approved RPO/RTO.

     AC-30     Reporting              Branch and consolidated reports reconcile to posted records and disclose freshness/filters.

 17.1 Performance and UAT
  • Agree targets for users, branches, terminals, catalogue size, transaction throughput, POS latency and sync backlog.

  • Load-test peak checkout, barcode search, reports and backlog replay; test low bandwidth, latency, packet loss and
    prolonged offline.

  • Test actual browser/OS, Android/iOS camera, scanner and printer combinations.

  • UAT includes Owner, GM, Superintendent/Pharmacist-in-Charge, PharmTech/inventory and Cashier; each signs workflows
    within their responsibility.
