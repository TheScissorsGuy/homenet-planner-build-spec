import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChannelChange, LintReport, WifiView } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'catalog');

describe('Wi-Fi API', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const device = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  const view = async () => (await call('GET', `/wifi?siteId=${siteId}`)).json<WifiView>();
  const lintIds = async () =>
    (await call('GET', `/lint?siteId=${siteId}`)).json<LintReport>().findings.map((f) => f.ruleId);

  beforeAll(async () => {
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('shows SSIDs, APs with radios, the scene and the planted conflict', async () => {
    const v = await view();
    expect(v.ssids.map((x) => [x.name, x.vlan?.vid])).toEqual([
      ['Guest', 60],
      ['Home', 20],
      ['Home-IoT', 40],
    ]);
    expect(v.ssids.find((x) => x.name === 'Guest')!.vlanMissingOn).toEqual([device('ap-upstairs').id]);
    expect(v.aps.map((a) => a.name)).toEqual(['ap-garage', 'ap-living', 'ap-upstairs']);
    const living = v.aps.find((a) => a.name === 'ap-living')!;
    expect(living.radios.map((r) => [r.band, r.channel, r.widthMhz])).toEqual([
      ['2.4', 1, 20],
      ['5', 36, 80],
    ]);
    expect(living.ssidIds).toHaveLength(3);
    expect(v.scene.aps).toHaveLength(3);
    expect(v.scene.walls.length).toBeGreaterThan(10);
    expect(v.scene.walls.some((w) => w.openings.length > 0)).toBe(true);
    expect(v.conflicts).toEqual([
      expect.objectContaining({ a: living.id, b: device('ap-upstairs').id, band: '5', kind: 'co' }),
    ]);
  });

  it('creates and edits SSIDs, checking the VLAN and APs', async () => {
    const vlan = db.select().from(s.vlans).where(eq(s.vlans.vid, 60)).get()!;
    const created = await call('POST', '/ssids', {
      siteId,
      name: 'Cafe',
      security: 'open',
      vlanId: vlan.id,
      apIds: [device('ap-garage').id],
    });
    expect(created.statusCode).toBe(201);
    expect(await lintIds()).toContain('wifi.open-network');
    const bad = await call('POST', '/ssids', { siteId, name: 'x', apIds: [device('nas-01').id] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/isn't an access point/);
    const id = created.json<{ id: string }>().id;
    expect((await call('PATCH', `/ssids/${id}`, { security: 'owe' })).statusCode).toBe(200);
    expect(await lintIds()).not.toContain('wifi.open-network');
    expect((await call('DELETE', `/ssids/${id}`)).statusCode).toBe(204);
  });

  it('saves radios and refuses channels that do not exist', async () => {
    const garage = device('ap-garage').id;
    const bad = await call('PUT', `/wifi/aps/${garage}/radios`, {
      radios: [{ band: '5', channel: 14, widthMhz: 80 }],
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/isn't a 5 GHz channel/);
    const wide = await call('PUT', `/wifi/aps/${garage}/radios`, {
      radios: [{ band: '2.4', channel: 6, widthMhz: 160 }],
    });
    expect(wide.statusCode).toBe(400);
    const ok = await call('PUT', `/wifi/aps/${garage}/radios`, {
      radios: [
        { band: '2.4', channel: 11, widthMhz: 20 },
        { band: '5', channel: 149, widthMhz: 80, txPowerDbm: 20 },
      ],
    });
    expect(ok.statusCode).toBe(200);
    const g = (await view()).aps.find((a) => a.id === garage)!;
    expect(g.radios.find((r) => r.band === '5')!.txPowerDbm).toBe(20);
  });

  it('plans channels and applying the plan clears the conflict', async () => {
    const plan = (await call('GET', `/wifi/channel-plan?siteId=${siteId}&band=5`)).json<ChannelChange[]>();
    expect(plan.length).toBeGreaterThan(0);
    expect(await lintIds()).toContain('wifi.channel-overlap');
    const applied = await call('POST', '/wifi/channel-plan/apply', {
      changes: plan.map((c) => ({ deviceId: c.deviceId, band: c.band, channel: c.to, widthMhz: c.widthMhz })),
    });
    expect(applied.statusCode).toBe(200);
    expect((await view()).conflicts.filter((c) => c.band === '5')).toEqual([]);
    expect(await lintIds()).not.toContain('wifi.channel-overlap');
  });

  it('keeps Wi-Fi settings (owner) and re-lints when they change', async () => {
    const res = await call('PUT', '/settings/wifi', { regDomain: 'eu', hearDbm: -95 });
    expect(res.json()).toMatchObject({ regDomain: 'eu', hearDbm: -95, targetDbm: -67 });
    // Channel 149 isn't a European channel.
    const bad = await call('PUT', `/wifi/aps/${device('ap-garage').id}/radios`, {
      radios: [{ band: '5', channel: 149, widthMhz: 80 }],
    });
    expect(bad.statusCode).toBe(400);
    await call('PUT', '/settings/wifi', { regDomain: 'us', hearDbm: -82 });
  });
});
