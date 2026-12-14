import { MutationCache, QueryCache, QueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  type RouterHistory,
} from '@tanstack/react-router'
import { Button } from './components/ui/button.tsx'
import { useT } from './i18n/index.ts'
import { ApiError } from './lib/api.ts'
import { meQuery, sessionChanged, STAGE_PATH, stageOf, type Stage } from './lib/session.ts'
import { ChangePasswordScreen, EnrolScreen, SignInScreen, VerifyScreen } from './screens/auth.tsx'
import { ShellLayout } from './screens/layout.tsx'
import { AuditPage, BatchPage, CataloguePage, HomePage, InventoryPage, NotFoundPage, OpeningStockPage, OrganizationPage, PeoplePage, PersonPage, PremisesDetailPage, PremisesPage, ProductPage } from './screens/pages.tsx'

/**
 * Routes are defined in code (no generated route tree). Each route sends a session to the screen
 * its stage allows: signed out → sign-in; a password set by someone else → change it; a role that
 * needs MFA without it → set it up; otherwise the back office. The API enforces the same order.
 */
type Context = { queryClient: QueryClient }

const stage = async (queryClient: QueryClient): Promise<Stage> => stageOf(await queryClient.ensureQueryData(meQuery))

/** Lets only sessions at `allowed` stages in; everyone else goes where their stage belongs. */
const only =
  (...allowed: Stage[]) =>
  async ({ context }: { context: Context }) => {
    const s = await stage(context.queryClient)
    if (!allowed.includes(s)) throw redirect({ to: STAGE_PATH[s], replace: true })
  }

function LoadError({ error, reset }: { error: unknown; reset: () => void }) {
  const t = useT()
  const key = error instanceof ApiError ? 'common.error' : 'common.network'
  return (
    <div role="alert" className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-sm">
      <p>{t(key)}</p>
      <Button variant="outline" onClick={reset}>
        {t('common.continue')}
      </Button>
    </div>
  )
}

const rootRoute = createRootRouteWithContext<Context>()({
  component: Outlet,
  notFoundComponent: NotFoundPage,
  errorComponent: LoadError,
})

const signInRoute = createRoute({ getParentRoute: () => rootRoute, path: '/sign-in', beforeLoad: only('signed-out'), component: SignInScreen })
// After a right password the session is not open yet (two-factor pending), so the stage is still signed-out.
const verifyRoute = createRoute({ getParentRoute: () => rootRoute, path: '/sign-in/verify', beforeLoad: only('signed-out'), component: VerifyScreen })
const passwordRoute = createRoute({ getParentRoute: () => rootRoute, path: '/setup/password', beforeLoad: only('change-password'), component: ChangePasswordScreen })
const twoStepRoute = createRoute({ getParentRoute: () => rootRoute, path: '/setup/two-step', beforeLoad: only('enrol-mfa'), component: EnrolScreen })

function Shell() {
  const { data: me } = useSuspenseQuery(meQuery)
  return me ? <ShellLayout me={me} /> : null
}

const shellRoute = createRoute({ getParentRoute: () => rootRoute, id: 'shell', beforeLoad: only('ready'), component: Shell })
const homeRoute = createRoute({ getParentRoute: () => shellRoute, path: '/', component: HomePage })
const organizationRoute = createRoute({ getParentRoute: () => shellRoute, path: '/organization', component: OrganizationPage })
const premisesRoute = createRoute({ getParentRoute: () => shellRoute, path: '/premises', component: PremisesPage })
const premisesDetailRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/premises/$premisesId',
  component: function PremisesDetailRoute() {
    const { premisesId } = premisesDetailRoute.useParams()
    return <PremisesDetailPage key={premisesId} premisesId={premisesId} />
  },
})
const peopleRoute = createRoute({ getParentRoute: () => shellRoute, path: '/people', component: PeoplePage })
const personRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/people/$userId',
  component: function PersonRoute() {
    const { userId } = personRoute.useParams()
    return <PersonPage key={userId} userId={userId} />
  },
})
const catalogueRoute = createRoute({ getParentRoute: () => shellRoute, path: '/catalogue', component: CataloguePage })
const productRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/catalogue/$productId',
  component: function ProductRoute() {
    const { productId } = productRoute.useParams()
    return <ProductPage key={productId} productId={productId} />
  },
})
const inventoryRoute = createRoute({ getParentRoute: () => shellRoute, path: '/inventory', component: InventoryPage })
const openingStockRoute = createRoute({ getParentRoute: () => shellRoute, path: '/inventory/opening-stock', component: OpeningStockPage })
const batchRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/inventory/batches/$batchId',
  component: function BatchRoute() {
    const { batchId } = batchRoute.useParams()
    return <BatchPage key={batchId} batchId={batchId} />
  },
})
const auditRoute = createRoute({ getParentRoute: () => shellRoute, path: '/audit', component: AuditPage })

export const routeTree = rootRoute.addChildren([
  signInRoute,
  verifyRoute,
  passwordRoute,
  twoStepRoute,
  shellRoute.addChildren([homeRoute, organizationRoute, premisesRoute, premisesDetailRoute, catalogueRoute, productRoute, inventoryRoute, openingStockRoute, batchRoute, peopleRoute, personRoute, auditRoute]),
])

export function makeRouter(queryClient: QueryClient, history?: RouterHistory) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: false, ...(history ? { history } : {}) })
}

/**
 * The query client and router together. A session that ends (a 401 while signed in: expired, revoked,
 * suspended) takes everything cached for that person with it before re-routing; a session that must
 * now change its password or set up MFA is re-routed (security review of Step 1.8 PR A).
 */
export function makeApp(options: { history?: RouterHistory; retry?: number } = {}) {
  const onError = (e: unknown) => {
    const change = sessionChanged(e, queryClient.getQueryData(meQuery.queryKey) != null)
    if (change === 'ended') {
      queryClient.clear()
      void router.invalidate()
    } else if (change === 'stage') void queryClient.invalidateQueries({ queryKey: meQuery.queryKey }).then(() => router.invalidate())
  }
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: { queries: { retry: options.retry ?? 1 } },
  })
  const router = makeRouter(queryClient, options.history)
  return { queryClient, router }
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>
  }
}
