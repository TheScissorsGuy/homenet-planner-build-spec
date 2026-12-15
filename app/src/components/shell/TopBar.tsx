import { useNavigate } from '@tanstack/react-router';
import {
  Bell,
  GitBranch,
  History,
  LogOut,
  Menu as MenuIcon,
  Ruler,
  Search,
  Smartphone,
  User,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useAlerts } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/misc';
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
  const openAlerts = alerts.data?.length ?? 0;

  const logout = async () => {
    await api.post('/auth/logout');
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

      <Tip content="Plan branches (what-if copies of the plan) arrive in Phase 10">
        <span>
          <Button variant="outline" size="sm" disabled aria-label="Plan branch: main">
            <GitBranch />
            main
          </Button>
        </span>
      </Tip>

      <Tip content="Timeline scrubber: view the network as of any past date (Phase 10). Every edit is already being recorded.">
        <span className="hidden items-center gap-1.5 lg:flex">
          <History className="size-4 text-muted" />
          <input
            type="range"
            disabled
            aria-label="Timeline (Phase 10)"
            className="w-28 opacity-50"
            defaultValue={100}
          />
          <span className="text-xs text-muted">Now</span>
        </span>
      </Tip>

      <button
        type="button"
        onClick={onOpenPalette}
        className="mx-auto flex h-8 w-full max-w-md items-center gap-2 rounded-md border border-border bg-bg/60 px-3 text-sm text-muted hover:border-accent/60"
      >
        <Search className="size-4" />
        <span className="flex-1 text-left">Search or run a command…</span>
        <Kbd>Ctrl K</Kbd>
      </button>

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

      <Tip content={openAlerts ? `${openAlerts} open alert(s)` : 'No open alerts'}>
        <Button variant="ghost" size="icon-sm" aria-label="Alerts" className="relative">
          <Bell />
          {openAlerts ? (
            <span className="absolute -top-0.5 -right-0.5 rounded-full bg-danger px-1 text-[10px] leading-4 text-white">
              {openAlerts}
            </span>
          ) : null}
        </Button>
      </Tip>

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
          {!app.authDisabled ? (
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
