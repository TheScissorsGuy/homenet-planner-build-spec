/**
 * Security (§9), worked out from a site snapshot: hardening checks (manual answers plus the ones
 * the plan can answer), device / VLAN / site scores, internet exposures, "who can reach X?" and the
 * home compliance baseline. Pure functions of the snapshot so routes, lint rules and tests agree.
 */
import {
  aggregateStatus,
  BASELINE_FRAMEWORK,
  certState,
  checksFor,
  daysBetween,
  deviceScore,
  exposurePortSpecs,
  exposureState,
  exposureSummary,
  firmwareState,
  HOME_BASELINE,
  PASSIVE_DEVICE_TYPES,
  reachesPort,
  SENSITIVE_VLAN_ROLES,
  shareStatus,
  siteScore,
  UNTRUSTED_VLAN_ROLES,
  VLAN_ROLE_LABELS,
  vlanScore,
  type AccessPathSource,
  type AccessPathsView,
  type CertificateView,
  type CheckResult,
  type CheckStatus,
  type ControlResult,
  type ControlStatus,
  type DeviceSecurity,
  type ExposureKind,
  type ExposureProtocol,
  type ExposureView,
  type FirmwareRow,
  type HardeningCheckDef,
  type L4,
  type LintFinding,
  type ScoreReason,
  type SecuritySummary,
  type UnlistedService,
  type VlanRef,
  type VlanRole,
} from '@homenet/shared';
import { deviceVlans, effectiveAccess, policyBetween } from './access.js';
import type { DeviceRow, ExposureRow, SiteSnapshot, VlanRow } from './snapshot.js';

const isUntrusted = (role: string | null | undefined) =>
  !!role && UNTRUSTED_VLAN_ROLES.includes(role as VlanRole);
const isSensitive = (role: string | null | undefined) =>
  !!role && SENSITIVE_VLAN_ROLES.includes(role as VlanRole);
const vlanLabel = (v: { vid: number; name: string }) => `VLAN ${v.vid} ${v.name}`;
const MATRIX_URL = '/network/vlans?tab=matrix';

/** Devices the security pages look at: active or planned, not passive (patch panels, plates). */
export const securityDevices = (snap: SiteSnapshot): DeviceRow[] =>
  snap.devices.filter(
    (d) =>
      (d.status === 'active' || d.status === 'planned') &&
      !(PASSIVE_DEVICE_TYPES as readonly string[]).includes(d.type),
  );

export function vlanRefs(snap: SiteSnapshot, deviceId: string): VlanRef[] {
  return deviceVlans(snap, deviceId).map((v) => ({
    id: v.id,
    vid: v.vid,
    name: v.name,
    role: snap.vlan.get(v.id)?.role ?? null,
  }));
}

// ---------------------------------------------------------------- exposures

/** The device an exposure lands on: its target, else the host of its service. */
export function exposureDeviceId(snap: SiteSnapshot, e: ExposureRow): string | null {
  if (e.targetDeviceId) return e.targetDeviceId;
  const svc = e.serviceId ? snap.services.find((x) => x.id === e.serviceId) : undefined;
  return svc?.hostDeviceId ?? null;
}

export function exposureView(snap: SiteSnapshot, e: ExposureRow): ExposureView {
  const deviceId = exposureDeviceId(snap, e);
  const device = deviceId ? snap.device.get(deviceId) : undefined;
  const svc = e.serviceId ? snap.services.find((x) => x.id === e.serviceId) : undefined;
  const target = [device?.name ?? e.targetAddress ?? 'unknown target', svc ? `(${svc.name})` : '']
    .filter(Boolean)
    .join(' ');
  const { state, missing } = exposureState(e, snap.today);
  return {
    id: e.id,
    kind: e.kind as ExposureKind,
    protocol: e.protocol as ExposureProtocol,
    externalPort: e.externalPort,
    targetDeviceId: e.targetDeviceId,
    targetDeviceName: e.targetDeviceId ? (snap.device.get(e.targetDeviceId)?.name ?? null) : null,
    targetAddress: e.targetAddress,
    targetPort: e.targetPort,
    serviceId: e.serviceId,
    serviceName: svc?.name ?? null,
    owner: e.owner,
    reason: e.reason,
    reviewDate: e.reviewDate,
    enabled: e.enabled,
    label: exposureSummary({
      kind: e.kind as ExposureKind,
      protocol: e.protocol as ExposureProtocol,
      externalPort: e.externalPort,
      targetPort: e.targetPort,
      target,
    }),
    state,
    missing,
  };
}

const STATE_ORDER = { overdue: 0, incomplete: 1, due: 2, ok: 3, disabled: 4 } as const;

export const exposureViews = (snap: SiteSnapshot): ExposureView[] =>
  snap.exposures
    .map((e) => exposureView(snap, e))
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.label.localeCompare(b.label));

/** Services marked "internet" that no exposure entry points at (by service or by its host). */
export function unlistedServices(snap: SiteSnapshot): UnlistedService[] {
  const live = snap.exposures.filter((e) => e.enabled);
  return snap.services
    .filter((x) => x.exposure === 'internet')
    .filter(
      (x) =>
        !live.some(
          (e) =>
            e.serviceId === x.id || (!e.serviceId && x.hostDeviceId && e.targetDeviceId === x.hostDeviceId),
        ),
    )
    .map((x) => ({
      id: x.id,
      name: x.name,
      hostDeviceId: x.hostDeviceId,
      hostName: x.hostDeviceId ? (snap.device.get(x.hostDeviceId)?.name ?? null) : null,
      ports: (x.ports ?? []).map((p) => `${p.port}/${p.protocol}`),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- certificates and firmware

export function certificateViews(snap: SiteSnapshot): CertificateView[] {
  return snap.certificates
    .map((c): CertificateView => {
      const svc = c.serviceId ? snap.services.find((x) => x.id === c.serviceId) : undefined;
      const deviceId = c.deviceId ?? svc?.hostDeviceId ?? null;
      return {
        id: c.id,
        commonName: c.commonName,
        sans: c.sans,
        issuer: c.issuer,
        notBefore: c.notBefore,
        notAfter: c.notAfter,
        fingerprint: c.fingerprint,
        deviceId,
        deviceName: deviceId ? (snap.device.get(deviceId)?.name ?? null) : null,
        serviceId: c.serviceId,
        serviceName: svc?.name ?? null,
        source: c.source,
        state: certState(c.notAfter, snap.today, snap.security.certWarnDays),
        daysLeft: c.notAfter ? daysBetween(snap.today, c.notAfter) : null,
      };
    })
    .sort((a, b) => (a.daysLeft ?? 1e9) - (b.daysLeft ?? 1e9) || a.commonName.localeCompare(b.commonName));
}

export function firmwareRow(snap: SiteSnapshot, d: DeviceRow): FirmwareRow {
  const rec = snap.firmware.find((f) => f.deviceId === d.id);
  return {
    deviceId: d.id,
    name: d.name,
    type: d.type,
    vendor: d.vendor,
    model: d.model,
    current: d.firmware,
    latest: rec?.latest ?? null,
    state: firmwareState(d.firmware, rec?.latest),
    checkedAt: rec?.checkedAt ?? null,
    notes: rec?.notes ?? null,
  };
}

/** Devices with a firmware of their own (those the firmware check applies to). */
export const firmwareRows = (snap: SiteSnapshot): FirmwareRow[] =>
  securityDevices(snap)
    .filter((d) => checksFor(d.type).some((c) => c.key === 'firmware_current'))
    .map((d) => firmwareRow(snap, d))
    .sort((a, b) => a.name.localeCompare(b.name));

// ---------------------------------------------------------------- hardening

type Auto = { status: CheckStatus; evidence: string } | null;

/** Whether any IoT / camera / guest / DMZ VLAN (or device on one) may open connections to the device. */
function untrustedInbound(snap: SiteSnapshot, d: DeviceRow): Auto {
  const own = deviceVlans(snap, d.id);
  if (!own.length) return null;
  const access = effectiveAccess(snap, d.id)!;
  const open: string[] = [];
  const limited: string[] = [];
  for (const r of access.inbound) {
    if (r.action === 'deny') continue;
    if (r.peer.type === 'vlan') {
      const v = snap.vlan.get(r.peer.id);
      if (!v || !isUntrusted(v.role) || own.some((o) => o.id === v.id)) continue;
    } else if (r.peer.type === 'device') {
      if (!vlanRefs(snap, r.peer.id).some((v) => isUntrusted(v.role))) continue;
    } else continue;
    (r.action === 'allow' ? open : limited).push(
      r.action === 'allow' ? r.peer.label : `${r.peer.label} (${r.ports.join(', ')})`,
    );
  }
  if (open.length)
    return { status: 'fail', evidence: `Fully reachable from ${open.join(', ')} (policy matrix).` };
  return {
    status: 'pass',
    evidence: limited.length
      ? `Only limited ports from ${limited.join(', ')}.`
      : 'No IoT, camera, guest or DMZ VLAN may open connections to it.',
  };
}

function autoCheck(snap: SiteSnapshot, d: DeviceRow, def: HardeningCheckDef): Auto {
  switch (def.auto) {
    case 'manual':
      return null;
    case 'credential_ref':
      return d.credentialRef?.trim()
        ? { status: 'pass', evidence: `Credential reference: ${d.credentialRef.trim()}` }
        : { status: 'fail', evidence: 'No credential reference on the device.' };
    case 'firmware_current': {
      const f = firmwareRow(snap, d);
      if (f.state === 'unknown') return null;
      return f.state === 'outdated'
        ? { status: 'fail', evidence: `${f.current} installed, ${f.latest} available.` }
        : { status: 'pass', evidence: `${f.current} installed (newest: ${f.latest}).` };
    }
    case 'admin_not_from_untrusted':
      return untrustedInbound(snap, d);
    case 'upnp_listed': {
      const on = snap.exposures.find((e) => e.enabled && e.kind === 'upnp' && e.targetDeviceId === d.id);
      return on ? { status: 'fail', evidence: 'UPnP is listed as on under Security → Exposure.' } : null;
    }
    case 'mgmt_vlan': {
      const vs = vlanRefs(snap, d.id);
      if (!vs.length) return null;
      const m = vs.find((v) => v.role === 'management');
      return m
        ? { status: 'pass', evidence: `On ${vlanLabel(m)}.` }
        : { status: 'fail', evidence: `On ${vs.map(vlanLabel).join(', ')}; none has the Management role.` };
    }
    case 'segmented': {
      const vs = vlanRefs(snap, d.id);
      if (!vs.length) return null;
      const u = vs.find((v) => isUntrusted(v.role));
      return u
        ? { status: 'pass', evidence: `On ${vlanLabel(u)}.` }
        : { status: 'fail', evidence: `On ${vs.map(vlanLabel).join(', ')}.` };
    }
    case 'no_internet': {
      if (!deviceVlans(snap, d.id).length) return null;
      const net = effectiveAccess(snap, d.id)!.internet;
      return net.action === 'deny'
        ? { status: 'pass', evidence: 'Internet: deny.' }
        : { status: 'fail', evidence: `Internet: ${net.action} (from the ${net.source}).` };
    }
  }
}

/** Every applicable check for a device: auto answers where the plan decides, else the stored one. */
export function deviceChecks(snap: SiteSnapshot, d: DeviceRow): CheckResult[] {
  const stored = new Map(snap.hardening.filter((h) => h.deviceId === d.id).map((h) => [h.checkKey, h]));
  return checksFor(d.type).map((def): CheckResult => {
    const row = stored.get(def.key);
    const auto = autoCheck(snap, d, def);
    // "Not applicable" always wins: the user knows the device better than the plan.
    const status: CheckStatus =
      row?.status === 'na' ? 'na' : (auto?.status ?? (row?.status as CheckStatus | undefined) ?? 'todo');
    return {
      key: def.key,
      title: def.title,
      help: def.help,
      weight: def.weight,
      status,
      auto: !!auto && row?.status !== 'na',
      evidence: auto?.evidence ?? null,
      notes: row?.notes ?? null,
      checkedAt: row?.checkedAt ?? null,
    };
  });
}

// ---------------------------------------------------------------- scores

/** Policy issues that belong to a VLAN itself. */
export function vlanIssues(snap: SiteSnapshot, v: VlanRow): ScoreReason[] {
  const out: ScoreReason[] = [];
  if (isUntrusted(v.role)) {
    for (const t of snap.vlans) {
      if (t.id === v.id) continue;
      const dec = policyBetween(snap, v.id, t.id);
      if (dec.action !== 'allow') continue;
      if (isSensitive(t.role))
        out.push({ text: `May open any connection into ${vlanLabel(t)}`, points: 15, href: MATRIX_URL });
      else if (v.role === 'guest' && t.role !== 'guest')
        out.push({
          text: `Guests may open any connection into ${vlanLabel(t)}`,
          points: 10,
          href: MATRIX_URL,
        });
    }
  }
  if (v.role === 'iot_isolated' && v.internet !== 'deny')
    out.push({
      text: `${VLAN_ROLE_LABELS.iot_isolated} VLAN has internet (${v.internet})`,
      points: 10,
      href: '/network/vlans',
    });
  return out;
}

export function deviceSecurity(snap: SiteSnapshot, d: DeviceRow, exposures?: ExposureView[]): DeviceSecurity {
  const all = exposures ?? exposureViews(snap);
  const mine = all.filter((e) => {
    const row = snap.exposures.find((x) => x.id === e.id);
    return row ? exposureDeviceId(snap, row) === d.id : false;
  });
  const certs = certificateViews(snap).filter((c) => c.deviceId === d.id);
  const checks = deviceChecks(snap, d);
  const hasFirmware = checks.some((c) => c.key === 'firmware_current');
  return {
    deviceId: d.id,
    name: d.name,
    type: d.type,
    status: d.status,
    vlans: vlanRefs(snap, d.id),
    checks,
    score: deviceScore({ checks, exposures: mine, certificates: certs }),
    firmware: hasFirmware ? firmwareRow(snap, d) : null,
    certificates: certs,
    exposures: mine,
  };
}

export function securitySummary(snap: SiteSnapshot): SecuritySummary {
  const exposures = exposureViews(snap);
  const devices = securityDevices(snap).map((d) => deviceSecurity(snap, d, exposures));
  const scored = devices.filter((x) => x.score);
  const issues = new Map(snap.vlans.map((v) => [v.id, vlanIssues(snap, v)]));
  return {
    site: siteScore(
      scored.map((x) => x.score!.score),
      [...issues.entries()].flatMap(([id, list]) => {
        const v = snap.vlan.get(id)!;
        return list.map((r) => ({ ...r, text: `${vlanLabel(v)}: ${r.text}` }));
      }),
    ),
    devices: devices
      .map((x) => ({
        deviceId: x.deviceId,
        name: x.name,
        type: x.type,
        score: x.score,
        todo: x.checks.filter((c) => c.status === 'todo').length,
        fail: x.checks.filter((c) => c.status === 'fail').length,
      }))
      .sort((a, b) => (a.score?.score ?? 101) - (b.score?.score ?? 101) || a.name.localeCompare(b.name)),
    vlans: snap.vlans
      .slice()
      .sort((a, b) => a.vid - b.vid)
      .map((v) => {
        const members = scored.filter((x) => x.vlans.some((m) => m.id === v.id));
        return {
          id: v.id,
          vid: v.vid,
          name: v.name,
          role: v.role,
          deviceCount: members.length,
          score: vlanScore({ deviceScores: members.map((x) => x.score!.score), issues: issues.get(v.id)! }),
        };
      }),
  };
}

// ---------------------------------------------------------------- access paths

/** The device that routes for a VLAN: its subnet's gateway address, else the first firewall/router. */
export function gatewayName(snap: SiteSnapshot, vlanId: string): string {
  const sub = snap.subnets.find((x) => x.vlanId === vlanId && x.gateway);
  const ip = sub ? snap.ips.find((i) => i.address === sub.gateway && i.deviceId) : undefined;
  const gw =
    (ip?.deviceId ? snap.device.get(ip.deviceId) : undefined) ??
    snap.devices.find((d) => d.type === 'firewall' && d.status === 'active') ??
    snap.devices.find((d) => d.type === 'router' && d.status === 'active');
  return gw?.name ?? 'the router';
}

const devicesOn = (snap: SiteSnapshot, vlanId: string, except: string) =>
  securityDevices(snap)
    .filter((d) => d.id !== except && deviceVlans(snap, d.id).some((v) => v.id === vlanId))
    .map((d) => ({ id: d.id, name: d.name }))
    .sort((a, b) => a.name.localeCompare(b.name));

const REACH_ORDER = { yes: 0, some: 1, no: 2 } as const;

/** "Who can reach X?": every VLAN, device and internet path to a device, with the rule behind it. */
export function accessPaths(
  snap: SiteSnapshot,
  deviceId: string,
  query: { port: number; protocol: L4 } | null,
): AccessPathsView | null {
  const target = snap.device.get(deviceId);
  if (!target) return null;
  const access = effectiveAccess(snap, deviceId)!;
  const own = vlanRefs(snap, deviceId);
  const ownIds = new Set(own.map((v) => v.id));
  const sources: AccessPathSource[] = [];
  const notes = [...access.notes];

  // Internet: only through exposure entries (NAT blocks the rest).
  for (const e of snap.exposures) {
    if (!e.enabled || exposureDeviceId(snap, e) !== deviceId || e.kind === 'upnp') continue;
    const view = exposureView(snap, e);
    const all = e.kind === 'dmz' || (e.kind === 'tunnel' && !e.targetPort);
    const ports = all
      ? []
      : exposurePortSpecs(e.targetPort ?? e.externalPort, e.protocol as ExposureProtocol);
    const action = all ? 'allow' : 'limited';
    sources.push({
      kind: 'internet',
      id: e.id,
      label: 'Internet',
      role: null,
      action,
      reaches: reachesPort(action, ports, query),
      ports,
      rule: { source: 'exposure', label: view.label, href: '/security/exposure' },
      hops: [
        'Internet',
        `${gatewayName(snap, own[0]?.id ?? '')} (${view.label.split(' → ')[0]})`,
        target.name,
      ],
      devices: [],
    });
  }
  const upnp = snap.exposures.find((e) => e.enabled && e.kind === 'upnp');
  if (upnp)
    notes.push(
      `UPnP is on (${snap.device.get(upnp.targetDeviceId ?? '')?.name ?? 'router'}): any device may open its own ports to the internet without an entry here.`,
    );

  // VLANs and devices, from the device's inbound access (matrix, defaults, its own exceptions).
  for (const r of access.inbound) {
    if (r.peer.type === 'vlan') {
      const v = snap.vlan.get(r.peer.id);
      if (!v) continue;
      const same = ownIds.has(v.id);
      const devices = devicesOn(snap, v.id, deviceId);
      if (same && !devices.length) continue;
      const rule =
        r.source === 'exception'
          ? {
              source: 'exception' as const,
              label: `Exception on ${target.name}`,
              href: `/inventory/devices/${deviceId}`,
            }
          : same && r.source === 'default'
            ? {
                source: 'same-vlan' as const,
                label: 'Same VLAN (switched, no firewall in between)',
                href: null,
              }
            : {
                source: r.source === 'matrix' ? ('matrix' as const) : ('default' as const),
                label:
                  r.source === 'matrix'
                    ? `${vlanLabel(v)} → ${own.map(vlanLabel).join(', ')}: ${r.action}${r.ports.length ? ` ${r.ports.join(' ')}` : ''}`
                    : 'Default: VLANs are kept apart',
                href: MATRIX_URL,
              };
      sources.push({
        kind: 'vlan',
        id: v.id,
        label: vlanLabel(v),
        role: v.role,
        action: r.action,
        reaches: reachesPort(r.action, r.ports, query),
        ports: r.ports,
        rule,
        hops: same
          ? [vlanLabel(v), 'same VLAN', target.name]
          : [
              vlanLabel(v),
              `${gatewayName(snap, v.id)} (gateway)`,
              own.map(vlanLabel).join(', ') || '?',
              target.name,
            ],
        devices,
      });
    } else if (r.peer.type === 'device') {
      const d = snap.device.get(r.peer.id);
      if (!d) continue;
      sources.push({
        kind: 'device',
        id: d.id,
        label: d.name,
        role: vlanRefs(snap, d.id)[0]?.role ?? null,
        action: r.action,
        reaches: reachesPort(r.action, r.ports, query),
        ports: r.ports,
        rule: {
          source: 'exception',
          label: `Exception on ${target.name}`,
          href: `/inventory/devices/${deviceId}`,
        },
        hops: [d.name, gatewayName(snap, vlanRefs(snap, d.id)[0]?.id ?? ''), target.name],
        devices: [{ id: d.id, name: d.name }],
      });
    }
  }

  // Other devices' outbound exceptions that point at this device or its VLANs.
  for (const e of snap.exceptions) {
    if (e.direction !== 'outbound' || e.deviceId === deviceId) continue;
    const hit =
      (e.targetType === 'device' && e.target === deviceId) ||
      (e.targetType === 'vlan' && !!e.target && ownIds.has(e.target));
    if (!hit) continue;
    const d = e.deviceId ? snap.device.get(e.deviceId) : undefined;
    if (!d || sources.some((x) => x.kind === 'device' && x.id === d.id)) continue;
    const ports = (e.ports as string[]) ?? [];
    const action = e.action === 'deny' ? 'deny' : ports.length ? 'limited' : 'allow';
    sources.push({
      kind: 'device',
      id: d.id,
      label: d.name,
      role: vlanRefs(snap, d.id)[0]?.role ?? null,
      action,
      reaches: reachesPort(action, ports, query),
      ports,
      rule: { source: 'exception', label: `Exception on ${d.name}`, href: `/inventory/devices/${d.id}` },
      hops: [d.name, gatewayName(snap, vlanRefs(snap, d.id)[0]?.id ?? ''), target.name],
      devices: [{ id: d.id, name: d.name }],
    });
  }

  sources.sort(
    (a, b) =>
      REACH_ORDER[a.reaches] - REACH_ORDER[b.reaches] ||
      (a.kind === 'internet' ? -1 : b.kind === 'internet' ? 1 : 0) ||
      a.label.localeCompare(b.label, undefined, { numeric: true }),
  );
  const reaching = sources.filter((x) => x.reaches !== 'no');
  notes.push("Firewalls on the devices themselves aren't modelled: this is what the network allows.");
  return {
    target: {
      id: target.id,
      name: target.name,
      type: target.type,
      vlans: own,
      services: snap.services
        .filter((x) => x.hostDeviceId === deviceId)
        .map((x) => ({
          id: x.id,
          name: x.name,
          ports: (x.ports ?? []).map((p) => `${p.port}/${p.protocol}`),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    },
    query,
    sources,
    summary: {
      vlans: reaching.filter((x) => x.kind === 'vlan').length,
      devices: new Set(reaching.flatMap((x) => x.devices.map((d) => d.id))).size,
      internet: reaching.some((x) => x.kind === 'internet'),
    },
    notes,
  };
}

// ---------------------------------------------------------------- compliance

export interface ComplianceInputs {
  findings: LintFinding[];
  /** Unknown MACs waiting for a decision (not in the inventory, not approved). */
  pendingMacs: number;
  /** Status/notes rows on built-in controls, by control key. */
  overrides: Map<string, { status: string; notes: string | null }>;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function checkRollup(summary: DeviceSecurity[], key: string): { status: ControlStatus; evidence: string } {
  const rows = summary.flatMap((d) => d.checks.filter((c) => c.key === key).map((c) => ({ d, c })));
  const status = aggregateStatus(rows.map((x) => x.c.status));
  const judged = rows.filter((x) => x.c.status !== 'na');
  if (!judged.length) return { status, evidence: 'No device this applies to.' };
  const pass = judged.filter((x) => x.c.status === 'pass').length;
  const fail = judged.filter((x) => x.c.status === 'fail').map((x) => x.d.name);
  const todo = judged.filter((x) => x.c.status === 'todo').length;
  const parts = [`${pass} of ${judged.length} devices done`];
  if (fail.length)
    parts.push(
      `not done on ${fail.slice(0, 4).join(', ')}${fail.length > 4 ? ` and ${fail.length - 4} more` : ''}`,
    );
  if (todo) parts.push(`${plural(todo, 'device')} not checked`);
  return { status, evidence: parts.join('; ') + '.' };
}

function evaluateControl(
  snap: SiteSnapshot,
  key: string,
  devices: DeviceSecurity[],
  inputs: ComplianceInputs,
): { status: ControlStatus; evidence: string } | null {
  const active = securityDevices(snap).filter((d) => d.status === 'active');
  const untrusted = snap.vlans.filter((v) => isUntrusted(v.role));
  switch (key) {
    case 'HB-1': {
      if (!active.length) return { status: 'na', evidence: 'No active devices.' };
      const ok = active.filter(
        (d) =>
          (d.roomId || d.rackId) &&
          (d.macs.length ||
            (snap.ifacesByDevice.get(d.id) ?? []).some((i) => i.mac) ||
            (snap.ipsByDevice.get(d.id) ?? []).length),
      ).length;
      return {
        status: shareStatus(ok / active.length),
        evidence: `${ok} of ${active.length} active devices have a location and a MAC or IP.`,
      };
    }
    case 'HB-2':
      if (!snap.security.macAllowlist) return { status: 'fail', evidence: 'MAC allowlist mode is off.' };
      return inputs.pendingMacs
        ? {
            status: 'partial',
            evidence: `On; ${plural(inputs.pendingMacs, 'unknown device')} waiting for a decision.`,
          }
        : { status: 'pass', evidence: 'On, and every device seen is known or approved.' };
    case 'HB-3': {
      if (!untrusted.length) return { status: 'fail', evidence: 'No IoT, camera, guest or DMZ VLAN.' };
      const bad = untrusted.flatMap((u) =>
        snap.vlans
          .filter((t) => isSensitive(t.role) && policyBetween(snap, u.id, t.id).action === 'allow')
          .map((t) => `${u.name} → ${t.name}`),
      );
      return bad.length
        ? { status: 'fail', evidence: `Fully allowed: ${bad.join(', ')}.` }
        : {
            status: 'pass',
            evidence: `${untrusted.map((v) => v.name).join(', ')} can't open connections into Management, Trusted or Servers.`,
          };
    }
    case 'HB-4': {
      const guests = snap.vlans.filter((v) => v.role === 'guest');
      if (!guests.length) return { status: 'na', evidence: 'No guest VLAN.' };
      const bad = guests.flatMap((g) =>
        snap.vlans
          .filter((t) => t.id !== g.id && policyBetween(snap, g.id, t.id).action === 'allow')
          .map((t) => `${g.name} → ${t.name}`),
      );
      return bad.length
        ? { status: 'fail', evidence: `Fully allowed: ${bad.join(', ')}.` }
        : {
            status: 'pass',
            evidence: `${guests.map((v) => v.name).join(', ')}: denied or limited towards every other VLAN.`,
          };
    }
    case 'HB-5': {
      const live = exposureViews(snap).filter((e) => e.enabled);
      if (!live.length) return { status: 'pass', evidence: 'Nothing is open to the internet.' };
      const good = live.filter((e) => e.state === 'ok' || e.state === 'due').length;
      const bad = live.filter((e) => e.state === 'overdue' || e.state === 'incomplete').map((e) => e.label);
      return {
        status: good === live.length ? 'pass' : good ? 'partial' : 'fail',
        evidence: `${good} of ${live.length} entries owned and reviewed${bad.length ? `; needs attention: ${bad.join(', ')}` : ''}.`,
      };
    }
    case 'HB-6':
      return checkRollup(devices, 'default_password');
    case 'HB-7':
      return checkRollup(devices, 'admin_not_from_untrusted');
    case 'HB-8':
      return checkRollup(devices, 'firmware_current');
    case 'HB-11':
      return checkRollup(devices, 'credential_ref');
    case 'HB-9': {
      const certs = certificateViews(snap);
      if (!certs.length) return { status: 'na', evidence: 'No certificates tracked.' };
      const expired = certs.filter((c) => c.state === 'expired').map((c) => c.commonName);
      return expired.length
        ? { status: 'fail', evidence: `Expired: ${expired.join(', ')}.` }
        : { status: 'pass', evidence: `${plural(certs.length, 'certificate')}, none expired.` };
    }
    case 'HB-10': {
      if (!snap.ssids.length) return { status: 'na', evidence: 'No Wi-Fi networks.' };
      const open = snap.ssids.filter((x) => x.security === 'open').map((x) => x.name);
      return open.length
        ? { status: 'fail', evidence: `Open: ${open.join(', ')}.` }
        : { status: 'pass', evidence: `${plural(snap.ssids.length, 'network')}, all encrypted.` };
    }
    case 'HB-12': {
      const f = inputs.findings.filter((x) => x.ruleId === 'power.no-ups' && !x.suppressed);
      return f.length
        ? {
            status: 'fail',
            evidence: `Without a battery: ${f.map((x) => x.entity?.label ?? '?').join(', ')}.`,
          }
        : { status: 'pass', evidence: 'Every critical or core device has a UPS behind it.' };
    }
    case 'HB-13': {
      const past = active.filter((d) => d.eolDate && d.eolDate < snap.today).map((d) => d.name);
      return past.length
        ? { status: 'fail', evidence: `Past end of life: ${past.join(', ')}.` }
        : { status: 'pass', evidence: 'No active device is past its end-of-life date.' };
    }
    default:
      return null;
  }
}

export function baselineControls(snap: SiteSnapshot, inputs: ComplianceInputs): ControlResult[] {
  const devices = securityDevices(snap).map((d) => deviceSecurity(snap, d));
  return HOME_BASELINE.map((c): ControlResult => {
    const o = inputs.overrides.get(c.key);
    const auto = c.auto ? evaluateControl(snap, c.key, devices, inputs) : null;
    return {
      framework: BASELINE_FRAMEWORK,
      key: c.key,
      title: c.title,
      description: c.description,
      status: auto?.status ?? (o?.status as ControlStatus | undefined) ?? 'todo',
      auto: !!auto,
      evidence: auto?.evidence ?? null,
      href: c.href,
      notes: o?.notes ?? null,
      custom: false,
      id: null,
    };
  });
}
