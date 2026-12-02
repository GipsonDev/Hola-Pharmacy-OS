# 0013 — Performance targets

Status: Accepted, 2 Dec 2026

## Decision

The non-functional targets in V2.1 §14 are accepted as written:

| Measure | Target |
| --- | --- |
| Scan to cart line on the counter device | < 300 ms |
| Checkout commit, online or offline | < 1 s |
| Catalogue held on each terminal | 25,000 packs |
| Offline operation without loss | 72 hours, 2,000 sales per terminal |
| Sync of a 2,000-event backlog | < 10 minutes on 3G |
| Central availability, trading hours | 99.5% |
| Backup RPO / RTO | 15 minutes / 4 hours |
| Concurrent terminals at launch | 50, scaling to 300 |

They are validated by load and device tests in **Phase 6**.

## Reason

These were agreed in the V2.0 review as reasonable for the pilot and the first rollout. Measuring them needs the real system, which only exists in Phase 6.

## Rules out

- Changing targets mid-build to fit what was built. A target that cannot be met is changed by a new ADR, with the reason.

## Consequences

- Earlier phases should not make choices that obviously break a target (for example loading the whole catalogue per scan).
- The hardware test (step 0.2) gives a first reading of scan speed on real devices.
