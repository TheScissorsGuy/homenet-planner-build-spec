import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('Demo integrations', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const get = async (url: string) => (await app.inject({ method: 'GET', url: `/api/v1${url}` })).json();
  const byName = (n: string) => db.select().from(s.devices).where(eq(s.devices.name, n)).get()!;

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    await app.ready();
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(async () => app.close());

  it('seeds three synced integrations with no secrets kept', async () => {
    const list = (await get(`/integrations?siteId=${siteId}`)) as Array<{ kind: string; status: string }>;
    expect(list.map((x) => x.kind).sort()).toEqual(['home-assistant', 'nut', 'opnsense']);
    const states = db.select().from(s.integrationState).all();
    expect(JSON.stringify(states)).not.toContain('$2y$');
  });

  it('shows OPNsense proposals and firewall drift', async () => {
    const fw = db.select().from(s.integrations).where(eq(s.integrations.kind, 'opnsense')).get()!;
    const d = await get(`/integrations/${fw.id}`);
    const kinds = (d.proposals as Array<{ kind: string }>).map((p) => p.kind);
    expect(kinds).toEqual(expect.arrayContaining(['vlan.create', 'subnet.create']));
    expect(d.drift).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ area: 'firewall', message: expect.stringContaining('IoT') }),
      ]),
    );
  });

  it('gives device facts, a blast radius with automations, and a live UPS reading', async () => {
    const facts = await get(`/integrations/devices/${byName('sensor-front-door').id}/facts`);
    expect(facts[0]).toMatchObject({ batteryPct: 18 });
    const blast = await get(`/devices/${byName('ha-green').id}/blast-radius`);
    expect(JSON.stringify(blast)).toContain('Night mode');
    const pb = await get(`/ops/playbook?siteId=${siteId}`);
    expect(pb.ups).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: 'OL', integrationId: expect.any(String) })]),
    );
  });

  it('draws the reported Zigbee and Thread radio links on the IoT map', async () => {
    const g = (await get(`/map?siteId=${siteId}&view=iot`)) as {
      edges: Array<{ kind: string; source: string; target: string; label: string | null; layout: boolean }>;
    };
    const radio = g.edges.filter((e) => e.kind === 'radio');
    const pair = (a: string, b: string) =>
      radio.find((e) => [e.source, e.target].sort().join() === [byName(a).id, byName(b).id].sort().join());
    expect(pair('ha-green', 'plug-coffee')).toMatchObject({ label: 'LQI 220', layout: false });
    expect(pair('ha-green', 'nanoleaf-living')).toMatchObject({ label: 'LQ 3/3' });
    expect(pair('nanoleaf-living', 'eve-energy-office')).toMatchObject({ label: 'LQ 2/3' });
    expect(pair('ha-green', 'eve-energy-office')).toBeUndefined();
    const other = (await get(`/map?siteId=${siteId}&view=logical`)) as { edges: Array<{ kind: string }> };
    expect(other.edges.some((e) => e.kind === 'radio')).toBe(false);
  });
});
