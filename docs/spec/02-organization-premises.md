# Organization Premises

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 4. Organization, premises and location topology

     Entity                            Meaning

     Organization / tenant             Commercial account and data boundary.

     Legal entity                      Registered company/proprietor and statutory identifiers; one tenant may contain more than one.

     Premises / branch                 Regulated physical outlet with category and its own approvals.

     Warehouse / receiving hub         Stockholding/distribution location; authorization must match actual activities.

     Stock location                    Physical/logical position such as main store, dispensary, quarantine or cold room.

     POS terminal / register           Device and cash drawer assigned to a premises.

 4.1 Location hierarchy
 Organization → Legal Entity → Premises / Authorized Warehouse → Stock Location → POS Terminal / Register. Stock,
 sales, professional assignments and licence records are scoped to the appropriate level. “All Locations” is an aggregation
 view, not a physical inventory location.

 4.2 Branch context switcher
  • Owner and authorized General Manager may view consolidated metrics and switch to an assigned premises.

  • Every inventory, dispensing, cash or fiscal action carries explicit premises and stock-location context.

  • Users cannot switch into premises for which they lack access or professional authorization.

 4.3 Premises onboarding
 Create premises; choose category; capture licence evidence and status; assign superintendent; assign staff/scopes;
 activate catalogue assortment; configure prices; set stock locations; register POS terminal; test printer/scanner; and
 complete professional sign-off before enabling live sales.
