/**
 * Demo VPN plan: a WireGuard tunnel on the firewall with its own VLAN in the policy matrix, a
 * phone, a laptop and the parents' house. The policy lets the VPN reach IoT, which only the laptop
 * plans to use, so the phone and the parents' house each get an "is that intended?" finding.
 */
import type { Mutator } from '../../core/mutate.js';

export function seedDemoVpn(
  m: Mutator,
  ctx: { siteId: string; vlans: Record<number, string>; fwId: string },
): void {
  const { siteId, vlans: V } = ctx;
  const vpn = m.create<{ id: string }>('vlan', {
    siteId,
    vid: 80,
    name: 'VPN',
    role: 'other',
    purpose: 'WireGuard remote access (the tunnel, not a switch VLAN)',
    color: '#14b8a6',
    internet: 'allow',
  }).id;
  m.create('subnet', {
    siteId,
    vlanId: vpn,
    cidr: '10.0.80.0/24',
    family: 4,
    gateway: '10.0.80.1',
    dns: ['10.0.30.53'],
    notes: 'WireGuard tunnel addresses',
  });
  const cell = (dst: number, action: string, ports: string[] = []) =>
    m.create('firewall_policy', { siteId, srcVlanId: vpn, dstVlanId: V[dst], action, ports, notes: 'VPN' });
  cell(20, 'allow');
  cell(30, 'limited', ['443/tcp', '53/udp', '445/tcp']);
  cell(40, 'allow'); // wider than most peers need: the planted finding

  const tunnel = m.create<{ id: string }>('vpn_tunnel', {
    siteId,
    name: 'Home VPN',
    interfaceName: 'wg0',
    serverDeviceId: ctx.fwId,
    endpoint: 'vpn.example.net',
    listenPort: 51820,
    cidr: '10.0.80.0/24',
    dns: ['10.0.30.53'],
    zoneVlanId: vpn,
    credentialRef: 'Bitwarden › Network › wg0 server key',
    notes: 'Runs on OPNsense; the endpoint name is a dynamic DNS record.',
  }).id;
  const peer = (o: Record<string, unknown>) => m.create('vpn_peer', { siteId, tunnelId: tunnel, ...o });
  peer({
    name: 'sam-phone',
    kind: 'phone',
    address: '10.0.80.2',
    mode: 'split',
    reachVlanIds: [V[20], V[30]],
    credentialRef: 'Only on the phone (WireGuard app)',
  });
  peer({
    name: 'work-laptop',
    kind: 'laptop',
    address: '10.0.80.3',
    mode: 'full',
    reachVlanIds: [V[20], V[30], V[40]],
    notes: 'Full tunnel on hotel Wi-Fi; also reaches Home Assistant devices.',
  });
  peer({
    name: 'parents-house',
    kind: 'site',
    address: '10.0.80.10',
    mode: 'split',
    reachVlanIds: [V[30]],
    remoteCidrs: ['192.168.178.0/24'],
    keepalive: 25,
    credentialRef: "On the parents' router (Fritz!Box VPN settings)",
    notes: 'Their router backs up photos to the NAS.',
  });
}
