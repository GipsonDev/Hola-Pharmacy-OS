/**
 * English and Kiswahili labels, from day one (V2.1 §10). Shared by the API (messages) and the
 * back office and POS (screens). The Kiswahili is a DRAFT: have a native speaker check it before
 * the pilot.
 */
import type { AppRole, BatchStatus, CredentialDesignation, CredentialStatus, LicenceStatus, PremisesCategory, ProductCategory, ProductLifecycle, RuleVersionStatus, TaxCode } from './types.ts'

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

/** A batch's status, organization-wide (Step 2.5). Every status but Available keeps it off sale. */
export const BATCH_STATUS_LABELS: Readonly<Record<BatchStatus, Label>> = {
  Available: { en: 'Available', sw: 'Inapatikana' },
  Quarantined: { en: 'Quarantined', sw: 'Imetengwa (karantini)' },
  Suspended: { en: 'Suspended', sw: 'Imesimamishwa' },
  Recalled: { en: 'Recalled', sw: 'Imerejeshwa kwa amri (recall)' },
  Damaged: { en: 'Damaged', sw: 'Imeharibika' },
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
  // premises activation and the Compliance Register (Step 1.6)
  premises_not_ready: { en: 'Selling cannot be switched on: the premises is not ready', sw: 'Uuzaji hauwezi kuwashwa: tawi halijawa tayari' },
  licence_not_pending: { en: 'Only a licence pending verification can be verified', sw: 'Ni leseni inayosubiri uthibitisho pekee inayoweza kuthibitishwa' },
  licence_changed: {
    en: 'The licence changed since you checked it; review it again before verifying',
    sw: 'Leseni imebadilika tangu ulipoikagua; ikague tena kabla ya kuthibitisha',
  },
  licence_expired: { en: 'The licence expiry date has passed', sw: 'Tarehe ya kuisha kwa leseni imepita' },
  licence_details_missing: { en: 'Enter the licence number and expiry date first', sw: 'Weka kwanza namba ya leseni na tarehe ya kuisha' },
  pic_role_required: {
    en: 'The pharmacist-in-charge must hold the Superintendent / PIC role at this premises',
    sw: 'Mfamasia mhusika lazima awe na jukumu la Msimamizi / Mfamasia Mhusika katika tawi hili',
  },
  obligation_not_found: { en: 'Obligation not found', sw: 'Wajibu haukupatikana' },
  obligation_done: { en: 'This obligation is already completed', sw: 'Wajibu huu tayari umekamilika' },
  audit_chain_broken: {
    en: 'The audit log failed verification; no checkpoint was recorded. Report this to the Owner',
    sw: 'Kumbukumbu za ukaguzi zimeshindwa uhakiki; hakuna alama iliyorekodiwa. Mjulishe Mmiliki',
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
  // catalogue (Step 2.1)
  product_not_found: { en: 'Product not found', sw: 'Bidhaa haikupatikana' },
  pack_not_found: { en: 'Pack not found', sw: 'Kifungashio hakikupatikana' },
  product_withdrawn: { en: 'A withdrawn product cannot change', sw: 'Bidhaa iliyoondolewa haiwezi kubadilishwa' },
  product_frozen: {
    en: 'This product is approved: its clinical details and pack sizes cannot change. Retire the pack and add a new one, or withdraw the product and create a new one',
    sw: 'Bidhaa hii imeidhinishwa: taarifa zake za kitabibu na ukubwa wa vifungashio haviwezi kubadilishwa. Staafisha kifungashio na uongeze kipya, au ondoa bidhaa na uunde mpya',
  },
  product_changed: {
    en: 'This product changed since you opened it; check it again before continuing',
    sw: 'Bidhaa hii imebadilika tangu ulipoifungua; ikague tena kabla ya kuendelea',
  },
  lifecycle_move_not_allowed: { en: 'A product cannot move to that state from here', sw: 'Bidhaa haiwezi kuhamia hali hiyo kutoka hapa' },
  reason_required: { en: 'Give a reason', sw: 'Toa sababu' },
  pack_retired: { en: 'A retired pack cannot change', sw: 'Kifungashio kilichostaafishwa hakiwezi kubadilishwa' },
  pack_code_taken: { en: 'This product already has a pack with this code', sw: 'Bidhaa hii tayari ina kifungashio chenye msimbo huu' },
  gtin_taken: { en: 'This GTIN is already used by another pack', sw: 'GTIN hii tayari inatumiwa na kifungashio kingine' },
  gtin_format: {
    en: 'A GTIN is 8, 12, 13 or 14 digits, exactly as printed under the barcode',
    sw: 'GTIN ni tarakimu 8, 12, 13 au 14, kama zilivyochapishwa chini ya msimbopau',
  },
  gtin_check_digit: { en: 'This GTIN’s last digit is wrong: check it against the barcode', sw: 'Tarakimu ya mwisho ya GTIN hii si sahihi: ilinganishe na msimbopau' },
  pack_code_invalid: { en: 'A pack code is 1–12 capital letters, digits or hyphens', sw: 'Msimbo wa kifungashio ni herufi kubwa, tarakimu au vistari 1–12' },
  pack_code_duplicate: { en: 'Two packs have the same code', sw: 'Vifungashio viwili vina msimbo mmoja' },
  pack_label_required: { en: 'Every pack needs a name', sw: 'Kila kifungashio kinahitaji jina' },
  pack_factor_invalid: {
    en: 'A pack holds a whole number of base units (1 or more): 0 or 2.5 is not allowed',
    sw: 'Kifungashio kina idadi kamili ya vipimo vya msingi (1 au zaidi): 0 au 2.5 hairuhusiwi',
  },
  pack_factor_duplicate: { en: 'Two packs have the same size', sw: 'Vifungashio viwili vina ukubwa mmoja' },
  pack_base_missing: { en: 'Exactly one pack must be the base unit (size 1)', sw: 'Kifungashio kimoja tu kiwe kipimo cha msingi (ukubwa 1)' },
  // rule versions (Step 2.2)
  rule_version_not_found: { en: 'Rule version not found', sw: 'Toleo la kanuni halikupatikana' },
  rule_version_frozen: {
    en: 'Only a draft rule version can change. Suspend an approved one and approve a new version instead',
    sw: 'Toleo la kanuni la rasimu pekee ndilo linaweza kubadilishwa. Simamisha lililoidhinishwa na uidhinishe toleo jipya badala yake',
  },
  rule_version_changed: {
    en: 'This rule version changed since you opened it; check it again before continuing',
    sw: 'Toleo hili la kanuni limebadilika tangu ulipolifungua; likague tena kabla ya kuendelea',
  },
  rule_categories_required: { en: 'Choose at least one premises type that may sell it', sw: 'Chagua angalau aina moja ya tawi inayoweza kuiuza' },
  rule_categories_duplicate: { en: 'A premises type is listed twice', sw: 'Aina ya tawi imeorodheshwa mara mbili' },
  rule_effective_from_past: {
    en: 'A rule version takes effect today or later: history is never rewritten',
    sw: 'Toleo la kanuni huanza kutumika leo au baadaye: historia haibadilishwi kamwe',
  },
  rule_effective_to_before_from: { en: 'The end date must be after the start date', sw: 'Tarehe ya mwisho iwe baada ya tarehe ya kuanza' },
  rule_source_required: { en: 'Give the source of this classification', sw: 'Taja chanzo cha uainishaji huu' },
  rule_source_authority_required: {
    en: 'Name the authority that issued the source (for example TMDA) before review',
    sw: 'Taja mamlaka iliyotoa chanzo (kwa mfano TMDA) kabla ya ukaguzi',
  },
  rule_source_checked_required: { en: 'Give the day the source was last checked before review', sw: 'Taja siku chanzo kilipokaguliwa mara ya mwisho kabla ya ukaguzi' },
  rule_overrides_scheduled: {
    en: 'An approved version is scheduled to start later and this one would cancel it. Suspend it first, or start this version on or after its first day',
    sw: 'Toleo lililoidhinishwa limepangwa kuanza baadaye na hili lingelifuta. Lisimamishe kwanza, au anzisha toleo hili siku yake ya kwanza au baadaye',
  },
  rule_checked_in_future: { en: 'The date the source was checked cannot be in the future', sw: 'Tarehe ambayo chanzo kilikaguliwa haiwezi kuwa ya baadaye' },
  price_not_whole: { en: 'A price is a whole number of shillings', sw: 'Bei ni idadi kamili ya shilingi' },
  price_not_positive: { en: 'Give a price above zero', sw: 'Weka bei iliyo juu ya sifuri' },
  price_too_high: { en: 'This price is too high: check the amount', sw: 'Bei hii ni kubwa mno: hakiki kiasi' },
  price_effective_from_past: { en: 'A price starts today or later: past prices are never changed', sw: 'Bei huanza leo au baadaye: bei za zamani hazibadilishwi kamwe' },
  price_follows_needs_premises: {
    en: 'Only a premises price can go back to the organization price, and it then has no amount',
    sw: 'Bei ya tawi pekee ndiyo inaweza kurudi kwenye bei ya taasisi, na haina kiasi',
  },
  price_started: { en: 'This price has already started: add a new price instead', sw: 'Bei hii imeshaanza: weka bei mpya badala yake' },
  price_entry_not_found: { en: 'Price not found', sw: 'Bei haikupatikana' },
  assortment_level_not_whole: { en: 'Stock levels are whole numbers, zero or more', sw: 'Viwango vya stoo ni namba kamili, sifuri au zaidi' },
  assortment_levels_order: {
    en: 'Stock levels must be in order: minimum ≤ reorder point < maximum, and the maximum above zero',
    sw: 'Viwango vya stoo vifuate mpangilio: kiwango cha chini ≤ kiwango cha kuagiza < kiwango cha juu, na cha juu kiwe zaidi ya sifuri',
  },
  assortment_exists: { en: 'This premises already has this product: change it in the list', sw: 'Tawi hili tayari lina bidhaa hii: ibadilishe kwenye orodha' },
  range_no_rule_version: {
    en: 'Not sold here yet: no approved rule version is in force for this product',
    sw: 'Bado haiuzwi hapa: hakuna toleo la kanuni lililoidhinishwa linalotumika kwa bidhaa hii',
  },
  range_rule_suspended: { en: 'Not sold here: its rule version is suspended', sw: 'Haiuzwi hapa: toleo lake la kanuni limesimamishwa' },
  range_not_permitted_here: {
    en: 'Not sold here: its rule version does not permit this premises type',
    sw: 'Haiuzwi hapa: toleo lake la kanuni haliruhusu aina hii ya tawi',
  },
  assortment_not_found: { en: 'This premises does not have this product', sw: 'Tawi hili halina bidhaa hii' },
  assortment_changed: {
    en: 'This product\'s settings at the premises changed since you opened them; check them again before continuing',
    sw: 'Mipangilio ya bidhaa hii katika tawi imebadilika tangu ulipoifungua; ikague tena kabla ya kuendelea',
  },
  range_not_active: {
    en: 'This product is not in the range at this premises: put it back first',
    sw: 'Bidhaa hii haiko kwenye orodha ya tawi hili: irudishe kwanza',
  },
  range_already_authorized: {
    en: 'A pharmacist has already authorized this product at this premises under its current rule version',
    sw: 'Mfamasia tayari ameidhinisha bidhaa hii katika tawi hili chini ya toleo lake la kanuni linalotumika',
  },
  // Stock postings (Phase 2 Step 2.4): the posting service and post_stock.
  posting_invalid: { en: 'This stock posting is not valid', sw: 'Uingizaji huu wa akiba si halali' },
  idempotency_key_reused: {
    en: 'This request key was already used for a different stock posting',
    sw: 'Ufunguo huu wa ombi umeshatumika kwa uingizaji mwingine wa akiba',
  },
  insufficient_stock: {
    en: 'Not enough stock: this would take a balance below zero',
    sw: 'Akiba haitoshi: hili lingefanya salio kuwa chini ya sifuri',
  },
  reversal_not_allowed: {
    en: 'This posting cannot be reversed: it is a reversal, or it was already reversed',
    sw: 'Uingizaji huu hauwezi kurudishwa: ni urejesho, au tayari umerudishwa',
  },
  posting_not_found: { en: 'Stock posting not found', sw: 'Uingizaji wa akiba haukupatikana' },
  // Batches and stock documents (Phase 2 Step 2.5).
  batch_not_found: { en: 'Batch not found', sw: 'Bechi haikupatikana' },
  batch_number_invalid: {
    en: 'Enter the batch number as printed: 1 to 40 characters, no spaces at the start or end',
    sw: 'Weka namba ya bechi kama ilivyochapishwa: herufi 1 hadi 40, bila nafasi mwanzoni au mwishoni',
  },
  expiry_invalid: { en: 'Enter a real expiry date', sw: 'Weka tarehe halisi ya kuisha muda' },
  batch_expiry_mismatch: {
    en: 'This product already has a batch with this number and a different expiry. Check the pack',
    sw: 'Bidhaa hii tayari ina bechi yenye namba hii na tarehe tofauti ya kuisha muda. Kagua pakiti',
  },
  batch_changed: {
    en: 'This batch was changed by someone else. Check it again before you continue',
    sw: 'Bechi hii imebadilishwa na mtu mwingine. Ikague tena kabla ya kuendelea',
  },
  batch_move_not_allowed: {
    en: 'A batch cannot move to that status from its current status',
    sw: 'Bechi haiwezi kuhamia hali hiyo kutoka hali yake ya sasa',
  },
  opening_stock_not_allowed: {
    en: 'Opening stock is posted once per batch and location, and never at a premises after its first sale',
    sw: 'Akiba ya kuanzia huingizwa mara moja kwa kila bechi na mahali, na kamwe si katika tawi baada ya mauzo yake ya kwanza',
  },
  // Stock counts (Phase 2 Step 2.5 PR B).
  count_not_found: { en: 'Count not found', sw: 'Hesabu haikupatikana' },
  count_already_open: {
    en: 'A count is already open at this location. Finish or cancel it first',
    sw: 'Hesabu tayari iko wazi mahali hapa. Imalize au ifute kwanza',
  },
  count_not_open: { en: 'This count is no longer open', sw: 'Hesabu hii haiko wazi tena' },
  count_not_submitted: { en: 'This count is not waiting for a decision', sw: 'Hesabu hii haisubiri uamuzi' },
  count_needs_recount: {
    en: 'A sale made before a line was counted reached the server after it. Reject this count and count again',
    sw: 'Mauzo yaliyofanyika kabla mstari haujahesabiwa yalifika kwenye seva baadaye. Kataa hesabu hii na uhesabu tena',
  },
  count_needs_pharmacist: {
    en: 'A variance at a quarantine location or on a blocked batch is approved only by the pharmacist in charge',
    sw: 'Tofauti katika eneo la karantini au kwenye bechi iliyozuiwa huidhinishwa na mfamasia msimamizi pekee',
  },
  count_too_large: {
    en: 'A count sheet has at most 500 lines. Count this location in smaller parts',
    sw: 'Karatasi ya hesabu ina mistari 500 zaidi. Hesabu mahali hapa kwa sehemu ndogo',
  },
  count_incomplete: {
    en: 'Count every line before submitting the sheet (zero if none is there)',
    sw: 'Hesabu kila mstari kabla ya kuwasilisha karatasi (sifuri kama hakuna kitu)',
  },
  posting_kind_not_allowed: {
    en: 'A sale is posted only by the sale itself, never as a stock document',
    sw: 'Mauzo huingizwa na mauzo yenyewe tu, si kama hati ya akiba',
  },
  posting_retry: {
    en: 'The stock posting could not complete; nothing was posted. Send it again',
    sw: 'Uingizaji wa akiba haukukamilika; hakuna kilichoingizwa. Tuma tena',
  },
  lines_invalid: { en: 'A stock document has 1 to 500 lines', sw: 'Hati ya akiba ina mistari 1 hadi 500' },
  quantity_invalid: {
    en: 'Enter a whole number of base units (not zero)',
    sw: 'Weka idadi kamili ya vipimo vya msingi (si sifuri)',
  },
  location_unknown: { en: 'Stock location not found', sw: 'Mahali pa akiba hapakupatikana' },
  batch_unknown: { en: 'Batch not found', sw: 'Bechi haikupatikana' },
  location_not_allowed: {
    en: 'This stock location cannot be used for this movement',
    sw: 'Mahali hapa pa akiba hapawezi kutumika kwa mwendo huu',
  },
  batch_not_sellable: {
    en: 'This batch cannot be sold: it is expired, recalled, quarantined or otherwise blocked',
    sw: 'Bechi hii haiwezi kuuzwa: imeisha muda, imerejeshwa, imetengwa au imezuiwa',
  },
  range_not_authorized: {
    en: 'This product has no authorization at this premises to withdraw',
    sw: 'Bidhaa hii haina idhini katika tawi hili ya kuondoa',
  },
  range_authorization_not_needed: {
    en: 'This product needs no pharmacist authorization: it is not a prescription or controlled medicine',
    sw: 'Bidhaa hii haihitaji idhini ya mfamasia: si dawa ya agizo la daktari wala dawa inayodhibitiwa',
  },
  pack_not_whole_multiple: {
    en: 'Each pack must hold a whole number of the next smaller pack, so it can be broken without leftovers',
    sw: 'Kila kifungashio kiwe na idadi kamili ya kifungashio kidogo kinachofuata, ili kifunguliwe bila mabaki',
  },
}

export const PRODUCT_LIFECYCLE_LABELS: Readonly<Record<ProductLifecycle, Label>> = {
  Draft: { en: 'Draft', sw: 'Rasimu' },
  Reviewed: { en: 'Reviewed', sw: 'Imekaguliwa' },
  Approved: { en: 'Approved', sw: 'Imeidhinishwa' },
  Active: { en: 'Active', sw: 'Inatumika' },
  Suspended: { en: 'Suspended', sw: 'Imesimamishwa' },
  Withdrawn: { en: 'Withdrawn', sw: 'Imeondolewa' },
}

export const TAX_CODE_LABELS: Readonly<Record<TaxCode, Label>> = {
  A: { en: 'A: standard rate (18%)', sw: 'A: kiwango cha kawaida (18%)' },
  B: { en: 'B: special rate', sw: 'B: kiwango maalum' },
  C: { en: 'C: zero-rated', sw: 'C: kiwango sifuri' },
  D: { en: 'D: exempt', sw: 'D: msamaha' },
  E: { en: 'E: not subject to VAT', sw: 'E: haitozwi VAT' },
}

export const PRODUCT_CATEGORY_LABELS: Readonly<Record<ProductCategory, Label>> = {
  Medicine: { en: 'Medicine', sw: 'Dawa' },
  'Medical supply': { en: 'Medical supply', sw: 'Vifaa tiba' },
  Cosmetic: { en: 'Cosmetic', sw: 'Vipodozi' },
  Other: { en: 'Other', sw: 'Nyingine' },
}

export const RULE_VERSION_STATUS_LABELS: Readonly<Record<RuleVersionStatus, Label>> = {
  Draft: { en: 'Draft', sw: 'Rasimu' },
  'Pending review': { en: 'Pending review', sw: 'Inasubiri ukaguzi' },
  Approved: { en: 'Approved', sw: 'Imeidhinishwa' },
  Suspended: { en: 'Suspended', sw: 'Imesimamishwa' },
}

/** Premises activation (Step 1.6): why an item is not ready, and why selling cannot be switched on. */
export const READINESS_MESSAGES: Readonly<Record<string, Label>> = {
  licence_not_verified: { en: 'The licence has not been verified by a pharmacist', sw: 'Leseni haijathibitishwa na mfamasia' },
  licence_expired: { en: 'The licence has expired or has no expiry date', sw: 'Leseni imeisha muda au haina tarehe ya kuisha' },
  pic_not_named: { en: 'No pharmacist-in-charge is named', sw: 'Hakuna mfamasia mhusika aliyetajwa' },
  pic_not_in_post: {
    en: 'The named pharmacist-in-charge no longer holds that role here, or is suspended',
    sw: 'Mfamasia mhusika aliyetajwa hana tena wadhifa huo hapa, au amesimamishwa',
  },
  pic_credential_missing: {
    en: "The pharmacist-in-charge has no verified, unexpired credential here of the required designation",
    sw: 'Mfamasia mhusika hana cheti kilichothibitishwa na kilicho hai hapa cha aina inayotakiwa',
  },
  selling_disabled: { en: 'Selling has not been switched on', sw: 'Uuzaji haujawashwa' },
  premises_inactive: { en: 'The premises is inactive', sw: 'Tawi halifanyi kazi' },
}

export const OBLIGATION_KINDS = ['Licence renewal', 'Inspection', 'Credential renewal', 'Other'] as const
export type ObligationKind = (typeof OBLIGATION_KINDS)[number]

export const OBLIGATION_KIND_LABELS: Readonly<Record<ObligationKind, Label>> = {
  'Licence renewal': { en: 'Licence renewal', sw: 'Kuhuisha leseni' },
  Inspection: { en: 'Inspection', sw: 'Ukaguzi' },
  'Credential renewal': { en: 'Credential renewal', sw: 'Kuhuisha cheti' },
  Other: { en: 'Other', sw: 'Nyingine' },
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
  return ERROR_MESSAGES[code]?.[lang] ?? READINESS_MESSAGES[code]?.[lang] ?? code
}
