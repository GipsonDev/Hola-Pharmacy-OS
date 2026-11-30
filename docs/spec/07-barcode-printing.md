# Barcode Printing

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 9. Barcode, scanning and printing

     Identifier                         Purpose and rule

     Manufacturer EAN/GTIN              Preserve supplied value and symbology; validate format/checksum where appropriate.

     Internal product barcode           Unique company identifier for product/pack; never masquerade as GS1 GTIN.

     Batch/lot identifier               Resolve unambiguously to product + batch.

     Logistics/destination label        Identify carton/tote/destination allocation; separate from medicine identity.

 9.1 Labels and hardware
 Support 50 × 25 mm thermal label format, configurable templates, product name/strength/form, pack, internal code, batch
 and expiry as appropriate. Support ZPL/PDF and ESC/POS-compatible receipts where hardware supports them.

  • USB/Bluetooth HID scanners should work as keyboard-wedge devices where supported.

  • Mobile camera scanning may use paired browser/PWA session; pairing token is short-lived, session-bound and encrypted.

  • Provide printer calibration, test label, paper-size settings, controlled reprint and reprint audit history.

  • Unknown/ambiguous codes open controlled lookup; they must not silently map to guessed products.
