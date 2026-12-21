/**
 * Reading what integrations last reported, without the integration service: the plan as
 * reconcile sees it, a sync's stored data, and the site's reported radio meshes. Lint rules and the
 * map use these; the service builds on them.
 */
import { eq } from 'drizzle-orm';
import {
  matchDevices,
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
