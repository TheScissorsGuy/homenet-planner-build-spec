import type { FastifyInstance } from 'fastify';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FirstPlan } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = fileURLToPath(new URL('../../catalog', import.meta.url));

describe('guided first plan', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const post = (url: string, payload: object) =>
    app.inject({ method: 'POST', url: `/api/v1${url}`, payload });
  const answers = {
    floors: 2,
    areaPerFloorM2: 120,
    walls: 'drywall',
    connection: 'cable',
    cameras: 2,
    smartHome: 'some',
    guests: true,
    selfHost: 'none',
    budgetCents: 150_000,
  };

  beforeAll(async () => {
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    ({ app } = await testApp({ authDisabled: true }, db));
    const res = await app.inject({ method: 'POST', url: '/api/v1/sites', payload: { name: 'New house' } });
    siteId = res.json<{ id: string }>().id;
  });
  afterAll(() => app.close());

  it('previews a plan priced from the generic catalog', async () => {
    const res = await post('/first-plan/preview', { siteId, answers });
    expect(res.statusCode).toBe(200);
    const plan = res.json<FirstPlan>();
    expect(plan.vlans.map((v) => v.vid)).toEqual([10, 20, 40, 50, 60]);
    expect(plan.parts.every((p) => p.inCatalog)).toBe(true);
    const ap = plan.parts.find((p) => p.key === 'ap-wifi6')!;
    expect(ap.qty).toBe(plan.sizing.apCount);
    expect(ap.unitCents).toBeGreaterThan(0);
    expect(plan.totalCents).toBeGreaterThan(0);
    expect(plan.budget!.targetCents).toBe(150_000);
  });

  it('creates the VLANs, subnets, pools, policy and a build, and remembers the answers', async () => {
    const res = await post('/first-plan/apply', { siteId, answers });
    expect(res.statusCode).toBe(200);
    const out = res.json<{
      createdVlans: number;
      createdCells: number;
      buildId: string;
      skipped: string[];
    }>();
    expect(out.createdVlans).toBe(5);
    expect(out.createdCells).toBeGreaterThan(0);
    expect(out.skipped).toEqual([]);

    const subnets = db.select().from(s.subnets).where(eq(s.subnets.siteId, siteId)).all();
    expect(subnets.map((x) => x.cidr).sort()).toEqual([
      '10.0.10.0/24',
      '10.0.20.0/24',
      '10.0.40.0/24',
      '10.0.50.0/24',
      '10.0.60.0/24',
    ]);
    expect(db.select().from(s.dhcpRanges).all()).toHaveLength(5);

    const report = (await app.inject({ method: 'GET', url: `/api/v1/builds/${out.buildId}/report` })).json<{
      lines: Array<{ qty: number; vlanId: string | null }>;
    }>();
    expect(report.lines.length).toBeGreaterThan(5);

    const saved = (
      await app.inject({ method: 'GET', url: `/api/v1/first-plan/answers?siteId=${siteId}` })
    ).json<{ answers: { cameras: number } }>();
    expect(saved.answers.cameras).toBe(2);
  });

  it('leaves existing VLANs alone the second time', async () => {
    const res = await post('/first-plan/apply', { siteId, answers, build: false });
    expect(res.json<{ createdVlans: number; createdCells: number; buildId: null }>()).toMatchObject({
      createdVlans: 0,
      createdCells: 0,
      buildId: null,
    });
    const preview = (await post('/first-plan/preview', { siteId, answers })).json<FirstPlan>();
    expect(preview.vlans.every((v) => v.exists)).toBe(true);
  });

  it('404s for an unknown site', async () => {
    expect((await post('/first-plan/preview', { siteId: 'nope', answers })).statusCode).toBe(404);
  });
});
