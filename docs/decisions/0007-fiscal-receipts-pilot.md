# 0007 — Fiscal receipts at the pilot

Status: Provisional, 2 Dec 2026 · review by 31 Mar 2027

## Decision

- Pilot counters keep their existing EFD (electronic fiscal device) for TRA fiscal receipts.
- A TRA-approved VFD supplier is chosen by **31 Mar 2027**, after reviewing the API documentation of two or three suppliers.
- VFD integration stays in Release 2 (behind an adapter, per spec §10.3).

## Reason

No VFD supplier has been assessed yet, so committing to one now would be a guess. The existing EFDs already meet the fiscal obligation at the pilot counters (V2.1 §2).

## Rules out

- Hola issuing TRA fiscal receipts in Release 1. Hola receipts at the pilot are ordinary receipts and must say so; they never carry a fiscal number (non-negotiable 10, AC-26).
- Choosing a VFD supplier on price or sales material alone, without reading its API documentation.

## Why provisional

The supplier is not chosen. If TRA requires single-entry fiscal receipts at the pilot (one entry produces both the sale and the fiscal receipt), VFD integration moves into Release 1 and this ADR is replaced.

## To confirm by 31 Mar 2027

- [ ] API documentation from 2–3 TRA-approved VFD suppliers reviewed
- [ ] Supplier chosen and recorded in a new ADR that supersedes this one
- [ ] Confirmed with the tax adviser whether double entry (Hola + EFD) is acceptable at the pilot
