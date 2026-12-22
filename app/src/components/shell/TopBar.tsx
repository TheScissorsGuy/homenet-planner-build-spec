import { Link, useNavigate } from '@tanstack/react-router';
import { Popover } from 'radix-ui';
import { Bell, CloudOff, LogOut, Menu as MenuIcon, Ruler, Search, Smartphone, User } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { clearOffline, useOffline } from '@/lib/offline';
import { useAlerts, useApiMutation, useMe, type AlertRow } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Badge, Kbd } from '@/components/ui/misc';
import { Select } from '@/components/ui/input';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Tip,
} from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import { BranchSwitcher, TimelineScrubber } from './PlanControls';

export function TopBar({
  onOpenPalette,
  onToggleNav,
}: {
  onOpenPalette: () => void;
  onToggleNav: () => void;
}) {
  const app = useApp();
  const alerts = useAlerts(app.site?.id);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const openAlerts = alerts.data?.filter((a) => a.status === 'open').length ?? 0;
  const offline = useOffline();
  const me = useMe();

  const logout = async () => {
    await api.post('/auth/logout');
    await clearOffline();
    qc.clear();
    void navigate({ to: '/login' });
  };

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-panel px-2 md:px-3">
      <Button
        variant="ghost"
        size="icon-sm"
        className="md:hidden"
        onClick={onToggleNav}
        aria-label="Open navigation"
      >
        <MenuIcon />
      </Button>

      <label className="sr-only" htmlFor="site-switcher">
        Site
      </label>
      <Select
        id="site-switcher"
        value={app.site?.id ?? ''}
        onChange={(e) => app.setSiteId(e.target.value)}
        className="h-8 w-auto max-w-44 font-medium"
      >
        {app.sites.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>

      <BranchSwitcher />

      <TimelineScrubber />

      <button
        type="button"
        onClick={onOpenPalette}
        className="mx-auto flex h-8 w-full max-w-md items-center gap-2 rounded-md border border-border bg-bg/60 px-3 text-sm text-muted hover:border-accent/60"
      >
        <Search className="size-4" />
        <span className="flex-1 text-left">Search or run a command…</span>
        <Kbd>Ctrl K</Kbd>
      </button>

      {!offline.online ? (
        <Tip
          content={
            offline.copy
              ? `No connection to the server. Showing this device's copy from ${new Date(offline.copy.savedAt).toLocaleString()}; editing is off.`
              : 'No connection to the server, and this device has no offline copy. Editing is off.'
          }
        >
          <Link
            to="/settings/offline"
            data-testid="offline-chip"
            className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-warn/50 bg-warn/10 px-2 text-xs font-medium text-warn"
          >
            <CloudOff className="size-3.5" /> Offline
          </Link>
        </Tip>
      ) : null}

      <Tip content={app.live ? 'Live updates connected' : 'Live updates disconnected; retrying'}>
        <span
          className={cn('size-2 shrink-0 rounded-full', app.live ? 'bg-ok' : 'bg-warn animate-pulse')}
          aria-label={app.live ? 'Live' : 'Offline'}
        />
      </Tip>

      <Tip content={`Units: ${app.units} (click to switch)`}>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => app.setUnits(app.units === 'metric' ? 'imperial' : 'metric')}
          aria-label={`Switch to ${app.units === 'metric' ? 'imperial' : 'metric'} units`}
        >
          <Ruler />
          <span className="hidden sm:inline">{app.units === 'metric' ? 'm' : 'ft'}</span>
        </Button>
      </Tip>

      <Tip content="Closet mode: big touch targets for a tablet at the rack">
        <Button
          variant={app.closet ? 'secondary' : 'ghost'}
          size="icon-sm"
          aria-pressed={app.closet}
          aria-label="Closet mode"
          onClick={() => app.setCloset(!app.closet)}
        >
          <Smartphone />
        </Button>
      </Tip>

      <Popover.Root>
        <Tip content={openAlerts ? `${openAlerts} open alert(s)` : 'No open alerts'}>
          <Popover.Trigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Alerts" className="relative">
              <Bell />
              {openAlerts ? (
                <span className="absolute -top-0.5 -right-0.5 rounded-full bg-danger px-1 text-[10px] leading-4 text-white">
                  {openAlerts}
                </span>
              ) : null}
            </Button>
          </Popover.Trigger>
        </Tip>
        <Popover.Portal>
          <Popover.Content
            align="end"
            sideOffset={6}
            className="z-50 w-[min(26rem,calc(100vw-1rem))] rounded-lg border border-border bg-panel shadow-xl"
          >
            <AlertsList alerts={alerts.data ?? []} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Account">
            <User />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuLabel>
            {app.user?.displayName ?? app.user?.username} · {app.user?.role}
          </MenuLabel>
          <MenuSeparator />
          <MenuItem onSelect={() => void navigate({ to: '/settings/display' })}>Display settings</MenuItem>
          {me.data?.homeAssistant ? (
            <MenuItem disabled>Signed in by Home Assistant</MenuItem>
          ) : !app.authDisabled ? (
            <MenuItem onSelect={() => void logout()}>
              <LogOut /> Sign out
            </MenuItem>
          ) : (
            <MenuItem disabled>Login disabled (AUTH_DISABLED)</MenuItem>
          )}
        </MenuContent>
      </Menu>
    </header>
  );
}

/** Where to go to deal with an alert. */
function alertTarget(a: AlertRow): { to: string; search?: Record<string, string> } {
  if (a.entityType === 'mac_sighting') return { to: '/security/hardening', search: { tab: 'macs' } };
  if (a.entityType === 'finding') return { to: '/overview/issues' };
  return { to: '/overview' };
}

const SEVERITY_TONE: Record<string, 'danger' | 'warn' | 'info'> = {
  error: 'danger',
  warning: 'warn',
  info: 'info',
};

/** Open and acknowledged alerts, newest first: acknowledge to quiet the bell, resolve to close. */
function AlertsList({ alerts }: { alerts: AlertRow[] }) {
  const navigate = useNavigate();
  const app = useApp();
  const patch = useApiMutation(
    (v: { id: string; status: 'acknowledged' | 'resolved' }) =>
      api.patch(`/alerts/${v.id}`, { status: v.status }),
    [['alerts'], ['overview']],
  );
  const editor = app.can('editor');
  return (
    <div data-testid="alerts-panel">
      <div className="border-b border-border px-3 py-2 text-sm font-semibold">Alerts</div>
      {!alerts.length ? (
        <p className="px-3 py-4 text-sm text-muted">Nothing needs attention.</p>
      ) : (
        <ul className="max-h-[60vh] divide-y divide-border/60 overflow-y-auto">
          {alerts.map((a) => {
            const t = alertTarget(a);
            return (
              <li
                key={a.id}
                className={cn('px-3 py-2', a.status === 'acknowledged' && 'opacity-70')}
                data-alert={a.source}
              >
                <button
                  type="button"
                  className="block w-full text-left text-sm hover:text-accent"
                  onClick={() => void navigate({ to: t.to as '/', search: (t.search ?? {}) as never })}
                >
                  <Badge tone={SEVERITY_TONE[a.severity] ?? 'warn'} className="mr-1.5">
                    {a.severity}
                  </Badge>
                  {a.message}
                </button>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-muted">
                  {a.createdAt.slice(0, 10)}
                  {a.status === 'acknowledged' ? ' · acknowledged' : ''}
                  {editor ? (
                    <span className="ml-auto flex gap-1">
                      {a.status === 'open' ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2"
                          disabled={patch.isPending}
                          onClick={() => patch.mutate({ id: a.id, status: 'acknowledged' })}
                        >
                          Acknowledge
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2"
                        disabled={patch.isPending}
                        onClick={() => patch.mutate({ id: a.id, status: 'resolved' })}
                      >
                        Resolve
                      </Button>
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
