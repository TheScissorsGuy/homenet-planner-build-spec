import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  CableRow,
  LifecycleRow,
  PatchMap,
  PowerSummary,
  RackElevation,
  SpareView,
} from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'catalog');

describe('racks, cabling, power and lifecycle API', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  let rackId = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const device = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  const port = (deviceName: string, name: string) =>
    db
      .select()
      .from(s.interfaces)
      .where(and(eq(s.interfaces.deviceId, device(deviceName).id), eq(s.interfaces.name, name)))
      .get()!.id;
  const catalog = (key: string) =>
    db.select().from(s.catalogItems).where(eq(s.catalogItems.packItemKey, key)).get()!.id;
  const elevation = async () => (await call('GET', `/racks/${rackId}/elevation`)).json<RackElevation>();

  beforeAll(async () => {
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
    rackId = db.select().from(s.racks).get()!.id;
  });
  afterAll(() => app.close());

  it('shows the seeded rack with totals and no fit problems', async () => {
    const e = await elevation();
    expect(e.occupants.map((o) => o.name)).toEqual(
      expect.arrayContaining(['fw-01', 'pp-01', 'ups-01', 'Horizontal manager']),
    );
    expect(e.analysis.totals).toMatchObject({ uHeight: 12, uUsed: 12, uFree: 0 });
    expect(e.analysis.totals.weightG).toBeGreaterThan(35_000);
    expect(e.analysis.issues).toEqual([]);
    const pp = e.occupants.find((o) => o.name === 'pp-01')!;
    expect(pp).toMatchObject({ deviceType: 'patch_panel', ports: 24 });
    expect(pp.portsUsed).toBeGreaterThan(0);
  });

  it('refuses collisions and too-deep gear but allows a free slot', async () => {
    const blank = db.select().from(s.rackItems).where(eq(s.rackItems.rackU, 12)).get()!;
    expect((await call('DELETE', `/rack-items/${blank.id}`)).statusCode).toBe(204);

    const clash = await call('POST', '/racks/place', {
      rackId,
      rackU: 11,
      deviceId: device('sw-spare-8p').id,
    });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error.message).toContain('overlap');

    const deep = await call('POST', '/rack-items', {
      siteId,
      rackId,
      kind: 'shelf',
      rackU: 12,
      depthMm: 600,
    });
    expect(deep.statusCode).toBe(409);
    expect(deep.json().error.message).toContain('450 mm');

    // Rear-mounted at U1 meets the 430 mm UPS in the middle.
    const rear = await call('POST', '/rack-items', {
      siteId,
      rackId,
      kind: 'fan',
      rackU: 1,
      rackFace: 'rear',
    });
    expect(rear.statusCode).toBe(409);

    const ok = await call('POST', '/racks/place', { rackId, rackU: 12, deviceId: device('sw-spare-8p').id });
    expect(ok.statusCode).toBe(200);
    expect(device('sw-spare-8p')).toMatchObject({ rackId, rackU: 12, roomId: device('fw-01').roomId });

    // Moving it within its own slot isn't a collision with itself.
    expect(
      (await call('POST', '/racks/place', { rackId, rackU: 12, deviceId: device('sw-spare-8p').id }))
        .statusCode,
    ).toBe(200);
  });

  it('places catalog items as planned devices or accessories', async () => {
    await call('PATCH', `/devices/${device('sw-spare-8p').id}`, { rackId: null, rackU: null });
    const sw = await call('POST', '/racks/place', {
      rackId,
      rackU: 12,
      catalogItemId: catalog('switch-8-1g'),
    });
    expect(sw.statusCode).toBe(200);
    const created = db.select().from(s.devices).where(eq(s.devices.id, sw.json().id)).get()!;
    expect(created).toMatchObject({ status: 'planned', rackU: 12, type: 'switch' });
    await call('DELETE', `/devices/${created.id}`);

    const shelf = await call('POST', '/racks/place', {
      rackId,
      rackU: 12,
      catalogItemId: catalog('shelf-1u'),
    });
    expect(shelf.json()).toMatchObject({ kind: 'item' });
    expect((await elevation()).occupants.find((o) => o.u === 12)).toMatchObject({
      itemKind: 'shelf',
      depthMm: 350,
    });
    expect(
      (await call('POST', '/racks/place', { rackId, rackU: 12, catalogItemId: catalog('rails-universal') }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await call('POST', '/racks/place', {
          rackId,
          rackU: 12,
          catalogItemId: catalog('switch-8-1g'),
          deviceId: 'x',
        })
      ).statusCode,
    ).toBe(400);
  });

  it('maps patch panel ports and patches a free one', async () => {
    const pp = device('pp-01');
    let map = (await call('GET', `/patch-panels/${pp.id}/map`)).json<PatchMap>();
    expect(map.capacity.ports).toBe(24);
    const p1 = map.ports.find((p) => p.name === '01')!;
    expect(p1.rear).toMatchObject({ label: 'R-01' });
    expect(p1.front?.deviceName).toBe('sw-poe');
    expect(p1.beyond?.deviceName).toBe('office-desktop');
    const p8 = map.ports.find((p) => p.name === '08')!;
    expect(p8.rear).not.toBeNull();
    expect(p8.front).toBeNull();

    const free = (await call('GET', `/interfaces?deviceId=${device('sw-core').id}`)).json<
      Array<{ id: string; name: string }>
    >();
    const target = free.find((i) => i.name === 'ether8') ?? free.at(-1)!;
    const res = await call('POST', '/patch-panels/assign', {
      panelInterfaceId: p8.interfaceId,
      targetInterfaceId: target.id,
      label: 'P-08',
    });
    expect(res.statusCode).toBe(200);
    map = (await call('GET', `/patch-panels/${pp.id}/map`)).json<PatchMap>();
    expect(map.ports.find((p) => p.name === '08')!.front).toMatchObject({
      deviceName: 'sw-core',
      label: 'P-08',
    });

    // Patching a port that's already taken fails; clearing works.
    const taken = await call('POST', '/patch-panels/assign', {
      panelInterfaceId: map.ports.find((p) => p.name === '10')!.interfaceId,
      targetInterfaceId: target.id,
    });
    expect(taken.statusCode).toBeGreaterThanOrEqual(400);
    await call('POST', '/patch-panels/assign', { panelInterfaceId: p8.interfaceId, targetInterfaceId: null });
    map = (await call('GET', `/patch-panels/${pp.id}/map`)).json<PatchMap>();
    expect(map.ports.find((p) => p.name === '08')!.front).toBeNull();
    expect((await call('GET', `/patch-panels/${device('sw-core').id}/map`)).statusCode).toBe(400);
  });

  it('lists cables with their issues, sharing labels with the floor plan', async () => {
    const rows = (await call('GET', `/cabling?siteId=${siteId}`)).json<CableRow[]>();
    const r8 = rows.find((r) => r.link.label === 'R-08')!;
    expect(r8).toMatchObject({ run: true, routed: true, issues: ['one-ended'], openAt: 'pp-01 08' });
    const r1 = rows.find((r) => r.link.label === 'R-01')!;
    expect(r1.issues).toEqual([]);
    expect(r1.lengthMm).toBeGreaterThan(10_000);

    await call('PATCH', `/links/${r1.link.id}`, { label: null });
    const after = (await call('GET', `/cabling?siteId=${siteId}`)).json<CableRow[]>();
    expect(after.find((r) => r.link.id === r1.link.id)!.issues).toEqual(['unlabeled']);
    await call('PATCH', `/links/${r1.link.id}`, { label: 'R-01' });
    expect(port('pp-01', '01')).toBeTruthy();
  });

  it('summarises UPS load, protection and energy cost', async () => {
    const p = (await call('GET', `/power?siteId=${siteId}`)).json<PowerSummary>();
    const ups = p.upses[0]!;
    expect(ups.capacity).toMatchObject({ watts: 900, batteryWh: 200, runtimeTargetMin: 15 });
    expect(ups.report.loadIdleW).toBeGreaterThan(50);
    expect(ups.report.runtimeIdleMin).toBeGreaterThan(15);
    expect(ups.outlets.filter((o) => !o.battery).map((o) => o.label)).toEqual([
      'UPS-7 (surge)',
      'UPS-8 (surge)',
    ]);
    // Surge outlets don't count towards runtime but do count towards the total.
    expect(ups.totalLoad.idleW).toBeGreaterThan(ups.report.loadIdleW);

    const row = (name: string) => p.devices.find((d) => d.name === name)!;
    expect(row('fw-01').protectedBy).toBe(device('ups-01').id);
    expect(row('ha-green')).toMatchObject({ critical: true, protectedBy: null });
    expect(p.unprotected).toContain(device('ha-green').id);
    // A PoE camera or AP rides on its switch's UPS.
    const poeFed = p.devices.filter((d) => d.poeFed);
    expect(poeFed.length).toBeGreaterThan(0);
    expect(poeFed.every((d) => d.protectedBy === device('ups-01').id)).toBe(true);

    expect(p.pricePerKwh).toBe(0.15);
    expect(p.energy.total.monthlyCents).toBe(Math.round(((p.energy.total.watts * 730) / 1000) * 0.15 * 100));
    expect(p.energy.byRack.map((r) => r.label)).toContain('Closet rack');
    expect(p.energy.byVlan.length).toBeGreaterThan(1);
    expect(p.energy.byProject.length).toBeGreaterThan(0);

    const set = await call('PUT', '/settings/power', {
      tou: { enabled: true, peakPricePerKwh: 0.39, peakStartHour: 16, peakEndHour: 22 },
    });
    expect(set.json().tou).toMatchObject({ enabled: true, peakPricePerKwh: 0.39 });
    const tou = (await call('GET', `/power?siteId=${siteId}`)).json<PowerSummary>();
    expect(tou.pricePerKwh).toBeCloseTo((6 * 0.39 + 18 * 0.15) / 24, 4);
    await call('PUT', '/settings/power', { tou: { enabled: false } });
  });

  it('edits UPS details and adds outlets', async () => {
    const ups = device('ups-01');
    const res = await call('PUT', `/ups/${ups.id}`, { batteryWh: 20 });
    expect(res.statusCode).toBe(200);
    const lint = (await call('GET', `/lint?siteId=${siteId}`)).json<{
      findings: Array<{ ruleId: string }>;
    }>();
    expect(lint.findings.map((f) => f.ruleId)).toContain('power.ups-runtime');
    await call('PUT', `/ups/${ups.id}`, { batteryWh: 200 });
    expect((await call('PUT', `/ups/${device('fw-01').id}`, { va: 1 })).statusCode).toBe(400);

    const added = await call('POST', '/outlets/batch', {
      siteId,
      sourceDeviceId: ups.id,
      count: 2,
      surgeOnly: 1,
    });
    expect(added.statusCode).toBe(201);
    expect(added.json().map((o: { label: string; battery: boolean }) => [o.label, o.battery])).toEqual([
      ['ups-01-9', true],
      ['ups-01-10', false],
    ]);
  });

  it('keeps spares with their stock state and replacements', async () => {
    const view = (await call('GET', `/spares/view?siteId=${siteId}`)).json<SpareView[]>();
    const cords = view.find((v) => v.description.startsWith('Cat6 patch cord'))!;
    expect(cords.state).toBe('low');
    expect(view.find((v) => v.description.startsWith('Raspberry'))!.replaces.map((d) => d.name)).toEqual([
      'pihole',
    ]);
    // Adjust by a delta: three concurrent +1s all land (3 → 6); it never goes below zero.
    await Promise.all([1, 2, 3].map(() => call('POST', `/spares/${cords.id}/adjust`, { delta: 1 })));
    const adj = async (delta: number) =>
      (await call('POST', `/spares/${cords.id}/adjust`, { delta })).json<{ qty: number }>().qty;
    expect(await adj(0)).toBe(6);
    expect(await adj(-100)).toBe(0);
    expect(await adj(6)).toBe(6);
    const lint = (await call('GET', `/lint?siteId=${siteId}`)).json<{
      findings: Array<{ ruleId: string }>;
    }>();
    expect(lint.findings.map((f) => f.ruleId)).not.toContain('spares.low');
    const bad = await call('POST', '/spares', { siteId, description: 'x', replacesDeviceIds: ['nope'] });
    expect(bad.statusCode).toBe(404);
  });

  it('reports lifecycle and adds replacements to a project once', async () => {
    const rows = (await call('GET', `/lifecycle?siteId=${siteId}`)).json<LifecycleRow[]>();
    const modem = rows.find((r) => r.device.name === 'ISP modem')!;
    expect(modem.status.eol).toBe('past');
    expect(modem.status.ageMonths).toBeGreaterThan(70);
    const fw = rows.find((r) => r.device.name === 'fw-01')!;
    expect(fw).toMatchObject({ sparesOnHand: 1, status: { replace: 'ok', warranty: 'ok' } });

    const project = db.select().from(s.projects).get()!;
    const body = { projectId: project.id, deviceIds: [device('ISP modem').id, device('sw-poe').id] };
    expect((await call('POST', '/lifecycle/replacements', body)).json()).toEqual({ added: 2, skipped: 0 });
    expect((await call('POST', '/lifecycle/replacements', body)).json()).toEqual({ added: 0, skipped: 2 });
    const lines = db.select().from(s.bomLines).where(eq(s.bomLines.projectId, project.id)).all();
    const modemLine = lines.find((l) => l.takeoffKey === `replace:${device('ISP modem').id}`)!;
    expect(modemLine).toMatchObject({ status: 'planned', qty: 1, notes: 'Replaces ISP modem.' });
    expect(modemLine.description).toContain('Arris SURFboard S33');
  });
});
