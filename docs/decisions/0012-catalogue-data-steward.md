# 0012 — Catalogue data steward

Status: Accepted, 2 Dec 2026

## Decision

**Faidon Kihombo**, superintendent pharmacist of the Dar es Salaam branch, is the catalogue data steward. The steward owns the master catalogue (V2.1 §9) and reviews and approves:

- master products and packs, seeded from the TMDA product register and supplier lists,
- medicine classifications and the ADDO rule set,
- branch custom products before they leave draft (catalogue lifecycle, spec §6.5).

## Reason

V2.1 §9 requires a named pharmacist to own the catalogue. Medicine rules must be reviewed by a qualified professional (spec §17), not by the developer.

## Rules out

- Medicine classifications or ADDO lists becoming active without the steward's approval. Until then, seed data stays labelled as fictional demo data (CLAUDE.md working rules).
- Branch staff approving their own custom products.

## Consequences

- In the system, rule-version approval needs a user whose pharmacist credential is verified (non-negotiable 6). The steward's credential must be recorded and verified before the first rule version is approved.

## Amendment, 8 Dec 2026 (Step 2.1)

- In the system, catalogue review and approval are open to the steward **or any pharmacist approver** (a Superintendent or PIC with a verified, unexpired Pharmacist credential) until the deputy rule below is set. Products are created by the Owner or such a pharmacist; branch staff without a credential cannot create or approve.
- During the pilot one pharmacist may review and approve the same product, as two recorded steps. This is accepted for the pilot and flagged: the catalogue screens show when the same person did both, and once a deputy exists approval should need a different pharmacist.

## Open

- [ ] Name a deputy for when the steward is unavailable, so rule approvals do not stall
