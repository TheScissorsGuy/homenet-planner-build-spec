/**
 * Network Sheet (§7.1): everything the one-page network summary needs, gathered from the site
 * snapshot. The browser groups and lays it out (shared/netsheet.ts), so its options are instant.
 * Leaves out secrets: no Wi-Fi passwords, credential references or ISP account numbers.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  CORE_ROLES,
  CORE_ROLE_LABELS,
  nowIso,
  zId,
  type DeviceType,
  type NetworkSheetInput,
} from '@homenet/shared';
import { notFound } from '../../core/errors.js';
import { coreReport } from '../../core/exportplan.js';
import { loadSnapshot, type SiteSnapshot } from '../../core/snapshot.js';
import type { Db } from '../../db/client.js';
import * as s from '../../db/schema/index.js';

/** A device's VLAN when it has no address: its own access port's native VLAN, else the port it plugs into. */
function portVlans(snap: SiteSnapshot): NetworkSheetInput['portVlan'] {
  const out: NetworkSheetInput['portVlan'] = [];
  for (const d of snap.devices) {
    const ifaces = snap.ifacesByDevice.get(d.id) ?? [];
    let vlanId = ifaces.find((i) => i.mode === 'access' && i.nativeVlanId)?.nativeVlanId ?? null;
    if (!vlanId)
      for (const i of ifaces) {
        for (const l of snap.linksByIface.get(i.id) ?? []) {
          const far = snap.iface.get(l.aInterfaceId === i.id ? l.bInterfaceId : l.aInterfaceId);
          if (far && far.deviceId !== d.id && far.mode === 'access' && far.nativeVlanId)
            vlanId = far.nativeVlanId;
          if (vlanId) break;
        }
        if (vlanId) break;
      }
    if (vlanId) out.push({ deviceId: d.id, vlanId });
  }
  return out;
}

export function networkSheetInput(db: Db, siteId: string): NetworkSheetInput {
  const site = db.select().from(s.sites).where(eq(s.sites.id, siteId)).get();
  if (!site) throw notFound('site', siteId);
  const snap = loadSnapshot(db, siteId);

  const isp = [...snap.contacts].filter((c) => c.kind === 'isp').sort((a, b) => a.callOrder - b.callOrder)[0];
  const report = coreReport(db, snap);
  const core = CORE_ROLES.filter((r) => r !== 'gateway')
    .map((role) => ({
      role: CORE_ROLE_LABELS[role],
      providers: report.providers.filter((p) => p.roles.includes(role)).map((p) => p.name),
    }))
    .filter((c) => c.providers.length);
  const gateways = [
    ...new Set(report.providers.filter((p) => p.roles.includes('gateway')).map((p) => p.name)),
  ];
  if (gateways.length) core.unshift({ role: CORE_ROLE_LABELS.gateway, providers: gateways });

  const deviceName = (id: string | null) => (id ? (snap.device.get(id)?.name ?? null) : null);
  return {
    siteName: site.name,
    domain: site.domain ?? 'lan',
    generatedAt: nowIso(),
    devices: snap.devices.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type as DeviceType,
      status: d.status,
      vendor: d.vendor,
      model: d.model,
      hostname: d.hostname,
    })),
    vlans: snap.vlans.map((v) => ({
      id: v.id,
      vid: v.vid,
      name: v.name,
      color: v.color,
      purpose: v.purpose,
      internet: v.internet,
    })),
    subnets: snap.subnets.map((x) => ({
      id: x.id,
      vlanId: x.vlanId,
      cidr: x.cidr,
      gateway: x.gateway,
      domain: x.domain,
      dhcpRanges: (snap.rangesBySubnet.get(x.id) ?? []).map((r) => ({ start: r.start, end: r.end })),
    })),
    ips: snap.ips.map((ip) => ({
      deviceId: ip.deviceId,
      subnetId: ip.subnetId,
      address: ip.address,
      kind: ip.kind,
    })),
    portVlan: portVlans(snap),
    services: snap.services.map((x) => ({
      id: x.id,
      name: x.name,
      hostDeviceId: x.hostDeviceId,
      parentServiceId: x.parentServiceId,
    })),
    ssids: snap.ssids.map((x) => ({
      name: x.name,
      security: x.security,
      vlanId: x.vlanId,
      hidden: x.hidden,
      isolation: x.clientIsolation,
    })),
    isp: isp
      ? { name: isp.name, plan: isp.plan, downMbps: isp.downMbps, upMbps: isp.upMbps, phone: isp.phone }
      : null,
    core,
    vpn: snap.vpnTunnels.map((t) => ({
      name: t.name,
      endpoint: t.endpoint,
      cidr: t.cidr,
      peers: snap.vpnPeers.filter((p) => p.tunnelId === t.id).length,
    })),
    exposures: snap.exposures
      .filter((e) => e.enabled)
      .map((e) => ({
        label:
          e.kind === 'port_forward'
            ? `${e.protocol.toUpperCase()} ${e.externalPort ?? '?'}`
            : e.kind.replace(/_/g, ' '),
        target:
          [deviceName(e.targetDeviceId) ?? e.targetAddress, e.targetPort].filter(Boolean).join(':') ||
          'not set',
      })),
  };
}

export async function sheetRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get(
    '/network-sheet',
    { schema: { tags: ['Map'], querystring: z.object({ siteId: zId }) } },
    async (req): Promise<NetworkSheetInput> => networkSheetInput(app.db, req.query.siteId),
  );
}
