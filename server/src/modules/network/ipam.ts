/** IPAM (§7.2): subnets, DHCP pools, IP assignments, next free IP and IPv6 readiness. */
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  cidrContains,
  cidrInfo,
  cidrOverlaps,
  compareCidrs,
  compareIps,
  isReservedInCidr,
  nextFreeIp,
  parseCidr,
  parseIp,
  rangeContains,
  rangeSize,
  rangesOverlap,
  zDhcpRangeCreate,
  zDhcpRangeUpdate,
  zIdParams,
  zIpCreate,
  zIpListQuery,
  zIpUpdate,
  zNextFreeQuery,
  zSiteQuery,
  zSubnetCreate,
  zSubnetUpdate,
  type DhcpRange,
  type IpRow,
  type Ipv6Readiness,
  type SubnetDetail,
  type SubnetSummary,
  type Vlan,
} from '@homenet/shared';
import * as s from '../../db/schema/index.js';
import { registerCrud } from '../../core/crud.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import { mutate, type Mutator } from '../../core/mutate.js';
import { loadSnapshot, type SiteSnapshot, type SubnetRow } from '../../core/snapshot.js';
import type { Db } from '../../db/client.js';

// ---------------------------------------------------------------- validation helpers

function siteSubnets(m: Mutator | { tx: Db }, siteId: string): SubnetRow[] {
  return m.tx.select().from(s.subnets).where(eq(s.subnets.siteId, siteId)).all();
}

export function checkSubnet(
  m: Mutator,
  siteId: string,
  d: { cidr: string; gateway?: string | null; vlanId?: string | null; dhcpServerId?: string | null },
  exceptId?: string,
) {
  if (d.dhcpServerId) {
    const dev = m.require<{ siteId: string }>('device', d.dhcpServerId);
    if (dev.siteId !== siteId) throw badRequest('That DHCP server belongs to a different site');
  }
  if (d.vlanId) {
    const v = m.require<{ siteId: string }>('vlan', d.vlanId);
    if (v.siteId !== siteId) throw badRequest('That VLAN belongs to a different site');
  }
  const clash = siteSubnets(m, siteId).find((x) => x.id !== exceptId && cidrOverlaps(x.cidr, d.cidr));
  if (clash) throw conflict(`${d.cidr} overlaps ${clash.cidr}`, { subnetId: clash.id });
  if (d.gateway) {
    if (!cidrContains(d.cidr, d.gateway)) throw badRequest(`Gateway ${d.gateway} is outside ${d.cidr}`);
    if (isReservedInCidr(d.cidr, d.gateway))
      throw badRequest(`Gateway ${d.gateway} is the network or broadcast address of ${d.cidr}`);
  }
}

/** The most specific site subnet containing `address`, if any. */
function subnetFor(subnets: SubnetRow[], address: string): SubnetRow | undefined {
  return subnets
    .filter((x) => cidrContains(x.cidr, address))
    .sort((a, b) => parseCidr(b.cidr)!.prefix - parseCidr(a.cidr)!.prefix)[0];
}

export function checkRange(m: Mutator, subnetId: string, start: string, end: string, exceptId?: string) {
  const sub = m.require<SubnetRow>('subnet', subnetId);
  if (compareIps(start, end) > 0) throw badRequest('The pool starts after it ends');
  for (const a of [start, end]) {
    if (!cidrContains(sub.cidr, a)) throw badRequest(`${a} is outside ${sub.cidr}`);
    if (isReservedInCidr(sub.cidr, a)) throw badRequest(`${a} is the network or broadcast address`);
  }
  const others = m.tx.select().from(s.dhcpRanges).where(eq(s.dhcpRanges.subnetId, subnetId)).all();
  const clash = others.find((r) => r.id !== exceptId && rangesOverlap(r, { start, end }));
  if (clash) throw conflict(`Overlaps the pool ${clash.start}–${clash.end}`);
}

export interface IpInput {
  siteId: string;
  address: string;
  subnetId?: string | null;
  deviceId?: string | null;
  interfaceId?: string | null;
}

/** Validate an assignment and fill in subnetId/deviceId where they can be derived. */
export function resolveIp(
  m: Mutator,
  d: IpInput,
  exceptId?: string,
): { subnetId: string | null; deviceId: string | null } {
  const subnets = siteSubnets(m, d.siteId);
  let subnet: SubnetRow | undefined;
  if (d.subnetId) {
    subnet = subnets.find((x) => x.id === d.subnetId);
    if (!subnet) throw badRequest('That subnet belongs to a different site');
    if (!cidrContains(subnet.cidr, d.address)) throw badRequest(`${d.address} is outside ${subnet.cidr}`);
  } else {
    subnet = subnetFor(subnets, d.address);
  }
  if (subnet && isReservedInCidr(subnet.cidr, d.address))
    throw badRequest(`${d.address} is the network or broadcast address of ${subnet.cidr}`);

  let deviceId = d.deviceId ?? null;
  if (d.interfaceId) {
    const iface = m.require<{ deviceId: string }>('interface', d.interfaceId);
    if (deviceId && iface.deviceId !== deviceId) throw badRequest('That port belongs to a different device');
    deviceId = iface.deviceId;
  }
  if (deviceId) {
    const dev = m.require<{ siteId: string }>('device', deviceId);
    if (dev.siteId !== d.siteId) throw badRequest('That device belongs to a different site');
  }

  const dup = m.tx
    .select({ id: s.ipAssignments.id, deviceId: s.ipAssignments.deviceId, address: s.ipAssignments.address })
    .from(s.ipAssignments)
    .where(eq(s.ipAssignments.siteId, d.siteId))
    .all()
    .find((x) => x.id !== exceptId && x.address === d.address);
  if (dup) {
    const owner = dup.deviceId ? m.get<{ name: string }>('device', dup.deviceId)?.name : null;
    throw conflict(`${d.address} is already assigned${owner ? ` to ${owner}` : ''}`, { ipId: dup.id });
  }
  return { subnetId: subnet?.id ?? null, deviceId };
}

// ---------------------------------------------------------------- read models

function summarize(snap: SiteSnapshot, sub: SubnetRow): SubnetSummary {
  const info = cidrInfo(sub.cidr)!;
  const ranges = (snap.rangesBySubnet.get(sub.id) ?? []) as DhcpRange[];
  const ips = (snap.ipsBySubnet.get(sub.id) ?? []).map((i) => i.address);
  const used = [...ips, ...(sub.gateway ? [sub.gateway] : [])];
  const pooled = ranges.reduce((n, r) => n + rangeSize(r), 0n);
  const usable = BigInt(info.usable);
  const assigned = new Set(used).size;
  return {
    ...(sub as unknown as SubnetSummary),
    usable: info.usable,
    assigned: ips.length,
    pooled: pooled.toString(),
    utilization:
      sub.family === 4 && usable > 0n ? Math.min(1, (assigned + Number(pooled)) / Number(usable)) : null,
    nextFree: nextFreeIp(sub.cidr, used, ranges),
    ranges: ranges.slice().sort((a, b) => compareIps(a.start, b.start)),
  };
}

function ipRows(snap: SiteSnapshot, rows: SiteSnapshot['ips']): IpRow[] {
  return rows
    .map((ip) => {
      const iface = ip.interfaceId ? snap.iface.get(ip.interfaceId) : undefined;
      return {
        ...(ip as unknown as IpRow),
        deviceName: ip.deviceId ? (snap.device.get(ip.deviceId)?.name ?? null) : null,
        interfaceName: iface?.name ?? null,
        mac: iface?.mac ?? null,
      };
    })
    .sort((a, b) => compareIps(a.address, b.address));
}

const SERVER_TYPES = new Set([
  'server',
  'nas',
  'hypervisor',
  'firewall',
  'router',
  'switch',
  'sbc',
  'mini_pc',
  'iot_hub',
]);

export function ipv6Readiness(snap: SiteSnapshot): Ipv6Readiness {
  const vlans = snap.vlans
    .slice()
    .sort((a, b) => a.vid - b.vid)
    .map((v) => {
      const subs = snap.subnets.filter((x) => x.vlanId === v.id);
      const v6 = subs.filter((x) => x.family === 6);
      const items = [
        {
          id: 'v6-subnet',
          label: 'Has an IPv6 subnet',
          ok: v6.length > 0,
          detail: v6.map((x) => x.cidr).join(', ') || null,
        },
        {
          id: 'slaac-64',
          label: 'Prefix is a /64 (needed for SLAAC)',
          ok: v6.length > 0 && v6.every((x) => parseCidr(x.cidr)!.prefix === 64),
          detail:
            v6
              .filter((x) => parseCidr(x.cidr)!.prefix !== 64)
              .map((x) => x.cidr)
              .join(', ') || null,
        },
        { id: 'v6-gateway', label: 'IPv6 gateway set', ok: v6.some((x) => !!x.gateway), detail: null },
        {
          id: 'v6-dns',
          label: 'An IPv6 DNS server is listed',
          ok: subs.some((x) => x.dns.some((d) => parseIp(d)?.family === 6)),
          detail: null,
        },
        {
          id: 'v6-policy',
          label: 'Policy rules cover IPv6 the same way',
          ok: v6.length > 0,
          detail: 'The matrix applies per VLAN, so it covers both families once the VLAN has an IPv6 subnet.',
        },
      ];
      return { vlanId: v.id, vid: v.vid, name: v.name, ready: items.every((i) => i.ok), items };
    });
  const devices = snap.devices
    .filter((d) => d.status === 'active' && SERVER_TYPES.has(d.type))
    .map((d) => {
      const ips = snap.ipsByDevice.get(d.id) ?? [];
      const v4 = ips.filter((i) => parseIp(i.address)?.family === 4).map((i) => i.address);
      const v6 = ips.filter((i) => parseIp(i.address)?.family === 6).map((i) => i.address);
      return {
        deviceId: d.id,
        name: d.name,
        v4,
        v6,
        ready: v6.length > 0,
        detail: v6.length ? 'Has an IPv6 address' : 'Infrastructure/server with no IPv6 address planned',
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { vlans, devices };
}

// ---------------------------------------------------------------- routes

export async function ipamRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  registerCrud(app, {
    entity: 'subnet',
    path: '/subnets',
    tag: 'IPAM',
    create: zSubnetCreate,
    update: zSubnetUpdate,
    listQuery: zSiteQuery,
    listWhere: (q) => eq(s.subnets.siteId, q.siteId),
    beforeCreate: (m, d) => {
      m.require('site', d.siteId);
      checkSubnet(m, d.siteId, d);
      return { ...d, family: parseCidr(d.cidr)!.family };
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<SubnetRow>('subnet', id);
      const next = {
        ...cur,
        ...Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)),
      } as SubnetRow;
      checkSubnet(m, cur.siteId, next, id);
      if (d.cidr && d.cidr !== cur.cidr) {
        const strays = m.tx
          .select()
          .from(s.ipAssignments)
          .where(eq(s.ipAssignments.subnetId, id))
          .all()
          .filter((ip) => !cidrContains(d.cidr!, ip.address));
        if (strays.length)
          throw conflict(`${strays.length} assigned address(es) would fall outside ${d.cidr}`, {
            addresses: strays.map((x) => x.address),
          });
      }
      return d.cidr ? { ...d, family: parseCidr(d.cidr)!.family } : d;
    },
    beforeDelete: (m, id) => {
      for (const ip of m.tx
        .select({ id: s.ipAssignments.id })
        .from(s.ipAssignments)
        .where(eq(s.ipAssignments.subnetId, id))
        .all())
        m.update('ip_assignment', ip.id, { subnetId: null });
      for (const rg of m.tx
        .select({ id: s.dhcpRanges.id })
        .from(s.dhcpRanges)
        .where(eq(s.dhcpRanges.subnetId, id))
        .all())
        m.delete('dhcp_range', rg.id);
    },
  });

  r.get('/subnets/summary', { schema: { tags: ['IPAM'], querystring: zSiteQuery } }, async (req) => {
    const snap = loadSnapshot(app.db, req.query.siteId);
    return snap.subnets
      .slice()
      .sort((a, b) => compareCidrs(a.cidr, b.cidr))
      .map((x) => summarize(snap, x));
  });

  r.get(
    '/subnets/:id/detail',
    { schema: { tags: ['IPAM'], params: zIdParams } },
    async (req): Promise<SubnetDetail> => {
      const sub = app.db.select().from(s.subnets).where(eq(s.subnets.id, req.params.id)).get();
      if (!sub) throw notFound('subnet', req.params.id);
      const snap = loadSnapshot(app.db, sub.siteId);
      return {
        subnet: summarize(snap, sub),
        vlan: sub.vlanId ? ((snap.vlan.get(sub.vlanId) as unknown as Vlan) ?? null) : null,
        ips: ipRows(snap, snap.ipsBySubnet.get(sub.id) ?? []),
      };
    },
  );

  r.get(
    '/subnets/:id/next-free',
    { schema: { tags: ['IPAM'], params: zIdParams, querystring: zNextFreeQuery } },
    async (req) => {
      const sub = app.db.select().from(s.subnets).where(eq(s.subnets.id, req.params.id)).get();
      if (!sub) throw notFound('subnet', req.params.id);
      const used = app.db
        .select({ a: s.ipAssignments.address })
        .from(s.ipAssignments)
        .where(eq(s.ipAssignments.siteId, sub.siteId))
        .all()
        .map((x) => x.a);
      if (sub.gateway) used.push(sub.gateway);
      const ranges = req.query.avoidPools
        ? app.db.select().from(s.dhcpRanges).where(eq(s.dhcpRanges.subnetId, sub.id)).all()
        : [];
      return { address: nextFreeIp(sub.cidr, used, ranges, req.query.from) };
    },
  );

  registerCrud(app, {
    entity: 'dhcp_range',
    path: '/dhcp-ranges',
    tag: 'IPAM',
    create: zDhcpRangeCreate,
    update: zDhcpRangeUpdate,
    listQuery: z.object({ subnetId: z.string() }),
    listWhere: (q) => eq(s.dhcpRanges.subnetId, q.subnetId),
    orderBy: asc(s.dhcpRanges.start),
    beforeCreate: (m, d) => {
      checkRange(m, d.subnetId, d.start, d.end);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<DhcpRange>('dhcp_range', id);
      checkRange(m, cur.subnetId, d.start ?? cur.start, d.end ?? cur.end, id);
      return d;
    },
  });

  // IP assignments: custom list (joined names), generic get/patch/delete with validation.
  r.get('/ips', { schema: { tags: ['IPAM'], querystring: zIpListQuery } }, async (req) => {
    const snap = loadSnapshot(app.db, req.query.siteId);
    let rows = snap.ips;
    if (req.query.subnetId) rows = rows.filter((x) => x.subnetId === req.query.subnetId);
    if (req.query.deviceId) rows = rows.filter((x) => x.deviceId === req.query.deviceId);
    return ipRows(snap, rows);
  });

  r.post('/ips', { schema: { tags: ['IPAM'], body: zIpCreate } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      m.require('site', req.body.siteId);
      const derived = resolveIp(m, req.body);
      return m.create('ip_assignment', { ...req.body, ...derived });
    });
    return reply.code(201).send(row);
  });

  r.patch('/ips/:id', { schema: { tags: ['IPAM'], params: zIdParams, body: zIpUpdate } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const cur = m.require<IpRow>('ip_assignment', req.params.id);
      const merged = {
        siteId: cur.siteId,
        address: req.body.address ?? cur.address,
        // A new address re-derives the subnet unless one is given.
        subnetId:
          req.body.subnetId !== undefined ? req.body.subnetId : req.body.address ? null : cur.subnetId,
        deviceId: req.body.deviceId !== undefined ? req.body.deviceId : cur.deviceId,
        interfaceId: req.body.interfaceId !== undefined ? req.body.interfaceId : cur.interfaceId,
      };
      const derived = resolveIp(m, merged, req.params.id);
      return m.update('ip_assignment', req.params.id, { ...req.body, ...derived });
    }),
  );

  r.delete('/ips/:id', { schema: { tags: ['IPAM'], params: zIdParams } }, async (req, reply) => {
    mutate(app.db, { actor: req.actor }, (m) => m.delete('ip_assignment', req.params.id));
    return reply.code(204).send();
  });

  r.get('/ipv6-readiness', { schema: { tags: ['IPAM'], querystring: zSiteQuery } }, async (req) =>
    ipv6Readiness(loadSnapshot(app.db, req.query.siteId)),
  );

  /** Is this address free, and which subnet/pool would it land in? Used by forms as you type. */
  r.get(
    '/ips/check',
    { schema: { tags: ['IPAM'], querystring: z.object({ siteId: z.string(), address: z.string() }) } },
    async (req) => {
      const ip = parseIp(req.query.address);
      if (!ip) return { valid: false };
      const snap = loadSnapshot(app.db, req.query.siteId);
      const sub = subnetFor(snap.subnets, req.query.address);
      const taken = snap.ips.find((x) => x.address === req.query.address);
      return {
        valid: true,
        subnetId: sub?.id ?? null,
        subnet: sub?.cidr ?? null,
        reserved: sub ? isReservedInCidr(sub.cidr, req.query.address) : false,
        inPool: sub
          ? (snap.rangesBySubnet.get(sub.id) ?? []).some((r) => rangeContains(r, req.query.address))
          : false,
        takenBy: taken
          ? {
              ipId: taken.id,
              deviceName: taken.deviceId ? (snap.device.get(taken.deviceId)?.name ?? null) : null,
            }
          : null,
      };
    },
  );
}
