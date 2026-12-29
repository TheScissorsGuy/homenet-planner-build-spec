import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_DEMAND, type BandwidthPlan } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import type { BandwidthSettings } from '../src/modules/bandwidth.js';
import { memDb, testApp } from './helpers.js';

type Plan = BandwidthPlan & { settings: BandwidthSettings };

describe('bandwidth planner', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const plan = async () =>
    (await app.inject({ method: 'GET', url: `/api/v1/bandwidth?siteId=${siteId}` })).json<Plan>();
  const put = (payload: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: `/api/v1/bandwidth/settings?siteId=${siteId}`, payload });

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('traces the demo house from the firewall, with the ISP plan as the internet link', async () => {
    const p = await plan();
    expect(p.wan).toMatchObject({
      parent: { name: 'FiberNet' },
      child: { name: 'fw-01' },
      capacityDownMbps: 1000,
    });
    // The modem side is the internet connection, not a LAN link.
    expect(p.links.some((l) => /modem/i.test(l.child.name) || /modem/i.test(l.parent.name))).toBe(false);
    const uplink = p.links.find((l) => l.parent.name === 'fw-01')!;
    expect(uplink.child.name).toBe('sw-core');
    expect(uplink.capacityDownMbps).toBe(2500);
    // Camera streams reach the NAS.
    expect(p.links.find((l) => l.child.name === 'cam-driveway')!.upMbps).toBe(8);
    expect(p.totals.lanMbps).toBe(16);
  });

  it('counts the household devices that are not in the inventory on the APs', async () => {
    const p = await plan();
    expect(p.settings.extras).toEqual({ phone: 4, laptop: 3, tablet: 1 });
    expect(p.devices.filter((d) => d.id.startsWith('extra:'))).toHaveLength(8);
    expect(p.aps.reduce((n, a) => n + a.clients, 0)).toBeGreaterThanOrEqual(8);
    expect(p.aps.every((a) => a.downMbps > 0)).toBe(true);
  });

  it('saves profiles and recomputes: a 90 Mbps TV fills its 100 Mbps port', async () => {
    const res = await put({
      profiles: { ...DEFAULT_DEMAND, tv: { downMbps: 90, upMbps: 1, activePct: 60 } },
    });
    expect(res.statusCode).toBe(200);
    const p = await plan();
    const tv = p.links.find((l) => l.child.name === 'living-tv')!;
    expect(tv).toMatchObject({ capacityDownMbps: 100, downMbps: 90, level: 'warn' });
    expect(p.warnings.some((w) => w.linkId === tv.id)).toBe(true);
    // The other settings were kept.
    expect(p.settings.extras.phone).toBe(4);
  });

  it('refuses bad settings and unknown sites', async () => {
    expect((await put({ apCapacityMbps: 1 })).statusCode).toBe(400);
    expect((await put({ profiles: { tv: { downMbps: -1, upMbps: 0, activePct: 10 } } })).statusCode).toBe(
      400,
    );
    const res = await app.inject({ method: 'GET', url: '/api/v1/bandwidth?siteId=nope' });
    expect(res.statusCode).toBe(404);
  });
});
