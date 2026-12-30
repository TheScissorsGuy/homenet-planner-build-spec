/**
 * Built-in lint rules (v1). Each rule is a pure function of the site snapshot. They register
 * through serverRegistries.lintRules exactly as an extension's rules will.
 *
 * Severity guide: error = it won't work or two things collide; warning = it works but is risky or
 * inconsistent; info = worth a look.
 */
import {
  channelConflicts,
  POE_RANK,
  SENSITIVE_VLAN_ROLES,
  UNTRUSTED_VLAN_ROLES,
  VLAN_ROLE_LABELS,
  cidrContains,
  cidrInfo,
  cidrOverlaps,
  compareIps,
  isReservedInCidr,
  parseIp,
  poeRankForClass,
  rangeContains,
  rangeSize,
  rangesOverlap,
  CABLE_REACH_MM,
  POWER_GAP_MM,
  POWER_MIN_OVERLAP_MM,
  conduitFill,
  innerArea,
  zCablingSettings,
  type CableType,
  type ConduitKind,
  type LintRef,
  checkName,
  CONTACT_KIND_LABELS,
  renewalState,
  type ContactKind,
  type DeviceType,
  lifecycleStatus,
  spareState,
  type RackIssueCode,
  type VlanRole,
  coreServices,
  type CoreReport,
  type CoreWarningCode,
  subscriptionTiming,
  type SubscriptionInput,
} from '@homenet/shared';
import { floorLevels, runFacts } from '../core/cabling.js';
import { coreInput } from '../core/exportplan.js';
import { effectiveAccess, deviceVlans } from '../core/access.js';
import { serverRegistries, type LintFindingInput, type LintRule } from '../core/registry.js';
import { MESH_RULES } from './mesh.js';
import { VPN_RULES } from './vpn.js';
import type {
  DeviceRow,
  InterfaceRow,
  IpRowDb,
  LinkRow,
  RackItemRow,
  RackRow,
  SiteSnapshot,
  SubnetRow,
  VlanRow,
} from '../core/snapshot.js';
import { allChannels, hasVlanConfig, isPassive, trace } from '../core/topology.js';
import { poeDemandW } from '../modules/network/ports.js';
import { vlanMissingOn, wifiScene } from '../core/wifi.js';
import { certificateViews, exposureViews, firmwareRows, unlistedServices } from '../core/security.js';
import {
  CORE_POWER_TYPES,
  isRun,
  needsUps,
  openEnd,
  protectedBy,
  rackAnalysisFor,
  upsSummaries,
} from '../core/rackpower.js';

// ---------------------------------------------------------------- refs

const R = {
  device: (d: DeviceRow): LintRef => ({ type: 'device', id: d.id, label: d.name }),
  port: (snap: SiteSnapshot, i: InterfaceRow): LintRef => ({
    type: 'interface',
    id: i.id,
    label: `${snap.device.get(i.deviceId)?.name ?? '?'} ${i.name}`,
  }),
  subnet: (x: SubnetRow): LintRef => ({ type: 'subnet', id: x.id, label: x.cidr }),
  vlan: (v: VlanRow): LintRef => ({ type: 'vlan', id: v.id, label: `VLAN ${v.vid} ${v.name}` }),
  ip: (snap: SiteSnapshot, ip: IpRowDb): LintRef => ({
    type: 'ip_assignment',
    id: ip.id,
    label: `${ip.address}${ip.deviceId ? ` (${snap.device.get(ip.deviceId)?.name ?? '?'})` : ''}`,
  }),
  rack: (r: RackRow): LintRef => ({ type: 'rack', id: r.id, label: r.name }),
  link: (l: LinkRow): LintRef => ({ type: 'link', id: l.id, label: l.label ?? 'cable' }),
  rackItem: (i: RackItemRow): LintRef => ({ type: 'rack_item', id: i.id, label: i.label ?? i.kind }),
};

/** Most problems are best shown on the device; IPs without one fall back to the subnet. */
const ipEntity = (snap: SiteSnapshot, ip: IpRowDb): LintRef => {
  const d = ip.deviceId ? snap.device.get(ip.deviceId) : undefined;
  if (d) return R.device(d);
  const sub = ip.subnetId ? snap.subnet.get(ip.subnetId) : undefined;
  return sub ? R.subnet(sub) : R.ip(snap, ip);
};

const live = (d: DeviceRow | undefined): d is DeviceRow => !!d && d.status !== 'retired';
const vlanName = (snap: SiteSnapshot, id: string | null | undefined) => {
  const v = id ? snap.vlan.get(id) : undefined;
  return v ? `VLAN ${v.vid}` : 'no VLAN';
};

type Rule = Omit<LintRule, 'run'> & { run: (snap: SiteSnapshot) => LintFindingInput[] };

// ---------------------------------------------------------------- IP addressing

const ipRules: Rule[] = [
  {
    id: 'ip.duplicate',
    category: 'ip',
    title: 'Duplicate IP address',
    description: 'The same address is assigned more than once.',
    run: (snap) => {
      const by = new Map<string, IpRowDb[]>();
      for (const ip of snap.ips) by.set(ip.address, [...(by.get(ip.address) ?? []), ip]);
      return [...by.entries()]
        .filter(([, list]) => list.length > 1)
        .map(([addr, list]) => ({
          severity: 'error',
          message: `${addr} is assigned ${list.length} times`,
          entity: ipEntity(snap, list[0]!),
          related: list.slice(1).map((ip) => ipEntity(snap, ip)),
          fixHint: 'Give one of them the next free address in the subnet.',
          keyParts: [addr],
        }));
    },
  },
  {
    id: 'ip.invalid',
    category: 'ip',
    title: 'Not an IP address',
    description: 'An assignment holds text that is not a valid IPv4/IPv6 address (usually from an import).',
    run: (snap) =>
      snap.ips
        .filter((ip) => !parseIp(ip.address))
        .map((ip) => ({
          severity: 'error',
          message: `"${ip.address}" is not a valid IP address`,
          entity: ipEntity(snap, ip),
          keyParts: [ip.id],
        })),
  },
  {
    id: 'ip.outside-subnet',
    category: 'ip',
    title: 'IP outside its subnet',
    description: 'An address is linked to a subnet that does not contain it.',
    run: (snap) =>
      snap.ips.flatMap((ip): LintFindingInput[] => {
        const sub = ip.subnetId ? snap.subnet.get(ip.subnetId) : undefined;
        if (!sub || cidrContains(sub.cidr, ip.address)) return [];
        return [
          {
            severity: 'error',
            message: `${ip.address} is outside its subnet ${sub.cidr}`,
            entity: ipEntity(snap, ip),
            related: [R.subnet(sub)],
            keyParts: [ip.address],
          },
        ];
      }),
  },
  {
    id: 'ip.no-subnet',
    category: 'ip',
    title: 'IP in no planned subnet',
    description: "An address doesn't fall inside any subnet of this site.",
    run: (snap) =>
      snap.ips.flatMap((ip): LintFindingInput[] => {
        if (ip.subnetId || !parseIp(ip.address)) return [];
        if (snap.subnets.some((x) => cidrContains(x.cidr, ip.address))) return [];
        return [
          {
            severity: 'warning',
            message: `${ip.address} isn't inside any planned subnet`,
            entity: ipEntity(snap, ip),
            fixHint: 'Add the subnet in IP Plan, or correct the address.',
            keyParts: [ip.address],
          },
        ];
      }),
  },
  {
    id: 'ip.reserved-address',
    category: 'ip',
    title: 'Network or broadcast address used',
    description: 'An IPv4 network or broadcast address is assigned to a host.',
    run: (snap) =>
      snap.ips.flatMap((ip): LintFindingInput[] => {
        const sub = ip.subnetId
          ? snap.subnet.get(ip.subnetId)
          : snap.subnets.find((x) => cidrContains(x.cidr, ip.address));
        if (!sub || !isReservedInCidr(sub.cidr, ip.address)) return [];
        return [
          {
            severity: 'error',
            message: `${ip.address} is the network or broadcast address of ${sub.cidr}`,
            entity: ipEntity(snap, ip),
            keyParts: [ip.address],
          },
        ];
      }),
  },
  {
    id: 'ip.gateway-collision',
    category: 'ip',
    title: 'Host uses the gateway address',
    description: "A device other than a router/firewall holds its subnet's gateway address.",
    run: (snap) =>
      snap.ips.flatMap((ip): LintFindingInput[] => {
        const sub = ip.subnetId ? snap.subnet.get(ip.subnetId) : undefined;
        const dev = ip.deviceId ? snap.device.get(ip.deviceId) : undefined;
        if (!sub?.gateway || sub.gateway !== ip.address || !dev) return [];
        if (['router', 'firewall'].includes(dev.type)) return [];
        return [
          {
            severity: 'warning',
            message: `${dev.name} has ${ip.address}, the gateway of ${sub.cidr}`,
            entity: R.device(dev),
            related: [R.subnet(sub)],
            keyParts: [ip.address],
          },
        ];
      }),
  },
  {
    id: 'ip.static-in-pool',
    category: 'ip',
    title: 'Static IP inside a DHCP pool',
    description:
      'A static address sits inside a DHCP pool, so the DHCP server may hand it to another client.',
    run: (snap) =>
      snap.ips.flatMap((ip): LintFindingInput[] => {
        if (ip.kind !== 'static' || !ip.subnetId) return [];
        const pool = (snap.rangesBySubnet.get(ip.subnetId) ?? []).find((r) => rangeContains(r, ip.address));
        if (!pool) return [];
        return [
          {
            severity: 'warning',
            message: `Static ${ip.address} is inside the DHCP pool ${pool.start}–${pool.end}`,
            entity: ipEntity(snap, ip),
            fixHint: 'Move it outside the pool, or make it a DHCP reservation instead.',
            keyParts: [ip.address],
          },
        ];
      }),
  },
  {
    id: 'ip.no-device',
    category: 'ip',
    title: 'Address with no device',
    description: "An assignment isn't attached to any device.",
    run: (snap) =>
      snap.ips
        .filter((ip) => !ip.deviceId && ip.kind !== 'dynamic')
        .map((ip) => ({
          severity: 'info',
          message: `${ip.address} isn't assigned to a device`,
          entity: ipEntity(snap, ip),
          keyParts: [ip.address],
        })),
  },
];

// ---------------------------------------------------------------- subnets & DHCP

const subnetRules: Rule[] = [
  {
    id: 'subnet.overlap',
    category: 'ip',
    title: 'Overlapping subnets',
    description: 'Two subnets share addresses, so routing between them is ambiguous.',
    run: (snap) => {
      const out: LintFindingInput[] = [];
      snap.subnets.forEach((a, i) =>
        snap.subnets.slice(i + 1).forEach((b) => {
          if (cidrOverlaps(a.cidr, b.cidr))
            out.push({
              severity: 'error',
              message: `${a.cidr} overlaps ${b.cidr}`,
              entity: R.subnet(a),
              related: [R.subnet(b)],
              keyParts: [b.id],
            });
        }),
      );
      return out;
    },
  },
  {
    id: 'subnet.gateway',
    category: 'ip',
    title: 'Bad gateway',
    description: "A subnet's gateway is outside it, or is its network/broadcast address.",
    run: (snap) =>
      snap.subnets.flatMap((x): LintFindingInput[] => {
        if (!x.gateway) return [];
        if (!cidrContains(x.cidr, x.gateway))
          return [
            { severity: 'error', message: `Gateway ${x.gateway} is outside ${x.cidr}`, entity: R.subnet(x) },
          ];
        if (isReservedInCidr(x.cidr, x.gateway))
          return [
            {
              severity: 'error',
              message: `Gateway ${x.gateway} is the network or broadcast address of ${x.cidr}`,
              entity: R.subnet(x),
            },
          ];
        return [];
      }),
  },
  {
    id: 'subnet.no-vlan',
    category: 'ip',
    title: 'Subnet without a VLAN',
    description: "The subnet isn't tied to a VLAN, so policy and placement checks can't see it.",
    run: (snap) =>
      snap.subnets
        .filter((x) => !x.vlanId)
        .map((x) => ({ severity: 'info', message: `${x.cidr} isn't linked to a VLAN`, entity: R.subnet(x) })),
  },
  {
    id: 'subnet.nearly-full',
    category: 'ip',
    title: 'Subnet nearly full',
    description:
      'Assigned addresses use 90% of an IPv4 subnet, or there is little room left for static addresses outside the DHCP pools.',
    run: (snap) =>
      snap.subnets.flatMap((x): LintFindingInput[] => {
        const info = cidrInfo(x.cidr);
        if (!info || info.family !== 4) return [];
        const usable = Number(info.usable);
        const pools = snap.rangesBySubnet.get(x.id) ?? [];
        const ips = snap.ipsBySubnet.get(x.id) ?? [];
        const assigned = ips.length + (x.gateway ? 1 : 0);
        if (usable >= 8 && assigned / usable >= 0.9)
          return [
            {
              severity: 'warning',
              message: `${x.cidr} is ${Math.round((assigned / usable) * 100)}% assigned`,
              entity: R.subnet(x),
              fixHint: 'Move to a larger prefix or split the subnet.',
              keyParts: ['assigned'],
            },
          ];
        const pooled = pools.reduce((n, r) => n + Number(rangeSize(r)), 0);
        const staticSpace = usable - pooled;
        const statics =
          ips.filter((ip) => !pools.some((r) => rangeContains(r, ip.address))).length + (x.gateway ? 1 : 0);
        if (pools.length && statics > 1 && staticSpace > 0 && statics / staticSpace >= 0.9)
          return [
            {
              severity: 'warning',
              message: `${x.cidr}: only ${staticSpace - statics} addresses left outside the DHCP pool`,
              entity: R.subnet(x),
              fixHint: 'Shrink the DHCP pool to make room for static addresses.',
              keyParts: ['static'],
            },
          ];
        return [];
      }),
  },
  {
    id: 'dhcp.pool',
    category: 'ip',
    title: 'Bad DHCP pool',
    description: 'A DHCP pool is outside its subnet, runs backwards, or overlaps another pool.',
    run: (snap) =>
      snap.subnets.flatMap((x): LintFindingInput[] => {
        const pools = (snap.rangesBySubnet.get(x.id) ?? [])
          .slice()
          .sort((a, b) => compareIps(a.start, b.start));
        const out: LintFindingInput[] = [];
        pools.forEach((p, i) => {
          if (compareIps(p.start, p.end) > 0)
            out.push({
              severity: 'error',
              message: `Pool ${p.start}–${p.end} starts after it ends`,
              entity: R.subnet(x),
              keyParts: [p.id],
            });
          else if (!cidrContains(x.cidr, p.start) || !cidrContains(x.cidr, p.end))
            out.push({
              severity: 'error',
              message: `Pool ${p.start}–${p.end} is outside ${x.cidr}`,
              entity: R.subnet(x),
              keyParts: [p.id],
            });
          for (const q of pools.slice(i + 1))
            if (rangesOverlap(p, q))
              out.push({
                severity: 'error',
                message: `Pools ${p.start}–${p.end} and ${q.start}–${q.end} overlap`,
                entity: R.subnet(x),
                keyParts: [p.id, q.id],
              });
          if (x.gateway && rangeContains(p, x.gateway))
            out.push({
              severity: 'error',
              message: `The gateway ${x.gateway} is inside the pool ${p.start}–${p.end}`,
              entity: R.subnet(x),
              keyParts: [p.id, 'gw'],
            });
        });
        return out;
      }),
  },
];

// ---------------------------------------------------------------- VLANs & trunks

const vlanRules: Rule[] = [
  {
    id: 'port.unknown-vlan',
    category: 'vlan',
    title: 'Port uses a missing VLAN',
    description: "A port is set to a VLAN that doesn't exist in this site.",
    run: (snap) =>
      snap.interfaces.flatMap((i): LintFindingInput[] => {
        const missing = [i.nativeVlanId, ...i.taggedVlanIds].filter(
          (v): v is string => !!v && !snap.vlan.has(v),
        );
        const dev = snap.device.get(i.deviceId);
        if (!missing.length || !dev) return [];
        return [
          {
            severity: 'error',
            message: `${dev.name} ${i.name} references a VLAN that no longer exists`,
            entity: R.device(dev),
            related: [R.port(snap, i)],
            keyParts: [i.id],
          },
        ];
      }),
  },
  {
    id: 'trunk.mismatch',
    category: 'vlan',
    title: 'VLAN mismatch across a cable',
    description: 'The two ends of a channel (through any patch panels) disagree about VLANs or tagging.',
    run: (snap) =>
      allChannels(snap).flatMap((t): LintFindingInput[] => {
        const a = t.from.iface;
        const b = t.to!.iface;
        if (!hasVlanConfig(a) || !hasVlanConfig(b)) return [];
        const label = `${t.from.device.name} ${a.name} ↔ ${t.to!.device.name} ${b.name}`;
        const base = {
          entity: R.device(t.from.device),
          related: [R.device(t.to!.device), R.port(snap, a), R.port(snap, b)],
          keyParts: [[a.id, b.id].sort().join('|')],
        };
        if (a.mode === 'access' && b.mode === 'access') {
          if (a.nativeVlanId === b.nativeVlanId) return [];
          return [
            {
              ...base,
              severity: 'error' as const,
              message: `${label}: access VLANs differ (${vlanName(snap, a.nativeVlanId)} vs ${vlanName(snap, b.nativeVlanId)})`,
            },
          ];
        }
        if (a.mode !== b.mode) {
          const [acc, trk] = a.mode === 'access' ? [a, b] : [b, a];
          if (acc.nativeVlanId === trk.nativeVlanId) return [];
          return [
            {
              ...base,
              severity: 'warning' as const,
              message: `${label}: one end is an access port on ${vlanName(snap, acc.nativeVlanId)} but the trunk's untagged VLAN is ${vlanName(snap, trk.nativeVlanId)}`,
            },
          ];
        }
        const out: LintFindingInput[] = [];
        if (a.nativeVlanId !== b.nativeVlanId)
          out.push({
            ...base,
            severity: 'warning',
            message: `${label}: native VLANs differ (${vlanName(snap, a.nativeVlanId)} vs ${vlanName(snap, b.nativeVlanId)})`,
            keyParts: [...base.keyParts, 'native'],
          });
        const onlyA = a.taggedVlanIds.filter((v) => !b.taggedVlanIds.includes(v));
        const onlyB = b.taggedVlanIds.filter((v) => !a.taggedVlanIds.includes(v));
        if (onlyA.length || onlyB.length) {
          const names = (ids: string[]) => ids.map((id) => vlanName(snap, id)).join(', ');
          const parts = [
            onlyA.length ? `${names(onlyA)} only on ${t.from.device.name}` : '',
            onlyB.length ? `${names(onlyB)} only on ${t.to!.device.name}` : '',
          ].filter(Boolean);
          out.push({
            ...base,
            severity: 'warning',
            message: `${label}: tagged VLANs differ (${parts.join('; ')})`,
            fixHint: 'Tag the same VLANs on both ends of a trunk.',
            keyParts: [...base.keyParts, 'tagged'],
          });
        }
        return out;
      }),
  },
  {
    id: 'port.vlan-vs-ip',
    category: 'vlan',
    title: "IP doesn't match the port's VLAN",
    description: "A device's address is in one VLAN's subnet but its switch port hands it a different VLAN.",
    run: (snap) =>
      snap.devices.filter(live).flatMap((d): LintFindingInput[] => {
        if (isPassive(d)) return [];
        const out: LintFindingInput[] = [];
        for (const i of snap.ifacesByDevice.get(d.id) ?? []) {
          if (hasVlanConfig(i)) continue; // it's a switch-side port; trunk checks cover it
          const t = trace(snap, i.id);
          const far = t?.to?.iface;
          if (!far || far.mode !== 'access' || !far.nativeVlanId) continue;
          const ips = (snap.ipsByDevice.get(d.id) ?? []).filter(
            (ip) => !ip.interfaceId || ip.interfaceId === i.id,
          );
          for (const ip of ips) {
            const sub = ip.subnetId ? snap.subnet.get(ip.subnetId) : undefined;
            if (!sub?.vlanId || sub.vlanId === far.nativeVlanId) continue;
            out.push({
              severity: 'warning',
              message: `${d.name} has ${ip.address} (${vlanName(snap, sub.vlanId)}) but ${t!.to!.device.name} ${far.name} puts it on ${vlanName(snap, far.nativeVlanId)}`,
              entity: R.device(d),
              related: [R.device(t!.to!.device), R.subnet(sub)],
              fixHint: `Set ${t!.to!.device.name} ${far.name} to ${vlanName(snap, sub.vlanId)}, or re-address the device.`,
              keyParts: [i.id, ip.address],
            });
          }
        }
        return out;
      }),
  },
];

// ---------------------------------------------------------------- PoE

const poeRules: Rule[] = [
  {
    id: 'poe.unpowered',
    category: 'poe',
    title: 'PoE device on a non-PoE port',
    description: "A device powered by PoE is cabled to a port that can't supply enough power.",
    run: (snap) =>
      snap.devices.filter(live).flatMap((d): LintFindingInput[] => {
        const demand = poeDemandW(d);
        if (demand == null) return [];
        const uplinks = (snap.ifacesByDevice.get(d.id) ?? [])
          .map((i) => trace(snap, i.id))
          .filter((t) => t?.to && !isPassive(t.to.device));
        if (!uplinks.length) return []; // not cabled yet: the orphan rule covers it
        const needed =
          d.poeClass != null ? poeRankForClass(d.poeClass) : demand > 30 ? 3 : demand > 15.4 ? 2 : 1;
        const best = Math.max(
          ...uplinks.map((t) => (t!.to!.iface.poeCapable ? (POE_RANK[t!.to!.iface.poeStandard] ?? 0) : 0)),
        );
        const t = uplinks[0]!;
        if (best === 0)
          return [
            {
              severity: 'error',
              message: `${d.name} needs PoE but ${t!.to!.device.name} ${t!.to!.iface.name} doesn't supply it`,
              entity: R.device(d),
              related: [R.device(t!.to!.device)],
              fixHint: 'Move it to a PoE port or add an injector.',
            },
          ];
        if (best < needed)
          return [
            {
              severity: 'warning',
              message: `${d.name} needs ${['', '802.3af', '802.3at', '802.3bt type 3', '802.3bt type 4'][needed]} but its port supplies less`,
              entity: R.device(d),
              related: [R.device(t!.to!.device)],
            },
          ];
        return [];
      }),
  },
  {
    id: 'poe.budget',
    category: 'poe',
    title: 'PoE budget exceeded',
    description: 'The PoE devices on a switch want more power than its budget.',
    run: (snap) =>
      snap.devices.filter(live).flatMap((sw): LintFindingInput[] => {
        if (sw.poeBudgetW == null) return [];
        let used = 0;
        for (const i of snap.ifacesByDevice.get(sw.id) ?? []) {
          if (!i.poeCapable) continue;
          const t = trace(snap, i.id);
          if (t?.state === 'installed' && t.to && live(t.to.device)) used += poeDemandW(t.to.device) ?? 0;
        }
        used = Math.round(used * 10) / 10;
        if (used > sw.poeBudgetW)
          return [
            {
              severity: 'error',
              message: `${sw.name} PoE load ${used} W exceeds its ${sw.poeBudgetW} W budget`,
              entity: R.device(sw),
            },
          ];
        if (used > sw.poeBudgetW * 0.9)
          return [
            {
              severity: 'warning',
              message: `${sw.name} PoE load ${used} W is over 90% of its ${sw.poeBudgetW} W budget`,
              entity: R.device(sw),
            },
          ];
        return [];
      }),
  },
];

// ---------------------------------------------------------------- inventory

const normMac = (m: string) => m.toLowerCase().replace(/-/g, ':');

const inventoryRules: Rule[] = [
  {
    id: 'dup.mac',
    category: 'inventory',
    title: 'Duplicate MAC address',
    description: 'Two devices list the same MAC address.',
    run: (snap) => {
      const by = new Map<string, Set<string>>();
      const add = (mac: string | null | undefined, deviceId: string) => {
        if (!mac) return;
        const k = normMac(mac);
        by.set(k, (by.get(k) ?? new Set()).add(deviceId));
      };
      for (const d of snap.devices.filter(live)) for (const m of d.macs) add(m, d.id);
      for (const i of snap.interfaces) if (live(snap.device.get(i.deviceId))) add(i.mac, i.deviceId);
      return [...by.entries()]
        .filter(([, ids]) => ids.size > 1)
        .map(([mac, ids]) => {
          const devs = [...ids].map((id) => snap.device.get(id)!);
          return {
            severity: 'error',
            message: `MAC ${mac} appears on ${devs.map((d) => d.name).join(' and ')}`,
            entity: R.device(devs[0]!),
            related: devs.slice(1).map(R.device),
            keyParts: [mac],
          };
        });
    },
  },
  {
    id: 'dup.hostname',
    category: 'inventory',
    title: 'Duplicate hostname',
    description: 'Two devices share a hostname, which confuses DNS.',
    run: (snap) => {
      const by = new Map<string, DeviceRow[]>();
      for (const d of snap.devices.filter(live))
        if (d.hostname) by.set(d.hostname.toLowerCase(), [...(by.get(d.hostname.toLowerCase()) ?? []), d]);
      return [...by.entries()]
        .filter(([, l]) => l.length > 1)
        .map(([h, l]) => ({
          severity: 'warning',
          message: `Hostname "${h}" is used by ${l.map((d) => d.name).join(', ')}`,
          entity: R.device(l[0]!),
          related: l.slice(1).map(R.device),
          keyParts: [h],
        }));
    },
  },
  {
    id: 'dup.name',
    category: 'inventory',
    title: 'Duplicate device name',
    description: 'Two devices have the same name.',
    run: (snap) => {
      const by = new Map<string, DeviceRow[]>();
      for (const d of snap.devices.filter(live))
        by.set(d.name.toLowerCase(), [...(by.get(d.name.toLowerCase()) ?? []), d]);
      return [...by.entries()]
        .filter(([, l]) => l.length > 1)
        .map(([n, l]) => ({
          severity: 'warning',
          message: `${l.length} devices are named "${l[0]!.name}"`,
          entity: R.device(l[0]!),
          related: l.slice(1).map(R.device),
          keyParts: [n],
        }));
    },
  },
  {
    id: 'device.not-cabled',
    category: 'inventory',
    title: 'Wired device with no cable',
    description: 'An active wired device has ports but nothing is plugged in.',
    run: (snap) =>
      snap.devices
        .filter((d) => d.status === 'active' && WIRED_TYPES.has(d.type))
        .filter((d) => {
          const ports = (snap.ifacesByDevice.get(d.id) ?? []).filter(
            (i) => i.media !== 'usb' && i.media !== 'wifi',
          );
          return ports.length > 0 && !ports.some((i) => snap.linksByIface.has(i.id));
        })
        .map((d) => ({
          severity: 'info',
          message: `${d.name} is active but no cable is recorded`,
          entity: R.device(d),
          fixHint: 'Add its cable on the Ports tab, or mark it planned.',
        })),
  },
];
const WIRED_TYPES = new Set([
  'router',
  'firewall',
  'switch',
  'access_point',
  'server',
  'nas',
  'hypervisor',
  'nvr',
  'desktop',
  'printer',
  'mini_pc',
  'sbc',
  'iot_hub',
]);

// ---------------------------------------------------------------- racks

/** A rack issue as a finding: point at the device (or the rack, for accessories and weight). */
function rackFindings(snap: SiteSnapshot, codes: RackIssueCode[]): LintFindingInput[] {
  return snap.racks.flatMap((rack) =>
    rackAnalysisFor(snap, rack)
      .issues.filter((i) => codes.includes(i.code))
      .map((i): LintFindingInput => {
        const refs = i.ids.map((id) => {
          const d = snap.device.get(id);
          if (d) return R.device(d);
          const item = snap.rackItems.find((x) => x.id === id);
          return item ? R.rackItem(item) : R.rack(rack);
        });
        return {
          severity: i.severity,
          message: i.message,
          entity: refs[0]!.type === 'rack_item' ? R.rack(rack) : refs[0]!,
          related: [...refs.slice(1), R.rack(rack)].filter(
            (x, n, all) => all.findIndex((y) => y.id === x.id) === n,
          ),
          keyParts: [i.code, ...i.ids],
          fixHint:
            i.code === 'weight'
              ? 'Move heavy gear out, or check the rack and wall mount rating.'
              : i.code === 'overlap' || i.code === 'overflow'
                ? 'Move it to a free U in the Rack Builder.'
                : undefined,
        };
      }),
  );
}

const rackRules: Rule[] = [
  {
    id: 'rack.fit',
    category: 'rack',
    title: 'Rack overlap or overflow',
    description: "Things share rack units on the same face, or sit outside the rack's height.",
    run: (snap) => rackFindings(snap, ['overflow', 'overlap']),
  },
  {
    id: 'rack.depth',
    category: 'rack',
    title: 'Too deep for the rack',
    description:
      'Gear is deeper than the rack, or front- and rear-mounted gear at the same height meet in the middle.',
    run: (snap) => rackFindings(snap, ['depth', 'depth-clash']),
  },
  {
    id: 'rack.weight',
    category: 'rack',
    title: 'Rack over its weight rating',
    description: "What's in the rack weighs more than the rack (or its wall mount) is rated for.",
    run: (snap) => rackFindings(snap, ['weight']),
  },
];

// ---------------------------------------------------------------- IoT, power, cabling, policy

const PLACEMENT_TYPES = new Set(['iot_device', 'camera', 'tv']);

const placementRules: Rule[] = [
  {
    id: 'iot.cloud-no-internet',
    category: 'iot',
    title: 'Cloud-dependent device without internet',
    description: 'A device that needs its vendor cloud is on a network that blocks the internet.',
    run: (snap) =>
      snap.iot.flatMap((iot): LintFindingInput[] => {
        const d = snap.device.get(iot.deviceId);
        if (!live(d) || iot.cloudDependency !== 'required') return [];
        const acc = effectiveAccess(snap, d.id);
        if (!acc?.vlans.length || acc.internet.action !== 'deny') return [];
        return [
          {
            severity: 'error',
            message: `${d.name} needs its cloud service but ${acc.vlans.map((v) => `VLAN ${v.vid}`).join('/')} has no internet`,
            entity: R.device(d),
            fixHint: 'Move it to an IoT VLAN with internet, or add an internet exception for it.',
          },
        ];
      }),
  },
  {
    id: 'iot.placement',
    category: 'iot',
    title: 'Smart device on a trusted VLAN',
    description:
      "IoT devices, cameras and TVs on the management, trusted or servers VLAN can reach things they shouldn't.",
    run: (snap) =>
      snap.devices
        .filter((d) => live(d) && PLACEMENT_TYPES.has(d.type))
        .flatMap((d): LintFindingInput[] => {
          const bad = deviceVlans(snap, d.id)
            .map((v) => snap.vlan.get(v.id)!)
            .filter((v) => v.role && SENSITIVE_VLAN_ROLES.includes(v.role as VlanRole));
          return bad.map((v) => ({
            severity: 'warning' as const,
            message: `${d.name} is on ${v.name} (${VLAN_ROLE_LABELS[v.role as VlanRole]})`,
            entity: R.device(d),
            related: [R.vlan(v)],
            fixHint: 'Move it to an IoT or Cameras VLAN.',
            keyParts: [v.id],
          }));
        }),
  },
  {
    id: 'power.no-ups',
    category: 'power',
    title: 'Critical device not on a UPS',
    description:
      'Core network gear, and anything marked critical, should be on a UPS battery outlet (directly, through a PDU, or via a PoE switch that is).',
    run: (snap) => {
      const ups = protectedBy(snap);
      return snap.devices
        .filter((d) => needsUps(d) && !ups(d.id))
        .map((d): LintFindingInput => {
          const outlet = snap.outletsByDevice.get(d.id)?.[0];
          const surge = outlet?.sourceType === 'ups' && !outlet.battery;
          return {
            severity: 'warning',
            message: surge
              ? `${d.name} is on ${outlet.label}, a surge-only outlet`
              : d.critical && !CORE_POWER_TYPES.has(d.type)
                ? `${d.name} is marked critical but isn't on a UPS`
                : `${d.name} isn't plugged into a UPS`,
            entity: R.device(d),
            fixHint: surge ? 'Move it to a battery outlet.' : undefined,
          };
        });
    },
  },
  {
    id: 'power.ups-overload',
    category: 'power',
    title: 'UPS overloaded',
    description: 'The peak draw of everything on a UPS is more than its watt rating.',
    run: (snap) =>
      upsSummaries(snap)
        .filter((u) => u.report.overloaded)
        .map((u) => ({
          severity: 'error',
          message: `${u.name} peak load ${u.report.loadMaxW} W is over its ${u.capacity.watts} W rating`,
          entity: R.device(snap.device.get(u.deviceId)!),
        })),
  },
  {
    id: 'power.ups-runtime',
    category: 'power',
    title: 'UPS runtime below target',
    description: 'At typical load the battery runs out before the runtime target (an estimate).',
    run: (snap) =>
      upsSummaries(snap)
        .filter((u) => u.report.belowTarget)
        .map((u) => ({
          severity: 'warning',
          message: `${u.name} runs about ${u.report.runtimeIdleMin} min at ${u.report.loadIdleW} W, short of ${u.capacity.runtimeTargetMin} min`,
          entity: R.device(snap.device.get(u.deviceId)!),
          fixHint: 'Move non-critical loads to surge outlets, or add battery.',
        })),
  },
  {
    id: 'cable.too-long',
    category: 'cabling',
    title: 'Copper channel too long',
    description:
      'Twisted-pair Ethernet is specified to 100 m end to end (30 m for Cat8), patch cords included.',
    run: (snap) =>
      allChannels(snap).flatMap((t): LintFindingInput[] => {
        if (t.lengthMm == null || !t.links.every((l) => COPPER.has(l.cableType))) return [];
        const limit = t.links.some((l) => l.cableType === 'cat8') ? 30_000 : 100_000;
        const m = Math.round(t.lengthMm / 100) / 10;
        if (t.lengthMm <= limit * 0.9) return [];
        return [
          {
            severity: t.lengthMm > limit ? ('error' as const) : ('warning' as const),
            message: `${t.from.device.name} ${t.from.iface.name} ↔ ${t.to!.device.name} ${t.to!.iface.name} is ${m} m (limit ${limit / 1000} m)`,
            entity: R.device(t.from.device),
            related: [R.device(t.to!.device), ...t.links.map(R.link)],
            keyParts: [[t.from.iface.id, t.to!.iface.id].sort().join('|')],
          },
        ];
      }),
  },
  {
    id: 'policy.untrusted-to-sensitive',
    category: 'policy',
    title: 'Untrusted VLAN can reach a sensitive one',
    description: 'IoT, camera, guest or DMZ networks have full access into management, trusted or servers.',
    run: (snap) =>
      snap.policies.flatMap((c): LintFindingInput[] => {
        const a = snap.vlan.get(c.srcVlanId);
        const b = snap.vlan.get(c.dstVlanId);
        if (!a?.role || !b?.role || c.action !== 'allow' || a.id === b.id) return [];
        if (
          !UNTRUSTED_VLAN_ROLES.includes(a.role as VlanRole) ||
          !SENSITIVE_VLAN_ROLES.includes(b.role as VlanRole)
        )
          return [];
        return [
          {
            severity: 'warning',
            message: `${a.name} → ${b.name} is fully allowed`,
            entity: R.vlan(a),
            related: [R.vlan(b)],
            fixHint: 'Use "limited" with just the ports it needs.',
            keyParts: [b.id],
          },
        ];
      }),
  },
  {
    id: 'policy.guest-isolation',
    category: 'policy',
    title: 'Guest clients can see each other',
    description: "Traffic inside a guest VLAN is allowed, so guests can reach each other's devices.",
    run: (snap) =>
      snap.vlans
        .filter((v) => v.role === 'guest')
        .flatMap((v): LintFindingInput[] => {
          const cell = snap.policies.find((c) => c.srcVlanId === v.id && c.dstVlanId === v.id);
          if (cell && cell.action === 'deny') return [];
          return [
            {
              severity: 'info',
              message: `${v.name}: guests can reach each other`,
              entity: R.vlan(v),
              fixHint: 'Set the Guest → Guest cell to deny.',
            },
          ];
        }),
  },
];
// ---------------------------------------------------------------- floor plan (Phase 6)

const floorPlanRules: Rule[] = [
  {
    id: 'cable.reach',
    category: 'cabling',
    title: 'Cable longer than its reach',
    description:
      'Fiber, DAC and AOC each have a practical reach: OM3 300 m and OM4 400 m at 10G, single-mode 10 km, passive DAC 7 m, AOC 100 m. Copper is checked end to end by "Copper channel too long".',
    run: (snap) =>
      snap.links.flatMap((l): LintFindingInput[] => {
        const reach = CABLE_REACH_MM[l.cableType as CableType];
        const len = l.actualLengthMm ?? l.computedLengthMm;
        if (COPPER.has(l.cableType) || !reach || len == null || len <= reach) return [];
        return [
          {
            severity: 'error',
            message: `${linkName(snap, l)} is ${Math.round(len / 100) / 10} m; ${l.cableType} reaches ${reach / 1000} m`,
            entity: R.link(l),
          },
        ];
      }),
  },
  {
    id: 'cable.near-power',
    category: 'cabling',
    title: 'Data cable alongside power',
    description: `A run that follows a power line closely (within ${POWER_GAP_MM} mm and roughly parallel for ${POWER_MIN_OVERLAP_MM / 1000} m or more) can pick up interference. Keep them apart, or cross at right angles.`,
    run: (snap) => {
      if (!snap.planPaths.some((p) => p.kind === 'power')) return [];
      const settings = zCablingSettings.parse({});
      const levels = floorLevels(snap);
      return snap.links.flatMap((l): LintFindingInput[] => {
        if (!l.routeId) return [];
        const f = runFacts(snap, l, settings, levels);
        if (f.powerOverlapMm < POWER_MIN_OVERLAP_MM) return [];
        return [
          {
            severity: 'warning',
            message: `${linkName(snap, l)} runs alongside a power line for ${Math.round(f.powerOverlapMm / 100) / 10} m`,
            entity: R.link(l),
          },
        ];
      });
    },
  },
  {
    id: 'conduit.fill',
    category: 'cabling',
    title: 'Conduit or riser overfilled',
    description:
      'Cable fill against the NEC chapter 9 limits: one cable 53 %, two 31 %, three or more 40 % (raceways 40 %, trays 50 %). Overfilled pipes are hard to pull and trap heat.',
    run: (snap) => {
      const through = new Map<string, CableType[]>();
      for (const l of snap.links) {
        const route = l.routeId ? snap.route.get(l.routeId) : undefined;
        for (const id of route?.conduitIds ?? [])
          through.set(id, [...(through.get(id) ?? []), l.cableType as CableType]);
      }
      const containers = [
        ...snap.conduits.map((c) => ({
          id: c.id,
          name: c.name,
          kind: c.kind as ConduitKind | 'riser',
          area: innerArea(c),
          type: 'conduit',
        })),
        ...snap.risers.map((r) => ({
          id: r.id,
          name: r.name,
          kind: 'riser' as const,
          area: innerArea(r),
          type: 'riser',
        })),
      ];
      return containers.flatMap((c): LintFindingInput[] => {
        const fill = conduitFill(c.area, c.kind, through.get(c.id) ?? []);
        if (!fill?.over) return [];
        return [
          {
            severity: fill.pct > 100 ? 'error' : 'warning',
            message: `${c.name} is ${fill.pct}% full with ${through.get(c.id)!.length} cable(s) (limit ${fill.limitPct}%)`,
            entity: { type: c.type, id: c.id, label: c.name },
          },
        ];
      });
    },
  },
];

function linkName(snap: SiteSnapshot, l: LinkRow): string {
  const end = (id: string) => {
    const i = snap.iface.get(id);
    return `${snap.device.get(i?.deviceId ?? '')?.name ?? '?'} ${i?.name ?? '?'}`;
  };
  return l.label ? `Cable ${l.label}` : `${end(l.aInterfaceId)} ↔ ${end(l.bInterfaceId)}`;
}

const COPPER = new Set(['cat5e', 'cat6', 'cat6a', 'cat8']);

// ---------------------------------------------------------------- cabling, spares, lifecycle

const opsRules: Rule[] = [
  {
    id: 'cable.unlabeled',
    category: 'cabling',
    title: 'Cable run without a label',
    description: 'In-wall runs need a label at both ends so they can be traced later.',
    run: (snap) =>
      snap.links
        .filter((l) => l.status !== 'removed' && isRun(l) && !l.label?.trim())
        .map((l) => ({
          severity: 'info',
          message: `${linkName(snap, l)} has no label`,
          entity: R.link(l),
          fixHint: 'Label it in Inventory → Cabling (and print the labels).',
        })),
  },
  {
    id: 'cable.one-ended',
    category: 'cabling',
    title: 'Cable connected at one end',
    description: 'A cable lands on a patch panel or wall jack with nothing on the other side of that port.',
    run: (snap) =>
      snap.links.flatMap((l): LintFindingInput[] => {
        // Planned cables aren't pulled yet; only an installed cable can be left dangling.
        if (l.status !== 'installed') return [];
        const open = openEnd(snap, l);
        return open
          ? [{ severity: 'info', message: `${linkName(snap, l)} stops at ${open}`, entity: R.link(l) }]
          : [];
      }),
  },
  {
    id: 'spares.low',
    category: 'inventory',
    title: 'Low spares',
    description: 'Fewer spares on hand than the minimum you set.',
    run: (snap) =>
      snap.spares.flatMap((x): LintFindingInput[] => {
        const state = spareState(x.qty, x.minQty);
        if (state === 'ok') return [];
        return [
          {
            severity: 'warning',
            message:
              state === 'out'
                ? `No spare ${x.description} left (want ${x.minQty})`
                : `Only ${x.qty} spare ${x.description} (want ${x.minQty})`,
            entity: { type: 'spare', id: x.id, label: x.description },
          },
        ];
      }),
  },
  ...(['warranty', 'eol', 'replace'] as const).map((kind): Rule => ({
    id: `lifecycle.${kind}`,
    category: 'lifecycle',
    title: { warranty: 'Warranty ending', eol: 'End of vendor support', replace: 'Planned replacement due' }[
      kind
    ],
    description: {
      warranty: 'A warranty ends within the reminder window.',
      eol: 'A device is out of vendor support (no more firmware or security fixes), or soon will be.',
      replace: 'A planned replacement date is coming up or has passed.',
    }[kind],
    run: (snap) =>
      snap.devices
        .filter((d) => d.status === 'active' || d.status === 'planned')
        .flatMap((d) =>
          lifecycleStatus(d, snap.today, snap.power.reminderDays)
            .reminders.filter((r) => r.kind === kind)
            .map((r): LintFindingInput => ({
              severity: kind === 'eol' && r.state === 'past' ? 'warning' : 'info',
              message: `${d.name}: ${r.message}`,
              entity: R.device(d),
              keyParts: [r.date],
              fixHint: 'Add a replacement to a project from Inventory → Lifecycle.',
            })),
        ),
  })),
];

// ---------------------------------------------------------------- security (§9)

const exposureRef = (id: string, label: string): LintRef => ({ type: 'exposure', id, label });

const securityRules: Rule[] = [
  {
    id: 'security.exposure-review',
    category: 'security',
    title: 'Exposure review overdue',
    description: 'Something open to the internet is past its review date.',
    run: (snap) =>
      exposureViews(snap)
        .filter((e) => e.state === 'overdue')
        .map((e) => ({
          severity: 'warning' as const,
          message: `${e.label}: review was due ${e.reviewDate}`,
          entity: exposureRef(e.id, e.label),
          keyParts: [e.reviewDate ?? ''],
          fixHint: 'Check it is still needed, then "Mark reviewed" on Security → Exposure (or turn it off).',
        })),
  },
  {
    id: 'security.exposure-incomplete',
    category: 'security',
    title: 'Exposure without an owner, reason or review date',
    description:
      'Everything reachable from the internet should say who owns it, why it exists and when to look again.',
    run: (snap) =>
      exposureViews(snap)
        .filter((e) => e.state === 'incomplete')
        .map((e) => ({
          severity: 'warning' as const,
          message: `${e.label}: no ${e.missing.map((x) => (x === 'reviewDate' ? 'review date' : x)).join(', ')}`,
          entity: exposureRef(e.id, e.label),
        })),
  },
  {
    id: 'security.service-unlisted',
    category: 'security',
    title: 'Internet-facing service not listed under Exposure',
    description:
      'A service is marked as reachable from the internet, but no port forward, tunnel or other entry explains how.',
    run: (snap) =>
      unlistedServices(snap).map((x) => ({
        severity: 'info' as const,
        message: `${x.name}${x.hostName ? ` on ${x.hostName}` : ''} is marked "internet" but nothing under Exposure points at it`,
        entity: { type: 'service', id: x.id, label: x.name },
        fixHint: "Add the port forward or tunnel on Security → Exposure, or change the service's exposure.",
      })),
  },
  {
    id: 'security.cert-expiry',
    category: 'security',
    title: 'Certificate expiring or expired',
    description: 'A tracked TLS certificate expires within the warning window, or already has.',
    run: (snap) =>
      certificateViews(snap)
        .filter((c) => c.state === 'expired' || c.state === 'expiring')
        .map((c) => ({
          severity: c.state === 'expired' ? ('error' as const) : ('warning' as const),
          message:
            c.state === 'expired'
              ? `Certificate ${c.commonName} expired on ${c.notAfter}`
              : `Certificate ${c.commonName} expires ${c.daysLeft === 0 ? 'today' : `in ${c.daysLeft} day${c.daysLeft === 1 ? '' : 's'}`} (${c.notAfter})`,
          entity: { type: 'certificate', id: c.id, label: c.commonName },
          related: c.deviceId ? [{ type: 'device', id: c.deviceId, label: c.deviceName ?? '' }] : [],
          keyParts: [c.notAfter ?? ''],
          fixHint: 'Renew it, then update the expiry date (or paste the new certificate).',
        })),
  },
  {
    id: 'security.firmware-outdated',
    category: 'security',
    title: 'Firmware update available',
    description: 'The installed firmware is older than the newest version entered for the device.',
    run: (snap) =>
      firmwareRows(snap)
        .filter((f) => f.state === 'outdated')
        .map((f) => ({
          severity: 'warning' as const,
          message: `${f.name}: ${f.current} installed, ${f.latest} available`,
          entity: { type: 'device', id: f.deviceId, label: f.name },
          keyParts: [f.latest ?? ''],
        })),
  },
];

// ---------------------------------------------------------------- Wi-Fi (§7.4)

const wifiRules: Rule[] = [
  {
    id: 'wifi.channel-overlap',
    category: 'wifi',
    title: 'APs on overlapping channels',
    description:
      'Two APs that can hear each other use the same or overlapping channels, so they share (or garble) airtime.',
    run: (snap) => {
      const name = (id: string) => snap.device.get(id)?.name ?? '?';
      return channelConflicts(wifiScene(snap), snap.wifi.hearDbm).map((c): LintFindingInput => {
        const a = snap.device.get(c.a)!;
        const ra = snap.radios.find((r) => r.deviceId === c.a && r.band === c.band);
        const rb = snap.radios.find((r) => r.deviceId === c.b && r.band === c.band);
        const what =
          c.kind === 'co'
            ? `share ${c.band} GHz channel ${ra?.channel ?? '?'}`
            : `overlap by ${c.overlapMhz} MHz on ${c.band} GHz (channels ${ra?.channel ?? '?'} and ${rb?.channel ?? '?'})`;
        return {
          severity: 'warning',
          message: `${name(c.a)} and ${name(c.b)} ${what}, and hear each other at ${c.dbm} dBm`,
          entity: R.device(a),
          related: [R.device(snap.device.get(c.b)!)],
          keyParts: [c.b, c.band],
          fixHint: 'Network → Wi-Fi → Plan channels suggests channels that keep them apart.',
        };
      });
    },
  },
  {
    id: 'wifi.ssid-vlan-missing',
    category: 'wifi',
    title: "SSID's VLAN not on the AP's uplink",
    description:
      "An AP broadcasts an SSID but its switch port doesn't carry the SSID's VLAN, so clients get no address.",
    run: (snap) =>
      snap.ssids.flatMap((x) => {
        const v = x.vlanId ? snap.vlan.get(x.vlanId) : undefined;
        return vlanMissingOn(snap, x).map((d): LintFindingInput => ({
          severity: 'warning',
          message: `${d.name} broadcasts ${x.name} but its uplink doesn't carry VLAN ${v?.vid ?? '?'}`,
          entity: R.device(d),
          related: [{ type: 'ssid', id: x.id, label: x.name }],
          keyParts: [x.id],
          fixHint: `Tag VLAN ${v?.vid ?? ''} on ${d.name}'s port (Network → VLANs & Policy → Ports).`,
        }));
      }),
  },
  {
    id: 'wifi.open-network',
    category: 'wifi',
    title: 'Open Wi-Fi network',
    description: 'An SSID with no encryption: anyone nearby can read the traffic.',
    run: (snap) =>
      snap.ssids
        .filter((x) => x.security === 'open')
        .map((x) => ({
          severity: 'warning' as const,
          message: `${x.name} has no encryption`,
          entity: { type: 'ssid', id: x.id, label: x.name },
          fixHint: 'Use Enhanced Open (OWE) for a password-free network, or WPA3.',
        })),
  },
  {
    id: 'wifi.ssid-no-vlan',
    category: 'wifi',
    title: 'SSID without a VLAN',
    description:
      'An SSID that lands on the default network; guests and IoT usually belong on their own VLAN.',
    run: (snap) =>
      snap.ssids
        .filter((x) => !x.vlanId)
        .map((x) => ({
          severity: 'info' as const,
          message: `${x.name} has no VLAN`,
          entity: { type: 'ssid', id: x.id, label: x.name },
        })),
  },
];

// ---------------------------------------------------------------- docs & standards (§12)

const docsRules: Rule[] = [
  {
    id: 'docs.contact-renewal',
    category: 'docs',
    title: 'Contract renewal coming up',
    description:
      'An internet plan, support contract or subscription renews soon, or its renewal date has passed.',
    run: (snap) =>
      snap.contacts.flatMap((c) => {
        const state = renewalState(c.renewalDate, snap.today, c.remindDays);
        if (state !== 'soon' && state !== 'past') return [];
        const kind = CONTACT_KIND_LABELS[c.kind as ContactKind] ?? c.kind;
        return [
          {
            severity: 'warning' as const,
            message:
              state === 'past'
                ? `${c.name} (${kind.toLowerCase()}) renewal date ${c.renewalDate} has passed`
                : `${c.name} (${kind.toLowerCase()}) renews on ${c.renewalDate}`,
            entity: { type: 'contact', id: c.id, label: c.name },
            keyParts: [c.renewalDate ?? ''],
            fixHint: 'Review the plan or contract, then set the next renewal date on Docs → Contacts.',
          },
        ];
      }),
  },
  {
    id: 'docs.subscription-renewal',
    category: 'docs',
    title: 'Subscription renewing or trial ending',
    description:
      'A free trial is about to start charging, a yearly or quarterly plan renews soon, or a plan that doesn’t renew by itself (a domain) is about to lapse or has.',
    run: (snap) =>
      snap.subscriptions.flatMap((row) => {
        // The row's columns are the input's fields; the API validated them on the way in.
        const t = subscriptionTiming(row as unknown as SubscriptionInput, snap.today);
        if (!t.reminder) return [];
        return [
          {
            severity: t.state === 'past' ? ('warning' as const) : ('info' as const),
            message: t.reminder,
            entity: { type: 'subscription', id: row.id, label: row.name },
            keyParts: [t.nextDate ?? ''],
            fixHint: 'Cancel it, renew it or update its next date on Docs → Subscriptions.',
          },
        ];
      }),
  },
  {
    id: 'standards.naming',
    category: 'standards',
    title: 'Device name breaks the naming standard',
    description: 'A device name does not follow the naming convention set on Docs → Standards.',
    run: (snap) =>
      snap.devices
        .filter((d) => d.status !== 'retired')
        .flatMap((d) => {
          const issues = checkName(d.name, d.type as DeviceType, snap.standards.naming);
          if (!issues.length) return [];
          return [
            {
              severity: 'info' as const,
              message: `${d.name}: ${issues.map((i) => i.message).join('; ')}`,
              entity: { type: 'device', id: d.id, label: d.name },
              keyParts: [d.name],
              fixHint: `Rename it to "${issues[issues.length - 1]!.suggestion}", or adjust the standard.`,
            },
          ];
        }),
  },
];

// ---------------------------------------------------------------- core services

const coreCache = new WeakMap<SiteSnapshot, CoreReport>();
const coreOf = (snap: SiteSnapshot): CoreReport => {
  let r = coreCache.get(snap);
  if (!r) coreCache.set(snap, (r = coreServices(coreInput(null, snap))));
  return r;
};

const coreRule = (
  id: string,
  code: CoreWarningCode,
  severity: 'warning' | 'info',
  title: string,
  description: string,
  fixHint: string,
): Rule => ({
  id,
  category: 'core',
  title,
  description,
  run: (snap) =>
    coreOf(snap).subnets.flatMap((sub) =>
      sub.warnings
        .filter((w) => w.code === code)
        .map((w) => ({
          severity,
          message: `${sub.cidr}: ${w.message}`,
          entity: { type: 'subnet', id: sub.id, label: sub.cidr },
          keyParts: [w.message],
          fixHint,
        })),
    ),
});

const coreRules: Rule[] = [
  coreRule(
    'core.dns-unknown',
    'dns-unknown',
    'warning',
    'DNS server not in the plan',
    'A subnet hands out a private DNS address that no device in the plan holds.',
    "Assign the address to the DNS server (Network → IP Plan), or fix the subnet's DNS list.",
  ),
  coreRule(
    'core.dns-blocked',
    'dns-blocked',
    'warning',
    'Policy blocks DNS',
    "The firewall policy doesn't let a VLAN reach the DNS server its subnet hands out (53/udp).",
    "Allow 53/udp from this VLAN to the DNS server's VLAN on Network → VLANs & Policy.",
  ),
  coreRule(
    'core.provider-dynamic',
    'provider-dynamic',
    'warning',
    'Core service on a dynamic address',
    'A gateway, DNS or DHCP server uses a dynamic address, but clients are told a fixed one.',
    'Make its address static or a DHCP reservation.',
  ),
  coreRule(
    'core.dhcp-missing',
    'dhcp-missing',
    'info',
    'No DHCP server',
    'A subnet has a DHCP range but no DHCP server or gateway in the plan.',
    'Set the DHCP server on the subnet (Network → Core Services or IP Plan).',
  ),
];

export const BUILTIN_RULES: Rule[] = [
  ...ipRules,
  ...subnetRules,
  ...vlanRules,
  ...poeRules,
  ...inventoryRules,
  ...rackRules,
  ...placementRules,
  ...floorPlanRules,
  ...opsRules,
  ...wifiRules,
  ...securityRules,
  ...docsRules,
  ...coreRules,
];

let registered = false;
/** Register the built-in rules once per process (the registry rejects duplicate ids). */
export function registerBuiltinLintRules(): void {
  if (registered) return;
  registered = true;
  BUILTIN_RULES.forEach((rule, i) =>
    serverRegistries.lintRules.register({ ...rule, order: i, run: (ctx) => rule.run(ctx.snap) }),
  );
  // Mesh health needs the integrations' data as well as the snapshot.
  MESH_RULES.forEach((rule, i) =>
    serverRegistries.lintRules.register({ ...rule, order: BUILTIN_RULES.length + i }),
  );
  VPN_RULES.forEach((rule, i) =>
    serverRegistries.lintRules.register({ ...rule, order: BUILTIN_RULES.length + MESH_RULES.length + i }),
  );
}
