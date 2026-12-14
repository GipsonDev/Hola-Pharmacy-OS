import { backOfficeSections, type BackOfficeSection } from '@hola/rules'
import { Link, Outlet, useRouterState } from '@tanstack/react-router'
import { Boxes, Building2, LayoutDashboard, LogOut, Menu, Network, Package, ScrollText, Store, Users, X, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Brand } from '../components/brand.tsx'
import { LanguageSwitch } from '../components/language-switch.tsx'
import { Button } from '../components/ui/button.tsx'
import { NativeSelect } from '../components/ui/input.tsx'
import { useT } from '../i18n/index.ts'
import type { Me } from '../lib/api.ts'
import { useLabels } from '../lib/labels.ts'
import { access, PremisesProvider, usePremises } from '../lib/premises.tsx'
import { useSignOut } from '../lib/sign-out.ts'
import { cn } from '../lib/utils.ts'

export const SECTION_PATH = { home: '/', organization: '/organization', premises: '/premises', catalogue: '/catalogue', inventory: '/inventory', people: '/people', audit: '/audit' } as const satisfies Record<BackOfficeSection, string>
const SECTION_ICON: Record<BackOfficeSection, LucideIcon> = { home: LayoutDashboard, organization: Network, premises: Store, catalogue: Package, inventory: Boxes, people: Users, audit: ScrollText }
const GROUPS: Array<{ label: 'nav.workspace' | 'nav.governance'; sections: BackOfficeSection[] }> = [
  { label: 'nav.workspace', sections: ['home', 'organization', 'premises', 'catalogue', 'inventory'] },
  { label: 'nav.governance', sections: ['people', 'audit'] },
]

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')

function Navigation({ me, onNavigate }: { me: Me; onNavigate: () => void }) {
  const t = useT()
  const allowed = new Set(backOfficeSections(access(me)))
  const labels = useLabels()
  const signOut = useSignOut()
  return (
    <div className="flex h-full flex-col">
      <div className="px-5 pt-5 pb-6">
        <Brand />
      </div>
      <nav aria-label={t('nav.label')} className="flex-1 overflow-y-auto px-3">
        {GROUPS.map((g) => {
          const sections = g.sections.filter((s) => allowed.has(s))
          if (sections.length === 0) return null
          return (
            <div key={g.label} className="mb-5">
              <p className="mb-2 px-3 text-[10px] font-semibold tracking-[1.4px] text-section-heading uppercase">{t(g.label)}</p>
              <ul>
                {sections.map((s) => {
                  const Icon = SECTION_ICON[s]
                  return (
                    <li key={s}>
                      <Link
                        to={SECTION_PATH[s]}
                        onClick={onNavigate}
                        activeOptions={{ exact: s === 'home' }}
                        className="mb-0.5 flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-[13px] font-medium text-muted-foreground transition hover:bg-secondary"
                        activeProps={{ className: 'bg-accent text-accent-foreground hover:bg-accent', 'aria-current': 'page' }}
                      >
                        <Icon aria-hidden className="size-4" />
                        {t(`nav.${s}`)}
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        })}
      </nav>
      <div className="flex items-center gap-2.5 border-t px-5 py-4">
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#f0e9da] text-[11px] font-semibold text-[#887654]">
          {initials(me.user.name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold" title={t('nav.signedInAs', { name: me.user.name })}>
            {me.user.name}
          </span>
          <span className="block truncate text-[11px] text-muted-foreground">{[...new Set(me.roles)].map(labels.role).join(' · ')}</span>
        </span>
        <Button variant="ghost" size="icon" onClick={() => void signOut()} title={t('nav.signOut')} aria-label={t('nav.signOut')}>
          <LogOut aria-hidden />
        </Button>
      </div>
    </div>
  )
}

export function PremisesSelector() {
  const t = useT()
  const { options, selected, locked, loading, select } = usePremises()
  if (loading) return <span className="text-xs text-muted-foreground">{t('common.loading')}</span>
  return (
    <label className="inline-flex items-center gap-1.5 rounded-lg border border-input px-2 text-xs">
      <Building2 aria-hidden className="size-4 text-muted-foreground" />
      <span className="sr-only">{t('premises.label')}</span>
      <NativeSelect
        className="max-w-44 border-0 bg-transparent px-0 font-semibold shadow-none sm:max-w-60"
        value={selected?.id ?? ''}
        disabled={locked}
        title={locked && selected ? t('premises.locked') : undefined}
        onChange={(e) => select(e.target.value)}
      >
        {options.length === 0 ? <option value="">{t('premises.none')}</option> : null}
        {options.length > 0 && !selected ? <option value="">{t('premises.choose')}</option> : null}
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {p.code} · {p.name}
          </option>
        ))}
      </NativeSelect>
    </label>
  )
}

export function ShellLayout({ me }: { me: Me }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const path = useRouterState({ select: (s) => s.location.pathname })
  useEffect(() => setOpen(false), [path])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <PremisesProvider me={me}>
      <div className="min-h-screen bg-white">
        {open ? <div aria-hidden className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setOpen(false)} /> : null}
        <aside
          id="main-menu"
          className={cn(
            'fixed inset-y-0 left-0 z-40 w-[224px] border-r bg-white transition-transform lg:translate-x-0',
            open ? 'translate-x-0' : '-translate-x-full',
          )}
        >
          <Button variant="ghost" size="icon" className="absolute top-4 right-2 lg:hidden" onClick={() => setOpen(false)} aria-label={t('nav.close')}>
            <X aria-hidden />
          </Button>
          <Navigation me={me} onNavigate={() => setOpen(false)} />
        </aside>
        <div className="lg:pl-[224px]">
          <header className="sticky top-0 z-20 flex min-h-[72px] flex-wrap items-center justify-between gap-3 border-b bg-white/95 px-5 py-3 backdrop-blur-lg md:px-8">
            <div className="flex items-center gap-2">
              <Button variant="outline" size="icon" className="lg:hidden" onClick={() => setOpen(true)} aria-label={t('nav.open')} aria-controls="main-menu" aria-expanded={open}>
                <Menu aria-hidden />
              </Button>
              <span className="text-sm font-semibold text-secondary-foreground">{t('app.backOffice')}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <PremisesSelector />
              <LanguageSwitch />
            </div>
          </header>
          <main className="mx-auto max-w-[1660px] p-5 md:px-8 md:py-7">
            <Outlet />
          </main>
        </div>
      </div>
    </PremisesProvider>
  )
}
