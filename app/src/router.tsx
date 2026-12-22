/**
 * Routes. Workspace pages are not hard-coded: `/$workspace/$page` looks the page up in the
 * registry, so an extension that registers a page gets a URL, nav entry and palette entry.
 */
import { Suspense } from 'react';
import {
  Navigate,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useParams,
} from '@tanstack/react-router';
import { registries, useRegistry } from '@/lib/registry';
import { AppShell } from '@/components/shell/AppShell';
import { StubPage } from '@/components/common/StubPage';
import { EmptyState } from '@/components/common/common';
import { Spinner } from '@/components/ui/misc';
import DeviceDetailPage from '@/workspaces/inventory/DeviceDetailPage';
import { LoginPage, SetupPage } from '@/workspaces/auth/AuthPages';
import { FamilyView, KioskView } from '@/workspaces/status/StatusPages';
import { BASE_PATH } from '@/lib/base';

function RegisteredPage() {
  const { workspace, page } = useParams({ strict: false }) as { workspace: string; page?: string };
  const pages = useRegistry(registries.pages, (p) => p.workspace === workspace);
  const def = page ? pages.find((p) => p.slug === page) : pages[0];
  if (!def) return <EmptyState title="Page not found">Nothing is registered at this address.</EmptyState>;
  const C = def.component;
  return <Suspense fallback={<Spinner />}>{C ? <C key={def.id} /> : <StubPage page={def} />}</Suspense>;
}

const loose = (s: Record<string, unknown>) => s as Record<string, string | number | undefined>;

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: '/login', component: LoginPage });
const setupRoute = createRoute({ getParentRoute: () => rootRoute, path: '/setup', component: SetupPage });
// Full-screen status pages, outside the shell (§14).
const kioskRoute = createRoute({ getParentRoute: () => rootRoute, path: '/kiosk', component: KioskView });
const statusRoute = createRoute({ getParentRoute: () => rootRoute, path: '/status', component: FamilyView });
const shellRoute = createRoute({ getParentRoute: () => rootRoute, id: 'shell', component: AppShell });
const indexRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  component: () => <Navigate to="/overview" replace />,
});
const deviceRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/inventory/devices/$deviceId',
  validateSearch: loose,
  component: DeviceDetailPage,
});
const workspaceRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/$workspace',
  validateSearch: loose,
  component: RegisteredPage,
});
const pageRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/$workspace/$page',
  validateSearch: loose,
  component: RegisteredPage,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  setupRoute,
  kioskRoute,
  statusRoute,
  shellRoute.addChildren([indexRoute, deviceRoute, workspaceRoute, pageRoute]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent', basepath: BASE_PATH || '/' });

// Deliberately not registering `router` globally for strict path typing: workspace pages are
// registry-driven, so their paths exist only at runtime (see DECISIONS.md).
