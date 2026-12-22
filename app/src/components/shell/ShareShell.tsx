/**
 * The layout for a read-only share link (Phase 17): no sidebar, palette, branches or editing, just
 * the shared view(s) of one site. The server enforces the same limits; this only keeps the UI honest.
 */
import { Link, Navigate, Outlet, useRouterState } from '@tanstack/react-router';
import { Eye, LogOut } from 'lucide-react';
import { SHARE_VIEWS, type ShareMe, type ShareView } from '@homenet/shared';
import { leaveShare } from '@/lib/share';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { Toaster } from '@/lib/toast';
import { withBase } from '@/lib/base';

const VIEW_KEYS = Object.keys(SHARE_VIEWS) as ShareView[];

export function sharedViews(share: ShareMe): ShareView[] {
  if (share.scope === 'site') return VIEW_KEYS;
  if (share.scope === 'view' && share.view) return [share.view];
  return [];
}

export function ShareShell({ share }: { share: ShareMe }) {
  const path = useRouterState({ select: (s) => s.location.pathname });
  if (share.scope === 'kiosk') return <Navigate to="/kiosk" replace />;
  const views = sharedViews(share);
  const allowed = views.map((v) => SHARE_VIEWS[v].path);
  // Device pages are open to a whole-site link (they read /devices, which it covers).
  const ok =
    allowed.some((p) => path === p) || (share.scope === 'site' && path.startsWith('/inventory/devices/'));
  if (!ok) return <Navigate to={allowed[0] ?? '/network/map'} replace />;
  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-border bg-panel px-4 py-2 print:hidden">
        <img src={withBase('/favicon.svg')} alt="" className="size-6" />
        <span className="font-semibold">{share.siteName}</span>
        <Badge tone="info">
          <Eye className="mr-1 inline size-3" />
          Read-only shared view
        </Badge>
        <nav className="flex flex-wrap gap-1" aria-label="Shared views">
          {views.map((v) => (
            <Link
              key={v}
              to={SHARE_VIEWS[v].path}
              className={cn(
                'rounded-md px-2 py-1 text-sm hover:bg-panel-2',
                path === SHARE_VIEWS[v].path && 'bg-panel-2 font-medium',
              )}
            >
              {SHARE_VIEWS[v].label}
            </Link>
          ))}
        </nav>
        <span className="ml-auto text-xs text-muted">
          {share.name} · expires {new Date(share.expiresAt).toLocaleDateString()}
        </span>
        <Button size="sm" variant="ghost" onClick={leaveShare}>
          <LogOut className="size-4" /> Leave
        </Button>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1400px] p-4 md:p-6">
          <Outlet />
        </div>
      </main>
      <Toaster />
    </div>
  );
}

/** Shown when the link has expired, was revoked, or the server refused it. */
export function ShareExpired() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-lg font-semibold">This share link no longer works</h1>
      <p className="max-w-md text-sm text-muted">
        It has expired or was revoked. Ask whoever sent it for a new one.
      </p>
      <Button onClick={leaveShare}>Go to the app</Button>
    </div>
  );
}
