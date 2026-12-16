import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filterMapGraph, findMapPath, type MapGraph, type MapLayout } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { buildMapGraph } from '../src/core/mapgraph.js';
import { loadSnapshot } from '../src/core/snapshot.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('map graphs on demo data', () => {
  let db: Db;
  let siteId = '';
  const dev = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  const vlan = (vid: number) => db.select().from(s.vlans).where(eq(s.vlans.vid, vid)).get()!;
  const graph = (view: MapGraph['view']) => buildMapGraph(loadSnapshot(db, siteId), view);
  const nodeOf = (g: MapGraph, id: string) => g.nodes.find((n) => n.id === id)!;

  beforeAll(() => {
    db = memDb();
    seedDemo(db);
    siteId = db.select().from(s.sites).get()!.id;
  });

  it('top-down: internet → modem → firewall, one container per VLAN with its details', () => {
    const g = graph('topdown');
    const fw = dev('fw-01').id;
    expect(g.edges.find((e) => e.kind === 'wan')).toMatchObject({ source: 'internet' });
    expect(nodeOf(g, fw).parentId).toBeNull();
    for (const v of db.select().from(s.vlans).all()) expect(nodeOf(g, `vlan:${v.id}`).kind).toBe('group');
    const servers = nodeOf(g, `vlan:${vlan(30).id}`);
    expect(servers.details).toEqual(expect.arrayContaining(['VLAN 30', '10.0.30.0/24', 'gw 10.0.30.1']));
    expect(servers.details.at(-1)).toMatch(/^\d+ devices?$/);
    // Unused VLANs (Guest) are still shown, with a gateway arrow from the firewall.
    expect(nodeOf(g, `vlan:${vlan(60).id}`).details).toContain('0 devices');
    const gw = g.edges.filter((e) => e.kind === 'route');
    expect(gw).toHaveLength(db.select().from(s.vlans).all().length);
    expect(gw.every((e) => e.source === fw)).toBe(true);
    // Policy edges are drawn but don't drive the layout.
    expect(g.edges.filter((e) => e.kind === 'policy').every((e) => !e.layout && e.action)).toBe(true);
    // Mesh-only IoT devices are summarized on their root hub, not drawn.
    expect(nodeOf(g, dev('ha-green').id).badges).toContain('+5 mesh');
    expect(g.nodes.some((n) => n.id === dev('sensor-front-door').id)).toBe(false);
  });

  it('top-down: the cable channel through the patch panel connects a camera to its switch', () => {
    const g = filterMapGraph(graph('topdown'), {});
    const path = findMapPath(g, 'internet', dev('cam-driveway').id);
    expect(path).not.toBeNull();
    expect(path!.nodes).toEqual(expect.arrayContaining([dev('fw-01').id, dev('sw-poe').id]));
    // Passive gear never shows on the top-down view.
    expect(g.nodes.some((n) => n.id === dev('pp-01').id)).toBe(false);
  });

  it('physical: rooms hold racks, passive gear is shown, parallel cables merge', () => {
    const g = graph('physical');
    const rack = nodeOf(g, dev('fw-01').id).parentId!;
    expect(rack).toMatch(/^rack:/);
    expect(nodeOf(g, rack).parentId).toMatch(/^room:/);
    expect(nodeOf(g, dev('pp-01').id).kind).toBe('device');
    const toPanel = g.edges.find(
      (e) =>
        e.kind === 'cable' &&
        [e.source, e.target].sort().join() === [dev('sw-poe').id, dev('pp-01').id].sort().join(),
    )!;
    expect(toPanel.label).toMatch(/^\d+ cables$/);
    expect(toPanel.via.length).toBe(Number(toPanel.label!.split(' ')[0]));
  });

  it('logical: VLANs as nodes, trunks labeled with native and tagged VLANs', () => {
    const g = graph('logical');
    const mgmt = nodeOf(g, `vlan:${vlan(10).id}`);
    expect(mgmt).toMatchObject({ kind: 'vlan', sublabel: '10.0.10.0/24' });
    expect(mgmt.details).not.toContain('10.0.10.0/24');
    const trunk = g.edges.find(
      (e) => e.kind === 'trunk' && e.source === dev('fw-01').id && e.target === dev('sw-core').id,
    )!;
    expect(trunk.label).toMatch(/native 10 · tagged [\d,]+/);
    // Leaf hosts aren't on the logical view.
    expect(g.nodes.some((n) => n.id === dev('cam-driveway').id)).toBe(false);
  });

  it('IoT: hubs at the top, protocol groups, multi-hop routes and badges', () => {
    const g = graph('iot');
    const ha = nodeOf(g, dev('ha-green').id);
    expect(ha.parentId).toBeNull();
    expect(ha.badges).toContain('4 paired');
    const plug = nodeOf(g, dev('plug-coffee').id);
    expect(plug.parentId).toBe('proto:zigbee');
    expect(plug.badges).toContain('relays for others');
    const sensor = dev('sensor-front-door').id;
    expect(g.edges.find((e) => e.source === sensor)).toMatchObject({ kind: 'mesh', target: plug.id });
    expect(nodeOf(g, sensor).badges).toContain('battery 87%');
    expect(nodeOf(g, 'proto:thread').details).toContain('2 devices');
    expect(nodeOf(g, dev('thermostat').id).badges).toEqual(['cloud required', 'no local control']);
  });

  it('every edge ends at a node in its graph', () => {
    for (const view of ['topdown', 'physical', 'logical', 'iot'] as const) {
      const g = graph(view);
      const ids = new Set(g.nodes.map((n) => n.id));
      expect(g.edges.filter((e) => !ids.has(e.source) || !ids.has(e.target))).toEqual([]);
      expect(g.nodes.filter((n) => n.parentId && !ids.has(n.parentId))).toEqual([]);
      expect(new Set(g.edges.map((e) => e.id)).size).toBe(g.edges.length);
    }
  });
});

describe('map API', () => {
  let app: FastifyInstance;
  let siteId = '';
  const call = (method: 'GET' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });

  beforeAll(async () => {
    const db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('serves each view and 404s for an unknown site', async () => {
    const res = await call('GET', `/map?siteId=${siteId}&view=physical`);
    expect(res.statusCode).toBe(200);
    expect(res.json<MapGraph>()).toMatchObject({ siteId, view: 'physical' });
    expect((await call('GET', `/map?siteId=${siteId}`)).json<MapGraph>().view).toBe('topdown');
    expect((await call('GET', `/map?siteId=${siteId}&view=nope`)).statusCode).toBe(400);
    expect((await call('GET', `/map?siteId=0190a3c4-0000-7000-8000-000000000000`)).statusCode).toBe(404);
  });

  it('saves and reloads the layout per view', async () => {
    const empty = await call('GET', `/map/layout?siteId=${siteId}&view=logical`);
    expect(empty.json<MapLayout>()).toEqual({ positions: {}, collapsed: [] });
    const put = await call('PUT', '/map/layout', {
      siteId,
      view: 'logical',
      positions: { a: { x: 10, y: 20.5 } },
      collapsed: ['vlan:x', 'vlan:x'],
    });
    expect(put.statusCode).toBe(200);
    const back = await call('GET', `/map/layout?siteId=${siteId}&view=logical`);
    expect(back.json<MapLayout>()).toEqual({ positions: { a: { x: 10, y: 20.5 } }, collapsed: ['vlan:x'] });
    // Other views are untouched.
    expect((await call('GET', `/map/layout?siteId=${siteId}&view=iot`)).json<MapLayout>().positions).toEqual(
      {},
    );
    const bad = await call('PUT', '/map/layout', { siteId, view: 'logical', positions: { a: { x: 'no' } } });
    expect(bad.statusCode).toBe(400);
  });
});
