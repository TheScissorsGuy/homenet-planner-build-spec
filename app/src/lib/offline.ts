/**
 * Offline copy: keeps the pages you need at the rack readable with no connection (a basement with
 * no signal, or the network you're fixing being the one that's down).
 *
 * - The service worker (vite.config.ts builds `sw.js`) keeps the app itself, so it opens offline.
 * - This module keeps the data: the query answers behind the device, rack, patch-panel and closet
 *   pages are saved in this browser's IndexedDB and restored on start. A sync fetches them for
 *   every device, rack and patch panel of the open site, so pages you never opened work too.
 * - Only main is kept (never a branch or the past), share links and kiosks never keep anything,
 *   and logging out or the session ending deletes the copy. Editing is off while offline.
 *
 * Keeping a copy is a per-browser choice, on by default once the app is installed on a phone.
 */
import { useSyncExternalStore } from 'react';
import {
  dehydrate,
  hydrate,
  onlineManager,
  type DehydratedState,
  type QueryClient,
} from '@tanstack/react-query';
import type { Device, Rack } from '@homenet/shared';
import { planContext, setNetworkFailureHandler } from './api';
import { shareToken } from './share';
import { deviceQuery, elevationQuery, patchMapQuery, qk, siteQuery } from './queries';
import { inHomeAssistant, withBase } from './base';

declare const __HOMENET_BUILD__: string;
/** A copy saved by another build may not match this build's pages, so it's dropped. */
const BUILD = typeof __HOMENET_BUILD__ === 'string' ? __HOMENET_BUILD__ : 'dev';

const DB = 'homenet';
const STORE = 'offline';
const KEY = 'copy';
const PREF = 'hn.offline';
/** A sync on start or reconnect is skipped if the copy is fresher than this. */
const RESYNC_MS = 10 * 60_000;

/** Query keys the copy keeps: what the device, rack, patch-panel and closet pages read. */
const KEEP = new Set(['me', 'display', 'sites', 'floors', 'rooms', 'racks', 'devices', 'device', 'links']);
const KEEP_OPS = new Set(['elevation', 'patch-map']);
const kept = (key: readonly unknown[]) =>
  key[0] === 'device'
    ? key.length === 2 // a device's detail, not its decommission preview
    : KEEP.has(String(key[0])) || (key[0] === 'ops' && KEEP_OPS.has(String(key[1])));

interface Copy {
  build: string;
  userId: string;
  siteId: string;
  savedAt: string;
  syncedAt: string | null;
  counts: { devices: number; racks: number; panels: number };
  state: DehydratedState;
}

export interface OfflineState {
  /** Keep a copy on this device (the stored choice, or installed = on). */
  enabled: boolean;
  online: boolean;
  syncing: boolean;
  error: string | null;
  copy: Omit<Copy, 'state' | 'build'> | null;
  /** The browser offered to install the app (Chrome/Edge/Android). */
  canInstall: boolean;
  installed: boolean;
  /** Service workers, and so installing and opening offline, need HTTPS (or localhost). */
  secure: boolean;
}

// ---------------------------------------------------------------- store

const installed = () =>
  typeof matchMedia === 'function' &&
  (matchMedia('(display-mode: standalone)').matches ||
    (navigator as { standalone?: boolean }).standalone === true);
const storedPref = () => localStorage.getItem(PREF);
const allowed = () => !shareToken() && !/^\/(kiosk|status)(\/|$)/.test(location.pathname);

let state: OfflineState = {
  enabled: allowed() && (storedPref() ? storedPref() === '1' : installed()),
  online: true,
  syncing: false,
  error: null,
  copy: null,
  canInstall: false,
  installed: installed(),
  secure: typeof isSecureContext === 'boolean' ? isSecureContext : true,
};
const listeners = new Set<() => void>();
const set = (patch: Partial<OfflineState>) => {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const useOffline = (): OfflineState => useSyncExternalStore(subscribe, () => state);
export const offlineState = () => state;

// ---------------------------------------------------------------- IndexedDB

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(d.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  } finally {
    d.close();
  }
}
const readCopy = () => idb<Copy | undefined>('readonly', (s) => s.get(KEY));
const writeCopy = (c: Copy) => idb('readwrite', (s) => s.put(c, KEY));
const deleteCopy = () => idb('readwrite', (s) => s.delete(KEY));
const summary = ({ state: _s, build: _b, ...rest }: Copy) => rest;

// ---------------------------------------------------------------- reachability

let probe: ReturnType<typeof setInterval> | undefined;
/** A request failed before reaching the server: treat the app as offline until the server answers. */
function networkFailed() {
  if (!navigator.onLine || probe) return; // the browser's own offline event covers that case
  onlineManager.setOnline(false);
  probe = setInterval(() => {
    if (!navigator.onLine) return;
    void fetch(withBase('/api/v1/health'), { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) return;
        clearInterval(probe);
        probe = undefined;
        onlineManager.setOnline(true);
      })
      .catch(() => {});
  }, 10_000);
}

// ---------------------------------------------------------------- persist and restore

let client: QueryClient | null = null;
/** The site on screen, which the copy is for. */
let currentSite: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function canKeep(): boolean {
  const plan = planContext();
  return state.enabled && allowed() && !plan.branch && !plan.asOf;
}

/** Save the kept queries now. */
async function persist(syncedAt?: string): Promise<void> {
  const qc = client;
  if (!qc || !canKeep()) return;
  const me = qc.getQueryData<{ user: { id: string } | null }>(qk.me);
  const siteId = currentSite;
  if (!me?.user || !siteId) return;
  const devices = qc.getQueryData<Device[]>(qk.devices(siteId)) ?? [];
  const copy: Copy = {
    build: BUILD,
    userId: me.user.id,
    siteId,
    savedAt: new Date().toISOString(),
    syncedAt: syncedAt ?? state.copy?.syncedAt ?? null,
    counts: {
      devices: devices.length,
      racks: qc.getQueryData<Rack[]>(qk.racks(siteId))?.length ?? 0,
      panels: devices.filter((d) => d.type === 'patch_panel').length,
    },
    state: dehydrate(qc, {
      shouldDehydrateQuery: (q) => q.state.status === 'success' && kept(q.queryKey),
    }),
  };
  try {
    await writeCopy(copy);
    set({ copy: summary(copy) });
  } catch {
    // Storage full or blocked (private browsing): the app still works online.
  }
}
const persistSoon = () => {
  clearTimeout(timer);
  timer = setTimeout(() => void persist(), 2_000);
};

/**
 * Wire the query client up: restore the saved copy (before the first render, so an offline start
 * shows it at once), follow the connection, and save kept answers as they arrive.
 */
export async function initOffline(qc: QueryClient): Promise<void> {
  client = qc;
  onlineManager.setOnline(navigator.onLine);
  set({ online: onlineManager.isOnline() });
  onlineManager.subscribe((online) => set({ online }));
  setNetworkFailureHandler(networkFailed);
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e as InstallPrompt;
    set({ canInstall: true });
  });
  addEventListener('appinstalled', () => set({ canInstall: false, installed: true }));

  if (state.enabled) {
    try {
      const copy = await readCopy();
      if (copy && copy.build === BUILD) {
        // A branch remembered for this site would show the copy (main) under the branch's name.
        const branches = JSON.parse(localStorage.getItem('hn.branches') ?? '{}') as Record<string, string>;
        if (!branches[copy.siteId]) hydrate(qc, copy.state);
        set({ copy: summary(copy) });
      } else if (copy) await deleteCopy();
    } catch {
      // No IndexedDB here: nothing to restore.
    }
  }
  qc.getQueryCache().subscribe((e) => {
    if (e.type === 'updated' && e.action.type === 'success' && kept(e.query.queryKey)) persistSoon();
  });
}

/** Turn keeping a copy on or off for this browser. Off deletes the copy. */
export async function setOfflineEnabled(on: boolean): Promise<void> {
  localStorage.setItem(PREF, on ? '1' : '0');
  set({ enabled: on && allowed() });
  if (!on) await clearOffline();
}

/** Delete the copy (logging out, the session ending, turning it off). */
export async function clearOffline(): Promise<void> {
  clearTimeout(timer);
  try {
    await deleteCopy();
  } catch {
    // Nothing stored.
  }
  set({ copy: null });
}

/** Run `fn` over `items`, a few at a time. */
async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<unknown>): Promise<number> {
  let failed = 0;
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const item = items[i++]!;
        await fn(item).catch(() => failed++);
      }
    }),
  );
  return failed;
}

let running: Promise<void> | null = null;
/**
 * Fetch everything the copy keeps for a site: devices with their ports, IPs and connections,
 * racks with their elevations, patch panels with their maps, and the rooms they sit in.
 */
export function syncOffline(siteId: string): Promise<void> {
  const qc = client;
  if (!qc || !canKeep() || !state.online) return Promise.resolve();
  currentSite = siteId;
  running ??= (async () => {
    set({ syncing: true, error: null });
    try {
      const get = <T>(o: { queryKey: readonly unknown[]; queryFn: () => Promise<T> }) =>
        qc.fetchQuery({ ...o, staleTime: 0 });
      const [devices, racks] = await Promise.all([
        get(siteQuery<Device[]>(qk.devices(siteId), '/devices', siteId)),
        get(siteQuery<Rack[]>(qk.racks(siteId), '/racks', siteId)),
        get(siteQuery(qk.rooms(siteId), '/rooms', siteId)),
        get(siteQuery(qk.floors(siteId), '/floors', siteId)),
        get(siteQuery(qk.links(siteId), '/links', siteId)),
      ]);
      const failed =
        (await pool(devices, 4, (d) => get(deviceQuery(d.id)))) +
        (await pool(racks, 4, (r) => get(elevationQuery(r.id)))) +
        (await pool(
          devices.filter((d) => d.type === 'patch_panel'),
          4,
          (d) => get(patchMapQuery(d.id)),
        ));
      await persist(new Date().toISOString());
      if (failed) set({ error: `${failed} item(s) couldn't be fetched; the rest are saved.` });
    } catch (e) {
      set({ error: (e as Error).message });
    } finally {
      set({ syncing: false });
      running = null;
    }
  })();
  return running;
}

/** Sync if the copy is missing, for another site, or older than a few minutes. */
export function syncIfStale(siteId: string): void {
  currentSite = siteId;
  const c = state.copy;
  const fresh = c?.syncedAt && c.siteId === siteId && Date.now() - Date.parse(c.syncedAt) < RESYNC_MS;
  if (!fresh) void syncOffline(siteId);
}

// ---------------------------------------------------------------- install

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let installPrompt: InstallPrompt | null = null;
export async function installApp(): Promise<void> {
  if (!installPrompt) return;
  await installPrompt.prompt();
  const { outcome } = await installPrompt.userChoice;
  installPrompt = null;
  set({ canInstall: false, installed: outcome === 'accepted' || state.installed });
}

/**
 * Register the service worker (production builds only; it needs HTTPS or localhost). Not inside
 * Home Assistant's sidebar: the Home Assistant app is what's installed there.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !state.secure || inHomeAssistant) return;
  addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
