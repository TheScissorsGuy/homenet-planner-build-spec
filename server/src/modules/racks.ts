/**
 * Rack Builder and cabling (§6.5, §8.3): rack accessories, the elevation with fit checks, placing
 * devices (or new ones from the catalog) into a rack, the patch panel mapper and the cable table.
 *
 * The cable table reads the same links and cable routes as the Floor Planner, so there's one
 * source of truth: a label edited here shows on the plan and vice versa.
 */
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  PASSIVE_DEVICE_TYPES,
  RACK_ITEM_DEFAULTS,
  RACK_ITEM_KINDS,
  RACK_ITEM_LABELS,
  canPlace,
  deviceFromCatalog,
  zDeviceCreate,
  zId,
  zIdParams,
  zPatchAssign,
  zRackItemCreate,
  zRackItemUpdate,
  zRackPlace,
  type CableEnd,
  type CableRow,
  type CatalogItem,
  type DeviceType,
  type PatchEnd,
  type PatchMap,
  type PatchPort,
  type Rack,
  type RackElevation,
  type RackItemKind,
  type RackOccupant,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { registerCrud } from '../core/crud.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import {
  loadSnapshot,
  type DeviceRow,
  type InterfaceRow,
  type LinkRow,
  type SiteSnapshot,
} from '../core/snapshot.js';
import {
  deviceSpec,
  faceOf,
  isRun,
  linkOn,
  openEnd,
  rackAnalysisFor,
  rackOccupants,
} from '../core/rackpower.js';
import { createDevice, updateDevice } from './devices/service.js';
import { checkNewLink } from './interfaces.js';
import { assertInSite } from './place.js';

const tags = ['Racks & cabling'];
const isPassiveType = (t: string) => PASSIVE_DEVICE_TYPES.includes(t as DeviceType);

// ---------------------------------------------------------------- elevation

export function rackElevation(snap: SiteSnapshot, rack: Rack): RackElevation {
  const occupants = rackOccupants(snap, rack.id).map((o) => {
    const d = o.kind === 'device' ? snap.device.get(o.id) : undefined;
    const item = o.kind === 'item' ? snap.rackItems.find((i) => i.id === o.id) : undefined;
    const ports = d ? (snap.ifacesByDevice.get(d.id) ?? []) : [];
    return {
      ...o,
      deviceType: (d?.type as DeviceType | undefined) ?? null,
      itemKind: (item?.kind as RackItemKind | undefined) ?? null,
      status: d?.status ?? null,
      ports: ports.length,
      portsUsed: ports.filter((i) => (snap.linksByIface.get(i.id) ?? []).some((l) => l.status !== 'removed'))
        .length,
    } as RackElevation['occupants'][number];
  });
  return { rack, occupants, analysis: rackAnalysisFor(snap, snap.rack.get(rack.id)!) };
}

/** Refuse a placement that physically can't happen; weight is only a warning (the lint rule says so). */
function assertFits(m: Mutator, rackId: string, candidate: RackOccupant) {
  const rack = m.require<Rack>('rack', rackId);
  const snap = loadSnapshot(m.tx, rack.siteId);
  const problems = canPlace(
    { id: rack.id, name: rack.name, uHeight: rack.uHeight, depthMm: rack.depthMm, maxWeightG: null },
    rackOccupants(snap, rackId),
    candidate,
  );
  if (problems.length) throw conflict(problems[0]!.message);
}

function itemCandidate(
  id: string | null,
  d: {
    kind: string;
    rackU: number;
    rackUnits: number;
    rackFace: string;
    depthMm?: number | null;
    label?: string | null;
  },
): RackOccupant {
  const def = RACK_ITEM_DEFAULTS[d.kind as RackItemKind] ?? RACK_ITEM_DEFAULTS.other;
  return {
    id: id ?? 'new',
    kind: 'item',
    name: d.label ?? RACK_ITEM_LABELS[d.kind as RackItemKind] ?? d.kind,
    u: d.rackU,
    units: d.rackUnits,
    face: d.rackFace === 'rear' ? 'rear' : 'front',
    depthMm: d.depthMm ?? def.depthMm,
    weightG: null,
    powerIdleW: null,
    powerMaxW: null,
  };
}

// ---------------------------------------------------------------- patch panels

function end(snap: SiteSnapshot, l: LinkRow, fromIface: string): PatchEnd {
  const farId = l.aInterfaceId === fromIface ? l.bInterfaceId : l.aInterfaceId;
  const iface = snap.iface.get(farId)!;
  const d = snap.device.get(iface.deviceId)!;
  return {
    linkId: l.id,
    label: l.label,
    cableType: l.cableType,
    deviceId: d.id,
    deviceName: d.name,
    deviceType: d.type as DeviceType,
    interfaceId: iface.id,
    interfaceName: iface.name,
    roomName: d.roomId ? (snap.room.get(d.roomId)?.name ?? null) : null,
    lengthMm: l.actualLengthMm ?? l.computedLengthMm,
  };
}

export function patchMap(snap: SiteSnapshot, panel: DeviceRow): PatchMap {
  const ports: PatchPort[] = (snap.ifacesByDevice.get(panel.id) ?? [])
    .slice()
    .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((i) => {
      const rearLink = linkOn(snap, i.id, 'rear');
      const frontLink = linkOn(snap, i.id, 'front');
      const rear = rearLink ? end(snap, rearLink, i.id) : null;
      let beyond: PatchPort['beyond'] = null;
      if (rear && isPassiveType(rear.deviceType)) {
        // The jack's other side: whatever is patched into the wall plate.
        const farFace = faceOf(rearLink!, rear.interfaceId) === 'rear' ? 'front' : 'rear';
        const next = linkOn(snap, rear.interfaceId, farFace);
        if (next) {
          const e = end(snap, next, rear.interfaceId);
          beyond = {
            deviceId: e.deviceId,
            deviceName: e.deviceName,
            interfaceName: e.interfaceName,
            roomName: e.roomName,
          };
        }
      }
      return {
        interfaceId: i.id,
        name: i.name,
        rear,
        front: frontLink ? end(snap, frontLink, i.id) : null,
        beyond,
      };
    });
  return {
    panel: { id: panel.id, name: panel.name, rackId: panel.rackId, rackU: panel.rackU },
    ports,
    capacity: {
      ports: ports.length,
      rearUsed: ports.filter((p) => p.rear).length,
      frontUsed: ports.filter((p) => p.front).length,
      free: ports.filter((p) => !p.rear && !p.front).length,
    },
  };
}

// ---------------------------------------------------------------- cable table

function cableEnd(snap: SiteSnapshot, iface: InterfaceRow, face: string | null): CableEnd {
  const d = snap.device.get(iface.deviceId)!;
  return {
    deviceId: d.id,
    deviceName: d.name,
    deviceType: d.type as DeviceType,
    interfaceId: iface.id,
    interfaceName: iface.name,
    face,
    roomName: d.roomId ? (snap.room.get(d.roomId)?.name ?? null) : null,
  };
}

export function cableTable(snap: SiteSnapshot): CableRow[] {
  return snap.links
    .filter((l) => l.status !== 'removed')
    .map((l) => {
      const a = snap.iface.get(l.aInterfaceId);
      const b = snap.iface.get(l.bInterfaceId);
      if (!a || !b) return null;
      const open = l.status === 'installed' ? openEnd(snap, l) : null;
      const issues: CableRow['issues'] = [];
      if (!l.label?.trim() && isRun(l)) issues.push('unlabeled');
      if (open) issues.push('one-ended');
      return {
        link: l as unknown as CableRow['link'],
        a: cableEnd(snap, a, l.aFace),
        b: cableEnd(snap, b, l.bFace),
        lengthMm: l.actualLengthMm ?? l.computedLengthMm,
        routed: !!l.routeId,
        run: isRun(l),
        issues,
        openAt: open,
      };
    })
    .filter((r): r is CableRow => r != null)
    .sort((x, y) =>
      (x.link.label ?? '\uffff').localeCompare(y.link.label ?? '\uffff', undefined, { numeric: true }),
    );
}

// ---------------------------------------------------------------- routes

export async function rackRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  registerCrud(app, {
    entity: 'rack_item',
    path: '/rack-items',
    tag: tags[0]!,
    create: zRackItemCreate,
    update: zRackItemUpdate,
    listQuery: z.object({ rackId: zId }),
    listWhere: (q) => eq(s.rackItems.rackId, q.rackId),
    beforeCreate: (m, d) => {
      assertInSite(m, 'rack', d.rackId, d.siteId);
      assertFits(m, d.rackId, itemCandidate(null, d));
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ siteId: string } & Record<string, unknown>>('rack_item', id);
      const next = { ...cur, ...d } as unknown as Parameters<typeof itemCandidate>[1] & { rackId: string };
      if (d.rackId) assertInSite(m, 'rack', d.rackId, cur.siteId);
      assertFits(m, next.rackId, itemCandidate(id, next));
      return d;
    },
  });

  r.get(
    '/racks/:id/elevation',
    { schema: { tags, params: zIdParams } },
    async (req): Promise<RackElevation> => {
      const rack = app.db.select().from(s.racks).where(eq(s.racks.id, req.params.id)).get();
      if (!rack) throw notFound('rack', req.params.id);
      return rackElevation(loadSnapshot(app.db, rack.siteId), rack as Rack);
    },
  );

  /** Put a device (or a new planned one from the catalog) into a rack, refusing collisions. */
  r.post('/racks/place', { schema: { tags, body: zRackPlace } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const b = req.body;
      const rack = m.require<{ id: string; siteId: string }>('rack', b.rackId);
      if (b.deviceId) {
        const d = assertInSite(m, 'device', b.deviceId, rack.siteId) as unknown as DeviceRow;
        const sp = deviceSpec(loadSnapshot(m.tx, rack.siteId), d);
        assertFits(m, rack.id, {
          id: d.id,
          kind: 'device',
          name: d.name,
          u: b.rackU,
          units: sp.units,
          face: b.rackFace,
          depthMm: sp.depthMm,
          weightG: null,
          powerIdleW: null,
          powerMaxW: null,
        });
        return {
          kind: 'device' as const,
          id: updateDevice(m, d.id, { rackId: rack.id, rackU: b.rackU, rackFace: b.rackFace }).id,
        };
      }
      const item = m.require<CatalogItem>('catalog_item', b.catalogItemId!);
      const template = deviceFromCatalog(item);
      const specs = item.specs as Record<string, unknown>;
      if (!template) {
        if (item.category !== 'rack_accessory') throw badRequest(`${item.name} doesn't go in a rack`);
        if (specs.accessoryKind === 'rails')
          throw badRequest('Rails mount gear; they take no rack units of their own');
        const kind = (RACK_ITEM_KINDS as readonly string[]).includes(String(specs.accessoryKind))
          ? (specs.accessoryKind as RackItemKind)
          : 'other';
        const data = {
          siteId: rack.siteId,
          rackId: rack.id,
          kind,
          label: b.name ?? item.name,
          catalogItemId: item.id,
          rackU: b.rackU,
          rackUnits: typeof specs.uHeight === 'number' ? specs.uHeight : 1,
          rackFace: b.rackFace,
          depthMm: null,
          weightG: null,
          notes: null,
        };
        assertFits(m, rack.id, itemCandidate(null, { ...data, depthMm: Number(specs.depthMm) || null }));
        return { kind: 'item' as const, id: m.create<{ id: string }>('rack_item', data).id };
      }
      const name = uniqueName(m, rack.siteId, b.name ?? item.model ?? item.name);
      assertFits(m, rack.id, {
        id: 'new',
        kind: 'device',
        name,
        u: b.rackU,
        units: template.rackUnits ?? 1,
        face: b.rackFace,
        depthMm: typeof specs.depthMm === 'number' ? specs.depthMm : null,
        weightG: null,
        powerIdleW: null,
        powerMaxW: null,
      });
      const d = createDevice(
        m,
        zDeviceCreate.parse({
          ...template,
          siteId: rack.siteId,
          name,
          status: 'planned',
          rackId: rack.id,
          rackU: b.rackU,
          rackFace: b.rackFace,
        }),
      );
      return { kind: 'device' as const, id: d.id };
    }),
  );

  r.get('/patch-panels/:id/map', { schema: { tags, params: zIdParams } }, async (req): Promise<PatchMap> => {
    const d = app.db.select().from(s.devices).where(eq(s.devices.id, req.params.id)).get();
    if (!d) throw notFound('device', req.params.id);
    if (!isPassiveType(d.type)) throw badRequest(`${d.name} isn't a patch panel or wall plate`);
    return patchMap(loadSnapshot(app.db, d.siteId), d);
  });

  /** Set the front patch cord of a panel port: replace whatever was there, or remove it. */
  r.post('/patch-panels/assign', { schema: { tags, body: zPatchAssign } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const b = req.body;
      const port = m.require<InterfaceRow>('interface', b.panelInterfaceId);
      const panel = m.require<DeviceRow>('device', port.deviceId);
      if (!isPassiveType(panel.type)) throw badRequest(`${panel.name} isn't a patch panel`);
      const snap = loadSnapshot(m.tx, panel.siteId);
      const current = linkOn(snap, port.id, 'front');
      if (current) m.delete('link', current.id);
      if (!b.targetInterfaceId) return { linkId: null };
      const target = m.require<InterfaceRow>('interface', b.targetInterfaceId);
      const targetDevice = m.require<DeviceRow>('device', target.deviceId);
      const link = {
        siteId: panel.siteId,
        aInterfaceId: port.id,
        bInterfaceId: target.id,
        aFace: 'front',
        bFace: isPassiveType(targetDevice.type) ? 'front' : null,
      };
      checkNewLink(m, link);
      const created = m.create<{ id: string }>('link', {
        ...link,
        cableType: b.cableType,
        label: b.label ?? null,
        status: 'installed',
      });
      return { linkId: created.id };
    }),
  );

  r.get('/cabling', { schema: { tags, querystring: z.object({ siteId: zId }) } }, async (req) =>
    cableTable(loadSnapshot(app.db, req.query.siteId)),
  );
}

function uniqueName(m: Mutator, siteId: string, base: string): string {
  const taken = new Set(
    m.tx
      .select({ name: s.devices.name })
      .from(s.devices)
      .where(eq(s.devices.siteId, siteId))
      .all()
      .map((d) => d.name.toLowerCase()),
  );
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`.toLowerCase())) return `${base}-${n}`;
}
