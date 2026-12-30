import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { InsuranceReport, InsuranceSettings } from '@homenet/shared';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'catalog');

describe('insurance report', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-ins-'));
  const get = async () =>
    (await app.inject({ method: 'GET', url: `/api/v1/docs/insurance?siteId=${siteId}` })).json<{
      report: InsuranceReport;
      settings: InsuranceSettings;
    }>();
  const deviceId = (name: string) =>
    db
      .select({ id: s.devices.id })
      .from(s.devices)
      .where(and(eq(s.devices.siteId, siteId), eq(s.devices.name, name)))
      .get()!.id;

  beforeAll(async () => {
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true, uploadsDir: uploads }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('lists the demo network with totals, values from the catalog and the gaps', async () => {
    const { report: r, settings } = await get();
    expect(settings).toMatchObject({ insurer: 'Example Mutual', policyNumber: 'HO-DEMO-000000' });
    expect(r.totals).toMatchObject({ items: 24, paidCents: 493397, valueCents: 519397, unvalued: 13 });
    expect(r.items.find((i) => i.name === 'ap-living')).toMatchObject({
      serial: 'U6P-DEMO-1A2B',
      valueCents: 13000,
      valueSource: 'catalog',
      location: 'Living room (Ground floor)',
    });
    expect(r.items.find((i) => i.name === 'pp-01')).toBeUndefined(); // part of the building
    expect(r.items.find((i) => i.name === 'old-router')).toBeUndefined(); // retired
    expect(r.gaps.proof).toBe(24);
    expect(r.readyPct).toBe(0);
  });

  it('counts a receipt attached to a device, and deletes it with the device', async () => {
    const tv = deviceId('living-tv');
    const up = await app.inject({
      method: 'POST',
      url: `/api/v1/attachments?ownerType=device&ownerId=${tv}&filename=tv-receipt.pdf&mime=application/pdf`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('%PDF-1.4 receipt'),
    });
    expect(up.statusCode).toBe(201);
    const { report } = await get();
    expect(report.items.find((i) => i.name === 'living-tv')).toMatchObject({ proof: 1, gaps: [] });
    expect(report.readyPct).toBe(4); // 1 of 24

    const file = path.join(uploads, up.json<{ id: string }>().id);
    expect(fs.existsSync(file)).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/devices/${tv}` })).statusCode).toBe(204);
    expect(fs.existsSync(file)).toBe(false);
    expect(db.select().from(s.attachments).where(eq(s.attachments.ownerId, tv)).all()).toEqual([]);
  });

  it('saves the policy details', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/v1/docs/insurance/settings?siteId=${siteId}`,
      payload: { policyNumber: 'HO-123', holder: '' },
    });
    expect(res.json()).toEqual({
      holder: null,
      insurer: 'Example Mutual',
      policyNumber: 'HO-123',
      notes: 'A copy of this list is kept with the policy papers.',
    });
    expect((await get()).settings.policyNumber).toBe('HO-123');
  });

  it('downloads a PDF and a CSV', async () => {
    const pdf = await app.inject({ method: 'GET', url: `/api/v1/docs/insurance.pdf?siteId=${siteId}` });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toMatch(/attachment; filename=".+-insurance-inventory\.pdf"/);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');

    const csv = await app.inject({ method: 'GET', url: `/api/v1/docs/insurance.csv?siteId=${siteId}` });
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    const lines = csv.body.trim().split('\n');
    expect(lines[0]).toMatch(/^Item,Kind,Make and model,Serial number,/);
    expect(lines.some((l) => l.startsWith('nas-01,NAS,Synology DS923+,2350SBRDEMO7,'))).toBe(true);
    expect(lines.some((l) => l.startsWith('SFP+ 10G SR module (spare × 2),Spare'))).toBe(true);
  });

  it('404s an unknown site', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/docs/insurance?siteId=nope' });
    expect(res.statusCode).toBe(404);
  });
});
