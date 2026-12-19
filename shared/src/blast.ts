/**
 * Blast radius: what stops working if one device fails. Four kinds of dependency are followed:
 *   - network: devices that can no longer reach the edge (modem/ONT, else router/firewall) over
 *     the plan's cables once this device is gone;
 *   - power: devices plugged into a UPS or PDU that's down (and anything behind those);
 *   - hub: IoT devices paired with a hub/coordinator that's down;
 *   - services: those running on a down device, nested in them, or that require them;
 * plus Home Assistant automations that use any device that's down (from integrations).
 * Pure: the server gathers the plan, this walks it.
 */
export interface BlastInput {
  devices: Array<{ id: string; name: string; type: string; status: string }>;
  interfaces: Array<{ id: string; deviceId: string }>;
  links: Array<{ aInterfaceId: string; bInterfaceId: string; status?: string | null }>;
  /** Outlet → the device plugged in, and the UPS/PDU device it hangs off (null for wall). */
  power: Array<{ sourceDeviceId: string | null; deviceId: string | null }>;
  iot: Array<{ deviceId: string; parentDeviceId: string | null }>;
  services: Array<{ id: string; name: string; hostDeviceId: string | null; parentServiceId: string | null }>;
  deps: Array<{ serviceId: string; dependsOnServiceId: string; kind?: string | null }>;
  automations: Array<{ id: string; name: string; source: string; deviceIds: string[] }>;
}

export type BlastReason = 'network' | 'power' | 'hub';

export interface BlastResult {
  deviceId: string;
  devices: Array<{ id: string; name: string; reasons: BlastReason[]; via: string | null }>;
  services: Array<{ id: string; name: string; reason: 'host' | 'parent' | 'dependency'; via: string }>;
  automations: Array<{ id: string; name: string; source: string; devices: string[] }>;
  /** True when the plan has no edge device to measure network reach from. */
  noEdge: boolean;
}

const EDGE_TYPES = ['modem', 'ont'];
const ROUTER_TYPES = ['router', 'firewall'];

export function blastRadius(input: BlastInput, deviceId: string): BlastResult {
  const live = input.devices.filter((d) => d.status !== 'retired');
  const byId = new Map(live.map((d) => [d.id, d]));
  const name = (id: string) => byId.get(id)?.name ?? '?';
  const ifDev = new Map(input.interfaces.map((i) => [i.id, i.deviceId]));
  const adj = new Map<string, Set<string>>();
  for (const l of input.links) {
    if (l.status === 'removed' || l.status === 'planned') continue;
    const a = ifDev.get(l.aInterfaceId);
    const b = ifDev.get(l.bInterfaceId);
    if (!a || !b || a === b || !byId.has(a) || !byId.has(b)) continue;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  }
  let roots = live.filter((d) => EDGE_TYPES.includes(d.type) && adj.has(d.id)).map((d) => d.id);
  if (!roots.length)
    roots = live.filter((d) => ROUTER_TYPES.includes(d.type) && adj.has(d.id)).map((d) => d.id);
  const reach = (without: Set<string>) => {
    const seen = new Set<string>();
    const stack = roots.filter((r) => !without.has(r));
    for (const r of stack) seen.add(r);
    while (stack.length) {
      const x = stack.pop()!;
      for (const y of adj.get(x) ?? [])
        if (!seen.has(y) && !without.has(y)) {
          seen.add(y);
          stack.push(y);
        }
    }
    return seen;
  };

  const reasons = new Map<string, { reasons: Set<BlastReason>; via: string | null }>();
  const mark = (id: string, r: BlastReason, via: string | null) => {
    if (id === deviceId || !byId.has(id)) return false;
    const cur = reasons.get(id);
    if (cur) {
      const had = cur.reasons.has(r);
      cur.reasons.add(r);
      return !had;
    }
    reasons.set(id, { reasons: new Set([r]), via });
    return true;
  };

  // Iterate: a device down for one reason can take others down for another (a PDU on a dead
  // switch's… no: a switch powered from a dead UPS cuts the network behind it).
  const down = new Set([deviceId]);
  const before = roots.length ? reach(new Set()) : new Set<string>();
  for (let round = 0; round < 10; round++) {
    let changed = false;
    if (roots.length) {
      const after = reach(down);
      for (const id of before)
        if (!after.has(id) && !down.has(id)) {
          changed = mark(id, 'network', null) || changed;
          down.add(id);
        }
    }
    for (const o of input.power)
      if (o.sourceDeviceId && o.deviceId && down.has(o.sourceDeviceId) && !down.has(o.deviceId)) {
        changed = mark(o.deviceId, 'power', o.sourceDeviceId) || changed;
        down.add(o.deviceId);
      }
    for (const x of input.iot)
      if (x.parentDeviceId && down.has(x.parentDeviceId) && !down.has(x.deviceId)) {
        changed = mark(x.deviceId, 'hub', x.parentDeviceId) || changed;
        down.add(x.deviceId);
      }
    if (!changed) break;
  }

  // Services: on a down host, nested in a down service, or requiring one.
  const svc = new Map(input.services.map((x) => [x.id, x]));
  const hit = new Map<string, { reason: 'host' | 'parent' | 'dependency'; via: string }>();
  const queue: string[] = [];
  for (const x of input.services)
    if (x.hostDeviceId && down.has(x.hostDeviceId)) {
      hit.set(x.id, { reason: 'host', via: name(x.hostDeviceId) });
      queue.push(x.id);
    }
  while (queue.length) {
    const id = queue.shift()!;
    for (const x of input.services)
      if (x.parentServiceId === id && !hit.has(x.id)) {
        hit.set(x.id, { reason: 'parent', via: svc.get(id)!.name });
        queue.push(x.id);
      }
    for (const dep of input.deps)
      if (
        dep.dependsOnServiceId === id &&
        (dep.kind ?? 'requires') === 'requires' &&
        !hit.has(dep.serviceId) &&
        svc.has(dep.serviceId)
      ) {
        hit.set(dep.serviceId, { reason: 'dependency', via: svc.get(id)!.name });
        queue.push(dep.serviceId);
      }
  }

  const automations = input.automations
    .map((a) => ({ ...a, hits: a.deviceIds.filter((d) => down.has(d)) }))
    .filter((a) => a.hits.length)
    .map((a) => ({ id: a.id, name: a.name, source: a.source, devices: a.hits.map(name) }));

  return {
    deviceId,
    devices: [...reasons]
      .map(([id, r]) => ({ id, name: name(id), reasons: [...r.reasons], via: r.via ? name(r.via) : null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    services: [...hit]
      .map(([id, h]) => ({ id, name: svc.get(id)!.name, reason: h.reason, via: h.via }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    automations,
    noEdge: !roots.length,
  };
}
