/**
 * English and Kiswahili labels, from day one (V2.1 §10). Shared by the API (messages) and the
 * back office and POS (screens). The Kiswahili is a DRAFT: have a native speaker check it before
 * the pilot.
 */
import type { LicenceStatus, PremisesCategory } from './types.ts'

export type Lang = 'en' | 'sw'
export type Label = Readonly<Record<Lang, string>>

export const PREMISES_CATEGORY_LABELS: Readonly<Record<PremisesCategory, Label>> = {
  'Wholesale Pharmacy': { en: 'Wholesale pharmacy', sw: 'Famasia ya jumla' },
  'Retail Pharmacy': { en: 'Retail pharmacy', sw: 'Famasia ya rejareja' },
  ADDO: { en: 'ADDO (accredited drug dispensing outlet)', sw: 'Duka la Dawa Muhimu (DLDM)' },
}

export const LICENCE_STATUS_LABELS: Readonly<Record<LicenceStatus, Label>> = {
  'Evidence required': { en: 'Evidence required', sw: 'Ushahidi unahitajika' },
  'Pending verification': { en: 'Pending verification', sw: 'Inasubiri uthibitisho' },
  Verified: { en: 'Verified', sw: 'Imethibitishwa' },
  'Expired / suspended': { en: 'Expired / suspended', sw: 'Imeisha muda / imesimamishwa' },
}

export const LOCATION_KINDS = ['Store', 'Dispensary', 'Quarantine', 'Cold room', 'Receiving bay', 'In transit'] as const
export type LocationKind = (typeof LOCATION_KINDS)[number]

export const LOCATION_KIND_LABELS: Readonly<Record<LocationKind, Label>> = {
  Store: { en: 'Store', sw: 'Stoo' },
  Dispensary: { en: 'Dispensary', sw: 'Sehemu ya kutolea dawa' },
  Quarantine: { en: 'Quarantine', sw: 'Karantini' },
  'Cold room': { en: 'Cold room', sw: 'Chumba cha baridi' },
  'Receiving bay': { en: 'Receiving bay', sw: 'Sehemu ya kupokelea mzigo' },
  'In transit': { en: 'In transit', sw: 'Njiani' },
}

/** API error messages by code. Unknown codes fall back to the code itself. */
export const ERROR_MESSAGES: Readonly<Record<string, Label>> = {
  not_found: { en: 'Not found', sw: 'Haikupatikana' },
  not_permitted: { en: 'You are not allowed to do this', sw: 'Huruhusiwi kufanya hivi' },
  invalid_body: { en: 'Some details are missing or not valid', sw: 'Baadhi ya taarifa hazipo au si sahihi' },
  premises_code_taken: { en: 'This premises code is already used', sw: 'Msimbo huu wa tawi tayari unatumika' },
  location_must_be_non_sellable: {
    en: 'A warehouse, quarantine or in-transit location cannot sell',
    sw: 'Ghala, karantini au mzigo ulio njiani hauwezi kuuzwa',
  },
  legal_entity_not_found: { en: 'Legal entity not found', sw: 'Taasisi ya kisheria haikupatikana' },
}

/** Picks Kiswahili for an Accept-Language that prefers "sw", English otherwise. */
export function preferredLang(acceptLanguage: string | undefined): Lang {
  const first = (acceptLanguage ?? '').split(',')[0]?.trim().toLowerCase() ?? ''
  return first.startsWith('sw') ? 'sw' : 'en'
}

export function errorMessage(code: string, lang: Lang): string {
  return ERROR_MESSAGES[code]?.[lang] ?? code
}
