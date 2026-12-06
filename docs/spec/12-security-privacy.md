# Security Privacy

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 14. Security, privacy and business continuity

 14.1 Security baseline
  • TLS in transit; encryption at rest for databases, backups and sensitive documents.

  • Strong password hashing, MFA for privileged accounts, session expiry/revocation and least privilege.

  • Premises-level isolation, device registration, lost-terminal revocation and local data minimization.

  • Input validation, secure cookies, CSRF protection where applicable, rate limits, secrets management and dependency
     patching.

  • Periodic vulnerability assessment and penetration testing.

 14.2 Personal data protection
 Customer identity, prescription details, medication/health information, staff records and financial transactions may contain
 personal or sensitive personal data. Assess controller/processor roles, lawful basis, notices, minimization, access rights,
 retention, safeguards, incident response, processor contracts and cross-border transfer requirements under applicable law.

 Provide configurable retention, access/export/correction workflows and audit logs. Avoid collecting patient identity where it
 is not needed for the business or applicable professional record.

 14.3 Audit
 Record actor, role, organization, premises, terminal, action, target entity, timestamp, reason, correlation ID and relevant
 before/after values or hashes. Protect logs from ordinary user alteration. Never log passwords, payment secrets or
 unnecessary health details.

 As built (Phase 1 Step 1.7, decided 6 Dec 2026; migration 0017). Every change made through the API appends a record to
 its organization's hash chain in the same transaction: actor, acting role, premises, terminal, action, entity, reason,
 request id as correlation id, server time, and keyed hashes of the before/after states (never the states themselves).
 Each record's hash is an HMAC under a server key the database does not hold, so someone who can write to the database
 but lacks the key cannot rewrite the chain and recompute it; the table refuses updates, deletes, truncation and unkeyed
 records. Verification reports the first break (an edited, removed, reordered or forged record, a plain-hash record, a
 record under an unknown key) and compares the chain with recorded checkpoints, so records removed from the end are
 caught; the verify command prints each chain head to keep outside the database. Plain-hash records (from before the
 chain was keyed) are accepted only by a development database that allows them explicitly; production refuses that
 setting. An Owner or System Administrator reads the whole organization's log, exports it as CSV and verifies it; a
 General Manager reads their premises' events. In the export a cell starting with = + - @, a tab or a carriage return
 is prefixed with ' so a spreadsheet never runs it (a reason starting with "-" shows as '-…). Reading by others is refused; exports and verifications are themselves recorded.
 Sign-in and terminal events are in the structured log, not yet the chain. Reason codes come with the actions that need
 them (price override, write-off, refund).

 14.4 Backup and recovery
     Control                           Requirement

     Database backup                   Automated encrypted backups with retention and restore test.

     Point-in-time recovery            Enable where supported and appropriate.

     Evidence storage                  Versioned/protected document storage.

     RPO/RTO                           Client approves recovery point/time objectives.

     Restore drill                     Recover database, evidence and configuration.

     Terminal loss                     Revoke device, assess pending events, recover centrally and re-enrol replacement.

 14.5 Continuity
 Document procedures for prolonged power/internet loss, fiscal device failure, printer failure, terminal replacement, payment
 outage and medicine recall. Staff must know what can continue, what must pause and how records are reconciled.
