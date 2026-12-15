/**
 * Pure impact analysis for the move and decommission flows. It's kept free of DB access so
 * it can be unit-tested directly. service.ts gathers the inputs.
 */
import type { ImpactItem, ImpactReport } from '@homenet/shared';

export interface ImpactConnection {
  linkId: string;
  label: string | null;
  localPort: string;
  remoteDeviceId: string;
  remoteDeviceName: string;
  remotePort: string;
  remoteRoomId: string | null;
}

export interface ImpactInput {
  device: {
    id: string;
    name: string;
    roomId: string | null;
    rackId: string | null;
    rackU: number | null;
    rackUnits: number | null;
  };
  roomNames: Record<string, string>;
  connections: ImpactConnection[];
  ips: Array<{ id: string; address: string; kind: string }>;
  /** Services hosted on the device, including nested descendants. */
  services: Array<{ id: string; name: string; kind: string }>;
  /** Services elsewhere that depend on one of `services`. */
  dependents: Array<{ id: string; name: string; dependsOnName: string }>;
  outlets: Array<{ id: string; label: string; roomId: string | null }>;
  iotChildren: Array<{ id: string; name: string; protocol: string }>;
  rackName?: string | null;
}

export interface MoveTarget {
  roomId: string | null;
  rackId: string | null;
  rackU: number | null;
  rack?: { name: string; uHeight: number; roomId: string | null } | null;
  /** Other devices already in the target rack. */
  rackOccupants?: Array<{ id: string; name: string; rackU: number | null; rackUnits: number | null }>;
}

const roomLabel = (names: Record<string, string>, id: string | null) =>
  id ? (names[id] ?? 'unknown room') : 'no room';

export function uRange(u: number, units: number): [number, number] {
  return [u, u + Math.max(1, units) - 1];
}

export const uLabel = ([a, b]: [number, number]): string => (a === b ? `U${a}` : `U${a}–U${b}`);

export function rangesOverlap(a: [number, number], b: [number, number]): boolean {
  return a[0] <= b[1] && b[0] <= a[1];
}

export function computeMoveImpact(input: ImpactInput, target: MoveTarget): ImpactReport {
  const { device } = input;
  const items: ImpactItem[] = [];
  // A rack implies its room.
  const destRoom = target.rack?.roomId ?? target.roomId;
  const roomChanges = destRoom !== device.roomId;
  const rackChanges = target.rackId !== device.rackId || target.rackU !== device.rackU;

  if (!roomChanges && !rackChanges) {
    items.push({ kind: 'info', severity: 'info', message: 'The location is unchanged.' });
  }

  if (roomChanges) {
    items.push({
      kind: 'info',
      severity: 'info',
      message: `Moves from ${roomLabel(input.roomNames, device.roomId)} to ${roomLabel(input.roomNames, destRoom)}.`,
    });
    for (const c of input.connections) {
      if (c.remoteRoomId === destRoom) continue;
      items.push({
        kind: 'link',
        severity: 'warning',
        entityType: 'link',
        entityId: c.linkId,
        message: `Cable ${c.label ?? ''}${c.label ? ' ' : ''}(${c.localPort} → ${c.remoteDeviceName} ${c.remotePort}) will need re-running or re-measuring.`,
      });
    }
    for (const o of input.outlets) {
      if (o.roomId && o.roomId !== destRoom) {
        items.push({
          kind: 'outlet',
          severity: 'warning',
          entityType: 'outlet',
          entityId: o.id,
          message: `Plugged into outlet "${o.label}" in ${roomLabel(input.roomNames, o.roomId)}, which won't reach the new location.`,
        });
      }
    }
  }

  if (target.rackId) {
    const units = device.rackUnits ?? 1;
    if (!target.rack) {
      items.push({ kind: 'rack', severity: 'error', message: 'The target rack does not exist.' });
    } else if (target.rackU == null) {
      items.push({
        kind: 'rack',
        severity: 'warning',
        message: `No U position chosen in ${target.rack.name}.`,
      });
    } else {
      const mine = uRange(target.rackU, units);
      if (mine[1] > target.rack.uHeight) {
        items.push({
          kind: 'rack',
          severity: 'error',
          message: `${uLabel(mine)} doesn't fit in ${target.rack.name} (${target.rack.uHeight}U).`,
        });
      }
      for (const occ of target.rackOccupants ?? []) {
        if (occ.id === device.id || occ.rackU == null) continue;
        const theirs = uRange(occ.rackU, occ.rackUnits ?? 1);
        if (rangesOverlap(mine, theirs)) {
          items.push({
            kind: 'rack',
            severity: 'error',
            entityType: 'device',
            entityId: occ.id,
            message: `${uLabel(mine)} overlaps ${occ.name} at ${uLabel(theirs)}.`,
          });
        }
      }
    }
  } else if (device.rackId && rackChanges) {
    items.push({ kind: 'rack', severity: 'info', message: `Comes out of ${input.rackName ?? 'its rack'}.` });
  }

  if (input.services.length && roomChanges) {
    items.push({
      kind: 'service',
      severity: 'info',
      message: `${input.services.length} hosted service(s) move with it; no config change is needed.`,
    });
  }

  return finish('move', device.id, items);
}

export function computeDecommissionImpact(input: ImpactInput): ImpactReport {
  const items: ImpactItem[] = [];
  for (const c of input.connections) {
    items.push({
      kind: 'link',
      severity: 'warning',
      entityType: 'link',
      entityId: c.linkId,
      message: `Cable ${c.localPort} → ${c.remoteDeviceName} ${c.remotePort} will be disconnected.`,
    });
  }
  for (const ip of input.ips) {
    items.push({
      kind: 'ip',
      severity: 'info',
      entityType: 'ip_assignment',
      entityId: ip.id,
      message: `IP ${ip.address} (${ip.kind}) will be released.`,
    });
  }
  for (const svc of input.services) {
    items.push({
      kind: 'service',
      severity: 'warning',
      entityType: 'service',
      entityId: svc.id,
      message: `${svc.kind} "${svc.name}" runs on this device and will go down.`,
    });
  }
  for (const dep of input.dependents) {
    items.push({
      kind: 'dependent_service',
      severity: 'error',
      entityType: 'service',
      entityId: dep.id,
      message: `"${dep.name}" depends on "${dep.dependsOnName}" and will break.`,
    });
  }
  for (const child of input.iotChildren) {
    items.push({
      kind: 'iot_child',
      severity: 'warning',
      entityType: 'device',
      entityId: child.id,
      message: `${child.name} pairs through this device (${child.protocol}) and will lose connectivity.`,
    });
  }
  for (const o of input.outlets) {
    items.push({
      kind: 'outlet',
      severity: 'info',
      entityType: 'outlet',
      entityId: o.id,
      message: `Outlet "${o.label}" will be freed.`,
    });
  }
  if (input.device.rackId) {
    const u = input.device.rackU;
    items.push({
      kind: 'rack',
      severity: 'info',
      message: `Frees ${u ? `${uLabel(uRange(u, input.device.rackUnits ?? 1))} in ` : 'space in '}${input.rackName ?? 'its rack'}.`,
    });
  }
  if (!items.length)
    items.push({ kind: 'info', severity: 'info', message: 'Nothing else depends on this device.' });
  return finish('decommission', input.device.id, items);
}

function finish(action: ImpactReport['action'], deviceId: string, items: ImpactItem[]): ImpactReport {
  const rank = { error: 0, warning: 1, info: 2 } as const;
  items.sort((a, b) => rank[a.severity] - rank[b.severity]);
  // Rack collisions block a move; decommission is never blocked (the report is advisory).
  const blocking = action === 'move' && items.some((i) => i.severity === 'error' && i.kind === 'rack');
  return { action, deviceId, items, blocking };
}
