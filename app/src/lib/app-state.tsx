/**
 * App-wide UI state: current user, active site, unit system, theme and closet mode.
 * Units and closet mode are per-browser preferences (localStorage) that default to the
 * server's display settings, so a viewer can switch units without changing them for everyone.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  hasRole,
  type DisplaySettings,
  type Role,
  type Site,
  type UnitSystem,
  type BranchView,
  type ShareMe,
  type User,
} from '@homenet/shared';
import { setPlanContext } from './api';
import { syncIfStale, useOffline } from './offline';
import { useBranches, useDisplay, useMe, useSites } from './queries';

interface AppState {
  user: User | null;
  authDisabled: boolean;
  /** Set when the app was opened from a read-only share link. */
  share: ShareMe | null;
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
  /** Open plan branches of the active site. */
  branches: BranchView[];
  /** The branch being worked on (null = main). Remembered per site. */
  branch: BranchView | null;
  setBranchId: (id: string | null) => void;
  /** Viewing main as it was at this moment (read-only), or null for now. */
  asOf: string | null;
  setAsOf: (iso: string | null) => void;
}

/** Queries that are the same on every branch and moment (served from main). */
const APP_WIDE = new Set(['me', 'display', 'sites', 'branches', 'templates', 'users']);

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
  // A share link may not list sites; it gets its one site from /share/me instead.
  const sites = useSites(authed && !me.data?.share);
  const display = useDisplay(authed);
  const [siteId, setSiteId] = useStored<string>('hn.site', null);
  const [unitsPref, setUnitsPref] = useStored<UnitSystem>('hn.units', null);
  const [closetPref, setClosetPref] = useStored<'1' | '0'>('hn.closet', '0');
  const [live, setLive] = useState(false);

  const share = me.data?.share ?? null;
  const list = useMemo<Site[]>(
    () =>
      share
        ? [
            {
              id: share.siteId,
              name: share.siteName,
              address: null,
              timezone: null,
              domain: null,
              notes: null,
              createdAt: '',
              updatedAt: '',
            },
          ]
        : (sites.data ?? []),
    [share, sites.data],
  );
  // A share link covers one site; ignore whatever this browser last had open.
  const site = list.find((s) => s.id === (share?.siteId ?? siteId)) ?? list[0] ?? null;

  // ---- plan branch and timeline ----
  const qc = useQueryClient();
  const branchList = useBranches(authed && !share ? site?.id : undefined);
  const openBranches = useMemo(
    () => (branchList.data ?? []).filter((b) => b.status === 'open'),
    [branchList.data],
  );
  const [branchBySite, setBranchBySite] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem('hn.branches') ?? '{}') as Record<string, string>;
    } catch {
      return {};
    }
  });
  const wanted = site ? (branchBySite[site.id] ?? null) : null;
  // Trust the remembered branch until the list says it's closed, so a reload doesn't flash main.
  const branchId = wanted && (!branchList.data || openBranches.some((b) => b.id === wanted)) ? wanted : null;
  const branch = openBranches.find((b) => b.id === branchId) ?? null;
  const [asOf, setAsOf] = useState<string | null>(null);
  setPlanContext({ branch: branchId, asOf });
  // Until the site is known the branch isn't either; don't count that as a switch.
  const shown = site ? `${branchId}|${asOf}` : null;
  const lastShown = useRef<string | null>(null);
  useEffect(() => {
    if (shown == null) return;
    const prev = lastShown.current;
    lastShown.current = shown;
    if (prev == null || prev === shown) return;
    // Every cached plan answer was for the other version of the plan. App-wide ones stay.
    void qc.resetQueries({ predicate: (q) => !APP_WIDE.has(String(q.queryKey[0])) });
  }, [shown, qc]);
  const setBranchId = useCallback(
    (id: string | null) => {
      if (!site) return;
      setAsOf(null);
      setBranchBySite((cur) => {
        const next = { ...cur };
        if (id) next[site.id] = id;
        else delete next[site.id];
        localStorage.setItem('hn.branches', JSON.stringify(next));
        return next;
      });
    },
    [site],
  );
  const units: UnitSystem = unitsPref ?? display.data?.units ?? 'imperial';
  const closet = closetPref === '1';
  const theme = display.data?.theme ?? 'dark';

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.classList.toggle('light', theme === 'light');
    root.classList.toggle('closet', closet);
  }, [theme, closet]);

  // Keep this device's offline copy current: on start, on reconnect and on switching site.
  const offline = useOffline();
  const syncSite =
    authed && !share && !branchId && !asOf && offline.enabled && offline.online ? site?.id : null;
  useEffect(() => {
    if (syncSite) syncIfStale(syncSite);
  }, [syncSite]);

  const role = me.data?.user?.role;
  const value: AppState = {
    user: me.data?.user ?? null,
    authDisabled: me.data?.authDisabled ?? false,
    share,
    // The past is read-only for everyone, and so is a share link and an offline copy.
    can: (r) => hasRole(role, r) && ((!asOf && !share && offline.online) || r === 'viewer'),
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
    branches: openBranches,
    branch,
    setBranchId,
    asOf,
    setAsOf,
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
