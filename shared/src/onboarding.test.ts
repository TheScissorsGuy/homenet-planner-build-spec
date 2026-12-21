import { describe, expect, it } from 'vitest';
import {
  onboardingAfter,
  onboardingChanges,
  onboardingSteps,
  onboardingSuggest,
  onboardingView,
  zOnboardingAnswers,
  type OnboardingInput,
} from './onboarding.js';

const base = (
  over: Partial<OnboardingInput> = {},
  dev: Partial<OnboardingInput['device']> = {},
): OnboardingInput => ({
  device: {
    id: 'd1',
    name: 'smart-plug',
    type: 'iot_device',
    firmware: null,
    credentialRef: null,
    onboarding: { source: 'discovery', label: null, since: '2026-12-01', done: [] },
    ...dev,
  },
  iot: null,
  ips: [{ id: 'ip1', address: '10.0.10.150', kind: 'dynamic', subnetId: 'sT' }],
  vlans: [
    { id: 'vT', vid: 10, name: 'Trusted', role: 'trusted' },
    { id: 'vI', vid: 20, name: 'IoT', role: 'iot' },
    { id: 'vS', vid: 30, name: 'Servers', role: 'servers' },
  ],
  subnets: [
    { id: 'sT', cidr: '10.0.10.0/24', vlanId: 'vT', gateway: '10.0.10.1' },
    { id: 'sI', cidr: '10.0.20.0/24', vlanId: 'vI', gateway: '10.0.20.1' },
    { id: 'sS', cidr: '10.0.30.0/24', vlanId: 'vS', gateway: '10.0.30.1' },
  ],
  ranges: [
    { subnetId: 'sT', start: '10.0.10.100', end: '10.0.10.199' },
    { subnetId: 'sI', start: '10.0.20.100', end: '10.0.20.199' },
  ],
  usedIps: ['10.0.10.150', '10.0.20.2', '10.0.30.10', '10.0.30.11'],
  hardening: [],
  firmwareLatest: null,
  ...over,
});

describe('new-device checklist', () => {
  it('asks only what applies to the device', () => {
    expect(onboardingSteps(base())).toEqual(['vlan', 'address', 'cloud', 'firmware']);
    expect(onboardingSteps(base({}, { type: 'nas' }))).toEqual(['vlan', 'address', 'password', 'firmware']);
    expect(onboardingSteps(base({}, { type: 'laptop' }))).toEqual(['vlan', 'address', 'firmware']);
    // A Zigbee sensor has no address of its own.
    const zigbee = base({
      ips: [],
      iot: { protocol: 'zigbee', cloudDependency: 'none', localControl: true },
    });
    expect(onboardingSteps(zigbee)).toEqual(['cloud', 'firmware']);
  });

  it('suggests the VLAN its kind belongs on and a reservation for things others connect to', () => {
    expect(onboardingSuggest(base())).toMatchObject({ vlanId: 'vI', address: 'dhcp', cloud: 'local' });
    expect(onboardingSuggest(base({}, { type: 'nas' }))).toMatchObject({
      vlanId: 'vS',
      address: 'reservation',
      passwordChanged: null,
    });
    // No management VLAN in this plan: network gear falls back to Trusted.
    expect(onboardingSuggest(base({}, { type: 'switch' })).vlanId).toBe('vT');
  });

  it('moves a device to another VLAN with a fixed address outside the pool', () => {
    const [c] = onboardingChanges(base(), { vlanId: 'vI', address: 'reservation' });
    expect(c).toMatchObject({ id: 'vlan', steps: ['vlan', 'address'], title: 'Move to IoT (VLAN 20)' });
    expect(c!.ops).toEqual([
      { kind: 'ip.remove', ipId: 'ip1', address: '10.0.10.150' },
      { kind: 'ip.add', address: '10.0.20.3', ipKind: 'reservation', subnetId: 'sI' },
    ]);
    expect(c!.details).toContain('Connect it to an SSID or switch port on this VLAN');
  });

  it('moves to a VLAN on DHCP without inventing an address', () => {
    const [c] = onboardingChanges(base(), { vlanId: 'vI', address: 'dhcp' });
    expect(c!.ops).toEqual([{ kind: 'ip.remove', ipId: 'ip1', address: '10.0.10.150' }]);
    expect(c!.details).toContain('It gets a new address from DHCP on 10.0.20.0/24');
  });

  it('checks an address typed in', () => {
    const bad = (ip: string) => onboardingChanges(base(), { vlanId: 'vI', address: 'static', ip })[0]!.error;
    expect(bad('10.0.30.5')).toBe('10.0.30.5 is outside 10.0.20.0/24');
    expect(bad('10.0.20.2')).toBe('10.0.20.2 is already assigned');
    expect(bad('10.0.20.150')).toBe('10.0.20.150 is inside the DHCP pool');
    expect(bad('10.0.20.1')).toBe('10.0.20.1 is the gateway');
    expect(bad('nope')).toBe("nope isn't an IP address");
    expect(
      onboardingChanges(base(), { vlanId: 'vI', address: 'static', ip: '10.0.20.50' })[0]!.ops[1],
    ).toEqual({
      kind: 'ip.add',
      address: '10.0.20.50',
      ipKind: 'static',
      subnetId: 'sI',
    });
  });

  it('on the same VLAN, replaces a pool address with a fixed one, or keeps one outside the pool', () => {
    const [keep, addr] = onboardingChanges(base(), { vlanId: 'vT', address: 'reservation' });
    expect(keep).toMatchObject({ title: 'Keep on Trusted (VLAN 10)', ops: [] });
    expect(addr!.ops).toEqual([
      { kind: 'ip.remove', ipId: 'ip1', address: '10.0.10.150' },
      { kind: 'ip.add', address: '10.0.10.2', ipKind: 'reservation', subnetId: 'sT' },
    ]);
    expect(addr!.details[0]).toBe('Release 10.0.10.150 (in the DHCP pool)');

    const outside = base({ ips: [{ id: 'ip1', address: '10.0.10.40', kind: 'dynamic', subnetId: 'sT' }] });
    expect(onboardingChanges(outside, { address: 'reservation' })[0]).toMatchObject({
      title: 'Make 10.0.10.40 a DHCP reservation',
      ops: [{ kind: 'ip.kind', ipId: 'ip1', ipKind: 'reservation' }],
    });
    const fixed = base({ ips: [{ id: 'ip1', address: '10.0.10.40', kind: 'static', subnetId: 'sT' }] });
    expect(onboardingChanges(fixed, { address: 'dhcp' })[0]!.ops).toEqual([
      { kind: 'ip.kind', ipId: 'ip1', ipKind: 'dynamic' },
    ]);
    expect(onboardingChanges(fixed, { address: 'static' })[0]).toMatchObject({
      title: 'Keep 10.0.10.40',
      ops: [],
    });
  });

  it('records cloud, password and firmware answers, and ticks only what is finished', () => {
    const i = base({}, { type: 'camera' });
    const cs = onboardingChanges(i, {
      cloud: 'cloud',
      passwordChanged: true,
      credentialRef: 'Vaultwarden: camera',
      firmwareCurrent: '1.2',
      firmwareLatest: '1.3',
    });
    const by = new Map(cs.map((c) => [c.id, c]));
    expect(by.get('cloud')!.ops).toEqual([
      { kind: 'iot.cloud', cloudDependency: 'required', localControl: false, protocol: 'ethernet' },
    ]);
    expect(by.get('password')).toMatchObject({
      steps: ['password'],
      ops: [
        { kind: 'hardening', checkKey: 'default_password', status: 'pass' },
        { kind: 'device.set', set: { credentialRef: 'Vaultwarden: camera' } },
      ],
    });
    // Behind on firmware: recorded, but the step stays open until it's updated.
    expect(by.get('firmware')).toMatchObject({ steps: [], title: 'Firmware 1.2 is behind 1.3: update it' });
    expect(onboardingChanges(i, { passwordChanged: false })[0]).toMatchObject({
      steps: [],
      ops: [{ kind: 'hardening', checkKey: 'default_password', status: 'fail' }],
    });
    // Answers that match the plan still tick the step, with nothing to change.
    const current = base(
      { iot: { protocol: 'wifi', cloudDependency: 'none', localControl: true } },
      { firmware: '2.0' },
    );
    expect(onboardingChanges(current, { cloud: 'local', firmwareCurrent: '2.0' })).toEqual([
      expect.objectContaining({ id: 'cloud', ops: [], steps: ['cloud'] }),
      expect.objectContaining({
        id: 'firmware',
        ops: [],
        steps: ['firmware'],
        title: 'Firmware 2.0 is current',
      }),
    ]);
  });

  it('refuses a password where the login location goes', () => {
    expect(zOnboardingAnswers.safeParse({ credentialRef: 'password: hunter22' }).success).toBe(false);
    expect(zOnboardingAnswers.safeParse({ credentialRef: '1Password: Cameras vault' }).success).toBe(true);
  });

  it('closes the checklist once every step is done', () => {
    const i = base();
    expect(onboardingAfter(i, ['vlan', 'address'])).toMatchObject({ done: ['vlan', 'address'] });
    const half = base(
      {},
      { onboarding: { source: 'discovery', label: null, since: 'x', done: ['vlan', 'address'] } },
    );
    expect(onboardingAfter(half, ['cloud', 'firmware'])).toBeNull();
    const v = onboardingView(half);
    expect(v.steps.map((s) => [s.step, s.done, s.now])).toEqual([
      ['vlan', true, 'Trusted (VLAN 10)'],
      ['address', true, '10.0.10.150 (dynamic)'],
      ['cloud', false, 'Not recorded'],
      ['firmware', false, 'Not recorded'],
    ]);
    expect(v.vlans.map((x) => x.cidr)).toEqual(['10.0.10.0/24', '10.0.20.0/24', '10.0.30.0/24']);
  });
});
