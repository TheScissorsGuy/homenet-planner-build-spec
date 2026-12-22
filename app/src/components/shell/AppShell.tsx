import { Outlet, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useApp } from '@/lib/app-state';
import { connectLive } from '@/lib/live';
import { useMe } from '@/lib/queries';
import { Spinner } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { PlanBanner } from './PlanControls';
import { ExtensionsHost } from '@/lib/extensions';
import { Toaster } from '@/lib/toast';
import { withBase } from '@/lib/base';
import { shareToken } from '@/lib/share';
import { ShareExpired, ShareShell } from './ShareShell';

/** Authenticated layout: redirects to setup/login when needed, then renders sidebar + top bar + page. */
export function AppShell() {
  const me = useMe();
  const app = useApp();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [palette, setPalette] = useState(false);
  const [nav, setNav] = useState(false);

  const sharing = !!shareToken();
  useEffect(() => {
    if (!me.data || sharing) return;
    if (me.data.needsSetup) void navigate({ to: '/setup' });
    else if (!me.data.user) void navigate({ to: '/login' });
  }, [me.data, navigate, sharing]);

  const authed = !!me.data?.user;
  // Share links get no live socket (the server refuses it); they read on load and on focus.
  useEffect(
    () => (authed && !sharing ? connectLive(qc, app.setLive) : undefined),
    [authed, sharing, qc, app.setLive],
  );

  if (sharing && me.isError) return <ShareExpired />;

  if (!authed || !app.site) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-6" />
      </div>
    );
  }

  if (app.share) return <ShareShell share={app.share} />;

  return (
    <div className="flex h-full print:block print:h-auto">
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-30 flex w-60 shrink-0 flex-col border-r border-border bg-panel transition-transform md:static md:translate-x-0 print:hidden',
          nav ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-12 items-center gap-2 border-b border-border px-4">
          <img src={withBase('/favicon.svg')} alt="" className="size-6" />
          <span className="font-semibold tracking-tight">HomeNet Planner</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <Sidebar onNavigate={() => setNav(false)} />
        </div>
      </aside>
      {nav ? (
        <div className="fixed inset-0 z-20 bg-black/40 md:hidden" onClick={() => setNav(false)} />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="contents print:hidden">
          <TopBar onOpenPalette={() => setPalette(true)} onToggleNav={() => setNav((v) => !v)} />
          <PlanBanner />
        </div>
        <main className="min-h-0 flex-1 overflow-y-auto print:overflow-visible">
          <div className="mx-auto max-w-[1400px] p-4 md:p-6">
            <Outlet />
          </div>
        </main>
      </div>
      <CommandPalette open={palette} onOpenChange={setPalette} />
      <ExtensionsHost />
      <Toaster />
    </div>
  );
}
