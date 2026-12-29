/**
 * Camera planner: each camera's view on the floor plan, blind spots, storage per recorder, VLAN
 * and PoE checks (shared/cameras.ts does the work), and saving how a camera is aimed and recorded.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  DEFAULT_CAMERA_VIEW,
  planCameras,
  zCameraViewPut,
  zId,
  zIdParams,
  type CameraInput,
  type CameraPlan,
  type CameraView,
  type Point,
} from '@homenet/shared';
import { badRequest, notFound } from '../core/errors.js';
import { mutate } from '../core/mutate.js';
import { loadSnapshot, type SiteSnapshot } from '../core/snapshot.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';

/** Device types that can record cameras. */
export const RECORDER_TYPES = new Set(['nvr', 'nas', 'server', 'hypervisor', 'mini_pc', 'sbc']);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

type ViewRow = typeof s.cameraViews.$inferSelect;
const asView = (r: ViewRow): CameraView => ({
  headingDeg: r.headingDeg,
  fovDeg: r.fovDeg,
  rangeMm: r.rangeMm,
  resolutionMp: r.resolutionMp,
  codec: r.codec as CameraView['codec'],
  fps: r.fps,
  bitrateKbps: r.bitrateKbps,
  recordMode: r.recordMode as CameraView['recordMode'],
  motionPct: r.motionPct,
  retentionDays: r.retentionDays,
  recorderDeviceId: r.recorderDeviceId,
});

/** The camera's VLAN, from its first address's subnet. */
function vlanOf(snap: SiteSnapshot, deviceId: string): CameraInput['vlan'] {
  for (const ip of snap.ipsByDevice.get(deviceId) ?? []) {
    const sub = ip.subnetId ? snap.subnet.get(ip.subnetId) : undefined;
    const v = sub?.vlanId ? snap.vlan.get(sub.vlanId) : undefined;
    if (v) return { vid: v.vid, name: v.name, role: v.role, internet: v.internet };
  }
  return null;
}

/** The switch port a camera's cable ends at, and whether it supplies PoE. */
function feedOf(snap: SiteSnapshot, deviceId: string): CameraInput['feed'] {
  for (const i of snap.ifacesByDevice.get(deviceId) ?? [])
    for (const l of snap.linksByIface.get(i.id) ?? []) {
      // Follow patch panels and wall plates to the active port at the far end.
      const seen = new Set<string>([i.id]);
      let far = snap.iface.get(l.aInterfaceId === i.id ? l.bInterfaceId : l.aInterfaceId);
      while (far && !seen.has(far.id)) {
        seen.add(far.id);
        const dev = snap.device.get(far.deviceId);
        if (!dev) break;
        if (!['patch_panel', 'wall_plate', 'keystone'].includes(dev.type))
          return { device: dev.name, port: far.name, poe: far.poeCapable };
        // Passive gear: carry on through its other link on the same port.
        const next = (snap.linksByIface.get(far.id) ?? []).find((x) => x.id !== l.id);
        const nextId = next ? (next.aInterfaceId === far.id ? next.bInterfaceId : next.aInterfaceId) : null;
        far = nextId ? snap.iface.get(nextId) : undefined;
      }
    }
  return null;
}

export function cameraPlan(db: Db, siteId: string): CameraPlan & { recorderNames: Record<string, string> } {
  if (!db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
    throw notFound('site', siteId);
  const snap = loadSnapshot(db, siteId);
  const cams = snap.devices.filter((d) => d.type === 'camera');
  const views = new Map(
    cams.length
      ? db
          .select()
          .from(s.cameraViews)
          .all()
          .filter((v) => snap.device.has(v.deviceId))
          .map((v) => [v.deviceId, asView(v)])
      : [],
  );
  const recorders = snap.devices.filter(
    (d) => RECORDER_TYPES.has(d.type) && (d.status === 'active' || d.status === 'planned'),
  );
  const specs = (d: SiteSnapshot['devices'][number]) =>
    (d.catalogItemId ? snap.catalog.get(d.catalogItemId)?.specs : undefined) ?? {};

  const plan = planCameras({
    cameras: cams.map((d) => {
      const room = d.roomId ? snap.room.get(d.roomId) : undefined;
      const saved = views.get(d.id);
      return {
        id: d.id,
        name: d.name,
        status: d.status,
        model: [d.vendor, d.model].filter(Boolean).join(' ') || null,
        floorId: room?.floorId ?? null,
        roomName: room?.name ?? null,
        pos: d.posX != null && d.posY != null ? ([d.posX, d.posY] as Point) : null,
        // Without a saved view, start from the catalog's resolution.
        view: saved ?? null,
        vlan: vlanOf(snap, d.id),
        poeDrawW: d.poeDrawW,
        feed: feedOf(snap, d.id),
        defaultMp: num(specs(d).resolutionMp),
      };
    }),
    recorders: recorders.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      channels: num(specs(d).channels),
      bays: num(specs(d).bays35),
    })),
    floors: snap.floors.map((f) => ({
      id: f.id,
      rooms: snap.rooms
        .filter((r) => r.floorId === f.id && r.polygon && r.polygon.length >= 3)
        .map((r) => ({ id: r.id, name: r.name, kind: r.kind, polygon: r.polygon as Point[] })),
      walls: snap.walls
        .filter((w) => w.floorId === f.id)
        .map((w) => ({
          a: w.a,
          b: w.b,
          gaps: snap.openings
            .filter((o) => o.wallId === w.id)
            .map((o) => ({ offsetMm: o.offsetMm, widthMm: o.widthMm })),
        })),
    })),
  });
  return { ...plan, recorderNames: Object.fromEntries(recorders.map((d) => [d.id, d.name])) };
}

export async function cameraRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/cameras', { schema: { tags: ['Security'], querystring: z.object({ siteId: zId }) } }, async (req) =>
    cameraPlan(app.db, req.query.siteId),
  );

  r.put(
    '/cameras/:id/view',
    { schema: { tags: ['Security'], params: zIdParams, body: zCameraViewPut } },
    async (req) =>
      mutate(app.db, { actor: req.actor }, (m) => {
        const dev = m.require<{ id: string; type: string; siteId: string }>('device', req.params.id);
        if (dev.type !== 'camera') throw badRequest('Only cameras have a view');
        if (req.body.recorderDeviceId) {
          const rec = m.require<{ type: string; siteId: string }>('device', req.body.recorderDeviceId);
          if (rec.siteId !== dev.siteId || !RECORDER_TYPES.has(rec.type))
            throw badRequest('The recorder must be an NVR, NAS or server on the same site');
        }
        const existing = m.get('camera_view', dev.id);
        if (existing) return m.update('camera_view', dev.id, req.body);
        return m.create('camera_view', { ...DEFAULT_CAMERA_VIEW, ...req.body, deviceId: dev.id });
      }),
  );
}
