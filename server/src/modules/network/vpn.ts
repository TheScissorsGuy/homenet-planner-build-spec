/**
 * WireGuard VPN planner: tunnels, peers, the checks against the plan, and generated configs.
 * Configs never contain a private key: each carries a placeholder naming where the key is kept.
 */
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  nextPeerAddress,
  peerClientAllowedIps,
  tunnelServerAddress,
  vlanNetworks,
  wgPeerConfig,
  wgServerConfig,
  zId,
  zIdParams,
  zSiteQuery,
  zVpnPeerCreate,
  zVpnPeerUpdate,
  zVpnTunnelCreate,
  zVpnTunnelUpdate,
  type VpnPeer,
  type VpnTunnel,
  type VpnView,
} from '@homenet/shared';
import * as s from '../../db/schema/index.js';
import type { Db } from '../../db/client.js';
import { registerCrud, getOrThrow } from '../../core/crud.js';
import { badRequest } from '../../core/errors.js';
import type { Mutator } from '../../core/mutate.js';
import { loadSnapshot } from '../../core/snapshot.js';
import { vpnFindings } from '../../lint/vpn.js';

const tags = ['VPN'];

function sameSite(
  m: Mutator,
  siteId: string,
  type: 'device' | 'vlan',
  id: string | null | undefined,
  what: string,
) {
  if (id && m.require<{ siteId: string }>(type, id).siteId !== siteId)
    throw badRequest(`That ${what} belongs to a different site`);
}

function checkTunnel(
  m: Mutator,
  siteId: string,
  d: { serverDeviceId?: string | null; zoneVlanId?: string | null },
) {
  sameSite(m, siteId, 'device', d.serverDeviceId, 'server device');
  sameSite(m, siteId, 'vlan', d.zoneVlanId, 'VLAN');
}

function checkPeer(m: Mutator, siteId: string, d: { deviceId?: string | null; reachVlanIds?: string[] }) {
  sameSite(m, siteId, 'device', d.deviceId, 'device');
  for (const v of d.reachVlanIds ?? []) sameSite(m, siteId, 'vlan', v, 'VLAN');
}

/** A safe file name for a config download. */
const confName = (name: string): string =>
  `${name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'wireguard'}.conf`;

export function vpnView(db: Db, siteId: string): VpnView {
  const snap = loadSnapshot(db, siteId);
  const nets = vlanNetworks(snap.subnets);
  const findings = vpnFindings(snap);
  const name = (id: string | null) => (id ? (snap.device.get(id)?.name ?? null) : null);
  return {
    tunnels: (snap.vpnTunnels as VpnTunnel[])
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({
        ...t,
        serverAddress: tunnelServerAddress(t.cidr),
        serverName: name(t.serverDeviceId),
        peers: (snap.vpnPeers as VpnPeer[])
          .filter((p) => p.tunnelId === t.id)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((p) => ({ ...p, allowedIps: peerClientAllowedIps(p, t, nets), deviceName: name(p.deviceId) })),
        findings: findings.filter((f) => f.tunnelId === t.id),
      })),
  };
}

export async function vpnRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/vpn', { schema: { tags, querystring: zSiteQuery } }, async (req) =>
    vpnView(app.db, req.query.siteId),
  );

  registerCrud(app, {
    entity: 'vpn_tunnel',
    path: '/vpn/tunnels',
    tag: tags[0]!,
    create: zVpnTunnelCreate,
    update: zVpnTunnelUpdate,
    listQuery: zSiteQuery,
    listWhere: (q) => eq(s.vpnTunnels.siteId, q.siteId),
    orderBy: asc(s.vpnTunnels.name),
    beforeCreate: (m, d) => {
      checkTunnel(m, d.siteId, d);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      checkTunnel(m, m.require<{ siteId: string }>('vpn_tunnel', id).siteId, d);
      return d;
    },
  });

  registerCrud(app, {
    entity: 'vpn_peer',
    path: '/vpn/peers',
    tag: tags[0]!,
    create: zVpnPeerCreate,
    update: zVpnPeerUpdate,
    listQuery: z.object({ tunnelId: zId }),
    listWhere: (q) => eq(s.vpnPeers.tunnelId, q.tunnelId),
    orderBy: asc(s.vpnPeers.name),
    beforeCreate: (m, d) => {
      const t = m.require<{ siteId: string; cidr: string }>('vpn_tunnel', d.tunnelId);
      checkPeer(m, t.siteId, d);
      let address = d.address ?? null;
      if (!address) {
        const used = m.tx
          .select({ a: s.vpnPeers.address })
          .from(s.vpnPeers)
          .where(eq(s.vpnPeers.tunnelId, d.tunnelId))
          .all()
          .map((x) => x.a);
        address = nextPeerAddress(t.cidr, used);
        if (!address) throw badRequest(`The tunnel subnet ${t.cidr} is full`);
      }
      return { ...d, siteId: t.siteId, address };
    },
    beforeUpdate: (m, id, d) => {
      checkPeer(m, m.require<{ siteId: string }>('vpn_peer', id).siteId, d);
      if (d.address === null) throw badRequest('A peer needs a tunnel address');
      return d;
    },
  });

  /** The server's config (wg-quick format). */
  r.get('/vpn/tunnels/:id/config', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    const t = getOrThrow<VpnTunnel>(app.db, 'vpn_tunnel', req.params.id);
    const peers = app.db.select().from(s.vpnPeers).where(eq(s.vpnPeers.tunnelId, t.id)).all() as VpnPeer[];
    const server = t.serverDeviceId
      ? app.db
          .select({ name: s.devices.name })
          .from(s.devices)
          .where(eq(s.devices.id, t.serverDeviceId))
          .get()
      : undefined;
    return reply
      .type('text/plain; charset=utf-8')
      .header('content-disposition', `attachment; filename="${confName(t.interfaceName)}"`)
      .send(wgServerConfig(t, peers, server?.name));
  });

  /** One peer's config. */
  r.get('/vpn/peers/:id/config', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    const p = getOrThrow<VpnPeer>(app.db, 'vpn_peer', req.params.id);
    const t = getOrThrow<VpnTunnel>(app.db, 'vpn_tunnel', p.tunnelId);
    const subnets = app.db
      .select({ cidr: s.subnets.cidr, vlanId: s.subnets.vlanId })
      .from(s.subnets)
      .where(eq(s.subnets.siteId, t.siteId))
      .all();
    return reply
      .type('text/plain; charset=utf-8')
      .header('content-disposition', `attachment; filename="${confName(p.name)}"`)
      .send(wgPeerConfig(t, p, vlanNetworks(subnets)));
  });
}
