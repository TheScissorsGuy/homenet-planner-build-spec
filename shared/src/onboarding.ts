/**
 * New-device checklist: when a device turns up (approved from discovery, or created from an
 * integration such as Home Assistant), walk through a few questions — which VLAN, a fixed address
 * or not, cloud or local, default password changed, firmware current — and turn each answer into a
 * plan change that is previewed and then applied by someone with edit rights, like integration
 * proposals. Pure: the server builds the input from a snapshot and applies the picked changes.
 */
import { z } from 'zod';
import type { DeviceType, VlanRole } from './enums.js';
import {
  cidrContains,
  compareIps,
  isReservedInCidr,
  nextFreeIp,
  normalizeIp,
  rangeContains,
} from './ipam.js';
import { checksFor } from './security.js';
import { mayHoldSecret } from './handover.js';

export const ONBOARDING_STEPS = ['vlan', 'address', 'cloud', 'password', 'firmware'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const ONBOARDING_STEP_LABELS: Record<OnboardingStep, string> = {
  vlan: 'Which VLAN',
  address: 'Fixed address or not',
  cloud: 'Cloud or local',
  password: 'Default password changed',
  firmware: 'Firmware up to date',
};

export const ONBOARDING_SOURCES = ['discovery', 'integration', 'manual'] as const;
export type OnboardingSource = (typeof ONBOARDING_SOURCES)[number];

/** Stored on the device while its checklist is open; cleared when every step that applies is done. */
export interface DeviceOnboarding {
  source: OnboardingSource;
  /** Where it came from, e.g. "Discovery on pi-hole" or "Home Assistant". */
  label: string | null;
  since: string;
  done: OnboardingStep[];
}

export const ADDRESS_CHOICES = ['dhcp', 'reservation', 'static'] as const;
export type AddressChoice = (typeof ADDRESS_CHOICES)[number];
export const ADDRESS_CHOICE_LABELS: Record<AddressChoice, string> = {
  dhcp: 'No: an address from DHCP',
  reservation: 'Yes: a DHCP reservation',
  static: 'Yes: set on the device (static)',
};

export const CLOUD_CHOICES = ['local', 'optional', 'cloud'] as const;
export type CloudChoice = (typeof CLOUD_CHOICES)[number];
export const CLOUD_CHOICE_LABELS: Record<CloudChoice, string> = {
  local: 'Local only: works without the internet',
  optional: 'Works locally, cloud for extras',
  cloud: 'Needs the vendor cloud',
};

const optStr = (max: number) => z.string().trim().max(max).nullish();

/** Unanswered (missing or null) means "no change and not done yet". */
export const zOnboardingAnswers = z.object({
  vlanId: z.string().min(1).max(64).nullish(),
  address: z.enum(ADDRESS_CHOICES).nullish(),
  /** A fixed address to use instead of the suggested one. */
  ip: optStr(64),
  cloud: z.enum(CLOUD_CHOICES).nullish(),
  passwordChanged: z.boolean().nullish(),
  /** Where the new login is kept (a password manager entry), never the password. */
  credentialRef: optStr(200).refine((v) => !v || !mayHoldSecret(v), {
    message: 'Say where the login is kept, not the password itself',
  }),
  firmwareCurrent: optStr(80),
  firmwareLatest: optStr(80),
});
export type OnboardingAnswers = z.infer<typeof zOnboardingAnswers>;

export const zOnboardingApply = z.object({
  answers: zOnboardingAnswers,
  changeIds: z.array(z.string().min(1).max(40)).max(10),
});

export interface OnboardingInput {
  device: {
    id: string;
    name: string;
    type: DeviceType | string;
    firmware: string | null;
    credentialRef: string | null;
    onboarding: DeviceOnboarding | null;
  };
  iot: { protocol: string; cloudDependency: string; localControl: boolean } | null;
  /** The device's own addresses. */
  ips: Array<{ id: string; address: string; kind: string; subnetId: string | null }>;
  vlans: Array<{ id: string; vid: number; name: string; role: VlanRole | string }>;
  subnets: Array<{ id: string; cidr: string; vlanId: string | null; gateway: string | null }>;
  ranges: Array<{ subnetId: string; start: string; end: string }>;
  /** Every address assigned on the site. */
  usedIps: string[];
  /** The device's hardening answers. */
  hardening: Array<{ checkKey: string; status: string }>;
  firmwareLatest: string | null;
}

export type OnboardingOp =
  | { kind: 'ip.remove'; ipId: string; address: string }
  | { kind: 'ip.add'; address: string; ipKind: 'static' | 'reservation'; subnetId: string }
  | { kind: 'ip.kind'; ipId: string; ipKind: 'static' | 'reservation' | 'dynamic' }
  | {
      kind: 'iot.cloud';
      cloudDependency: 'none' | 'optional' | 'required';
      localControl: boolean;
      protocol: string | null;
    }
  | { kind: 'hardening'; checkKey: string; status: 'pass' | 'fail' }
  | { kind: 'device.set'; set: { credentialRef?: string | null; firmware?: string | null } }
  | { kind: 'firmware.latest'; latest: string | null };

export interface OnboardingChange {
  id: string;
  /** The steps this change completes. */
  steps: OnboardingStep[];
  title: string;
  /** Plain-English lines saying what changes in the plan; empty when the plan already matches. */
  details: string[];
  ops: OnboardingOp[];
  /** Set when the answer can't be applied as given. */
  error?: string;
}

export interface OnboardingStepView {
  step: OnboardingStep;
  label: string;
  done: boolean;
  /** What the plan says now, in a few words. */
  now: string;
}

export interface OnboardingView {
  deviceId: string;
  name: string;
  type: string;
  onboarding: DeviceOnboarding | null;
  steps: OnboardingStepView[];
  suggested: OnboardingAnswers;
  vlans: Array<{ id: string; vid: number; name: string; role: string; cidr: string | null }>;
}

// ============================================================================== which steps

/** Radio protocols: the device has no IP of its own, it talks through a hub. */
const RADIO_ONLY = new Set(['zigbee', 'zwave', 'thread', 'ble', 'rf433']);
const PASSIVE = new Set(['patch_panel', 'wall_plate', 'keystone']);
const CLOUDY = new Set(['iot_device', 'iot_hub', 'camera', 'nvr', 'tv', 'printer']);

const usesIp = (i: OnboardingInput) =>
  !PASSIVE.has(i.device.type) && (i.ips.length > 0 || !i.iot || !RADIO_ONLY.has(i.iot.protocol));

/** The steps that apply to this device, in checklist order. */
export function onboardingSteps(i: OnboardingInput): OnboardingStep[] {
  const out: OnboardingStep[] = [];
  if (usesIp(i)) out.push('vlan', 'address');
  if (i.iot || CLOUDY.has(i.device.type)) out.push('cloud');
  const checks = checksFor(i.device.type).map((c) => c.key);
  if (checks.includes('default_password')) out.push('password');
  if (!PASSIVE.has(i.device.type)) out.push('firmware');
  return out;
}

// ============================================================================== current state

const vlanLabel = (v: { vid: number; name: string }) => `${v.name} (VLAN ${v.vid})`;

/** The VLAN the device is on now: the first of its addresses that sits in a VLAN's subnet. */
function currentVlanId(i: OnboardingInput): string | null {
  for (const ip of i.ips) {
    const sub =
      i.subnets.find((s) => s.id === ip.subnetId) ?? i.subnets.find((s) => cidrContains(s.cidr, ip.address));
    if (sub?.vlanId) return sub.vlanId;
  }
  return null;
}

const cloudOf = (iot: OnboardingInput['iot']): CloudChoice | null =>
  !iot
    ? null
    : iot.cloudDependency === 'required'
      ? 'cloud'
      : iot.cloudDependency === 'optional'
        ? 'optional'
        : 'local';

const checkStatus = (i: OnboardingInput, key: string) =>
  i.hardening.find((h) => h.checkKey === key)?.status ?? 'todo';

const ROLE_FOR: Array<[readonly string[], VlanRole[]]> = [
  [
    ['camera', 'nvr'],
    ['cameras', 'iot_isolated', 'iot'],
  ],
  [
    ['iot_device', 'iot_hub', 'tv', 'printer'],
    ['iot', 'iot_isolated'],
  ],
  [
    ['server', 'nas', 'hypervisor', 'sbc', 'mini_pc'],
    ['servers', 'trusted'],
  ],
  [
    ['router', 'firewall', 'switch', 'access_point', 'ups', 'pdu', 'modem', 'ont'],
    ['management', 'trusted'],
  ],
  [['desktop', 'laptop', 'phone', 'tablet'], ['trusted']],
];

const FIXED = new Set([
  'router',
  'firewall',
  'switch',
  'access_point',
  'server',
  'nas',
  'hypervisor',
  'sbc',
  'mini_pc',
  'printer',
  'camera',
  'nvr',
  'iot_hub',
  'ups',
  'pdu',
]);

/** Sensible answers to start from: the VLAN its kind belongs on, a reservation for anything others connect to. */
export function onboardingSuggest(i: OnboardingInput): OnboardingAnswers {
  const steps = new Set(onboardingSteps(i));
  const roles = ROLE_FOR.find(([types]) => types.includes(i.device.type))?.[1] ?? [];
  const byRole = roles.map((r) => i.vlans.find((v) => v.role === r)).find(Boolean);
  const current = currentVlanId(i);
  const fixedNow = i.ips.find((ip) => ip.kind !== 'dynamic');
  return {
    vlanId: steps.has('vlan') ? (byRole?.id ?? current ?? null) : null,
    address: !steps.has('address')
      ? null
      : fixedNow
        ? (fixedNow.kind as AddressChoice)
        : FIXED.has(i.device.type)
          ? 'reservation'
          : 'dhcp',
    ip: null,
    cloud: steps.has('cloud') ? (cloudOf(i.iot) ?? 'local') : null,
    passwordChanged: steps.has('password') ? checkStatus(i, 'default_password') === 'pass' || null : null,
    credentialRef: i.device.credentialRef,
    firmwareCurrent: i.device.firmware,
    firmwareLatest: i.firmwareLatest,
  };
}

export function onboardingView(i: OnboardingInput): OnboardingView {
  const done = new Set(i.device.onboarding?.done ?? []);
  const cur = currentVlanId(i);
  const vlan = i.vlans.find((v) => v.id === cur);
  const now: Record<OnboardingStep, string> = {
    vlan: vlan ? vlanLabel(vlan) : i.ips.length ? 'No VLAN' : 'No address yet',
    address: i.ips.length ? i.ips.map((ip) => `${ip.address} (${ip.kind})`).join(', ') : 'None',
    cloud: i.iot ? CLOUD_CHOICE_LABELS[cloudOf(i.iot)!] : 'Not recorded',
    password:
      { pass: 'Changed', fail: 'Not changed yet', na: 'Not applicable', todo: 'Not checked' }[
        checkStatus(i, 'default_password')
      ] ?? 'Not checked',
    firmware: i.device.firmware
      ? `${i.device.firmware}${i.firmwareLatest ? (i.firmwareLatest === i.device.firmware ? ' (newest)' : ` (newest ${i.firmwareLatest})`) : ''}`
      : 'Not recorded',
  };
  return {
    deviceId: i.device.id,
    name: i.device.name,
    type: i.device.type,
    onboarding: i.device.onboarding,
    steps: onboardingSteps(i).map((step) => ({
      step,
      label: ONBOARDING_STEP_LABELS[step],
      done: done.has(step),
      now: now[step],
    })),
    suggested: onboardingSuggest(i),
    vlans: i.vlans
      .slice()
      .sort((a, b) => a.vid - b.vid)
      .map((v) => ({
        id: v.id,
        vid: v.vid,
        name: v.name,
        role: v.role,
        cidr: i.subnets.find((s) => s.vlanId === v.id)?.cidr ?? null,
      })),
  };
}

// ============================================================================== changes

/** A fixed address in `subnet`: the one asked for if it fits, else the next free one outside the DHCP pools. */
function pickFixed(
  i: OnboardingInput,
  subnet: OnboardingInput['subnets'][number],
  asked: string | null | undefined,
): { address: string } | { error: string } {
  const own = new Set(i.ips.map((ip) => ip.address));
  const used = i.usedIps.filter((a) => !own.has(a));
  const pools = i.ranges.filter((r) => r.subnetId === subnet.id);
  if (asked) {
    const a = normalizeIp(asked);
    if (!a) return { error: `${asked} isn't an IP address` };
    if (!cidrContains(subnet.cidr, a)) return { error: `${a} is outside ${subnet.cidr}` };
    if (isReservedInCidr(subnet.cidr, a)) return { error: `${a} is the network or broadcast address` };
    if (a === subnet.gateway) return { error: `${a} is the gateway` };
    if (used.includes(a)) return { error: `${a} is already assigned` };
    if (pools.some((r) => rangeContains(r, a))) return { error: `${a} is inside the DHCP pool` };
    return { address: a };
  }
  const next = nextFreeIp(subnet.cidr, [...used, ...(subnet.gateway ? [subnet.gateway] : [])], pools);
  return next ? { address: next } : { error: `${subnet.cidr} has no free address outside the DHCP pool` };
}

const IP_KIND_WORD: Record<string, string> = {
  reservation: 'a DHCP reservation',
  static: 'static',
  dynamic: 'DHCP',
};

/** The network part: VLAN and address together, because moving VLAN means a new address. */
function networkChanges(
  i: OnboardingInput,
  a: OnboardingAnswers,
  steps: Set<OnboardingStep>,
): OnboardingChange[] {
  const out: OnboardingChange[] = [];
  const cur = currentVlanId(i);
  const target = a.vlanId ?? null;
  const choice = a.address ?? null;
  const subnetOfVlan = (id: string) =>
    i.subnets
      .filter((s) => s.vlanId === id && !s.cidr.includes(':'))
      .sort((x, y) => compareIps(x.cidr.split('/')[0]!, y.cidr.split('/')[0]!))[0] ??
    i.subnets.find((s) => s.vlanId === id);

  // A move to another VLAN: drop the old addresses, add a fixed one in the new subnet if asked for.
  if (steps.has('vlan') && target && target !== cur) {
    const v = i.vlans.find((x) => x.id === target);
    if (!v)
      return [
        {
          id: 'vlan',
          steps: ['vlan'],
          title: 'Which VLAN',
          details: [],
          ops: [],
          error: 'That VLAN is gone',
        },
      ];
    const sub = subnetOfVlan(target);
    const ops: OnboardingOp[] = i.ips.map((ip) => ({ kind: 'ip.remove', ipId: ip.id, address: ip.address }));
    const details = i.ips.map((ip) => `Release ${ip.address}`);
    const done: OnboardingStep[] = ['vlan'];
    let error: string | undefined;
    if (choice && choice !== 'dhcp' && steps.has('address')) {
      if (!sub) error = `${vlanLabel(v)} has no subnet to take an address from`;
      else {
        const pick = pickFixed(i, sub, a.ip);
        if ('error' in pick) error = pick.error;
        else {
          ops.push({ kind: 'ip.add', address: pick.address, ipKind: choice, subnetId: sub.id });
          details.push(`Give it ${pick.address} on ${sub.cidr} as ${IP_KIND_WORD[choice]}`);
        }
      }
      done.push('address');
    } else if (choice === 'dhcp' && steps.has('address')) {
      details.push(`It gets a new address from DHCP on ${sub?.cidr ?? vlanLabel(v)}`);
      done.push('address');
    }
    details.push('Connect it to an SSID or switch port on this VLAN');
    out.push({
      id: 'vlan',
      steps: done,
      title: `Move to ${vlanLabel(v)}`,
      details,
      ops,
      ...(error ? { error } : {}),
    });
    return out;
  }

  if (steps.has('vlan') && target) {
    const v = i.vlans.find((x) => x.id === target)!;
    out.push({ id: 'vlan', steps: ['vlan'], title: `Keep on ${vlanLabel(v)}`, details: [], ops: [] });
  }

  if (!steps.has('address') || !choice) return out;
  const dyn = i.ips.filter((ip) => ip.kind === 'dynamic');
  const fixed = i.ips.filter((ip) => ip.kind !== 'dynamic');
  if (choice === 'dhcp') {
    out.push(
      fixed.length
        ? {
            id: 'address',
            steps: ['address'],
            title: 'Use DHCP',
            details: fixed.map((ip) => `${ip.address} becomes a DHCP address`),
            ops: fixed.map((ip) => ({ kind: 'ip.kind', ipId: ip.id, ipKind: 'dynamic' })),
          }
        : { id: 'address', steps: ['address'], title: 'Keep using DHCP', details: [], ops: [] },
    );
    return out;
  }
  // A fixed address: keep one it already has, else turn its DHCP address into one (outside the pool).
  const keep = fixed[0];
  if (keep && !a.ip) {
    out.push(
      keep.kind === choice
        ? { id: 'address', steps: ['address'], title: `Keep ${keep.address}`, details: [], ops: [] }
        : {
            id: 'address',
            steps: ['address'],
            title: `Make ${keep.address} ${IP_KIND_WORD[choice]}`,
            details: [`${keep.address} becomes ${IP_KIND_WORD[choice]}`],
            ops: [{ kind: 'ip.kind', ipId: keep.id, ipKind: choice }],
          },
    );
    return out;
  }
  const subId =
    dyn[0]?.subnetId ??
    keep?.subnetId ??
    (cur ? subnetOfVlan(cur)?.id : null) ??
    (target ? subnetOfVlan(target)?.id : null);
  const sub = i.subnets.find((s) => s.id === subId);
  if (!sub) {
    out.push({
      id: 'address',
      steps: ['address'],
      title: 'Fixed address',
      details: [],
      ops: [],
      error: 'Pick a VLAN with a subnet first',
    });
    return out;
  }
  const lease = dyn.find((ip) => cidrContains(sub.cidr, ip.address));
  const pools = i.ranges.filter((r) => r.subnetId === sub.id);
  const reuse =
    !a.ip && lease && !pools.some((r) => rangeContains(r, lease.address)) && lease.address !== sub.gateway;
  if (reuse) {
    out.push({
      id: 'address',
      steps: ['address'],
      title: `Make ${lease.address} ${IP_KIND_WORD[choice]}`,
      details: [`${lease.address} becomes ${IP_KIND_WORD[choice]}`],
      ops: [{ kind: 'ip.kind', ipId: lease.id, ipKind: choice }],
    });
    return out;
  }
  const pick = pickFixed(i, sub, a.ip);
  if ('error' in pick) {
    out.push({
      id: 'address',
      steps: ['address'],
      title: 'Fixed address',
      details: [],
      ops: [],
      error: pick.error,
    });
    return out;
  }
  const replaced = [...dyn, ...fixed].filter((ip) => cidrContains(sub.cidr, ip.address));
  out.push({
    id: 'address',
    steps: ['address'],
    title: `Give it ${pick.address}`,
    details: [
      ...replaced.map(
        (ip) =>
          `Release ${ip.address}${pools.some((r) => rangeContains(r, ip.address)) ? ' (in the DHCP pool)' : ''}`,
      ),
      `${pick.address} on ${sub.cidr} as ${IP_KIND_WORD[choice]}`,
    ],
    ops: [
      ...replaced.map((ip): OnboardingOp => ({ kind: 'ip.remove', ipId: ip.id, address: ip.address })),
      { kind: 'ip.add', address: pick.address, ipKind: choice, subnetId: sub.id },
    ],
  });
  return out;
}

/**
 * The plan changes the answers make, one per step (VLAN and address merge when the VLAN moves).
 * An answer that matches the plan still yields a change with no ops: applying it ticks the step.
 */
export function onboardingChanges(i: OnboardingInput, a: OnboardingAnswers): OnboardingChange[] {
  const steps = new Set(onboardingSteps(i));
  const out = networkChanges(i, a, steps);

  if (steps.has('cloud') && a.cloud) {
    const dep = a.cloud === 'cloud' ? 'required' : a.cloud === 'optional' ? 'optional' : 'none';
    const same = i.iot && cloudOf(i.iot) === a.cloud;
    out.push({
      id: 'cloud',
      steps: ['cloud'],
      title: CLOUD_CHOICE_LABELS[a.cloud],
      details: same
        ? []
        : [
            `Record cloud dependency as "${dep}" and local control as ${a.cloud === 'cloud' ? 'no' : 'yes'}`,
            ...(a.cloud === 'cloud' ? ['It needs internet access from its VLAN'] : []),
          ],
      ops: same
        ? []
        : [
            {
              kind: 'iot.cloud',
              cloudDependency: dep,
              localControl: a.cloud !== 'cloud',
              protocol: i.iot ? null : i.device.type === 'iot_device' ? 'wifi' : 'ethernet',
            },
          ],
    });
  }

  if (steps.has('password') && a.passwordChanged != null) {
    const status = a.passwordChanged ? 'pass' : 'fail';
    const ops: OnboardingOp[] = [];
    const details: string[] = [];
    if (checkStatus(i, 'default_password') !== status) {
      ops.push({ kind: 'hardening', checkKey: 'default_password', status });
      details.push(
        a.passwordChanged
          ? 'Hardening: default password changed'
          : 'Hardening: default password still to change',
      );
    }
    const ref = a.credentialRef?.trim() || null;
    if (ref && ref !== i.device.credentialRef) {
      ops.push({ kind: 'device.set', set: { credentialRef: ref } });
      details.push(`Login kept in: ${ref}`);
    }
    out.push({
      id: 'password',
      steps: a.passwordChanged ? ['password'] : [],
      title: a.passwordChanged ? 'Default password changed' : 'Default password not changed yet',
      details,
      ops,
    });
  }

  if (steps.has('firmware') && (a.firmwareCurrent || a.firmwareLatest)) {
    const cur = a.firmwareCurrent?.trim() || null;
    const latest = a.firmwareLatest?.trim() || null;
    const ops: OnboardingOp[] = [];
    const details: string[] = [];
    if (cur && cur !== i.device.firmware) {
      ops.push({ kind: 'device.set', set: { firmware: cur } });
      details.push(`Installed firmware: ${cur}`);
    }
    if (latest && latest !== i.firmwareLatest) {
      ops.push({ kind: 'firmware.latest', latest });
      details.push(`Newest on offer: ${latest}`);
    }
    const behind = !!cur && !!latest && cur !== latest;
    out.push({
      id: 'firmware',
      steps: behind ? [] : ['firmware'],
      title: behind
        ? `Firmware ${cur} is behind ${latest}: update it`
        : `Firmware ${cur ?? latest} is current`,
      details,
      ops,
    });
  }
  return out;
}

/** The checklist after `applied` steps: null once every step that applies is done. */
export function onboardingAfter(i: OnboardingInput, applied: OnboardingStep[]): DeviceOnboarding | null {
  const o = i.device.onboarding;
  if (!o) return null;
  const done = [...new Set([...o.done, ...applied])].filter((s): s is OnboardingStep =>
    (ONBOARDING_STEPS as readonly string[]).includes(s),
  );
  return onboardingSteps(i).every((s) => done.includes(s)) ? null : { ...o, done };
}
