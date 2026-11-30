# Deployment Governance

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 18. Deployment and governance

 18.1 Pilot
 Pilot representative premises: one ADDO, one retail pharmacy and one wholesale operation if included in client scope.
 Include a separate warehouse only after its authorization and operational role are confirmed.

 18.2 Go-live checklist
  • Legal entity, premises and licence evidence verified.

  • Superintendent and professional credentials verified and assigned.

  • Medicine ruleset reviewed and approved.

  • Opening stock, batches and expiry reconciled.

  • Supplier/customer opening balances validated.

  • POS terminals, scanners, printers and cash drawers tested.

  • Offline permissions and terminal revocation tested.

  • Fiscal/payment status accurately displayed.

  • Users trained; SOPs and escalation contacts available.

  • Backup, monitoring, support and incident response active.

 18.3 Accountability
     Area                                                   Accountable party

     Commercial settings, branches and users                Business Owner / delegated GM

     Professional scopes, dispensing and medicine rules     Designated Superintendent / qualified professional

     Legal validity and regulatory interpretation           Relevant authority and client's qualified adviser

     Application, infrastructure and data security          Software provider / technical administrator

     Fiscal arrangement                                     Taxpayer and authorized fiscal provider, as applicable

     Payment integration                                    Merchant account owner and payment provider

## 19. Risks and validation gates

     Risk / decision                          Required resolution

     Premises/warehouse authorization         Confirm licences and permitted activities for each selling and stockholding location.

     Medicine master source                   Identify authoritative source, update frequency, reviewer and correction process.

     ADDO/outlet rules                        Obtain qualified professional approval of exact ruleset and source.

     Professional designations                Confirm credentials, registrations and task scope per staff member/premises.

     Controlled medicines                     Approve prescription, storage, registers and audit workflow with qualified
                                              professional/adviser.

     Fiscal integration                       Obtain TRA/provider confirmation for taxpayer-specific route, certification and tests.

     Payment providers                        Select providers, merchant accounts and callback/settlement/refund process.

     Offline limits                           Set transaction limits, cache age, credential expiry and restricted medicine policy.

     Hosting/cross-border data                Assess PDPA obligations, processor contracts, data transfer and backup region.

     Hardware support                         Test exact scanner, printer, operating system and browser combinations.

     Zanzibar expansion                       Separate jurisdiction-specific legal and operational assessment.

 Mandatory sign-offs
  • Business Owner: commercial workflows, branch topology, pricing and finance.

  • Qualified Superintendent/Pharmacist-in-Charge: medicine classification, professional permissions and dispensing controls.

  • Legal/regulatory adviser: premises and medicine compliance assumptions.

  • TRA/authorized fiscal provider: fiscal arrangement and operational procedure.

  • Data protection adviser: privacy, processor and cross-border processing.

  • Technical lead: security, offline architecture, backup, test coverage and production readiness.

 V2.0 is a proposed engineering baseline, not a declaration of legal compliance or production readiness. Live activation
 depends on the sign-offs and acceptance gates above.
