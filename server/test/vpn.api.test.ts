import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VpnView } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('VPN planner API', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const vlan = (vid: number) => db.select().from(s.vlans).where(eq(s.vlans.vid, vid)).get()!;
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const view = async () => (await call('GET', `/vpn?siteId=${siteId}`)).json<VpnView>();

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('shows the seeded tunnel, what each peer routes, and the policy questions', async () => {
    const v = await view();
    expect(v.tunnels).toHaveLength(1);
    const t = v.tunnels[0]!;
    expect(t).toMatchObject({ name: 'Home VPN', serverName: 'fw-01', serverAddress: '10.0.80.1' });
    expect(t.peers.map((p) => p.name)).toEqual(['parents-house', 'sam-phone', 'work-laptop']);
    expect(t.peers.find((p) => p.name === 'sam-phone')!.allowedIps).toEqual([
      '10.0.80.0/24',
      '10.0.20.0/24',
      '10.0.30.0/24',
      'fd42:4e:7a00:30::/64',
    ]);
    expect(t.peers.find((p) => p.name === 'work-laptop')!.allowedIps).toEqual(['0.0.0.0/0', '::/0']);
    expect(t.findings.map((f) => f.message)).toEqual([
      "sam-phone can reach IoT (policy VPN → IoT: allow), but its plan doesn't list it. Is that intended?",
      "parents-house can reach Trusted (policy VPN → Trusted: allow) and IoT (policy VPN → IoT: allow), but its plan doesn't list them. Is that intended?",
    ]);
  });

  it('generates configs with placeholders instead of keys', async () => {
    const t = (await view()).tunnels[0]!;
    const server = await call('GET', `/vpn/tunnels/${t.id}/config`);
    expect(server.headers['content-type']).toContain('text/plain');
    expect(server.headers['content-disposition']).toContain('wg0.conf');
    expect(server.body).toContain(
      'PrivateKey = <server private key (kept in: Bitwarden › Network › wg0 server key)>',
    );
    expect(server.body).toContain('AllowedIPs = 10.0.80.10/32, 192.168.178.0/24');
    const phone = t.peers.find((p) => p.name === 'sam-phone')!;
    const conf = await call('GET', `/vpn/peers/${phone.id}/config`);
    expect(conf.headers['content-disposition']).toContain('sam-phone.conf');
    expect(conf.body).toContain('Endpoint = vpn.example.net:51820');
    expect(conf.body).toMatch(/PrivateKey = <sam-phone private key/);
  });

  it('hands out the next free address and checks references', async () => {
    const t = (await view()).tunnels[0]!;
    const res = await call('POST', '/vpn/peers', {
      tunnelId: t.id,
      name: 'tablet',
      kind: 'tablet',
      reachVlanIds: [vlan(20).id, vlan(30).id, vlan(40).id],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ address: '10.0.80.4', siteId, mode: 'split' });
    expect(
      (await call('POST', '/vpn/peers', { tunnelId: t.id, name: 'x', reachVlanIds: ['nope'] })).statusCode,
    ).toBe(404);

    // Planning the IoT reach that the firewall blocks turns the question into a "won't reach".
    await call('PATCH', `/vpn/tunnels/${t.id}`, { dns: ['10.0.80.1'] });
    const deny = db
      .select()
      .from(s.firewallPolicies)
      .where(eq(s.firewallPolicies.dstVlanId, vlan(40).id))
      .all()
      .find((c) => c.srcVlanId === t.zoneVlanId)!;
    await call('PATCH', `/vpn/peers/${res.json<{ id: string }>().id}`, {
      reachVlanIds: [vlan(20).id, vlan(40).id],
    });
    db.update(s.firewallPolicies).set({ action: 'deny' }).where(eq(s.firewallPolicies.id, deny.id)).run();
    const msgs = (await view()).tunnels[0]!.findings.map((f) => f.message);
    expect(msgs).toContain('tablet should reach IoT, but the firewall policy VPN → IoT is deny.');
    expect(msgs.some((m) => m.startsWith('sam-phone'))).toBe(false);
  });

  it('refuses a public key that is not a WireGuard key', async () => {
    const t = (await view()).tunnels[0]!;
    expect((await call('PATCH', `/vpn/tunnels/${t.id}`, { publicKey: 'hunter2' })).statusCode).toBe(400);
  });
});
