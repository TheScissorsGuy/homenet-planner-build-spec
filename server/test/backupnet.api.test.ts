import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { BackupNetPlan } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

type Plan = BackupNetPlan & { derived: boolean };

describe('backup internet planner', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const plan = async (id = siteId) =>
    (await app.inject({ method: 'GET', url: `/api/v1/backup-internet?siteId=${id}` })).json<Plan>();
  const scenario = (p: Plan, key: string) => p.scenarios.find((x) => x.key === key)!;
  const dev = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('reads the demo: fiber on the UPS, DNS on Pi-hole without one, a manual 5G backup', async () => {
    const p = await plan();
    expect(p.derived).toBe(false);
    expect(p.primary).toMatchObject({
      name: 'FiberNet',
      contactName: 'FiberNet',
      device: { name: 'ISP modem', upsName: 'ups-01' },
    });
    expect(p.backups).toHaveLength(1);
    expect(p.backups[0]).toMatchObject({
      name: '5G backup',
      failover: 'manual',
      device: { name: '5g-backup', upsId: null },
    });
    expect(scenario(p, 'isp')).toMatchObject({ status: 'manual', via: '5G backup', daysToCap: 6.6 });
    expect(scenario(p, 'power')).toMatchObject({ status: 'offline', limitedBy: 'DNS on pihole (no UPS)' });
    expect(scenario(p, 'both').status).toBe('offline');
    expect(p.recommendations.join(' ')).toMatch(/Move pihole to a battery outlet/);
    expect(p.monthlyCostCents).toBe(9500);
    expect(p.dailyGb).toBe(15);
  });

  it('feeds the power-cut outlook into the power-loss playbook', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/ops/playbook?siteId=${siteId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().internet).toMatchObject({ status: 'offline', limitedBy: 'DNS on pihole (no UPS)' });
  });

  it('adds, edits and deletes connections, and checks what they point at', async () => {
    const add = await app.inject({
      method: 'POST',
      url: '/api/v1/wan-links',
      payload: {
        siteId,
        name: 'Phone hotspot',
        role: 'backup',
        kind: '4g',
        downMbps: 50,
        upMbps: 10,
        dataCapGb: 15,
      },
    });
    expect(add.statusCode).toBe(201);
    const id = add.json<{ id: string }>().id;
    expect((await plan()).backups.map((b) => b.name)).toContain('Phone hotspot');

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/wan-links/${id}`,
      payload: { failover: 'manual' },
    });
    expect(patch.json()).toMatchObject({ failover: 'manual', kind: '4g' });

    // A switch is not something a line comes in on.
    const bad = await app.inject({
      method: 'PATCH',
      url: `/api/v1/wan-links/${id}`,
      payload: { deviceId: dev('sw-core').id },
    });
    expect(bad.statusCode).toBe(400);
    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/wan-links',
      payload: { siteId: 'nope', name: 'x', role: 'backup', kind: '5g' },
    });
    expect(missing.statusCode).toBe(404);

    expect((await app.inject({ method: 'DELETE', url: `/api/v1/wan-links/${id}` })).statusCode).toBe(204);
    expect((await plan()).backups.map((b) => b.name)).not.toContain('Phone hotspot');
  });

  it('starts from the ISP contact and the modem when no connection is on record', async () => {
    for (const l of db.select().from(s.wanLinks).all())
      await app.inject({ method: 'DELETE', url: `/api/v1/wan-links/${l.id}` });
    const p = await plan();
    expect(p.derived).toBe(true);
    expect(p.primary).toMatchObject({
      id: 'derived',
      name: 'FiberNet',
      downMbps: 1000,
      device: { name: 'ISP modem' },
    });
    expect(scenario(p, 'isp').status).toBe('offline');
    expect(p.recommendations[0]).toMatch(/Add a backup/);
  });

  it('404s for an unknown site', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/backup-internet?siteId=nope' })).statusCode).toBe(
      404,
    );
  });
});
