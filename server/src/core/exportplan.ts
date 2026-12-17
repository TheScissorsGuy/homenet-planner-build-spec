/**
 * Builds the flat, name-based inputs the shared generators and Core Services work on, from one
 * site's snapshot. Kept apart from the routes so extensions' exporters can reuse it.
 */
import { eq, inArray } from 'drizzle-orm';
import {
  coreServices,
  PASSIVE_DEVICE_TYPES,
  todayIso,
  type CoreInput,
  type CoreReport,
  type DeviceType,
  type ExportPlan,
  type VlanRole,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import type { DbTx } from './mutate.js';
import * as s from '../db/schema/index.js';
import { protectedBy } from './rackpower.js';
import type { SiteSnapshot } from './snapshot.js';

export const DEFAULT_DOMAIN = 'lan';

export function siteDomain(db: Db | DbTx, siteId: string): { name: string; domain: string } {
  const site = db
    .select({ name: s.sites.name, domain: s.sites.domain })
    .from(s.sites)
    .where(eq(s.sites.id, siteId))
    .get();
  return { name: site?.name ?? 'Site', domain: site?.domain || DEFAULT_DOMAIN };
}

function serviceDeps(db: Db | DbTx, snap: SiteSnapshot) {
  const ids = snap.services.map((x) => x.id);
  return ids.length ? db.select().from(s.serviceDeps).where(inArray(s.serviceDeps.serviceId, ids)).all() : [];
}

export function buildExportPlan(db: Db | DbTx, snap: SiteSnapshot, domainOverride?: string): ExportPlan {
  const site = siteDomain(db, snap.siteId);
  const vid = (vlanId: string | null | undefined) => (vlanId ? (snap.vlan.get(vlanId)?.vid ?? null) : null);
  const devName = (id: string | null | undefined) => (id ? (snap.device.get(id)?.name ?? null) : null);
  const rackName = (id: string | null) => (id ? (snap.rack.get(id)?.name ?? null) : null);
  const roomName = (id: string | null) => (id ? (snap.room.get(id)?.name ?? null) : null);
  const passive = (deviceId: string) =>
    PASSIVE_DEVICE_TYPES.includes(snap.device.get(deviceId)?.type as DeviceType);

  const hosts: ExportPlan['hosts'] = snap.devices.map((d) => {
    const cat = d.catalogItemId ? snap.catalog.get(d.catalogItemId) : undefined;
    const room = d.roomId ? snap.room.get(d.roomId) : undefined;
    return {
      id: d.id,
      name: d.name,
      type: d.type as DeviceType,
      status: d.status as ExportPlan['hosts'][number]['status'],
      hostname: d.hostname,
      vendor: d.vendor ?? cat?.vendor ?? null,
      model: d.model ?? cat?.model ?? null,
      serial: d.serial,
      os: d.os,
      firmware: d.firmware,
      room: room?.name ?? null,
      floor: room?.floorId ? (snap.floor.get(room.floorId)?.name ?? null) : null,
      rack: rackName(d.rackId),
      rackU: d.rackU,
      rackUnits: d.rackUnits,
      critical: d.critical,
      macs: d.macs,
      tags: d.tags,
      notes: d.notes,
      ips: (snap.ipsByDevice.get(d.id) ?? []).map((ip) => {
        const iface = ip.interfaceId ? snap.iface.get(ip.interfaceId) : undefined;
        const sub = ip.subnetId ? snap.subnet.get(ip.subnetId) : undefined;
        return {
          address: ip.address,
          kind: ip.kind as 'static' | 'reservation' | 'dynamic',
          dnsName: ip.dnsName,
          mac: iface?.mac ?? null,
          interface: iface?.name ?? null,
          cidr: sub?.cidr ?? null,
          vid: vid(sub?.vlanId),
        };
      }),
    };
  });

  return {
    site: site.name,
    domain: domainOverride || site.domain,
    generatedAt: todayIso(),
    vlans: [...snap.vlans]
      .sort((a, b) => a.vid - b.vid)
      .map((v) => ({
        vid: v.vid,
        name: v.name,
        role: (v.role as VlanRole | null) ?? null,
        purpose: v.purpose,
        internet: v.internet as 'allow' | 'limited' | 'deny',
      })),
    subnets: snap.subnets.map((x) => ({
      cidr: x.cidr,
      family: x.family === 6 ? 6 : 4,
      vid: vid(x.vlanId),
      vlanName: x.vlanId ? (snap.vlan.get(x.vlanId)?.name ?? null) : null,
      gateway: x.gateway,
      dns: x.dns,
      ntp: x.ntp,
      domain: x.domain,
      ranges: (snap.rangesBySubnet.get(x.id) ?? []).map((r) => ({ start: r.start, end: r.end })),
      dhcpServer: devName(x.dhcpServerId),
      notes: x.notes,
    })),
    hosts,
    interfaces: snap.interfaces.map((i) => ({
      device: devName(i.deviceId) ?? '?',
      name: i.name,
      media: i.media,
      speedMbps: i.speedMbps,
      mac: i.mac,
      mode: i.mode,
      untaggedVid: vid(i.nativeVlanId),
      taggedVids: i.taggedVlanIds.map(vid).filter((v): v is number => v != null),
    })),
    links: snap.links.flatMap((l) => {
      const a = snap.iface.get(l.aInterfaceId);
      const b = snap.iface.get(l.bInterfaceId);
      if (!a || !b) return [];
      const mm = l.actualLengthMm ?? l.computedLengthMm;
      return [
        {
          aDevice: devName(a.deviceId) ?? '?',
          aPort: a.name,
          aPassive: passive(a.deviceId),
          bDevice: devName(b.deviceId) ?? '?',
          bPort: b.name,
          bPassive: passive(b.deviceId),
          cableType: l.cableType,
          status: l.status,
          label: l.label,
          color: l.color,
          lengthM: mm != null ? mm / 1000 : null,
        },
      ];
    }),
    policies: snap.policies.flatMap((p) => {
      const src = vid(p.srcVlanId);
      const dst = vid(p.dstVlanId);
      return src != null && dst != null
        ? [{ src, dst, action: p.action as 'allow' | 'limited' | 'deny', ports: p.ports }]
        : [];
    }),
    racks: snap.racks.map((r) => ({ name: r.name, units: r.uHeight, room: roomName(r.roomId) })),
    services: snap.services.map((x) => ({
      name: x.name,
      kind: x.kind,
      host: devName(x.hostDeviceId),
      parent: x.parentServiceId
        ? (snap.services.find((p) => p.id === x.parentServiceId)?.name ?? null)
        : null,
      version: x.version,
      ports: x.ports.map((p) => `${p.port}/${p.protocol}`),
      exposure: x.exposure,
      url: x.webUrl,
      provides: x.provides,
    })),
    ssids: snap.ssids.map((x) => ({
      name: x.name,
      vid: vid(x.vlanId),
      security: x.security,
      bands: x.bands,
      hidden: x.hidden,
      isolation: x.clientIsolation,
    })),
  };
}

/** Without a db, service dependencies are left out (they only feed "what breaks"). */
export function coreInput(db: Db | DbTx | null, snap: SiteSnapshot): CoreInput {
  const ups = protectedBy(snap);
  const label = (sub: SiteSnapshot['subnets'][number]) => {
    const v = sub.vlanId ? snap.vlan.get(sub.vlanId) : undefined;
    return v ? `VLAN ${v.vid} ${v.name}` : 'Untagged';
  };
  return {
    devices: snap.devices.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      status: d.status,
      onUps: ups(d.id) != null,
    })),
    services: snap.services.map((x) => ({
      id: x.id,
      name: x.name,
      hostDeviceId: x.hostDeviceId,
      parentServiceId: x.parentServiceId,
      provides: x.provides,
    })),
    serviceDeps: (db ? serviceDeps(db, snap) : []).map((d) => ({
      serviceId: d.serviceId,
      dependsOnServiceId: d.dependsOnServiceId,
    })),
    subnets: snap.subnets.map((x) => ({
      id: x.id,
      cidr: x.cidr,
      label: label(x),
      vlanId: x.vlanId,
      gateway: x.gateway,
      dns: x.dns,
      ntp: x.ntp,
      dhcpServerId: x.dhcpServerId,
      hasDhcpRange: (snap.rangesBySubnet.get(x.id) ?? []).length > 0,
    })),
    ips: snap.ips.map((ip) => ({
      deviceId: ip.deviceId,
      address: ip.address,
      subnetId: ip.subnetId,
      kind: ip.kind,
    })),
    policies: snap.policies.map((p) => ({
      srcVlanId: p.srcVlanId,
      dstVlanId: p.dstVlanId,
      action: p.action as 'allow' | 'limited' | 'deny',
      ports: p.ports,
    })),
  };
}

export const coreReport = (db: Db | DbTx, snap: SiteSnapshot): CoreReport =>
  coreServices(coreInput(db, snap));
