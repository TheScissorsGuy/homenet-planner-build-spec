import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { FamilyReport } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { FAMILY_ALERT_SOURCE } from '../src/modules/familyreports.js';
import { memDb, testApp } from './helpers.js';

describe('family problem reports', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  let desktopIp = '';
  let ipN = 0;
  /** Each call comes from its own address unless one is given (the limiter is per address). */
  const report = (payload: Record<string, unknown>, ip = `10.9.9.${++ipN}`) =>
    app.inject({ method: 'POST', url: '/api/v1/public/status/report', payload, remoteAddress: ip });
  const familyIncidents = () =>
    db
      .select()
      .from(s.incidents)
      .where(eq(s.incidents.siteId, siteId))
      .all()
      .filter((i) => i.title.startsWith('Family report'));
  const alertsFor = (incidentId: string) =>
    db
      .select()
      .from(s.alerts)
      .where(and(eq(s.alerts.source, FAMILY_ALERT_SOURCE), eq(s.alerts.entityId, incidentId)))
      .all();

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
    desktopIp = db
      .select({ address: s.ipAssignments.address })
      .from(s.ipAssignments)
      .innerJoin(s.devices, eq(s.devices.id, s.ipAssignments.deviceId))
      .where(eq(s.devices.name, 'office-desktop'))
      .get()!.address;
  });
  afterAll(() => app.close());

  it('is closed while the family page is off, and offered once it is on', async () => {
    expect((await report({ problem: 'wifi' })).statusCode).toBe(404);
    await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/status-page',
      payload: { familyEnabled: true, contact: 'Alex' },
    });
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/status' })).json()).toMatchObject({
      reports: true,
    });
  });

  it('opens an incident with a first look and raises one alert, naming the device it came from', async () => {
    const res = await report(
      { problem: 'no_internet', who: 'Sam', where: 'Office', note: 'Nothing loads' },
      desktopIp,
    );
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ received: true, joined: false, contact: 'Alex' });

    const [inc] = familyIncidents().filter((i) => !i.endedAt);
    expect(inc).toMatchObject({ title: 'Family report: no internet (Office)', endedAt: null });
    expect(inc!.cause).toBeTruthy();
    const desktop = db.select().from(s.devices).where(eq(s.devices.name, 'office-desktop')).get()!;
    expect(inc!.deviceIds).toEqual([desktop.id]);
    expect(alertsFor(inc!.id)).toMatchObject([
      {
        status: 'open',
        severity: 'warning',
        message: 'Sam on office-desktop reports no internet in Office.',
      },
    ]);
  });

  it('joins a second report of the same problem to the same incident, without another alert', async () => {
    const res = await report({ problem: 'no_internet', who: 'Jo' });
    expect(res.json()).toMatchObject({ joined: true });
    const open = familyIncidents().filter((i) => !i.endedAt);
    expect(open).toHaveLength(1);
    expect(alertsFor(open[0]!.id)).toHaveLength(1);

    // A different problem is a different incident.
    expect((await report({ problem: 'wifi', where: 'Garage' })).json()).toMatchObject({ joined: false });
    expect(familyIncidents().filter((i) => !i.endedAt)).toHaveLength(2);
  });

  it('lists the reports for the Incidents page, with what the status page said', async () => {
    const list = (
      await app.inject({ method: 'GET', url: `/api/v1/ops/family-reports?siteId=${siteId}` })
    ).json<FamilyReport[]>();
    const sam = list.find((r) => r.who === 'Sam')!;
    expect(sam).toMatchObject({
      problem: 'no_internet',
      where: 'Office',
      note: 'Nothing loads',
      deviceName: 'office-desktop',
    });
    expect(sam.status?.lines.map((l) => l.key)).toContain('internet');
    // The demo's reports from last week are there too.
    expect(list.filter((r) => r.who === 'Alex' && r.problem === 'wifi')).toHaveLength(1);
  });

  it('resolves the alert when the incident is closed', async () => {
    const inc = familyIncidents().find((i) => !i.endedAt && i.title.includes('no internet'))!;
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/ops/incidents/${inc.id}`,
      payload: { endedAt: new Date().toISOString(), cause: 'Laptop Wi-Fi was off' },
    });
    expect(res.statusCode).toBe(200);
    expect(alertsFor(inc.id)[0]!.status).toBe('resolved');
  });

  it('refuses junk, and limits how often one address can report', async () => {
    expect((await report({ problem: 'pwn' })).statusCode).toBe(400);
    expect((await report({ problem: 'other', note: 'x'.repeat(400) })).statusCode).toBe(400);
    const ip = '10.9.8.7';
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await report({ problem: 'device' }, ip)).statusCode);
    expect(codes).toEqual([201, 201, 201, 429]);
  });

  it('stays closed when reports are switched off', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/status-page',
      payload: { familyReports: false },
    });
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/status' })).json()).toMatchObject({
      reports: false,
    });
    expect((await report({ problem: 'wifi' })).statusCode).toBe(404);
  });
});
