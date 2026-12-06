import { backOfficeSections, type BackOfficeSection } from '@hola/rules'
import { useSuspenseQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Card, CardContent } from '../components/ui/card.tsx'
import { useT } from '../i18n/index.ts'
import { access, usePremises } from '../lib/premises.tsx'
import { meQuery } from '../lib/session.ts'

function PageTitle({ title, intro }: { title: string; intro: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.9px]">{title}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{intro}</p>
    </div>
  )
}

/** Hides a section the role cannot use. The API refuses its data anyway (non-negotiable 5). */
function Allowed({ section, children }: { section: BackOfficeSection; children: ReactNode }) {
  const t = useT()
  const { data: me } = useSuspenseQuery(meQuery)
  if (!me || !backOfficeSections(access(me)).includes(section)) return <p role="alert" className="text-sm text-muted-foreground">{t('pages.forbidden')}</p>
  return children
}

export function HomePage() {
  const t = useT()
  const { data: me } = useSuspenseQuery(meQuery)
  const { selected } = usePremises()
  return (
    <>
      <PageTitle title={t('pages.home.title')} intro={t('pages.home.intro', { name: me?.user.name ?? '' })} />
      <Card>
        <CardContent className="text-sm">
          {selected ? t('pages.home.premises', { premises: `${selected.code} · ${selected.name}` }) : t('pages.home.noPremises')}
        </CardContent>
      </Card>
    </>
  )
}

function Placeholder({ section }: { section: Exclude<BackOfficeSection, 'home'> }) {
  const t = useT()
  return (
    <Allowed section={section}>
      <PageTitle title={t(`pages.${section}.title`)} intro={t(`pages.${section}.intro`)} />
      <Card>
        <CardContent className="text-sm text-muted-foreground">{t('pages.soon')}</CardContent>
      </Card>
    </Allowed>
  )
}

export const OrganizationPage = () => <Placeholder section="organization" />
export const PeoplePage = () => <Placeholder section="people" />
export const AuditPage = () => <Placeholder section="audit" />

export function NotFoundPage() {
  const t = useT()
  return <p className="text-sm text-muted-foreground">{t('pages.notFound')}</p>
}
