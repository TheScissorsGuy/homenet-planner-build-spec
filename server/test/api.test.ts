import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Device, DeviceDetail } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { requiredRole } from '../src/app.js';
import { memDb, testApp } from './helpers.js';

const json = { 'content-type': 'application/json' };

function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : String(raw);
  return first.split(';')[0]!;
}

describe('requiredRole', () => {
  it('defaults GET to viewer and writes to editor, unless configured', () => {
    expect(requiredRole('GET', undefined)).toBe('viewer');
    expect(requiredRole('POST', undefined)).toBe('editor');
    expect(requiredRole('DELETE', 'owner')).toBe('owner');
    expect(requiredRole('POST', 'public')).toBe('public');
  });
});

describe('auth and role guards', () => {
  let app: FastifyInstance;
  let owner = '';
  let viewer = '';
  let siteId = '';

  beforeAll(async () => {
    ({ app } = await testApp({ authDisabled: false }));
  });
  afterAll(() => app.close());

  it('reports that setup is needed and rejects anonymous API calls', async () => {
    const me = await app.inject({ url: '/api/v1/auth/me' });
    expect(me.json()).toMatchObject({ user: null, needsSetup: true, authDisabled: false });
    const res = await app.inject({ url: '/api/v1/sites' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('unauthorized');
  });

  it('creates the owner once, then refuses a second setup', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      headers: json,
      payload: { username: 'admin', password: 'correct horse battery' },
    });
    expect(res.statusCode).toBe(200);
    owner = cookieFrom(res);
    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      headers: json,
      payload: { username: 'x2', password: 'correct horse battery' },
    });
    expect(again.statusCode).toBe(409);
  });

  it('rejects bad passwords', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: json,
      payload: { username: 'admin', password: 'nope' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('lets the owner create a viewer who can read but not write', async () => {
    const site = await app.inject({
      method: 'POST',
      url: '/api/v1/sites',
      headers: { ...json, cookie: owner },
      payload: { name: 'Home' },
    });
    expect(site.statusCode).toBe(201);
    siteId = site.json().id;
    const u = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { ...json, cookie: owner },
      payload: { username: 'guest', password: 'viewer-password-1', role: 'viewer' },
    });
    expect(u.statusCode).toBe(201);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: json,
      payload: { username: 'guest', password: 'viewer-password-1' },
    });
    viewer = cookieFrom(login);

    expect(
      (await app.inject({ url: `/api/v1/devices?siteId=${siteId}`, headers: { cookie: viewer } })).statusCode,
    ).toBe(200);
    const write = await app.inject({
      method: 'POST',
      url: '/api/v1/devices',
      headers: { ...json, cookie: viewer },
      payload: { siteId, name: 'x', type: 'other' },
    });
    expect(write.statusCode).toBe(403);
    expect((await app.inject({ url: '/api/v1/users', headers: { cookie: viewer } })).statusCode).toBe(403);
  });

  it('refuses cross-origin writes', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/sites',
      headers: { ...json, cookie: owner, origin: 'http://evil.example', host: 'homenet.lan' },
      payload: { name: 'Evil' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('will not demote or delete the last owner', async () => {
    const users = (await app.inject({ url: '/api/v1/users', headers: { cookie: owner } })).json();
    const admin = users.find((u: { username: string }) => u.username === 'admin');
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${admin.id}`,
      headers: { ...json, cookie: owner },
      payload: { role: 'editor' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('logs out', async () => {
    await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie: viewer } });
    expect((await app.inject({ url: '/api/v1/sites', headers: { cookie: viewer } })).statusCode).toBe(401);
  });

  // Last in this block: it trips the throttle for 127.0.0.1.
  it('throttles failed logins by the real client address, whatever X-Forwarded-For says', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { ...json, 'x-forwarded-for': `203.0.113.${i}` },
        payload: { username: 'admin', password: 'nope' },
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });
});

describe('device flows on demo data (auth disabled)', () => {
  let app: FastifyInstance;
  let db: ReturnType<typeof memDb>;
  let siteId = '';
  const byName = async (name: string): Promise<Device> => {
    const list = (await app.inject({ url: `/api/v1/devices?siteId=${siteId}` })).json() as Device[];
    return list.find((d) => d.name === name)!;
  };

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = (await app.inject({ url: '/api/v1/sites' })).json()[0].id;
  });
  afterAll(() => app.close());

  it('returns device detail with resolved connections and nested services', async () => {
    const pve = await byName('pve-01');
    const d = (await app.inject({ url: `/api/v1/devices/${pve.id}` })).json() as DeviceDetail;
    expect(d.connections[0]!.remoteDevice.name).toBe('sw-core');
    expect(d.services.map((x) => x.name)).toEqual(
      expect.arrayContaining(['Proxmox VE', 'docker-01', 'Vaultwarden']),
    );
  });

  it('creates a device with ports via the wizard payload and finds it in search', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices',
      headers: json,
      payload: {
        siteId,
        name: 'lab-switch',
        type: 'switch',
        vendor: 'Zyxel',
        interfaces: [{ name: 'p1' }, { name: 'p2', media: 'sfp_plus', speedMbps: 10000 }],
      },
    });
    expect(res.statusCode).toBe(201);
    const d = (await app.inject({ url: `/api/v1/devices/${res.json().id}` })).json() as DeviceDetail;
    expect(d.interfaces.map((i) => i.name)).toEqual(['p1', 'p2']);
    const hits = (await app.inject({ url: `/api/v1/search?siteId=${siteId}&q=zyx` })).json();
    expect(hits[0]).toMatchObject({ title: 'lab-switch', url: `/inventory/devices/${res.json().id}` });
  });

  it('rejects references to rooms in another site', async () => {
    const other = (
      await app.inject({ method: 'POST', url: '/api/v1/sites', headers: json, payload: { name: 'Cabin' } })
    ).json();
    const floor = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/floors',
        headers: json,
        payload: { siteId: other.id, name: 'Main' },
      })
    ).json();
    const room = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/rooms',
        headers: json,
        payload: { siteId: other.id, floorId: floor.id, name: 'Den' },
      })
    ).json();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices',
      headers: json,
      payload: { siteId, name: 'misplaced', type: 'other', roomId: room.id },
    });
    expect(res.statusCode).toBe(400);
  });

  it('enforces one cable per port, and per face on passive ports', async () => {
    const pp = (
      await app.inject({ url: `/api/v1/devices/${(await byName('pp-01')).id}` })
    ).json() as DeviceDetail;
    const port24 = pp.interfaces.find((i) => i.name === '24')!;
    const spare = (
      await app.inject({ url: `/api/v1/devices/${(await byName('sw-poe')).id}` })
    ).json() as DeviceDetail;
    const p16 = spare.interfaces.find((i) => i.name === 'port16')!;
    const p1 = spare.interfaces.find((i) => i.name === 'port1')!; // already cabled
    const mk = (payload: object) =>
      app.inject({ method: 'POST', url: '/api/v1/links', headers: json, payload: { siteId, ...payload } });

    expect((await mk({ aInterfaceId: p16.id, bInterfaceId: port24.id })).statusCode).toBe(400); // passive needs a face
    expect((await mk({ aInterfaceId: p1.id, bInterfaceId: port24.id, bFace: 'front' })).statusCode).toBe(409); // port1 busy
    expect((await mk({ aInterfaceId: p16.id, bInterfaceId: port24.id, bFace: 'front' })).statusCode).toBe(
      201,
    );
    expect((await mk({ aInterfaceId: p16.id, bInterfaceId: port24.id, bFace: 'rear' })).statusCode).toBe(409); // p16 now busy
  });

  it('moves a device into a free rack slot and rejects an occupied one', async () => {
    const pi = await byName('pihole');
    const rack = (await app.inject({ url: `/api/v1/racks?siteId=${siteId}` })).json()[0];
    const blocked = await app.inject({
      method: 'POST',
      url: `/api/v1/devices/${pi.id}/move`,
      headers: json,
      payload: { rackId: rack.id, rackU: 10 },
    });
    expect(blocked.statusCode).toBe(409);
    const ok = await app.inject({
      method: 'POST',
      url: `/api/v1/devices/${pi.id}/move`,
      headers: json,
      payload: { rackId: rack.id, rackU: 12 },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ rackU: 12, roomId: rack.roomId });
  });

  it('decommissions with the chosen clean-up and audits every change in one transaction', async () => {
    const nas = await byName('nas-01');
    const impact = (await app.inject({ url: `/api/v1/devices/${nas.id}/impact?action=decommission` })).json();
    expect(impact.items.some((i: { message: string }) => i.message.includes('Jellyfin'))).toBe(true);

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/devices/${nas.id}/decommission`,
      headers: json,
      payload: { to: 'retired', services: 'delete', note: 'Replaced by a bigger NAS' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'retired', rackId: null });
    const d = (await app.inject({ url: `/api/v1/devices/${nas.id}` })).json() as DeviceDetail;
    expect(d.connections).toHaveLength(0);
    expect(d.ips).toHaveLength(0);
    expect(d.services).toHaveLength(0);
    expect(d.outlets).toHaveLength(0);

    const events = db.select().from(s.auditEvents).where(eq(s.auditEvents.entityId, nas.id)).all();
    const last = events.at(-1)!;
    const sameTx = db.select().from(s.auditEvents).where(eq(s.auditEvents.txId, last.txId!)).all();
    const kinds = new Set(sameTx.map((e) => e.entityType));
    for (const k of ['link', 'ip_assignment', 'outlet', 'service', 'device']) expect(kinds).toContain(k);
  });

  it('hard-deletes a device and audits its ports and cables', async () => {
    const tv = await byName('living-tv');
    const res = await app.inject({ method: 'DELETE', url: `/api/v1/devices/${tv.id}` });
    expect(res.statusCode).toBe(204);
    const types = db
      .select()
      .from(s.auditEvents)
      .all()
      .filter((e) => e.op === 'delete')
      .map((e) => e.entityType);
    expect(types).toEqual(expect.arrayContaining(['link', 'interface', 'device']));
  });

  it('refuses a service dependency cycle', async () => {
    const svcs = (await app.inject({ url: `/api/v1/services?siteId=${siteId}` })).json() as Array<{
      id: string;
      name: string;
    }>;
    const traefik = svcs.find((x) => x.name === 'Traefik')!;
    const vault = svcs.find((x) => x.name === 'Vaultwarden')!;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${traefik.id}/deps`,
      headers: json,
      payload: { dependsOnServiceId: vault.id },
    });
    expect(res.statusCode).toBe(409);
  });

  it('serves OpenAPI docs', async () => {
    const res = await app.inject({ url: '/api/docs/json' });
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json().paths)).toContain('/api/v1/devices/{id}/decommission');
  });
});
