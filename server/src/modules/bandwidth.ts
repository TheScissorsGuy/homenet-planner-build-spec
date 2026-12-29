/**
 * Bandwidth planner: busy-time load on each cable, access point and the internet connection, from
 * the plan's cable traces, Wi-Fi devices, camera streams and per-type demand profiles
 * (shared/bandwidth.ts does the maths). The profiles and AP capacity are saved per site.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  DEFAULT_AP_CAPACITY_MBPS,
  DEFAULT_DEMAND,
  planBandwidth,
  zDemandProfiles,
  zExtraClients,
  zId,
  type BandwidthPlan,
  type BwLink,
  type DemandProfiles,
  type Point,
} from '@homenet/shared';
import { notFound } from '../core/errors.js';
import { loadSnapshot } from '../core/snapshot.js';
import { allChannels } from '../core/topology.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { cameraPlan } from './cameras.js';
import { getSetting, putSetting } from './misc.js';

export const BANDWIDTH_SETTINGS_KEY = 'bandwidth.settings';
const WAN_TYPES = new Set(['modem', 'ont']);
const ROUTER_TYPES = new Set(['router', 'firewall']);
const LIVE = new Set(['active', 'planned']);

export const zBandwidthSettings = z.object({
  profiles: zDemandProfiles,
  apCapacityMbps: z.number().int().min(50).max(20_000),
  extras: zExtraClients.default({}),
});
export type BandwidthSettings = z.infer<typeof zBandwidthSettings>;

export const DEFAULT_BANDWIDTH_SETTINGS: BandwidthSettings = {
  profiles: DEFAULT_DEMAND,
  apCapacityMbps: DEFAULT_AP_CAPACITY_MBPS,
  extras: {},
};

export function bandwidthSettings(db: Db, siteId: string): BandwidthSettings {
  const parsed = zBandwidthSettings.safeParse(getSetting(db, siteId, BANDWIDTH_SETTINGS_KEY));
  return parsed.success ? parsed.data : DEFAULT_BANDWIDTH_SETTINGS;
}

export function bandwidthPlan(db: Db, siteId: string): BandwidthPlan & { settings: BandwidthSettings } {
  if (!db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
    throw notFound('site', siteId);
  const snap = loadSnapshot(db, siteId);
  const settings = bandwidthSettings(db, siteId);
  const live = snap.devices.filter((d) => LIVE.has(d.status));
  const liveIds = new Set(live.map((d) => d.id));

  // Cables between active ports, leaving out the modem/ONT side (that's the internet connection).
  const channels = allChannels(snap).filter(
    (t) => t.to && liveIds.has(t.from.device.id) && liveIds.has(t.to.device.id),
  );
  const links: BwLink[] = [];
  const touchesWan = new Set<string>();
  for (const t of channels) {
    const a = t.from;
    const b = t.to!;
    if (WAN_TYPES.has(a.device.type) || WAN_TYPES.has(b.device.type)) {
      touchesWan.add(WAN_TYPES.has(a.device.type) ? b.device.id : a.device.id);
      continue;
    }
    links.push({
      id: t.links[0]!.id,
      a: { deviceId: a.device.id, port: a.iface.name, speedMbps: a.iface.speedMbps },
      b: { deviceId: b.device.id, port: b.iface.name, speedMbps: b.iface.speedMbps },
    });
  }
  const routers = live.filter((d) => ROUTER_TYPES.has(d.type));
  const router = routers.find((d) => touchesWan.has(d.id)) ?? routers[0] ?? null;

  const radioOnly = new Set(snap.iot.filter((i) => i.protocol !== 'wifi').map((i) => i.deviceId));
  const isp = [...snap.contacts].filter((c) => c.kind === 'isp').sort((a, b) => a.callOrder - b.callOrder)[0];
  const cams = cameraPlan(db, siteId);

  const plan = planBandwidth({
    devices: live
      .filter((d) => !WAN_TYPES.has(d.type))
      .map((d) => ({
        id: d.id,
        name: d.name,
        type: d.type,
        floorId: d.roomId ? (snap.room.get(d.roomId)?.floorId ?? null) : null,
        pos: d.posX != null && d.posY != null ? ([d.posX, d.posY] as Point) : null,
        radioOnly: radioOnly.has(d.id),
      })),
    links,
    routerId: router?.id ?? null,
    isp: isp ? { name: isp.name, downMbps: isp.downMbps, upMbps: isp.upMbps } : null,
    profiles: settings.profiles,
    streams: cams.cameras
      .filter((c) => c.recorderId)
      .map((c) => ({ fromId: c.id, toId: c.recorderId!, mbps: c.bitrateKbps / 1000 })),
    apCapacityMbps: settings.apCapacityMbps,
    extras: settings.extras,
  });
  return { ...plan, settings };
}

export async function bandwidthRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/bandwidth',
    { schema: { tags: ['Network'], querystring: z.object({ siteId: zId }) } },
    async (req) => bandwidthPlan(app.db, req.query.siteId),
  );

  r.put(
    '/bandwidth/settings',
    {
      schema: {
        tags: ['Network'],
        querystring: z.object({ siteId: zId }),
        body: z.object({
          profiles: zDemandProfiles.optional(),
          apCapacityMbps: z.number().int().min(50).max(20_000).optional(),
          extras: zExtraClients.optional(),
        }),
      },
    },
    async (req) => {
      const siteId = req.query.siteId;
      if (!app.db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
        throw notFound('site', siteId);
      const current = bandwidthSettings(app.db, siteId);
      const value: BandwidthSettings = {
        profiles: (req.body.profiles as DemandProfiles | undefined) ?? current.profiles,
        apCapacityMbps: req.body.apCapacityMbps ?? current.apCapacityMbps,
        extras: req.body.extras ?? current.extras,
      };
      putSetting(app.db, siteId, BANDWIDTH_SETTINGS_KEY, value);
      return value;
    },
  );
}
