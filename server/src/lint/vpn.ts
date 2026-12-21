/**
 * VPN planner rules: the WireGuard tunnels checked against the IP plan and the firewall policy
 * (see shared/src/vpn.ts). One analysis per lint run, split across rules by kind of problem.
 */
import {
  vpnChecks,
  type LintRef,
  type VpnCheckCode,
  type VpnFinding,
  type VpnPeer,
  type VpnTunnel,
} from '@homenet/shared';
import type { LintFindingInput, LintRule } from '../core/registry.js';
import type { SiteSnapshot } from '../core/snapshot.js';

const cache = new WeakMap<SiteSnapshot, VpnFinding[]>();
export function vpnFindings(snap: SiteSnapshot): VpnFinding[] {
  let f = cache.get(snap);
  if (!f) {
    f = vpnChecks({
      tunnels: snap.vpnTunnels as VpnTunnel[],
      peers: snap.vpnPeers as VpnPeer[],
      vlans: snap.vlans,
      subnets: snap.subnets,
      policies: snap.policies,
      exposures: snap.exposures,
    });
    cache.set(snap, f);
  }
  return f;
}

function toInput(snap: SiteSnapshot, x: VpnFinding, hint: string): LintFindingInput {
  const t = snap.vpnTunnels.find((r) => r.id === x.tunnelId);
  const p = x.peerId ? snap.vpnPeers.find((r) => r.id === x.peerId) : undefined;
  const tunnelRef: LintRef = { type: 'vpn_tunnel', id: x.tunnelId, label: t?.name ?? x.tunnelId };
  return {
    severity: x.severity,
    message: x.message,
    entity: p ? { type: 'vpn_peer', id: p.id, label: p.name } : tunnelRef,
    related: p ? [tunnelRef] : [],
    fixHint: hint,
    // A peer can have several findings of one rule (one per VLAN); the message tells them apart.
    keyParts: [x.code, x.message],
  };
}

const rule = (
  id: string,
  title: string,
  description: string,
  codes: VpnCheckCode[],
  hint: (code: VpnCheckCode) => string,
): LintRule => ({
  id,
  category: 'vpn',
  title,
  description,
  run: ({ snap }) =>
    vpnFindings(snap)
      .filter((x) => codes.includes(x.code))
      .map((x) => toInput(snap, x, hint(x.code))),
});

export const VPN_RULES: LintRule[] = [
  rule(
    'vpn.addressing',
    'VPN addressing clash',
    'A tunnel subnet overlaps a LAN, a peer address is wrong or reused, or the networks behind another site clash with this one.',
    ['tunnel-overlap', 'peer-address', 'remote-overlap'],
    (c) =>
      c === 'remote-overlap'
        ? 'Renumber the smaller network (often the other house), or NAT it on its router.'
        : c === 'tunnel-overlap'
          ? 'Pick an unused private range for the tunnel, e.g. 10.8.0.0/24.'
          : 'Give the peer a free address inside the tunnel subnet.',
  ),
  rule(
    'vpn.policy-reach',
    'VPN reach differs from the firewall',
    "What a peer is planned to reach doesn't match what the firewall policy lets the tunnel's VLAN reach.",
    ['reach-wider', 'reach-blocked', 'no-zone'],
    (c) =>
      c === 'reach-wider'
        ? "Narrow the tunnel VLAN's row in the policy matrix, add per-peer firewall rules, or add the VLAN to the peer's plan if it's meant."
        : c === 'reach-blocked'
          ? "Allow it in the policy matrix, or take it out of the peer's plan."
          : 'Create a VLAN for the tunnel (e.g. "VPN") and choose it as the tunnel\'s policy VLAN.',
  ),
  rule(
    'vpn.full-no-internet',
    'Full tunnel without internet',
    "A full-tunnel peer sends all its traffic home, but the tunnel's VLAN may not reach the internet.",
    ['full-no-internet'],
    () => "Allow internet for the tunnel's VLAN, or switch the peer to a split tunnel.",
  ),
  rule(
    'vpn.dns',
    'VPN DNS unreachable',
    "Peers are told to use a DNS server that isn't routed into their tunnel or that the firewall blocks.",
    ['dns-unreachable'],
    () =>
      "Use a resolver on the tunnel address, or add its VLAN to the peer's reach and allow it in the policy.",
  ),
  rule(
    'vpn.port-forward',
    'VPN port not forwarded',
    "No UDP port forward is recorded for the tunnel's listen port, so peers outside the house can't connect.",
    ['no-port-forward'],
    () => 'Record the port forward under Security › Exposure (and set it up on the router).',
  ),
];
