# Regulatory

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 3. Regulatory and professional framework

 The software supports compliance operations; it does not replace regulator decisions or qualified professional judgment.
 Rules must be configurable, versioned and linked to the source and effective date used for approval.

     Regulatory domain                            System implication

     TMDA medicine registration, scheduling       Store medicine identity and regulatory status separately from commercial product data; retain
     and controls                                 schedule, restrictions, source and effective dates.

     Pharmacy Council premises and                Track registration, outlet type, superintendent, inspections, certificates and renewal evidence
     practice                                     per premises.

     ADDO standards and permitted                 Maintain a separate ADDO ruleset; do not treat an ADDO as a general retail pharmacy.
     medicine list

     Controlled medicines and prescriptions       Apply stronger authorization, prescription, quantity, records, storage and audit controls as
                                                  professionally approved.

     Storage, distribution, recall and disposal   Support batch traceability, quarantine, temperature logs where required, recall tasks and
                                                  disposal evidence.

     TRA fiscal requirements                      Use modular fiscal adapter; distinguish ordinary receipt from confirmed fiscal receipt.

     Personal data protection                     Protect identifiable customer, prescription, employee and transaction data; document
                                                  controller/processor responsibilities.

 3.1 Premises-specific compliance register
 A company-level profile is insufficient. Each operating premises must have its own record containing:

  • Premises name, physical address, region/district and operating status.

  • Premises category and permitted business activities.

  • Pharmacy Council registration / ADDO accreditation details as applicable.

  • TMDA authorizations or other permissions relevant to actual activities.

  • Licence number/type, issue/expiry dates, authority, evidence and verification status.

  • Named superintendent / pharmacist-in-charge and effective assignment dates.

  • Inspection history, corrective actions, restrictions and renewal reminders.

  • Official authority links; no claim of statutory submission unless an approved integration exists.

 As built (Phase 1 Step 1.6, decided 6 Dec 2026; migrations 0014–0016). Premises activation (AC-03):
  • Licence evidence is uploaded by the Owner or the premises' General Manager; the licence then waits for verification.
    New evidence sends a verified licence back to verification and stops selling.
  • The licence is verified by a credential verifier (a Superintendent / PIC with a valid Pharmacist credential), never by
    the premises' own named PIC. The verifier confirms the number, expiry and evidence they saw; if any changed meanwhile,
    the verification is refused. The Owner or a verifier may suspend a licence, with a reason; selling stops at once.
  • The Owner names the PIC: a user holding the Superintendent / PIC role at the premises. Naming a new PIC stops selling;
    naming the person who verified the licence sends the licence back to verification. The PIC must stay in post: once
    their role there ends or they are suspended, the gate refuses sales (counter and sync replay) and selling cannot be
    switched on until another PIC is named. Sync replay checks the PIC as they are when the sale is replayed, not when
    it happened: offline sales made before a suspension but replayed after it go to review (fails safe).
  • The premises gate needs the named PIC to hold a valid credential at that premises: a Pharmacist for retail and wholesale;
    for an ADDO, an ADDO Dispenser or higher (pending the superintendent pharmacist's confirmation).
  • Selling is switched on by the Owner or the premises' General Manager only when the premises is active, the licence is
    verified and in date, and the PIC is named and holds that credential; otherwise it is refused with the reasons. Either
    may switch it off, with a reason. The database refuses selling at a premises that is not ready.
  • Compliance Register: obligations (licence renewal, inspection, credential renewal, other) with a due date, kept by the
    Owner or the premises' GM or PIC, completed once; reminders appear for the licence and each valid credential at the premises expiring within 90 days.
  Address, issue date, authority, registration and TMDA details, assignment dates and corrective actions are not yet recorded.

 3.2 Medicine scheduling and restrictions
 Do not use one boolean such as addo_allowed as the authoritative control. Model a versioned classification with medicine
 schedule/category, human/veterinary scope, prescription requirement, controlled status, permitted outlet categories, supply
 restrictions, storage requirements, recordkeeping flags, effective dates, source reference and approval status.

 A medicine's TMDA registration status alone does not prove that every outlet type or every staff member may sell or
 dispense it.

 3.3 Professional credentials and superintendent
 Separate application role from regulated designation. Store credential designation, registration/enlistment number, issuing
 authority, status, expiry/retention status where relevant, verification date, evidence and premises assignment. Cashier role
 is not dispensing authority. A user labelled PharmTech still requires verified designation and an approved scope
 configuration.

 Record superintendent / pharmacist-in-charge assignment, effective dates, cover arrangements, professional approvals and
 unresolved exceptions. Commercial ownership and professional accountability are distinct.

 As built (Phase 1 Step 1.5, decided 6 Dec 2026; migration 0012):
  • Designations: Pharmacist, Pharmaceutical Technologist, Pharmaceutical Assistant, ADDO Dispenser (pending confirmation
    by the superintendent pharmacist).
  • A credential is recorded Pending verification by its holder, an Owner or a General Manager of its premises, with
    evidence (PDF, JPEG or PNG, at most 10 MB). It is verified by a Superintendent / PIC who holds a valid Pharmacist
    credential, never by its holder; the Owner verifies only while the organization has no such verifier (the first one).
    A Verified credential records its verifier, the time and the evidence.
  • The verifier confirms exactly the details and evidence they checked; a credential changed since is refused.
  • Valid = Verified and before its expiry day (Dar es Salaam business day, also in the premises gate). Changing any
    detail sends it back to verification; a Verified credential is edited only by its holder (an Owner or GM suspends
    it instead). A suspension (by an Owner or a verifier) is final: a new credential is recorded instead.
  • Restricted dispensing needs the Superintendent / PIC role at the premises AND a valid Pharmacist credential held at
    that premises (AC-04). A Cashier, Owner or General Manager never qualifies by role.
  • Credentials and evidence are visible to the holder, Owners, the General Manager and Superintendent / PIC of the
    premises, and verifiers; each viewing of evidence is audited. Uploads: 50 per person per business day.

 3.4 Regulatory change management
  • Maintain source register, issuing authority, publication/effective date and last-checked date.

  • Ruleset changes require professional review, test evidence and approval before activation.

  • Historic transactions retain the rule version applied at the time.

  • Provide emergency suspension for medicine, batch, supplier or premises with reason and audit trail.
