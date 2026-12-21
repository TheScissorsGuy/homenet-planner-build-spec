/**
 * Reading what integrations last reported, without the integration service: the plan as
 * reconcile sees it, a sync's stored data, and the site's reported radio meshes. Lint rules and the
 * map use these; the service builds on them.
 */
import { and, asc, eq, gte, inArray, lt, or } from 'drizzle-orm';
import {
  linkTrend,
  linkValue,
  matchDevices,
  type LinkTrend,
  type MeshLinkHistory,
  type MeshProtocol,
  planMeshLinks,
  zIntegrationData,
  type IntegrationData,
  type IntegrationPlan,
  type PlanMeshLink,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import type { DbTx } from './mutate.js';
import * as s from '../db/schema/index.js';
import { loadSnapshot, type SiteSnapshot } from './snapshot.js';

/** The plan as reconcile sees it. */
export function integrationPlan(snap: SiteSnapshot): IntegrationPlan {
  return {
    devices: snap.devices.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      status: d.status,
      hostname: d.hostname,
      vendor: d.vendor,
      model: d.model,
      firmware: d.firmware,
      serial: d.serial,
      os: d.os,
      macs: d.macs,
      critical: d.critical,
    })),
    interfaces: snap.interfaces.map((i) => ({ id: i.id, deviceId: i.deviceId, name: i.name, mac: i.mac })),
    links: snap.links.map((l) => ({ aInterfaceId: l.aInterfaceId, bInterfaceId: l.bInterfaceId })),
    ips: snap.ips.map((x) => ({
      deviceId: x.deviceId,
      address: x.address,
      dnsName: x.dnsName,
      kind: x.kind,
    })),
    iot: snap.iot.map((x) => ({
      deviceId: x.deviceId,
      protocol: x.protocol,
      parentDeviceId: x.parentDeviceId,
      integration: x.integration,
    })),
    vlans: snap.vlans.map((v) => ({ id: v.id, vid: v.vid, name: v.name })),
    subnets: snap.subnets.map((x) => ({ id: x.id, vlanId: x.vlanId, cidr: x.cidr, gateway: x.gateway })),
    dhcpRanges: snap.ranges.map((r) => ({ subnetId: r.subnetId, start: r.start, end: r.end })),
    ssids: snap.ssids.map((x) => ({ name: x.name, vlanId: x.vlanId, security: x.security })),
    services: snap.services.map((x) => ({
      id: x.id,
      name: x.name,
      kind: x.kind,
      hostDeviceId: x.hostDeviceId,
      parentServiceId: x.parentServiceId,
      version: x.version,
      webUrl: x.webUrl,
    })),
    policies: snap.policies.map((p) => ({
      srcVlanId: p.srcVlanId,
      dstVlanId: p.dstVlanId,
      action: p.action,
      ports: p.ports,
    })),
  };
}

/** Data from an integration's last good sync, validated (stored by this code, but schemas move on). */
export function integrationDataOf(
  db: Db | DbTx,
  id: string,
): { data: IntegrationData; at: string | null } | null {
  const st = db.select().from(s.integrationState).where(eq(s.integrationState.integrationId, id)).get();
  if (!st?.data) return null;
  const parsed = zIntegrationData.safeParse(st.data);
  return parsed.success ? { data: parsed.data, at: st.dataAt } : null;
}

export interface MeshDeviceFacts {
  /** A battery level is reported (or planned). */
  battery: boolean;
  /** false: every entity is unavailable right now. */
  online: boolean | null;
  /** It's a light: a bulb that a wall switch can cut. */
  light: boolean;
}

/**
 * Every integration's reported radio links, as plan device pairs, and what they say about each
 * matched device. One pass over the site's integrations.
 */
export function siteMesh(
  db: Db | DbTx,
  siteId: string,
  snap?: SiteSnapshot,
): { links: PlanMeshLink[]; facts: Map<string, MeshDeviceFacts> } {
  const rows = db.select().from(s.integrations).where(eq(s.integrations.siteId, siteId)).all();
  const links: PlanMeshLink[] = [];
  const facts = new Map<string, MeshDeviceFacts>();
  const seen = new Set<string>();
  let plan: IntegrationPlan | null = null;
  for (const r of rows) {
    const got = integrationDataOf(db, r.id);
    if (!got?.data.links.some((l) => l.source === 'mesh')) continue;
    plan ??= integrationPlan(snap ?? loadSnapshot(db, siteId));
    const matches = Object.fromEntries(matchDevices(got.data, plan, r.deviceId));
    links.push(...planMeshLinks(got.data, matches, seen));
    const batteryKeys = new Set(got.data.batteries.map((b) => b.deviceKey));
    for (const d of got.data.devices) {
      const id = matches[d.key]?.deviceId;
      if (!id) continue;
      const f = facts.get(id) ?? { battery: false, online: null, light: false };
      facts.set(id, {
        battery: f.battery || batteryKeys.has(d.key),
        online: d.online == null ? f.online : f.online === false ? false : d.online,
        light: f.light || !!d.domains?.includes('light'),
      });
    }
  }
  return { links, facts };
}

// ---------------------------------------------------------------------------- link history

/** How long radio link samples are kept. */
export const MESH_HISTORY_DAYS = 90;

/** One sample per reported link (pair stored once, a < b) for this sync. */
export function recordMeshSamples(
  db: Db | DbTx,
  siteId: string,
  integrationDeviceId: string | null,
  data: IntegrationData,
  at: string,
): number {
  if (!data.links.some((l) => l.source === 'mesh')) return 0;
  const plan = integrationPlan(loadSnapshot(db, siteId));
  const matches = Object.fromEntries(matchDevices(data, plan, integrationDeviceId));
  const rows = planMeshLinks(data, matches).flatMap((l) => {
    const value = linkValue(l);
    if (value == null) return [];
    const [a, b] = [l.aDeviceId, l.bDeviceId].sort() as [string, string];
    return [{ siteId, aDeviceId: a, bDeviceId: b, protocol: l.protocol, at, value }];
  });
  // Chunked: SQLite caps bound parameters per statement.
  for (let i = 0; i < rows.length; i += 200)
    db.insert(s.meshLinkSamples)
      .values(rows.slice(i, i + 200))
      .run();
  return rows.length;
}

export function pruneMeshSamples(db: Db | DbTx, now = Date.now(), days = MESH_HISTORY_DAYS): void {
  db.delete(s.meshLinkSamples)
    .where(lt(s.meshLinkSamples.at, new Date(now - days * 86_400_000).toISOString()))
    .run();
}

/** Every link of one device over the last `days`, with its trend. */
export function meshHistory(
  db: Db | DbTx,
  deviceId: string,
  days: number,
  now = Date.now(),
  maxPoints = 200,
): MeshLinkHistory[] {
  const from = new Date(now - days * 86_400_000).toISOString();
  const t = s.meshLinkSamples;
  const rows = db
    .select()
    .from(t)
    .where(and(or(eq(t.aDeviceId, deviceId), eq(t.bDeviceId, deviceId)), gte(t.at, from)))
    .orderBy(asc(t.at))
    .all();
  const by = new Map<string, { peer: string; protocol: MeshProtocol; points: Array<[string, number]> }>();
  for (const r of rows) {
    const peer = r.aDeviceId === deviceId ? r.bDeviceId : r.aDeviceId;
    const key = `${r.protocol}|${peer}`;
    const e = by.get(key) ?? { peer, protocol: r.protocol as MeshProtocol, points: [] };
    e.points.push([r.at, r.value]);
    by.set(key, e);
  }
  if (!by.size) return [];
  const names = new Map(
    db
      .select({ id: s.devices.id, name: s.devices.name })
      .from(s.devices)
      .where(inArray(s.devices.id, [...new Set([...by.values()].map((e) => e.peer))]))
      .all()
      .map((d) => [d.id, d.name]),
  );
  return [...by.values()]
    .map((e) => ({
      peerDeviceId: e.peer,
      peerName: names.get(e.peer) ?? e.peer,
      protocol: e.protocol,
      points: thin(e.points, maxPoints),
      trend: linkTrend(e.points, e.protocol, now, Math.min(days, 7)),
    }))
    .sort((a, b) => a.peerName.localeCompare(b.peerName));
}

/** Average into at most `max` buckets (keeps the shape of a long history for a sparkline). */
function thin(points: Array<[string, number]>, max: number): Array<[string, number]> {
  if (points.length <= max) return points;
  const size = points.length / max;
  const out: Array<[string, number]> = [];
  for (let i = 0; i < max; i++) {
    const chunk = points.slice(Math.floor(i * size), Math.floor((i + 1) * size));
    if (!chunk.length) continue;
    out.push([chunk[chunk.length - 1]![0], chunk.reduce((n, [, v]) => n + v, 0) / chunk.length]);
  }
  return out;
}

/** Links of a site that got clearly worse over the last week, for the lint rule. */
export function worseningLinks(
  db: Db | DbTx,
  siteId: string,
  now = Date.now(),
): Array<{ aDeviceId: string; bDeviceId: string; protocol: MeshProtocol; trend: LinkTrend }> {
  const t = s.meshLinkSamples;
  const rows = db
    .select()
    .from(t)
    .where(and(eq(t.siteId, siteId), gte(t.at, new Date(now - 7 * 86_400_000).toISOString())))
    .orderBy(asc(t.at))
    .all();
  const by = new Map<
    string,
    { a: string; b: string; protocol: MeshProtocol; points: Array<[string, number]> }
  >();
  for (const r of rows) {
    const key = `${r.protocol}|${r.aDeviceId}|${r.bDeviceId}`;
    const e = by.get(key) ?? {
      a: r.aDeviceId,
      b: r.bDeviceId,
      protocol: r.protocol as MeshProtocol,
      points: [],
    };
    e.points.push([r.at, r.value]);
    by.set(key, e);
  }
  return [...by.values()]
    .map((e) => ({
      aDeviceId: e.a,
      bDeviceId: e.b,
      protocol: e.protocol,
      trend: linkTrend(e.points, e.protocol, now),
    }))
    .filter((x) => x.trend.trend === 'worse');
}
