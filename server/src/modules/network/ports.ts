/** Switch port VLAN configuration and faceplates (§7.3 "Switch port configuration"). */
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { zIdParams, zPortVlanBulk, type Faceplate, type FaceplatePort } from '@homenet/shared';
import * as s from '../../db/schema/index.js';
import { badRequest, notFound } from '../../core/errors.js';
import { mutate, type Mutator } from '../../core/mutate.js';
import { loadSnapshot, type DeviceRow, type SiteSnapshot } from '../../core/snapshot.js';
import { trace } from '../../core/topology.js';

export interface PortVlanInput {
  mode?: string | null;
  nativeVlanId?: string | null;
  taggedVlanIds?: string[];
}

/**
 * Make a port's VLAN fields consistent and check the VLANs exist in the device's site.
 * Access ports carry one untagged VLAN and no tagged ones; routed/none ports carry none; a trunk's
 * native VLAN isn't also listed as tagged.
 */
export function normalizePortVlans(
  m: Mutator,
  deviceId: string,
  current: { mode: string; nativeVlanId: string | null; taggedVlanIds: string[] },
  patch: PortVlanInput,
): { mode: string; nativeVlanId: string | null; taggedVlanIds: string[] } {
  const mode = patch.mode ?? current.mode;
  let native = patch.nativeVlanId !== undefined ? patch.nativeVlanId : current.nativeVlanId;
  let tagged = patch.taggedVlanIds ?? current.taggedVlanIds;
  if (mode === 'access') tagged = [];
  if (mode === 'routed' || mode === 'none') {
    native = null;
    tagged = [];
  }
  tagged = [...new Set(tagged)].filter((v) => v !== native);
  const ids = [native, ...tagged].filter((v): v is string => !!v);
  if (ids.length) {
    const siteId = m.require<{ siteId: string }>('device', deviceId).siteId;
    const known = new Set(
      m.tx
        .select({ id: s.vlans.id })
        .from(s.vlans)
        .where(eq(s.vlans.siteId, siteId))
        .all()
        .map((v) => v.id),
    );
    const bad = ids.filter((v) => !known.has(v));
    if (bad.length) throw badRequest(`Unknown VLAN for this site: ${bad.join(', ')}`);
  }
  return { mode, nativeVlanId: native ?? null, taggedVlanIds: tagged };
}

/** PSE power reserved for a powered device: its measured draw, else its class allocation. */
export function poeDemandW(d: DeviceRow): number | null {
  if (d.poeDrawW != null) return d.poeDrawW;
  if (d.poeClass == null) return null;
  return [15.4, 4, 7, 15.4, 30, 45, 60, 75, 90][d.poeClass] ?? null;
}

export function buildFaceplate(snap: SiteSnapshot, deviceId: string): Faceplate | null {
  const device = snap.device.get(deviceId);
  if (!device) return null;
  const ports = (snap.ifacesByDevice.get(deviceId) ?? [])
    .slice()
    .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((i): FaceplatePort => {
      const t = trace(snap, i.id);
      const peer = t?.to ?? null;
      const draw = peer && i.poeCapable && t?.state === 'installed' ? poeDemandW(peer.device) : null;
      return {
        interfaceId: i.id,
        name: i.name,
        media: i.media,
        speedMbps: i.speedMbps,
        mode: i.mode,
        nativeVlanId: i.nativeVlanId,
        taggedVlanIds: i.taggedVlanIds,
        poeCapable: i.poeCapable,
        poeStandard: i.poeStandard,
        linkState: t?.state ?? 'none',
        peer: peer
          ? {
              deviceId: peer.device.id,
              deviceName: peer.device.name,
              interfaceId: peer.iface.id,
              interfaceName: peer.iface.name,
            }
          : null,
        via: (t?.via ?? []).map((h) => `${h.device.name} ${h.iface.name}`),
        poeDrawW: draw,
      };
    });
  return {
    deviceId,
    deviceName: device.name,
    poeBudgetW: device.poeBudgetW,
    poeUsedW: Math.round(ports.reduce((n, p) => n + (p.poeDrawW ?? 0), 0) * 10) / 10,
    ports,
  };
}

export async function portRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/devices/:id/faceplate',
    { schema: { tags: ['Ports & cables'], params: zIdParams } },
    async (req) => {
      const dev = app.db
        .select({ siteId: s.devices.siteId })
        .from(s.devices)
        .where(eq(s.devices.id, req.params.id))
        .get();
      if (!dev) throw notFound('device', req.params.id);
      return buildFaceplate(loadSnapshot(app.db, dev.siteId), req.params.id);
    },
  );

  /** Apply one VLAN config to many ports at once (the faceplate's multi-select). */
  r.post(
    '/interfaces/vlan-bulk',
    { schema: { tags: ['Ports & cables'], body: zPortVlanBulk } },
    async (req) =>
      mutate(app.db, { actor: req.actor }, (m) => {
        let changed = 0;
        for (const id of req.body.interfaceIds) {
          const cur = m.require<{
            deviceId: string;
            mode: string;
            nativeVlanId: string | null;
            taggedVlanIds: string[];
          }>('interface', id);
          const next = normalizePortVlans(m, cur.deviceId, cur, req.body.config);
          const after = m.update<{ updatedAt: string }>('interface', id, next);
          if (after) changed++;
        }
        return { updated: changed };
      }),
  );
}
