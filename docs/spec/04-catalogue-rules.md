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
- **Sellable:** only an Active product passes `productEligibility`; then the rule version in force (Step 2.2, below); assortment, price and batch checks come after (Steps 2.3–2.5).

## As built (Phase 2 Step 2.2, decided 8 Dec 2026)

- **Rule version (§3.2):** per product: the premises types that may sell it (Retail Pharmacy, ADDO, Wholesale Pharmacy), prescription required, controlled, the source reference, issuing authority and the day the source was last checked, effective from and (optionally) the first day it no longer applies. Version numbers are given per product by the database (migration 0020). Versions are never deleted.
- **Who:** the Owner or a pharmacist approver drafts and submits (Draft → Pending review); only a pharmacist approver approves, never the Owner. During the pilot the approver may be the person who submitted it (flagged on screen, [ADR 0012](../decisions/0012-catalogue-data-steward.md)). A version under review is sent back to Draft with a reason. The Owner or a pharmacist suspends an approved version, with a reason. Every move names the revision its maker saw.
- **Fixed:** only a Draft changes. An approved version is never edited; Suspended is final for that version.
- **Which version applies:** on a business day (Africa/Dar_es_Salaam), the highest version, approved or suspended, whose dates cover it (`ruleVersionInForce`). If that one is suspended the product is not sellable anywhere until a new version is approved: an older version never comes back by itself. Drafts and versions under review never apply.
- **No back-dating:** a version is submitted and approved only with a start of today or later, so history is never rewritten; a sale records the version it used (AC-05). `GET /v1/catalogue/eligibility` answers for a product at a premises now and names that version (`ruleVersionId`); sale lines will store it (Phase 4).
- **AC-06:** a premises type not listed is refused (`notPermittedAtOutlet`, naming the version), whatever the stock.
- **Controlled medicines** always need a pharmacist (`controlledRequiresPharmacist`) and are blocked offline, whatever the prescription flag. Once a suspended version has taken effect, no lower version applies again, even after its end date. An approval that would cancel an approved version scheduled to start later is refused: suspend that one first. A version under review or approved names its source authority and the day the source was last checked (§3.4) (compliance and security reviews of Step 2.2).
- **Screens (PR B):** the product page has a "Sale rules" section: the version in force today (or why nothing sells), each current version with what it says, who drafted, submitted, approved and suspended it and when, and the actions the API allows. Earlier versions fold away. A new version is filled in from the latest one and starts today. The approval attestation repeats what the pharmacist confirms (premises types, prescription, controlled status, dates, source, authority, date checked); approving one's own submission is warned beforehand and flagged afterwards; an approval that would cancel a scheduled version is explained and not offered. Moves and edits name the revision the user saw.
- **Demo:** a demo product's version carries the demo label and is never approved. The demo seed adds one, submitted for review, "Fictional demo — pharmacist to confirm".

## As built (Phase 2 Step 2.3, decided 8 Dec 2026)

- **Assortment (§6.2):** a premises stocks a product when it has an active assortment row (`premises_assortments`, migration 0021). A product a premises does not stock is never sold there: `productEligibility` answers `notInAssortment` right after the catalogue lifecycle check. Rows are never deleted; the product is stopped (inactive) instead. Optional stock levels in base units, whole and ordered: minimum ≤ reorder point < maximum (`assortmentProblems`), for replenishment (V2.1 §7).
- **Prices (V2.1 §3):** each pack has its own price in whole TZS (1 to 1 000 000 000); a price is never derived from another pack, so a pack without a price is not sold. An organization price applies at every premises; a premises price overrides it there until an entry sends that premises back to the organization price. Price entries (`price_entries`) are never changed or deleted: a new entry starts today or later, the latest start on or before a day applies, and for the same start the newest entry wins (a same-day correction; `resolvePrice`). An entry may be cancelled only before it starts. `GET /v1/catalogue/eligibility` also answers whether the premises stocks the product and today's price of each pack.
- **Who:** the Owner anywhere, and a General Manager at their own premises, manage the assortment and that premises' prices; organization prices are the Owner's. Every signed-in staff member reads the assortment and prices of the premises they may use and the organization prices. Nothing here changes offline (AC-20).
- **Tax codes ([ADR 0008](../decisions/0008-vat-tax-codes.md)):** every product carries a TRA tax code (A–E). A new product gets the provisional code of its category: D (exempt) for Medicine and Medical supply, A (18%) for Cosmetic and Other (medical supplies as D is part of the provisional assumption). Only the Owner changes a code or marks it confirmed (after the tax adviser); a changed code says again whether it is confirmed. Sales will record the code they used (Phase 4); the rounding rule is still open.
- **Screens (Step 2.3 PR B):** the premises page has "Range and prices": each product's stock levels, today's price of each pack and where it comes from (this premises or the organization), "no price" for an unpriced pack, the range warning, and, for the Owner or that premises' General Manager, add a product, change stock levels, stop or start selling it, set the premises' own price or go back to the organization price, and cancel a scheduled premises price. The product page has "Prices" (today's organization price per pack; the history with In force / Scheduled / Replaced / Cancelled; the Owner sets organization prices and cancels scheduled ones) and "Tax code" (the code with a Provisional or Confirmed badge; the Owner changes or confirms it). Forms check amounts and levels with the same rules as the API (`priceProblems`, `assortmentProblems`) and name the revision they were opened from. `organizationPrice` and `priceEntryState` in packages/rules give the price list its view.
- **Reviews of Step 2.3:** a range row carries a warning when today's rule version would still stop the sale there (`rangeWarning`: no version in force, suspended, or the premises type not permitted); adding is allowed, the sale check decides. Each pack's price in the eligibility answer says whether it is `priced`; the sale refuses an unpriced pack (Phase 4). Price entries and range rows cannot be deleted or truncated, not even by the database owner. A changed tax code is provisional until confirmed again.
- **Audit (AC-27):** `catalogue.assortment_added`, `catalogue.assortment_updated`, `catalogue.price_set`, `catalogue.price_cancelled`, `catalogue.tax_code_set`.
- **Demo:** the demo seed adds the demo product to every premises' assortment and gives its packs fictional organization prices; it is still never sold (its rule version is never approved).

