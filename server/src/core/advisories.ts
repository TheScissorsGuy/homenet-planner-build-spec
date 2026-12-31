/**
 * Security advisories: storing what's imported, the optional daily KEV download, matching against
 * each site's devices, and one alert per device that needs acting on. Imports go straight into the
 * table (thousands of rows; not audited one by one). Dismissals are ordinary audited entities.
 * Alerts are re-checked whenever devices, firmware records or dismissals change.
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import {
  ADVISORY_SETTINGS_KEY,
  KEV_URL,
  alertWorthy,
  deviceAdvisoryAlert,
  matchAdvisories,
  nowIso,
  parseAdvisories,
  sortMatches,
  uuidv7,
  zAdvisorySettings,
  type Advisory,
  type AdvisoryDevice,
  type AdvisoryDismissal,
  type AdvisoryInput,
  type AdvisoryMatch,
  type AdvisoryParseResult,
  type AdvisorySettings,
  type AdvisorySource,
  type DismissReason,
} from '@homenet/shared';
import { bus } from './bus.js';
import { mutate, SYSTEM_ACTOR, type Mutator } from './mutate.js';
import { unguardedFetch } from './net-guard.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { getSetting, putSetting } from '../modules/misc.js';

export const ADVISORY_ALERT_SOURCE = 'advisories';
const STATUS_KEY = 'advisories.status';
const DAY = 86_400_000;
const MAX_BYTES = 40 * 1024 * 1024;

export interface AdvisoryStatusInfo {
  kevFetchedAt: string | null;
  kevCatalogVersion: string | null;
  kevError: string | null;
}

export interface ImportResult {
  format: AdvisoryParseResult['format'];
  added: number;
  updated: number;
  removed: number;
  errors: AdvisoryParseResult['errors'];
  catalogVersion: string | null;
}

export function advisorySettings(db: Db): AdvisorySettings {
  return zAdvisorySettings.parse(getSetting(db, 'global', ADVISORY_SETTINGS_KEY) ?? {});
}
export function advisoryStatus(db: Db): AdvisoryStatusInfo {
  return {
    kevFetchedAt: null,
    kevCatalogVersion: null,
    kevError: null,
    ...getSetting(db, 'global', STATUS_KEY),
  };
}

type AdvisoryRow = typeof s.advisories.$inferSelect;
const toAdvisory = (r: AdvisoryRow): Advisory => ({
  ...r,
  source: r.source as AdvisorySource,
  severity: r.severity as Advisory['severity'],
});

export function loadAdvisories(db: Db): Advisory[] {
  return db.select().from(s.advisories).all().map(toAdvisory);
}

function siteDevices(db: Db, siteId: string): AdvisoryDevice[] {
  return db
    .select({
      id: s.devices.id,
      name: s.devices.name,
      status: s.devices.status,
      vendor: s.devices.vendor,
      model: s.devices.model,
      os: s.devices.os,
      firmware: s.devices.firmware,
    })
    .from(s.devices)
    .where(and(eq(s.devices.siteId, siteId), ne(s.devices.status, 'retired')))
    .all();
}

function siteDismissals(db: Db, siteId: string): AdvisoryDismissal[] {
  return db
    .select()
    .from(s.advisoryDismissals)
    .where(eq(s.advisoryDismissals.siteId, siteId))
    .all()
    .map((d) => ({ ...d, reason: d.reason as DismissReason }));
}

export interface SiteMatches {
  matches: AdvisoryMatch[];
  advisories: Map<string, Advisory>;
  devices: Map<string, AdvisoryDevice>;
}

export function siteMatches(db: Db, siteId: string, all = loadAdvisories(db)): SiteMatches {
  const devices = siteDevices(db, siteId);
  const advisories = new Map(all.map((a) => [a.id, a]));
  const matches = sortMatches(matchAdvisories(devices, all, siteDismissals(db, siteId)), advisories);
  return { matches, advisories, devices: new Map(devices.map((d) => [d.id, d])) };
}

/** Insert or update parsed advisories; a KEV import replaces the previous KEV catalog. */
export function storeAdvisories(db: Db, parsed: AdvisoryParseResult): ImportResult {
  const source = parsed.format === 'kev' ? 'kev' : 'csv';
  const key = (a: Pick<AdvisoryInput, 'ref' | 'vendor' | 'product'>) =>
    `${a.ref}\u0000${a.vendor}\u0000${a.product}`;
  let added = 0;
  let updated = 0;
  let removed = 0;
  db.transaction((tx) => {
    const existing = new Map(
      tx
        .select()
        .from(s.advisories)
        .where(eq(s.advisories.source, source))
        .all()
        .map((r) => [key(r), r]),
    );
    const seen = new Set<string>();
    const now = nowIso();
    for (const a of parsed.advisories) {
      const k = key(a);
      if (seen.has(k)) continue;
      seen.add(k);
      const row = existing.get(k);
      const data = { ...a, source };
      if (!row) {
        tx.insert(s.advisories)
          .values({ id: uuidv7(), ...data, createdAt: now, updatedAt: now })
          .run();
        added++;
      } else if (
        (Object.keys(data) as Array<keyof typeof data>).some((f) => (row[f] ?? null) !== (data[f] ?? null))
      ) {
        tx.update(s.advisories)
          .set({ ...data, updatedAt: now })
          .where(eq(s.advisories.id, row.id))
          .run();
        updated++;
      }
    }
    if (source === 'kev') {
      const gone = [...existing.entries()].filter(([k]) => !seen.has(k)).map(([, r]) => r.id);
      for (let i = 0; i < gone.length; i += 500)
        tx.delete(s.advisories)
          .where(inArray(s.advisories.id, gone.slice(i, i + 500)))
          .run();
      removed = gone.length;
    }
  });
  return {
    format: parsed.format,
    added,
    updated,
    removed,
    errors: parsed.errors,
    catalogVersion: parsed.catalogVersion,
  };
}

export class AdvisoryService {
  private timer: NodeJS.Timeout | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private offBus: (() => void) | null = null;
  private downloading: Promise<ImportResult> | null = null;

  constructor(
    private readonly db: Db,
    private readonly log: (m: string) => void = () => {},
    private readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response> = (u, i) =>
      unguardedFetch(u, i),
  ) {}

  start(tickMs = 3_600_000): void {
    this.offBus = bus.onEntities((events) => {
      const relevant = events.some(
        (e) =>
          e.type === 'entity' &&
          !e.branch &&
          (e.entityType === 'device' ||
            e.entityType === 'firmware_record' ||
            e.entityType === 'advisory_dismissal'),
      );
      if (!relevant) return;
      if (this.debounce) clearTimeout(this.debounce);
      this.debounce = setTimeout(() => this.syncAll(), 500);
      this.debounce.unref();
    });
    this.syncAll();
    this.timer = setInterval(() => void this.tick(), tickMs);
    this.timer.unref();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    this.offBus?.();
  }

  /** The daily KEV download, once the owner has turned it on. */
  async tick(now = Date.now()): Promise<void> {
    if (!advisorySettings(this.db).kevDownload) return;
    const last = advisoryStatus(this.db).kevFetchedAt;
    if (last && now - Date.parse(last) < DAY - 60_000) return;
    await this.downloadKev().catch((e: Error) => this.log(`[advisories] ${e.message}`));
  }

  import(text: string): ImportResult {
    const result = storeAdvisories(this.db, parseAdvisories(text));
    if (result.format === 'kev')
      putSetting(this.db, 'global', STATUS_KEY, {
        ...advisoryStatus(this.db),
        kevCatalogVersion: result.catalogVersion,
      });
    this.syncAll();
    return result;
  }

  removeSource(source: AdvisorySource): number {
    const n = this.db.delete(s.advisories).where(eq(s.advisories.source, source)).run().changes;
    this.syncAll();
    return n;
  }

  /** GET the KEV catalog from CISA (the only outbound request here) and import it. */
  downloadKev(): Promise<ImportResult> {
    this.downloading ??= (async () => {
      try {
        const res = await this.fetchImpl(KEV_URL, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) throw new Error(`CISA answered ${res.status}`);
        const len = Number(res.headers.get('content-length') ?? 0);
        if (len > MAX_BYTES) throw new Error('The KEV file is unexpectedly large');
        const body = await res.text();
        if (body.length > MAX_BYTES) throw new Error('The KEV file is unexpectedly large');
        const parsed = parseAdvisories(body);
        if (parsed.format !== 'kev') throw new Error("That wasn't the KEV catalog");
        const result = storeAdvisories(this.db, parsed);
        putSetting(this.db, 'global', STATUS_KEY, {
          kevFetchedAt: nowIso(),
          kevCatalogVersion: result.catalogVersion,
          kevError: null,
        } satisfies AdvisoryStatusInfo);
        this.syncAll();
        return result;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        putSetting(this.db, 'global', STATUS_KEY, {
          ...advisoryStatus(this.db),
          kevFetchedAt: nowIso(),
          kevError: message,
        });
        throw e;
      } finally {
        this.downloading = null;
      }
    })();
    return this.downloading;
  }

  /** Bring every site's advisory alerts in line. Writes only when something changes. */
  syncAll(): void {
    const all = loadAdvisories(this.db);
    for (const site of this.db.select({ id: s.sites.id }).from(s.sites).all()) {
      try {
        this.syncSite(site.id, all);
      } catch (e) {
        this.log(`[advisories] ${(e as Error).message}`);
      }
    }
  }

  syncSite(siteId: string, all = loadAdvisories(this.db)): void {
    const { matches, advisories, devices } = siteMatches(this.db, siteId, all);
    const want = new Map<string, { message: string; severity: string }>();
    const byDevice = new Map<string, Array<{ match: AdvisoryMatch; advisory: Advisory }>>();
    for (const m of matches) {
      const a = advisories.get(m.advisoryId)!;
      const d = devices.get(m.deviceId)!;
      if (alertWorthy(m, a, d))
        byDevice.set(d.id, [...(byDevice.get(d.id) ?? []), { match: m, advisory: a }]);
    }
    for (const [id, items] of byDevice) want.set(id, deviceAdvisoryAlert(devices.get(id)!.name, items));

    const mine = this.db
      .select()
      .from(s.alerts)
      .where(and(eq(s.alerts.source, ADVISORY_ALERT_SOURCE), eq(s.alerts.siteId, siteId)))
      .all();
    const changes: Array<(m: Mutator) => void> = [];
    for (const a of mine) {
      const w = want.get(a.entityId ?? '');
      if (a.status !== 'resolved' && (!w || w.message !== a.message))
        changes.push((m) => m.update('alert', a.id, { status: 'resolved', resolvedAt: nowIso() }));
    }
    for (const [deviceId, w] of want) {
      // Still open (or acknowledged) with these words. One resolved by hand comes back on the next
      // change: dismissing the advisory on the device is how it's silenced for good.
      if (mine.some((a) => a.entityId === deviceId && a.message === w.message && a.status !== 'resolved'))
        continue;
      changes.push((m) =>
        m.create('alert', {
          siteId,
          severity: w.severity,
          source: ADVISORY_ALERT_SOURCE,
          entityType: 'device',
          entityId: deviceId,
          message: w.message,
          status: 'open',
        }),
      );
    }
    if (changes.length)
      mutate(this.db, { actor: SYSTEM_ACTOR }, (m) => {
        for (const c of changes) c(m);
      });
  }
}
