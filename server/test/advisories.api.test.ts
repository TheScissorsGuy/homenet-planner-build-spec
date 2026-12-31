import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, ne } from 'drizzle-orm';
import { KEV_URL } from '@homenet/shared';
import { ADVISORY_ALERT_SOURCE, AdvisoryService } from '../src/core/advisories.js';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import type { AdvisoryRow } from '../src/modules/advisories.js';
import { memDb, testApp } from './helpers.js';

const kev = (entries: Array<Record<string, string>>) =>
  JSON.stringify({ catalogVersion: '2026.12.30', count: entries.length, vulnerabilities: entries });
const DSM = {
  cveID: 'CVE-2026-90001',
  vendorProject: 'Synology',
  product: 'DiskStation Manager (DSM)',
  vulnerabilityName: 'Synology DSM Test Vulnerability',
  dateAdded: '2026-12-01',
  shortDescription: 'Test entry.',
  requiredAction: 'Apply mitigations per vendor instructions.',
  dueDate: '2026-12-22',
  knownRansomwareCampaignUse: 'Unknown',
};
const NETGEAR = { ...DSM, cveID: 'CVE-2026-90002', vendorProject: 'NETGEAR', product: 'R7000' };

describe('security advisories', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const get = async () =>
    (await app.inject({ method: 'GET', url: `/api/v1/security/advisories?siteId=${siteId}` })).json<{
      rows: AdvisoryRow[];
      counts: Record<string, number>;
      sources: Array<{ source: string; count: number }>;
      status: { kevCatalogVersion: string | null };
    }>();
  const row = (rows: AdvisoryRow[], device: string, ref: string) =>
    rows.find((r) => r.deviceName === device && r.advisory.ref === ref);
  const openAlerts = () =>
    db
      .select()
      .from(s.alerts)
      .where(and(eq(s.alerts.source, ADVISORY_ALERT_SOURCE), ne(s.alerts.status, 'resolved')))
      .all();
  const alertFor = (device: string) => {
    const id = db.select().from(s.devices).where(eq(s.devices.name, device)).get()!.id;
    return openAlerts().find((a) => a.entityId === id);
  };
  const until = async (fn: () => boolean) => {
    for (let i = 0; i < 40 && !fn(); i++) await new Promise((r) => setTimeout(r, 50));
  };

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('matches the demo advisories to the demo devices', async () => {
    const { rows, counts } = await get();
    expect(row(rows, 'sw-core', 'DEMO-2026-0001')).toMatchObject({
      status: 'affected',
      on: 'os',
      version: '7.16.1',
    });
    // One U6+ is past the fix and isn't listed; the other has no firmware recorded; the planned one too.
    expect(row(rows, 'ap-living', 'DEMO-2026-0002')).toBeUndefined();
    expect(row(rows, 'ap-upstairs', 'DEMO-2026-0002')).toMatchObject({ status: 'check' });
    expect(row(rows, 'ap-garage', 'DEMO-2026-0002')).toMatchObject({ status: 'check' });
    expect(row(rows, 'cam-driveway', 'DEMO-2026-0003')).toMatchObject({ status: 'check', on: 'model' });
    expect(row(rows, 'cam-porch', 'DEMO-2026-0003')).toMatchObject({
      status: 'dismissed',
      dismissal: { reason: 'not_affected' },
    });
    expect(row(rows, 'sw-poe', 'DEMO-2026-0004')).toMatchObject({ status: 'check', on: 'vendor' });
    expect(row(rows, 'sw-spare-8p', 'DEMO-2026-0004')).toMatchObject({ status: 'check' });
    expect(rows[0]).toMatchObject({ status: 'affected' }); // most urgent first
    expect(counts).toMatchObject({ affected: 1, dismissed: 1 });
  });

  it('raises one alert per device that needs acting on, and nothing for the rest', async () => {
    expect(alertFor('sw-core')).toMatchObject({
      severity: 'warning',
      message: 'sw-core is affected by a security advisory: DEMO-2026-0001.',
    });
    expect(alertFor('cam-driveway')?.message).toMatch(/may be affected .* exploited in the wild/);
    expect(alertFor('cam-backyard')).toBeTruthy();
    // Dismissed, planned (not in use yet), no exploit, or vendor-wide: not under the bell.
    for (const quiet of ['cam-porch', 'ap-upstairs', 'ap-garage', 'sw-poe', 'sw-spare-8p'])
      expect(alertFor(quiet), quiet).toBeUndefined();
  });

  it('clears the alert once the firmware is updated past the fix', async () => {
    const sw = db.select().from(s.devices).where(eq(s.devices.name, 'sw-core')).get()!;
    const res = await app.inject({
      method: 'PUT',
      url: `/api/v1/security/firmware/${sw.id}`,
      payload: { current: '7.16.2' },
    });
    expect(res.statusCode).toBe(200);
    await until(() => !alertFor('sw-core'));
    expect(alertFor('sw-core')).toBeUndefined();
    expect(row((await get()).rows, 'sw-core', 'DEMO-2026-0001')).toBeUndefined();
  });

  it('dismisses an advisory on one device, and can take that back', async () => {
    const cam = row((await get()).rows, 'cam-backyard', 'DEMO-2026-0003')!;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/security/advisories/dismissals',
      payload: {
        siteId,
        advisoryId: cam.advisoryId,
        deviceId: cam.deviceId,
        reason: 'accepted',
        note: 'Offline',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(alertFor('cam-backyard')).toBeUndefined();
    expect(row((await get()).rows, 'cam-backyard', 'DEMO-2026-0003')!.status).toBe('dismissed');
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/security/advisories/dismissals/${res.json().id}`,
    });
    expect(del.statusCode).toBe(204);
    expect(alertFor('cam-backyard')).toBeTruthy();
  });

  it('imports the KEV catalog, and a newer one replaces it', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/security/advisories/import',
      payload: { text: kev([DSM, NETGEAR]) },
    });
    expect(first.json()).toMatchObject({ format: 'kev', added: 2, updated: 0, removed: 0 });
    let d = await get();
    expect(row(d.rows, 'nas-01', 'CVE-2026-90001')).toMatchObject({ status: 'check', on: 'os' });
    expect(row(d.rows, 'old-router', 'CVE-2026-90002')).toBeUndefined(); // retired
    expect(d.status.kevCatalogVersion).toBe('2026.12.30');
    expect(d.sources.find((x) => x.source === 'kev')?.count).toBe(2);
    // KEV says exploited, and it names the product: under the bell.
    expect(alertFor('nas-01')?.message).toMatch(/CVE-2026-90001/);

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/security/advisories/import',
      payload: { text: kev([{ ...DSM, shortDescription: 'Updated.' }]) },
    });
    expect(second.json()).toMatchObject({ added: 0, updated: 1, removed: 1 });
    d = await get();
    expect(d.sources.find((x) => x.source === 'kev')?.count).toBe(1);
  });

  it('imports a vendor CSV, reporting rows it could not read', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/security/advisories/import',
      payload: {
        text:
          'id,vendor,product,affected,fixed,severity\n' +
          'PSA-1,Synology,DSM,< 7.2.3,7.2.3,critical\n' +
          'PSA-2,Synology,DSM,sometimes,,\n',
      },
    });
    expect(res.json()).toMatchObject({ format: 'csv', added: 1, errors: [{ line: 3 }] });
    expect(row((await get()).rows, 'nas-01', 'PSA-1')).toMatchObject({ status: 'affected' });
    expect(alertFor('nas-01')).toMatchObject({ severity: 'error' });

    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/security/advisories/import',
      payload: { text: 'just,some\nother,file' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/vendor/);

    const rm = await app.inject({ method: 'DELETE', url: '/api/v1/security/advisories?source=csv' });
    expect(rm.json()).toEqual({ removed: 1 });
    expect(row((await get()).rows, 'nas-01', 'PSA-1')).toBeUndefined();
  });

  it('downloads KEV only once the owner turns it on, and from CISA only', async () => {
    const off = await app.inject({ method: 'POST', url: '/api/v1/security/advisories/download' });
    expect(off.statusCode).toBe(409);

    const calls: string[] = [];
    const svc = new AdvisoryService(
      db,
      () => {},
      async (url) => {
        calls.push(url);
        return new Response(kev([DSM, NETGEAR]), { headers: { 'content-type': 'application/json' } });
      },
    );
    await svc.tick(); // off: nothing fetched
    expect(calls).toEqual([]);
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/advisories',
      payload: { kevDownload: true },
    });
    expect(put.json()).toEqual({ kevDownload: true });
    await svc.tick();
    expect(calls).toEqual([KEV_URL]);
    await svc.tick(); // fetched less than a day ago
    expect(calls).toHaveLength(1);
    expect((await get()).sources.find((x) => x.source === 'kev')?.count).toBe(2);

    const failing = new AdvisoryService(
      db,
      () => {},
      async () => new Response('nope', { status: 503 }),
    );
    await expect(failing.downloadKev()).rejects.toThrow(/503/);
    expect(
      (await app.inject({ method: 'GET', url: `/api/v1/security/advisories?siteId=${siteId}` })).json().status
        .kevError,
    ).toMatch(/503/);
  });
});
