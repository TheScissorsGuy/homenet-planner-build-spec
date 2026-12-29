import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildNetworkSheet, type NetworkSheetInput } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('network sheet', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('gathers the demo house into one sheet', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/network-sheet?siteId=${siteId}` });
    expect(res.statusCode).toBe(200);
    const data = res.json<NetworkSheetInput>();
    expect(data.vlans.length).toBeGreaterThanOrEqual(3);
    expect(data.isp?.name).toBeTruthy();
    expect(data.core.map((c) => c.role)).toEqual(expect.arrayContaining(['Gateway', 'DNS']));

    const sheet = buildNetworkSheet(data);
    // Every VLAN gets a card and most devices land on one.
    expect(sheet.groups.filter((g) => g.vlanId).length).toBe(data.vlans.length);
    const onVlan = sheet.groups.filter((g) => g.vlanId).reduce((n, g) => n + g.devices.length, 0);
    expect(onVlan).toBeGreaterThan(sheet.counts.devices / 2);
    expect(sheet.counts.services).toBeGreaterThan(0);
  });

  it('carries no secrets', async () => {
    const body = (await app.inject({ method: 'GET', url: `/api/v1/network-sheet?siteId=${siteId}` })).body;
    expect(body).not.toMatch(/passphrase|password|credentialRef|accountRef|publicKey/i);
  });

  it('404s for an unknown site', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/network-sheet?siteId=nope' });
    expect(res.statusCode).toBe(404);
  });
});
