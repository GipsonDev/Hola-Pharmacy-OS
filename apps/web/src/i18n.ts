import i18next from 'i18next'

/** English and Kiswahili from day one. Add every user-facing string to both. */
export const resources = {
  en: { translation: { appName: 'Hola Pharmacy OS', backOffice: 'Back office', apiStatus: 'API status' } },
  sw: { translation: { appName: 'Hola Pharmacy OS', backOffice: 'Ofisi ya nyuma', apiStatus: 'Hali ya API' } },
} as const

await i18next.init({ lng: 'en', fallbackLng: 'en', resources })
export const t = i18next.t.bind(i18next)
export default i18next
