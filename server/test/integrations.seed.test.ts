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
    expect(pair('bedroom-lamp', 'sensor-front-door')).toMatchObject({ label: 'LQI 62' });
    const other = (await get(`/map?siteId=${siteId}&view=logical`)) as { edges: Array<{ kind: string }> };
    expect(other.edges.some((e) => e.kind === 'radio')).toBe(false);
  });

  it('flags the weak, single-path link through a bulb in the mesh health checks', async () => {
    const r = (await get(`/lint?siteId=${siteId}`)) as {
      findings: Array<{ ruleId: string; severity: string; message: string; entity: { id: string } | null }>;
    };
    const of = (rule: string) => r.findings.filter((f) => f.ruleId === rule);
    const door = byName('sensor-front-door').id;
    expect(of('iot.mesh-weak-link')).toEqual([
      expect.objectContaining({ severity: 'warning', entity: expect.objectContaining({ id: door }) }),
    ]);
    expect(of('iot.mesh-battery-path')).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: expect.stringContaining('bedroom-lamp, a bulb'),
      }),
    ]);
    expect(of('iot.mesh-chokepoint').map((f) => f.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('only through bedroom-lamp'),
        expect.stringContaining('only through nanoleaf-living'),
      ]),
    );
    expect(of('iot.mesh-plan-mismatch')).toEqual([]);
  });

  it('has a week of link history, and the slipping door sensor link shows as getting worse', async () => {
    const h = (await get(`/integrations/devices/${byName('sensor-front-door').id}/mesh-history`)) as Array<{
      peerName: string;
      points: unknown[];
      trend: { trend: string; before: number; now: number };
    }>;
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ peerName: 'bedroom-lamp', trend: { trend: 'worse' } });
    expect(h[0]!.trend.before).toBeGreaterThan(110);
    expect(h[0]!.trend.now).toBeLessThan(80);
    expect(h[0]!.points.length).toBeLessThanOrEqual(200);
    const steady = (await get(`/integrations/devices/${byName('plug-coffee').id}/mesh-history`)) as Array<{
      trend: { trend: string };
    }>;
    expect(steady.every((x) => x.trend.trend === 'steady')).toBe(true);
    const r = (await get(`/lint?siteId=${siteId}`)) as {
      findings: Array<{ ruleId: string; message: string }>;
    };
    expect(r.findings.filter((f) => f.ruleId === 'iot.mesh-link-worsening').map((f) => f.message)).toEqual([
      expect.stringMatching(/^Zigbee link .+ fell from LQI 1\d\d to LQI [5-7]\d this week$/),
    ]);
  });
});
