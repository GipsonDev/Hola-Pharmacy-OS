# 0010 — Hosting and data residency

Status: Accepted, 2 Dec 2026

## Decision

- **Production** runs in a data centre in Tanzania. Its database, backups and logs stay in Tanzania.
- **Development and staging** may run elsewhere, on the condition that they never hold real patient data. They use fictional or anonymised data only.
- Hola registers with the **PDPC** (Personal Data Protection Commission) as a data controller **before the pilot**.

## Reason

Prescription and dispensing records are health data. Keeping production data in Tanzania avoids needing a PDPC cross-border transfer permit for it.

## Rules out

- Production on a regional or global cloud region outside Tanzania.
- Copying production data, or production backups, into development or staging, including for debugging.
- Third-party services that would receive patient data outside Tanzania (for example error tracking or log hosting) unless reviewed against this ADR first.

## Consequences

- Backups must also be stored in Tanzania, and still meet the RPO/RTO target (V2.1 §14: 15 minutes / 4 hours).
- Test data for staging must be generated, not exported from production.

## Open

- [ ] Choose the Tanzanian data centre or provider
- [ ] PDPC registration: owner and target date (must be before pilot go-live, 17 May 2027; target 30 Apr 2027, re-planned 7 Dec 2026)
