import { Languages } from 'lucide-react'
import { LANGUAGES, setLanguage, useLanguage, useT, type Language } from '../i18n/index.ts'
import { NativeSelect } from './ui/input.tsx'

export function LanguageSwitch() {
  const t = useT()
  const lng = useLanguage()
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Languages aria-hidden className="size-4" />
      <span className="sr-only">{t('language.label')}</span>
      <NativeSelect value={lng} onChange={(e) => void setLanguage(e.target.value as Language)} className="h-8 text-xs">
        {LANGUAGES.map((l) => (
          <option key={l} value={l}>
            {t(`language.${l}`)}
          </option>
        ))}
      </NativeSelect>
    </label>
  )
}
