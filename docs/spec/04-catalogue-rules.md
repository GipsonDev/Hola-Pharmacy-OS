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
