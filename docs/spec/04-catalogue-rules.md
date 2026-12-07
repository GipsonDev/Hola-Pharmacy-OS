# Catalogue Rules

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 6. Product catalogue and regulatory formulary

 6.1 Central master catalogue
 Store generic/INN name, brand, strength, dosage form, route, pack description, manufacturer/marketing authorization
 holder, registration reference where available, product category, manufacturer barcode/GTIN and storage requirements.

 6.2 Branch assortment
 A product is saleable only when active in the master catalogue, activated for the premises, permitted by the current ruleset,
 and has eligible batch stock and price. A filtered template is a setup aid, not legal approval.

 6.3 Product and pack identity
  • Master product describes the medicine/product; product pack describes the sale unit and conversion.

  • Preserve manufacturer GTIN/EAN exactly; never overwrite with internal barcode.

  • Internal barcode is a company identifier and must not be represented as GS1-issued.

 6.4 Unit-of-measure conversion
 Store base stock unit and explicit conversion factors. Example: 1 box = 10 strips; 1 strip = 10 tablets; 1 box = 100 tablets.
 Conversion factors are configurable and effective-dated. Fractional quantities are allowed only where physically and legally
 meaningful. Pack-break policy must preserve batch traceability.

 6.5 Product lifecycle
 Draft → reviewed → approved → active → suspended/withdrawn. Branch custom products remain drafts until central
 review. Catalogue edits must not silently rewrite historic transaction descriptions or units.

## As built (Phase 2 Step 2.1, decided 7 Dec 2026)

- **Who:** the Owner or a pharmacist approver (a Superintendent / PIC with a verified, unexpired Pharmacist credential, [ADR 0012](../decisions/0012-catalogue-data-steward.md)) creates and edits products. One pharmacist reviews and approves, as two recorded steps. Only the Owner makes an Approved product Active. The Owner or a pharmacist suspends or withdraws, with a reason; a pharmacist's suspension is lifted only by a pharmacist, the Owner's only by the Owner. Every staff member reads the catalogue. Withdrawn is final.
- **Moves:** Draft → Reviewed → Approved → Active ⇄ Suspended; Reviewed → Draft (sent back); any state → Withdrawn. A review or approval names the product revision its maker saw; a product changed since is refused.
- **Freeze:** from Approved on, the generic name, strength, dosage form, route, base unit, manufacturer, registration reference, category and every pack factor are fixed (enforced in the database, migration 0019). After approval only a pharmacist approver changes anything else (brand, storage, a pack's label or GTIN, adding or retiring a pack), audited; the Owner no longer edits an approved product (tightened by the compliance review of Step 2.1: a label or barcode decides what is received and sold). A changed factor means retiring the pack and adding a new one; a clinical or regulatory correction means withdrawing the product and creating a new one. Any change to a Reviewed product or its packs sends it back to Draft; an edit that changes nothing does not move the revision on.
- **Demo products** (the demo seed) can be reviewed but are never approved, so they are never Active or sold (enforced in the database).
- **Same person reviews and approves** during the pilot (one pharmacist, two recorded steps). Accepted for the pilot and flagged: once a deputy steward is named, approval should need a different pharmacist ([ADR 0012](../decisions/0012-catalogue-data-steward.md)).
- **Packs (§6.4, AC-09):** factors are whole base units; exactly one pack is the base unit (factor 1); no two packs have the same size; each pack holds a whole number of the next smaller one (box of 10 strips of 10 tablets), so breaking a pack gives whole units of the same batch. Fractional base units are not used: choose a base unit small enough (tablet, ml, g). Packs are retired, never deleted.
- **Identity (§6.3):** a GTIN is stored exactly as supplied (8, 12, 13 or 14 digits with a valid check digit) and identifies one pack in use within the organization. The internal code is generated (`P000123-BOX`) and is never all digits, so it cannot be taken for a GTIN.
- **Sellable:** only an Active product passes `productEligibility`; the rule version, assortment, price and batch checks come after (Steps 2.2–2.5).
