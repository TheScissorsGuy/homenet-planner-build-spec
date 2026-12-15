/**
 * Effective access: what a device can reach and what can reach it, derived from its VLAN's place
 * in the policy matrix, then adjusted by its access-profile overrides and per-device exceptions.
 *
 * Precedence, most specific first: device exception → profile override → matrix cell → default.
 * Defaults: traffic inside a VLAN is allowed, between VLANs denied; internet per the VLAN setting.
 */
import {
  zAccessOverrides,
  type AccessOverrides,
  type AccessRule,
  type AccessSource,
  type EffectiveAccess,
  type PolicyAction,
  type PolicyException,
} from '@homenet/shared';
import type { SiteSnapshot, VlanRow } from './snapshot.js';
import { trace } from './topology.js';

const RANK: Record<PolicyAction, number> = { deny: 0, limited: 1, allow: 2 };
const wider = (a: PolicyAction, b: PolicyAction): PolicyAction => (RANK[a] >= RANK[b] ? a : b);

export interface CellDecision {
  action: PolicyAction;
  ports: string[];
  source: 'matrix' | 'default';
  note: string | null;
}

/** The matrix decision for traffic started in `src` towards `dst`. */
export function policyBetween(snap: SiteSnapshot, srcVlanId: string, dstVlanId: string): CellDecision {
  const cell = snap.policies.find((p) => p.srcVlanId === srcVlanId && p.dstVlanId === dstVlanId);
  if (cell)
    return { action: cell.action as PolicyAction, ports: cell.ports, source: 'matrix', note: cell.notes };
  return { action: srcVlanId === dstVlanId ? 'allow' : 'deny', ports: [], source: 'default', note: null };
}

/** The VLANs a device sits on: from its IPs' subnets first, else from the switch ports it is cabled to. */
export function deviceVlans(snap: SiteSnapshot, deviceId: string): EffectiveAccess['vlans'] {
  const out: EffectiveAccess['vlans'] = [];
  const add = (v: VlanRow | undefined, via: 'ip' | 'port') => {
    if (v && !out.some((x) => x.id === v.id))
      out.push({ id: v.id, vid: v.vid, name: v.name, color: v.color, via });
  };
  for (const ip of snap.ipsByDevice.get(deviceId) ?? []) {
    const sub = ip.subnetId ? snap.subnet.get(ip.subnetId) : undefined;
    if (sub?.vlanId) add(snap.vlan.get(sub.vlanId), 'ip');
  }
  if (out.length) return out;
  for (const iface of snap.ifacesByDevice.get(deviceId) ?? []) {
    const t = trace(snap, iface.id);
    const far = t?.to?.iface;
    if (far && (far.mode === 'access' || far.mode === 'trunk') && far.nativeVlanId)
      add(snap.vlan.get(far.nativeVlanId), 'port');
  }
  return out;
}

export function readOverrides(snap: SiteSnapshot, deviceId: string): AccessOverrides {
  const raw = snap.profileByDevice.get(deviceId)?.overrides ?? {};
  const parsed = zAccessOverrides.safeParse(raw);
  return parsed.success ? parsed.data : zAccessOverrides.parse({});
}

function peerLabel(snap: SiteSnapshot, type: string, target: string): string {
  if (type === 'vlan') {
    const v = snap.vlan.get(target);
    return v ? `VLAN ${v.vid} ${v.name}` : 'Unknown VLAN';
  }
  if (type === 'device') return snap.device.get(target)?.name ?? 'Unknown device';
  if (type === 'internet') return 'Internet';
  return target;
}

export function effectiveAccess(snap: SiteSnapshot, deviceId: string): EffectiveAccess | null {
  const device = snap.device.get(deviceId);
  if (!device) return null;
  const vlans = deviceVlans(snap, deviceId);
  const overrides = readOverrides(snap, deviceId);
  const exceptions = snap.exceptions.filter((e) => e.deviceId === deviceId) as PolicyException[];
  const notes: string[] = [];
  if (!vlans.length)
    notes.push(
      'No VLAN known: give it an IP in a subnet with a VLAN, or cable it to a switch port with a VLAN set.',
    );
  if (vlans.length > 1) notes.push(`On ${vlans.length} VLANs: access is the widest any of them allows.`);

  // Matrix, widest across the device's VLANs.
  const fromMatrix = (dir: 'out' | 'in'): AccessRule[] =>
    snap.vlans
      .slice()
      .sort((a, b) => a.vid - b.vid)
      .flatMap((peer) => {
        if (!vlans.length) return [];
        const decisions = vlans.map((own) =>
          dir === 'out' ? policyBetween(snap, own.id, peer.id) : policyBetween(snap, peer.id, own.id),
        );
        const top = Math.max(...decisions.map((d) => RANK[d.action]));
        const winners = decisions.filter((d) => RANK[d.action] === top);
        const best: CellDecision = { ...winners[0]!, ports: [...new Set(winners.flatMap((d) => d.ports))] };
        return [
          {
            peer: { type: 'vlan' as const, id: peer.id, label: `VLAN ${peer.vid} ${peer.name}` },
            action: best.action,
            ports: best.ports,
            source: best.source as AccessSource,
            note: best.note,
          },
        ];
      });

  const applyExceptions = (rules: AccessRule[], direction: 'outbound' | 'inbound'): AccessRule[] => {
    const out = rules.slice();
    for (const e of exceptions.filter((x) => x.direction === direction && x.targetType !== 'internet')) {
      const rule: AccessRule = {
        peer: { type: e.targetType, id: e.target, label: peerLabel(snap, e.targetType, e.target) },
        action: e.action === 'deny' ? 'deny' : e.ports.length ? 'limited' : 'allow',
        ports: e.ports,
        source: 'exception',
        note: e.notes,
      };
      const i = out.findIndex((r) => r.peer.type === e.targetType && r.peer.id === e.target);
      if (i >= 0) out[i] = rule;
      else out.push(rule);
    }
    return out;
  };

  // Internet: VLAN setting → profile override → exception.
  let internet: EffectiveAccess['internet'] = {
    action: vlans.length
      ? vlans.map((v) => snap.vlan.get(v.id)!.internet as PolicyAction).reduce(wider)
      : 'allow',
    source: vlans.length ? 'vlan' : 'default',
    scheduleName: null,
    note: null,
  };
  if (overrides.internet !== 'inherit') {
    const sched = overrides.scheduleId
      ? snap.schedules.find((x) => x.id === overrides.scheduleId)
      : undefined;
    internet = {
      action: overrides.internet,
      source: 'override',
      scheduleName: sched?.name ?? null,
      note: overrides.notes ?? null,
    };
    if (overrides.internet === 'scheduled' && !sched)
      notes.push('Internet is set to "scheduled" but no schedule is chosen.');
  }
  const netEx = exceptions.find((e) => e.direction === 'outbound' && e.targetType === 'internet');
  if (netEx) {
    internet = {
      action: netEx.action === 'allow' ? (netEx.ports.length ? 'limited' : 'allow') : 'deny',
      source: 'exception',
      scheduleName: null,
      note: netEx.notes,
    };
  }

  return {
    deviceId,
    deviceName: device.name,
    vlans,
    internet,
    outbound: applyExceptions(fromMatrix('out'), 'outbound'),
    inbound: applyExceptions(fromMatrix('in'), 'inbound'),
    overrides: {
      internet: overrides.internet,
      scheduleId: overrides.scheduleId ?? null,
      remoteAccess: overrides.remoteAccess,
      notes: overrides.notes ?? null,
    },
    exceptions,
    notes,
  };
}
