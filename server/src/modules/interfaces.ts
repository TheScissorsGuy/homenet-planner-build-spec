/** Ports/interfaces and the cables (links) between them. */
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  PASSIVE_DEVICE_TYPES,
  zId,
  zInterfaceCreate,
  zInterfaceUpdate,
  zLinkCreate,
  zLinkUpdate,
  type DeviceType,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { registerCrud } from '../core/crud.js';
import { badRequest, conflict } from '../core/errors.js';
import type { Mutator } from '../core/mutate.js';
import { normalizePortVlans } from './network/ports.js';
import { deleteLink } from '../core/cabling.js';

function ifaceSite(m: Mutator, interfaceId: string): string {
  const iface = m.require<{ deviceId: string }>('interface', interfaceId);
  return m.require<{ siteId: string }>('device', iface.deviceId).siteId;
}

/**
 * A port can take one cable, except passive ports (patch panel, wall plate, keystone) which take
 * one per face. Active ports must not specify a face; passive ports must.
 */
function assertFree(m: Mutator, interfaceId: string, face: string | null | undefined, exceptLinkId?: string) {
  const iface = m.require<{ deviceId: string; name: string }>('interface', interfaceId);
  const device = m.require<{ type: DeviceType; name: string }>('device', iface.deviceId);
  const passive = PASSIVE_DEVICE_TYPES.includes(device.type);
  if (passive && !face)
    throw badRequest(`${device.name} ${iface.name} is a passive port: choose its front or rear side`);
  if (!passive && face)
    throw badRequest(`${device.name} ${iface.name} is not a passive port and has no front/rear side`);
  const used = m.tx
    .select()
    .from(s.links)
    .where(or(eq(s.links.aInterfaceId, interfaceId), eq(s.links.bInterfaceId, interfaceId)))
    .all()
    .filter((l) => l.id !== exceptLinkId)
    .filter((l) => !passive || (l.aInterfaceId === interfaceId ? l.aFace : l.bFace) === face);
  if (used.length) {
    throw conflict(`${device.name} ${iface.name}${face ? ` (${face})` : ''} already has a cable`);
  }
}

/** Checks for a new cable: two different ports, both in the site, each with room for it. */
export function checkNewLink(
  m: Mutator,
  d: {
    siteId: string;
    aInterfaceId: string;
    bInterfaceId: string;
    aFace?: string | null;
    bFace?: string | null;
  },
): void {
  if (d.aInterfaceId === d.bInterfaceId) throw badRequest('A cable needs two different ports');
  if (ifaceSite(m, d.aInterfaceId) !== d.siteId || ifaceSite(m, d.bInterfaceId) !== d.siteId) {
    throw badRequest('Both ports must belong to devices in this site');
  }
  assertFree(m, d.aInterfaceId, d.aFace);
  assertFree(m, d.bInterfaceId, d.bFace);
}

export async function interfaceRoutes(app: FastifyInstance): Promise<void> {
  registerCrud(app, {
    entity: 'interface',
    path: '/interfaces',
    tag: 'Ports & cables',
    create: zInterfaceCreate,
    update: zInterfaceUpdate,
    listQuery: z.object({ deviceId: zId }),
    listWhere: (q) => eq(s.interfaces.deviceId, q.deviceId),
    orderBy: [asc(s.interfaces.sort), asc(s.interfaces.name)],
    beforeCreate: (m, d) => {
      m.require('device', d.deviceId);
      return {
        ...d,
        ...normalizePortVlans(m, d.deviceId, { mode: d.mode, nativeVlanId: null, taggedVlanIds: [] }, d),
      };
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{
        deviceId: string;
        mode: string;
        nativeVlanId: string | null;
        taggedVlanIds: string[];
      }>('interface', id);
      if (d.mode === undefined && d.nativeVlanId === undefined && d.taggedVlanIds === undefined) return d;
      return { ...d, ...normalizePortVlans(m, cur.deviceId, cur, d) };
    },
    beforeDelete: (m, id) => {
      const links = m.tx
        .select({ id: s.links.id })
        .from(s.links)
        .where(or(eq(s.links.aInterfaceId, id), eq(s.links.bInterfaceId, id)))
        .all();
      for (const l of links) deleteLink(m, l.id);
    },
  });

  registerCrud(app, {
    entity: 'link',
    path: '/links',
    tag: 'Ports & cables',
    create: zLinkCreate,
    update: zLinkUpdate,
    listQuery: z.object({ siteId: zId, interfaceIds: z.string().optional() }),
    listWhere: (q) => {
      const ids = q.interfaceIds?.split(',').filter(Boolean);
      return and(
        eq(s.links.siteId, q.siteId),
        ids?.length ? or(inArray(s.links.aInterfaceId, ids), inArray(s.links.bInterfaceId, ids)) : undefined,
      );
    },
    beforeCreate: (m, d) => {
      checkNewLink(m, d);
      return d;
    },
    afterWrite: (m, row, op) => {
      // A cable's route belongs to it alone.
      if (op === 'delete' && typeof row.routeId === 'string' && m.get('cable_route', row.routeId)) {
        m.delete('cable_route', row.routeId);
      }
    },
    beforeUpdate: (m, id, d) => {
      if (
        d.aInterfaceId !== undefined ||
        d.aFace !== undefined ||
        d.bInterfaceId !== undefined ||
        d.bFace !== undefined
      ) {
        const cur = m.require<{
          aInterfaceId: string;
          bInterfaceId: string;
          aFace: string | null;
          bFace: string | null;
        }>('link', id);
        assertFree(m, d.aInterfaceId ?? cur.aInterfaceId, d.aFace !== undefined ? d.aFace : cur.aFace, id);
        assertFree(m, d.bInterfaceId ?? cur.bInterfaceId, d.bFace !== undefined ? d.bFace : cur.bFace, id);
      }
      return d;
    },
  });
}
