/**
 * English and Kiswahili labels, from day one (V2.1 §10). Shared by the API (messages) and the
 * back office and POS (screens). The Kiswahili is a DRAFT: have a native speaker check it before
 * the pilot.
 */
import type { AppRole, CredentialDesignation, CredentialStatus, LicenceStatus, PremisesCategory } from './types.ts'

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
  // people (Step 1.5)
  user_not_found: { en: 'User not found', sw: 'Mtumiaji hakupatikana' },
  premises_not_found: { en: 'Premises not found', sw: 'Tawi halikupatikana' },
  cannot_change_self: { en: 'You cannot change your own roles or status', sw: 'Huwezi kubadilisha majukumu au hali yako mwenyewe' },
  last_owner: { en: 'The organization must keep at least one active Owner', sw: 'Taasisi lazima ibaki na angalau Mmiliki mmoja aliye hai' },
  role_already_assigned: { en: 'This user already has this role here', sw: 'Mtumiaji huyu tayari ana jukumu hili hapa' },
  role_premises_required: { en: 'This role must be given at a premises', sw: 'Jukumu hili lazima litolewe kwa tawi fulani' },
  role_premises_not_allowed: { en: 'This role covers the whole organization, not one premises', sw: 'Jukumu hili ni la taasisi nzima, si la tawi moja' },
  role_starts_in_past: { en: 'A role cannot start before today', sw: 'Jukumu haliwezi kuanza kabla ya leo' },
  role_ends_before_start: { en: 'A role cannot end before it starts', sw: 'Jukumu haliwezi kuisha kabla halijaanza' },
  role_end_in_past: {
    en: 'A role can end today at the earliest; to stop someone working now, suspend them',
    sw: 'Jukumu linaweza kuisha leo mapema zaidi; kumzuia mtu sasa hivi, msimamishe',
  },
  suspended_by_owner: { en: 'Only an Owner can lift a suspension an Owner made', sw: 'Ni Mmiliki pekee anayeweza kuondoa usimamishaji uliofanywa na Mmiliki' },
  password_change_required: { en: 'Change your password before continuing', sw: 'Badilisha nenosiri lako kabla ya kuendelea' },
  role_already_ended:{ en: 'This role has already ended', sw: 'Jukumu hili tayari limeisha' },
  login_exists: { en: 'This user already has a login', sw: 'Mtumiaji huyu tayari ana akaunti ya kuingia' },
  staff_number_taken: { en: 'This staff number is already used in your organization', sw: 'Namba hii ya mfanyakazi tayari inatumika katika taasisi yako' },
  login_taken: { en: 'This staff number or email is already used', sw: 'Namba hii ya mfanyakazi au barua pepe tayari inatumika' },
  invalid_staff_number: { en: 'Staff number must be 3–30 letters, digits or hyphens', sw: 'Namba ya mfanyakazi iwe herufi, tarakimu au vistari 3–30' },
  password_too_short: { en: 'Password must be at least 10 characters', sw: 'Nenosiri liwe na angalau herufi 10' },
  password_compromised: { en: 'This password appears in known data breaches; choose another', sw: 'Nenosiri hili limeonekana katika uvujaji wa taarifa; chagua jingine' },
  organization_login_code_missing: { en: 'Set the organization login code before creating logins', sw: 'Weka msimbo wa kuingia wa taasisi kabla ya kuunda akaunti' },
  // credentials and evidence (Step 1.5 PR B)
  credential_not_found: { en: 'Credential not found', sw: 'Cheti cha kitaaluma hakikupatikana' },
  document_not_found: { en: 'Document not found', sw: 'Hati haikupatikana' },
  evidence_required: { en: 'Attach evidence before the credential can be verified', sw: 'Ambatisha ushahidi kabla cheti hakijathibitishwa' },
  evidence_in_use: { en: 'This document is already the evidence of another credential', sw: 'Hati hii tayari ni ushahidi wa cheti kingine' },
  credential_expired: { en: 'This credential has expired', sw: 'Cheti hiki kimeisha muda wake' },
  credential_not_pending: { en: 'Only a credential pending verification can be verified', sw: 'Ni cheti kinachosubiri uthibitisho pekee kinachoweza kuthibitishwa' },
  credential_suspended: { en: 'A suspended credential cannot be changed; record a new one', sw: 'Cheti kilichosimamishwa hakiwezi kubadilishwa; sajili kipya' },
  credential_verified_holder_only: {
    en: 'Only the holder can change a verified credential; to stop it counting, suspend it',
    sw: 'Ni mmiliki wa cheti pekee anayeweza kubadilisha cheti kilichothibitishwa; kukizuia, kisimamishe',
  },
  credential_changed: {
    en: 'This credential changed since you checked it; review it again before verifying',
    sw: 'Cheti hiki kimebadilika tangu ulipokikagua; kikague tena kabla ya kuthibitisha',
  },
  upload_quota: { en: 'Too many uploads today; try again tomorrow', sw: 'Umepakia mara nyingi mno leo; jaribu tena kesho' },
  cannot_verify_own: { en: 'You cannot verify your own credential', sw: 'Huwezi kuthibitisha cheti chako mwenyewe' },
  unsupported_document_type: { en: 'Upload a PDF, JPEG or PNG file', sw: 'Pakia faili la PDF, JPEG au PNG' },
  document_too_large: { en: 'The file is larger than 10 MB', sw: 'Faili ni kubwa kuliko MB 10' },
  document_type_mismatch: { en: 'The file content does not match its type', sw: 'Maudhui ya faili hayalingani na aina yake' },
}

export const CREDENTIAL_DESIGNATION_LABELS: Readonly<Record<CredentialDesignation, Label>> = {
  Pharmacist: { en: 'Pharmacist', sw: 'Mfamasia' },
  'Pharmaceutical Technologist': { en: 'Pharmaceutical Technologist', sw: 'Mteknolojia wa Dawa' },
  'Pharmaceutical Assistant': { en: 'Pharmaceutical Assistant', sw: 'Msaidizi wa Famasia' },
  'ADDO Dispenser': { en: 'ADDO Dispenser', sw: 'Mtoa Dawa wa DLDM' },
}

export const CREDENTIAL_STATUS_LABELS: Readonly<Record<CredentialStatus, Label>> = {
  'Pending verification': { en: 'Pending verification', sw: 'Inasubiri uthibitisho' },
  Verified: { en: 'Verified', sw: 'Imethibitishwa' },
  Expired: { en: 'Expired', sw: 'Imeisha muda' },
  Suspended: { en: 'Suspended', sw: 'Imesimamishwa' },
}

export const APP_ROLE_LABELS: Readonly<Record<AppRole, Label>> = {
  Owner: { en: 'Owner', sw: 'Mmiliki' },
  'General Manager': { en: 'General Manager', sw: 'Meneja Mkuu' },
  'Superintendent / PIC': { en: 'Superintendent / Pharmacist-in-Charge', sw: 'Msimamizi / Mfamasia Mhusika' },
  // An app role, not the professional designation (that is a credential, §3.3): keep the role's own name.
  PharmTech: { en: 'PharmTech', sw: 'PharmTech' },
  'Inventory Officer': { en: 'Inventory Officer', sw: 'Afisa Stoo' },
  Cashier: { en: 'Cashier', sw: 'Keshia' },
  'System Administrator': { en: 'System Administrator', sw: 'Msimamizi wa Mfumo' },
}

/** Picks Kiswahili for an Accept-Language that prefers "sw", English otherwise. */
export function preferredLang(acceptLanguage: string | undefined): Lang {
  const first = (acceptLanguage ?? '').split(',')[0]?.trim().toLowerCase() ?? ''
  return first.startsWith('sw') ? 'sw' : 'en'
}

export function errorMessage(code: string, lang: Lang): string {
  return ERROR_MESSAGES[code]?.[lang] ?? code
}
