import i18next from 'i18next'
import { useSyncExternalStore } from 'react'
import { en } from './en.ts'
import { sw } from './sw.ts'

export const LANGUAGES = ['en', 'sw'] as const
export type Language = (typeof LANGUAGES)[number]

export const resources = { en: { translation: en }, sw: { translation: sw } } as const

const STORAGE_KEY = 'hola.language'
const isLanguage = (v: unknown): v is Language => LANGUAGES.includes(v as Language)

function storedLanguage(): Language {
  try {
    const v = globalThis.localStorage?.getItem(STORAGE_KEY)
    return isLanguage(v) ? v : 'en'
  } catch {
    return 'en'
  }
}

await i18next.init({ lng: storedLanguage(), fallbackLng: 'en', resources, interpolation: { escapeValue: false } }) // React escapes
const markDocument = (lng: string) => {
  if (typeof document !== 'undefined') document.documentElement.lang = lng
}
markDocument(i18next.language)
i18next.on('languageChanged', markDocument)

export async function setLanguage(lng: Language): Promise<void> {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, lng)
  } catch {
    // Private browsing: the choice lasts until the page closes.
  }
  await i18next.changeLanguage(lng)
}

const subscribe = (onChange: () => void) => {
  i18next.on('languageChanged', onChange)
  return () => i18next.off('languageChanged', onChange)
}

/** The current language; components that call it re-render when it changes. */
export function useLanguage(): Language {
  const lng = useSyncExternalStore(subscribe, () => i18next.language)
  return isLanguage(lng) ? lng : 'en'
}

/** `t` for components: calling the hook re-renders the component when the language changes. */
export function useT() {
  useLanguage()
  return i18next.t.bind(i18next)
}

export default i18next
