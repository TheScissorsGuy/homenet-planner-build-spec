import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7, type OnboardingChange, type OnboardingView } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('new-device checklist', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  let camId = '';
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const answers = {
    vlanId: '',
    address: 'reservation',
    cloud: 'local',
    passwordChanged: true,
    credentialRef: 'Vaultwarden: cam-backyard admin',
    firmwareCurrent: '5.7.1',
    firmwareLatest: '5.7.1',
  };

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
    camId = db.select().from(s.devices).where(eq(s.devices.name, 'cam-backyard')).get()!.id;
    answers.vlanId = db.select().from(s.vlans).where(eq(s.vlans.vid, 50)).get()!.id;
  });
  afterAll(() => app.close());

  it('lists the seeded camera with its steps and suggestions', async () => {
    const list = (await call('GET', `/onboarding?siteId=${siteId}`)).json<OnboardingView[]>();
    expect(list.map((v) => v.name)).toEqual(['cam-backyard']);
    const v = list[0]!;
    expect(v.onboarding).toMatchObject({ source: 'integration', label: 'Home Assistant', done: [] });
    expect(v.steps.map((x) => x.step)).toEqual(['vlan', 'address', 'cloud', 'password', 'firmware']);
    expect(v.suggested).toMatchObject({ vlanId: answers.vlanId, address: 'reservation', cloud: 'local' });
  });

  it('previews one change per step, with the next free camera address', async () => {
    const res = await call('POST', `/devices/${camId}/onboarding/preview`, { answers });
    const changes = res.json<OnboardingChange[]>();
    expect(changes.map((c) => c.id)).toEqual(['vlan', 'cloud', 'password', 'firmware']);
    expect(changes[0]).toMatchObject({ title: 'Move to Cameras (VLAN 50)', steps: ['vlan', 'address'] });
    expect(changes[0]!.ops).toEqual([
      { kind: 'ip.add', address: '10.0.50.2', ipKind: 'reservation', subnetId: expect.any(String) },
    ]);
    const bad = await call('POST', `/devices/${camId}/onboarding/preview`, {
      answers: { credentialRef: 'admin password is hunter22' },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('skips a change that does not fit and applies the rest, closing the checklist', async () => {
    const wrong = await call('POST', `/devices/${camId}/onboarding/apply`, {
      answers: { ...answers, address: 'static', ip: '10.0.50.11' },
      changeIds: ['vlan'],
    });
    expect(wrong.json().skipped).toEqual([
      { id: 'vlan', title: 'Move to Cameras (VLAN 50)', reason: '10.0.50.11 is already assigned' },
    ]);

    const res = await call('POST', `/devices/${camId}/onboarding/apply`, {
      answers,
      changeIds: ['vlan', 'cloud', 'password'],
    });
    const body = res.json<{ applied: unknown[]; skipped: unknown[]; view: OnboardingView }>();
    expect(body.skipped).toEqual([]);
    expect(body.applied).toHaveLength(3);
    expect(body.view.onboarding?.done).toEqual(['vlan', 'address', 'cloud', 'password']);
    const ip = db.select().from(s.ipAssignments).where(eq(s.ipAssignments.deviceId, camId)).all();
    expect(ip.map((x) => [x.address, x.kind])).toEqual([['10.0.50.2', 'reservation']]);
    expect(db.select().from(s.devices).where(eq(s.devices.id, camId)).get()!.credentialRef).toBe(
      'Vaultwarden: cam-backyard admin',
    );

    await call('POST', `/devices/${camId}/onboarding/apply`, { answers, changeIds: ['firmware'] });
    expect(db.select().from(s.devices).where(eq(s.devices.id, camId)).get()!.onboarding).toBeNull();
    expect((await call('GET', `/onboarding?siteId=${siteId}`)).json()).toEqual([]);
    // Every change went through the audit log.
    const audit = db.select().from(s.auditEvents).where(eq(s.auditEvents.entityId, camId)).all();
    expect(audit.filter((a) => a.op === 'update').length).toBeGreaterThanOrEqual(4);
  });

  it('opens a checklist for a host approved from discovery', async () => {
    const id = uuidv7();
    const now = new Date().toISOString();
    db.insert(s.discoveredHosts)
      .values({
        id,
        siteId,
        key: '02:00:00:aa:bb:cc',
        mac: '02:00:00:aa:bb:cc',
        ip: '10.0.20.150',
        firstSeen: now,
        lastSeen: now,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const res = await call('POST', `/ops/discovery/${id}/approve`, { name: 'new-plug', type: 'iot_device' });
    expect(res.statusCode).toBe(200);
    const devId = res.json<{ device: { id: string } }>().device.id;
    const v = (await call('GET', `/devices/${devId}/onboarding`)).json<OnboardingView>();
    expect(v.onboarding).toMatchObject({ source: 'discovery', done: [] });
    expect(v.steps.find((x) => x.step === 'address')!.now).toBe('10.0.20.150 (dynamic)');
    expect(v.suggested.vlanId).toBe(db.select().from(s.vlans).where(eq(s.vlans.vid, 40)).get()!.id);
    // Closed by hand.
    await call('POST', `/devices/${devId}/onboarding/dismiss`);
    expect((await call('GET', `/devices/${devId}/onboarding`)).json<OnboardingView>().onboarding).toBeNull();
  });
});
