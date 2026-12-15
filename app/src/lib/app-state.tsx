/**
 * App-wide UI state: current user, active site, unit system, theme and closet mode.
 * Units and closet mode are per-browser preferences (localStorage) that default to the
 * server's display settings, so a viewer can switch units without changing them for everyone.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  hasRole,
  type DisplaySettings,
  type Role,
  type Site,
  type UnitSystem,
  type User,
} from '@homenet/shared';
import { useDisplay, useMe, useSites } from './queries';

interface AppState {
  user: User | null;
  authDisabled: boolean;
  can: (role: Role) => boolean;
  sites: Site[];
  site: Site | null;
  setSiteId: (id: string) => void;
  units: UnitSystem;
  setUnits: (u: UnitSystem) => void;
  closet: boolean;
  setCloset: (v: boolean) => void;
  display: DisplaySettings | undefined;
  live: boolean;
  setLive: (v: boolean) => void;
}

const Ctx = createContext<AppState | null>(null);

function useStored<T extends string>(key: string, fallback: T | null): [T | null, (v: T | null) => void] {
  const [v, setV] = useState<T | null>(() => (localStorage.getItem(key) as T | null) ?? fallback);
  const set = useCallback(
    (next: T | null) => {
      if (next == null) localStorage.removeItem(key);
      else localStorage.setItem(key, next);
      setV(next);
    },
    [key],
  );
  return [v, set];
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const me = useMe();
  const authed = !!me.data?.user;
  const sites = useSites(authed);
  const display = useDisplay(authed);
  const [siteId, setSiteId] = useStored<string>('hn.site', null);
  const [unitsPref, setUnitsPref] = useStored<UnitSystem>('hn.units', null);
  const [closetPref, setClosetPref] = useStored<'1' | '0'>('hn.closet', '0');
  const [live, setLive] = useState(false);

  const list = useMemo(() => sites.data ?? [], [sites.data]);
  const site = list.find((s) => s.id === siteId) ?? list[0] ?? null;
  const units: UnitSystem = unitsPref ?? display.data?.units ?? 'imperial';
  const closet = closetPref === '1';
  const theme = display.data?.theme ?? 'dark';

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.classList.toggle('light', theme === 'light');
    root.classList.toggle('closet', closet);
  }, [theme, closet]);

  const role = me.data?.user?.role;
  const value: AppState = {
    user: me.data?.user ?? null,
    authDisabled: me.data?.authDisabled ?? false,
    can: (r) => hasRole(role, r),
    sites: list,
    site,
    setSiteId: (id) => setSiteId(id),
    units,
    setUnits: (u) => setUnitsPref(u),
    closet,
    setCloset: (v) => setClosetPref(v ? '1' : '0'),
    display: display.data,
    live,
    setLive,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppStateProvider');
  return v;
}

/** The active site's id. Pages under the shell can rely on it being set. */
export function useSiteId(): string {
  return useApp().site?.id ?? '';
}
