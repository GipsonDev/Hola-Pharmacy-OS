import { backOfficeSections, type BackOfficeSection } from '@hola/rules'
import type { ReactNode } from 'react'
import { Card, CardContent } from '../components/ui/card.tsx'
import { useT } from '../i18n/index.ts'
import { access, useMe, usePremises } from '../lib/premises.tsx'
import { AuditLog } from './audit.tsx'
import { CatalogueList, ProductDetail } from './catalogue.tsx'
import { CredentialsSection } from './credentials.tsx'
import { BatchScreen, InventoryTabs, OpeningStockScreen, StockScreen } from './inventory.tsx'
import { OrganizationSetup } from './organization.tsx'
import { PeopleList, PersonDetail } from './people.tsx'
import { PremisesDetail, PremisesList } from './premises.tsx'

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
  const me = useMe()
  if (!backOfficeSections(access(me)).includes(section)) return <p role="alert" className="text-sm text-muted-foreground">{t('pages.forbidden')}</p>
  return children
}

export function HomePage() {
  const t = useT()
  const me = useMe()
  const { selected, options } = usePremises()
  return (
    <>
      <PageTitle title={t('pages.home.title')} intro={t('pages.home.intro', { name: me.user.name })} />
      <div className="grid gap-5">
        <Card>
          <CardContent className="text-sm">
            {selected ? t('pages.home.premises', { premises: `${selected.code} · ${selected.name}` }) : t('pages.home.noPremises')}
          </CardContent>
        </Card>
        {/* Your own credentials: you record them and renew them; someone else verifies them. */}
        {options.length ? <CredentialsSection userId={me.user.id} holderName={me.user.name} title={t('credentials.mine')} /> : null}
      </div>
    </>
  )
}

function Page({ section, children }: { section: Exclude<BackOfficeSection, 'home'>; children: ReactNode }) {
  const t = useT()
  return (
    <Allowed section={section}>
      <PageTitle title={t(`pages.${section}.title`)} intro={t(`pages.${section}.intro`)} />
      {children}
    </Allowed>
  )
}

export const OrganizationPage = () => (
  <Page section="organization">
    <OrganizationSetup />
  </Page>
)
export const PremisesPage = () => (
  <Page section="premises">
    <PremisesList />
  </Page>
)
export const PremisesDetailPage = ({ premisesId }: { premisesId: string }) => (
  <Page section="premises">
    <PremisesDetail premisesId={premisesId} />
  </Page>
)
export const PeoplePage = () => (
  <Page section="people">
    <PeopleList />
  </Page>
)
export const PersonPage = ({ userId }: { userId: string }) => (
  <Page section="people">
    <PersonDetail userId={userId} />
  </Page>
)
export const CataloguePage = () => (
  <Page section="catalogue">
    <CatalogueList />
  </Page>
)
export const ProductPage = ({ productId }: { productId: string }) => (
  <Page section="catalogue">
    <ProductDetail productId={productId} />
  </Page>
)
export const InventoryPage = () => (
  <Page section="inventory">
    <InventoryTabs />
    <StockScreen />
  </Page>
)
export const OpeningStockPage = () => (
  <Page section="inventory">
    <InventoryTabs />
    <OpeningStockScreen />
  </Page>
)
export const BatchPage = ({ batchId }: { batchId: string }) => (
  <Page section="inventory">
    <InventoryTabs />
    <BatchScreen batchId={batchId} />
  </Page>
)
export const AuditPage = () => (
  <Page section="audit">
    <AuditLog />
  </Page>
)

export function NotFoundPage() {
  const t = useT()
  return <p className="text-sm text-muted-foreground">{t('pages.notFound')}</p>
}
