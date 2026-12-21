/**
 * WireGuard VPN planner: remote access as part of the plan.
 *
 * A tunnel lives on a server device (usually the firewall) and has its own tunnel subnet. Peers are
 * phones, laptops or whole other sites (a parent's house) that connect to it. Each peer lists the
 * VLANs it should reach, and runs a split tunnel (only those networks) or a full tunnel (all its
 * traffic). The tunnel can name a "zone" VLAN that stands for it in the firewall policy matrix,
 * which is how the checks compare the plan with what the firewall actually allows.
 *
 * No secrets: private and preshared keys are never stored. Configs carry a placeholder that says
 * where the key is kept (the credential reference). Public keys are not secret and may be stored.
 */
import { z } from 'zod';
import { toPatch, zId, zNullableStr } from './schemas/common.js';
import {
  cidrContains,
  cidrOverlaps,
  isIp,
  isReservedInCidr,
  nextFreeIp,
  normalizeCidr,
  parseCidr,
  parseIp,
} from './ipam.js';
import type { PolicyAction, VlanRole } from './enums.js';

export const VPN_PEER_KINDS = ['phone', 'laptop', 'tablet', 'desktop', 'router', 'site'] as const;
export type VpnPeerKind = (typeof VPN_PEER_KINDS)[number];
export const VPN_PEER_KIND_LABELS: Record<VpnPeerKind, string> = {
  phone: 'Phone',
  laptop: 'Laptop',
  tablet: 'Tablet',
  desktop: 'Desktop',
  router: 'Travel router',
  site: 'Another site',
};

export const VPN_TUNNEL_MODES = ['split', 'full'] as const;
export type VpnTunnelMode = (typeof VPN_TUNNEL_MODES)[number];
export const VPN_TUNNEL_MODE_LABELS: Record<VpnTunnelMode, string> = {
  split: 'Split tunnel (only the networks it reaches)',
  full: 'Full tunnel (all traffic)',
};

/** A WireGuard public key: 32 bytes, base64 (44 characters ending in "="). */
export const zWgPublicKey = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/, 'A WireGuard public key is 44 base64 characters');

const zCidr4 = z
  .string()
  .trim()
  .refine((s) => parseCidr(s)?.family === 4, 'Use an IPv4 CIDR such as 10.8.0.0/24')
  .transform((s) => normalizeCidr(s)!);
const zCidrAny = z
  .string()
  .trim()
  .refine((s) => parseCidr(s) != null, 'Use a CIDR such as 192.168.178.0/24')
  .transform((s) => normalizeCidr(s)!);
const zIp4 = z
  .string()
  .trim()
  .refine((s) => parseIp(s)?.family === 4, 'Use an IPv4 address');

export const zVpnTunnelCreate = z.object({
  siteId: zId,
  name: z.string().trim().min(1).max(60),
  /** Interface name on the server: wg0, wg_home … (Linux allows 15 characters). */
  interfaceName: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_=+.-]{1,15}$/, 'Up to 15 letters, digits or _=+.-')
    .default('wg0'),
  serverDeviceId: zId.nullish(),
  /** What peers dial: a DNS name or public address, without the port. */
  endpoint: zNullableStr(253),
  listenPort: z.number().int().min(1).max(65535).default(51820),
  cidr: zCidr4,
  dns: z.array(z.string().trim().refine(isIp, 'DNS servers are IP addresses')).max(4).default([]),
  /** The VLAN that stands for this tunnel in the firewall policy matrix. */
  zoneVlanId: zId.nullish(),
  mtu: z.number().int().min(1280).max(1500).nullish(),
  publicKey: zWgPublicKey.nullish(),
  /** Where the server's private key is kept (e.g. "Bitwarden › wg-home server"); never the key. */
  credentialRef: zNullableStr(200),
  notes: zNullableStr(2000),
});
export const zVpnTunnelUpdate = toPatch(zVpnTunnelCreate.omit({ siteId: true }));
export type VpnTunnelInput = z.infer<typeof zVpnTunnelCreate>;

export const zVpnPeerCreate = z.object({
  tunnelId: zId,
  name: z.string().trim().min(1).max(60),
  kind: z.enum(VPN_PEER_KINDS).default('phone'),
  /** The inventory device this peer is, when it has one. */
  deviceId: zId.nullish(),
  /** Tunnel address; left out, the next free one is used. */
  address: zIp4.nullish(),
  mode: z.enum(VPN_TUNNEL_MODES).default('split'),
  /** VLANs this peer should reach. */
  reachVlanIds: z.array(zId).max(50).default([]),
  /** For another site: the networks behind it, routed through the tunnel. */
  remoteCidrs: z.array(zCidrAny).max(20).default([]),
  /** Seconds; useful for peers behind NAT that must stay reachable (a remote site). */
  keepalive: z.number().int().min(0).max(65535).nullish(),
  publicKey: zWgPublicKey.nullish(),
  credentialRef: zNullableStr(200),
  enabled: z.boolean().default(true),
  notes: zNullableStr(2000),
});
export const zVpnPeerUpdate = toPatch(zVpnPeerCreate.omit({ tunnelId: true }));
export type VpnPeerInput = z.infer<typeof zVpnPeerCreate>;

export interface VpnTunnel {
  id: string;
  siteId: string;
  name: string;
  interfaceName: string;
  serverDeviceId: string | null;
  endpoint: string | null;
  listenPort: number;
  cidr: string;
  dns: string[];
  zoneVlanId: string | null;
  mtu: number | null;
  publicKey: string | null;
  credentialRef: string | null;
  notes: string | null;
}

export interface VpnPeer {
  id: string;
  siteId: string;
  tunnelId: string;
  name: string;
  kind: VpnPeerKind;
  deviceId: string | null;
  address: string;
  mode: VpnTunnelMode;
  reachVlanIds: string[];
  remoteCidrs: string[];
  keepalive: number | null;
  publicKey: string | null;
  credentialRef: string | null;
  enabled: boolean;
  notes: string | null;
}

/** The server's own address in the tunnel: the first usable one. */
export function tunnelServerAddress(cidr: string): string | null {
  const c = parseCidr(cidr);
  if (!c) return null;
  return nextFreeIp(cidr, []);
}

/** The next free peer address (the server's address is never handed out). */
export function nextPeerAddress(cidr: string, used: Iterable<string>): string | null {
  const server = tunnelServerAddress(cidr);
  return nextFreeIp(cidr, [...(server ? [server] : []), ...used]);
}

const prefixOf = (cidr: string): number => parseCidr(cidr)?.prefix ?? 32;

/** Networks of each VLAN, from the plan's subnets. */
export type VlanNetworks = ReadonlyMap<string, readonly string[]>;

/**
 * What the peer sends into the tunnel (its [Peer] AllowedIPs). A full tunnel sends everything; a
 * split tunnel sends the tunnel subnet and the networks of the VLANs it reaches.
 */
export function peerClientAllowedIps(
  peer: Pick<VpnPeer, 'mode' | 'reachVlanIds'>,
  tunnel: Pick<VpnTunnel, 'cidr'>,
  nets: VlanNetworks,
): string[] {
  if (peer.mode === 'full') return ['0.0.0.0/0', '::/0'];
  const out = [tunnel.cidr];
  for (const v of peer.reachVlanIds) for (const c of nets.get(v) ?? []) if (!out.includes(c)) out.push(c);
  return out;
}

/** What the server routes to this peer: its own address, plus the networks behind a site. */
export function peerServerAllowedIps(peer: Pick<VpnPeer, 'address' | 'remoteCidrs'>): string[] {
  return [`${peer.address}/32`, ...peer.remoteCidrs];
}

const keyLine = (label: string, ref: string | null): string =>
  `<${label}${ref ? ` (kept in: ${ref.replace(/[<>\r\n]/g, ' ')})` : ''}>`;
const comment = (s: string): string => s.replace(/[\r\n]+/g, ' ');

/** The server's wg-quick config. Keys that aren't stored become placeholders. */
export function wgServerConfig(tunnel: VpnTunnel, peers: readonly VpnPeer[], serverName?: string): string {
  const addr = tunnelServerAddress(tunnel.cidr);
  const lines = [
    `# ${comment(tunnel.name)} (${tunnel.interfaceName})${serverName ? ` on ${comment(serverName)}` : ''}`,
    '# Generated by HomeNet Planner. Replace the <placeholders> before use.',
    '[Interface]',
    `Address = ${addr}/${prefixOf(tunnel.cidr)}`,
    `ListenPort = ${tunnel.listenPort}`,
    `PrivateKey = ${keyLine('server private key', tunnel.credentialRef)}`,
  ];
  if (tunnel.mtu) lines.push(`MTU = ${tunnel.mtu}`);
  for (const p of peers.filter((x) => x.enabled)) {
    lines.push(
      '',
      `# ${comment(p.name)} (${VPN_PEER_KIND_LABELS[p.kind].toLowerCase()}, ${p.mode} tunnel)`,
      '[Peer]',
      `PublicKey = ${p.publicKey ?? keyLine(`${comment(p.name)} public key`, null)}`,
      `AllowedIPs = ${peerServerAllowedIps(p).join(', ')}`,
    );
  }
  return lines.join('\n') + '\n';
}

/** One peer's wg-quick config (also what a phone app imports). */
export function wgPeerConfig(tunnel: VpnTunnel, peer: VpnPeer, nets: VlanNetworks): string {
  const lines = [
    `# ${comment(peer.name)} → ${comment(tunnel.name)}`,
    '# Generated by HomeNet Planner. Replace the <placeholders> before use.',
    '[Interface]',
    `PrivateKey = ${keyLine(`${comment(peer.name)} private key`, peer.credentialRef)}`,
    `Address = ${peer.address}/32`,
  ];
  if (tunnel.dns.length) lines.push(`DNS = ${tunnel.dns.join(', ')}`);
  if (tunnel.mtu) lines.push(`MTU = ${tunnel.mtu}`);
  lines.push(
    '',
    '[Peer]',
    `PublicKey = ${tunnel.publicKey ?? keyLine('server public key', null)}`,
    `Endpoint = ${tunnel.endpoint ? `${endpointHost(tunnel.endpoint)}:${tunnel.listenPort}` : `<your public address>:${tunnel.listenPort}`}`,
    `AllowedIPs = ${peerClientAllowedIps(peer, tunnel, nets).join(', ')}`,
  );
  if (peer.keepalive) lines.push(`PersistentKeepalive = ${peer.keepalive}`);
  return lines.join('\n') + '\n';
}

const endpointHost = (h: string): string => (parseIp(h)?.family === 6 ? `[${h}]` : h);

// ---------------------------------------------------------------- checks

export type VpnCheckCode =
  | 'tunnel-overlap'
  | 'remote-overlap'
  | 'peer-address'
  | 'reach-wider'
  | 'reach-blocked'
  | 'no-zone'
  | 'full-no-internet'
  | 'dns-unreachable'
  | 'no-port-forward';

export interface VpnFinding {
  code: VpnCheckCode;
  severity: 'error' | 'warning' | 'info';
  tunnelId: string;
  peerId?: string;
  message: string;
}

export interface VpnCheckInput {
  tunnels: readonly VpnTunnel[];
  peers: readonly VpnPeer[];
  vlans: ReadonlyArray<{ id: string; name: string; role: VlanRole | string | null; internet: string }>;
  subnets: ReadonlyArray<{ cidr: string; vlanId: string | null }>;
  /** Explicit matrix cells; anything missing is allow inside a VLAN and deny between VLANs. */
  policies: ReadonlyArray<{ srcVlanId: string; dstVlanId: string; action: string }>;
  exposures: ReadonlyArray<{ protocol: string; externalPort: string | null; enabled: boolean }>;
}

export function policyAction(policies: VpnCheckInput['policies'], src: string, dst: string): PolicyAction {
  const cell = policies.find((c) => c.srcVlanId === src && c.dstVlanId === dst);
  if (cell) return cell.action as PolicyAction;
  return src === dst ? 'allow' : 'deny';
}

function portIn(text: string | null, port: number): boolean {
  if (!text) return false;
  const [a, b] = text.split('-').map((x) => Number(x.trim()));
  if (!Number.isFinite(a)) return false;
  return b != null && Number.isFinite(b) ? port >= a! && port <= b : port === a;
}

const andList = (xs: string[]): string =>
  xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

/** Everything about the plan's tunnels that looks wrong or worth a second look. */
export function vpnChecks(input: VpnCheckInput): VpnFinding[] {
  const out: VpnFinding[] = [];
  const vlan = new Map(input.vlans.map((v) => [v.id, v]));
  const vname = (id: string): string => vlan.get(id)?.name ?? 'a deleted VLAN';
  const nets = vlanNetworks(input.subnets);

  for (const t of input.tunnels) {
    const peers = input.peers.filter((p) => p.tunnelId === t.id);
    const live = peers.filter((p) => p.enabled);

    // The tunnel subnet must not collide with a LAN (the zone VLAN's subnet, or one recorded with
    // exactly the tunnel's range, is the tunnel itself).
    for (const sn of input.subnets) {
      if ((sn.vlanId && sn.vlanId === t.zoneVlanId) || normalizeCidr(sn.cidr) === t.cidr) continue;
      if (cidrOverlaps(t.cidr, sn.cidr))
        out.push({
          code: 'tunnel-overlap',
          severity: 'error',
          tunnelId: t.id,
          message: `Tunnel ${t.name} uses ${t.cidr}, which overlaps the LAN subnet ${sn.cidr}.`,
        });
    }

    // Peer addresses: inside the tunnel, not reserved, not the server's, not shared.
    const server = tunnelServerAddress(t.cidr);
    const seen = new Map<string, string>();
    for (const p of peers) {
      const why = !cidrContains(t.cidr, p.address)
        ? `is outside the tunnel subnet ${t.cidr}`
        : isReservedInCidr(t.cidr, p.address)
          ? 'is the network or broadcast address'
          : p.address === server
            ? "is the server's own tunnel address"
            : seen.has(p.address)
              ? `is also used by ${seen.get(p.address)}`
              : null;
      if (why)
        out.push({
          code: 'peer-address',
          severity: 'error',
          tunnelId: t.id,
          peerId: p.id,
          message: `${p.name}'s tunnel address ${p.address} ${why}.`,
        });
      seen.set(p.address, p.name);
    }

    // Networks behind another site must not clash with ours (two houses on 192.168.1.0/24).
    for (const p of live) {
      for (const rc of p.remoteCidrs) {
        const clash =
          input.subnets.find((sn) => cidrOverlaps(rc, sn.cidr))?.cidr ??
          (cidrOverlaps(rc, t.cidr) ? t.cidr : null) ??
          input.peers.find(
            (q) => q.id !== p.id && q.enabled && q.remoteCidrs.some((x) => cidrOverlaps(x, rc)),
          )?.name;
        if (clash)
          out.push({
            code: 'remote-overlap',
            severity: 'error',
            tunnelId: t.id,
            peerId: p.id,
            message: `${p.name}'s network ${rc} overlaps ${clash}; traffic for it can't be routed both ways. Renumber one side.`,
          });
      }
    }

    const zone = t.zoneVlanId ? vlan.get(t.zoneVlanId) : undefined;
    if (!zone) {
      if (live.length)
        out.push({
          code: 'no-zone',
          severity: 'info',
          tunnelId: t.id,
          message: `Tunnel ${t.name} has no VLAN in the policy matrix, so what its peers can reach can't be checked against the firewall.`,
        });
    } else {
      for (const p of live) {
        const reach = new Set(p.reachVlanIds);
        // What the firewall lets every peer of this tunnel reach, that this peer's plan doesn't list.
        const wider: string[] = [];
        for (const v of input.vlans) {
          if (v.id === zone.id) continue;
          const action = policyAction(input.policies, zone.id, v.id);
          if (action === 'deny') {
            if (reach.has(v.id))
              out.push({
                code: 'reach-blocked',
                severity: 'warning',
                tunnelId: t.id,
                peerId: p.id,
                message: `${p.name} should reach ${v.name}, but the firewall policy ${zone.name} → ${v.name} is deny.`,
              });
          } else if (!reach.has(v.id)) wider.push(`${v.name} (policy ${zone.name} → ${v.name}: ${action})`);
        }
        if (wider.length)
          out.push({
            code: 'reach-wider',
            severity: 'warning',
            tunnelId: t.id,
            peerId: p.id,
            message: `${p.name} can reach ${andList(wider)}, but its plan doesn't list ${wider.length === 1 ? 'it' : 'them'}. Is that intended?`,
          });
        for (const id of reach) {
          if (!vlan.has(id))
            out.push({
              code: 'reach-blocked',
              severity: 'warning',
              tunnelId: t.id,
              peerId: p.id,
              message: `${p.name} lists a VLAN that no longer exists.`,
            });
        }
        if (p.mode === 'full' && zone.internet === 'deny')
          out.push({
            code: 'full-no-internet',
            severity: 'warning',
            tunnelId: t.id,
            peerId: p.id,
            message: `${p.name} sends all its traffic through the tunnel, but ${zone.name} has no internet access, so it'll be offline while connected.`,
          });
      }
    }

    // DNS servers the peers are told to use must be routed into the tunnel and allowed through.
    for (const dns of t.dns) {
      const inTunnel = cidrContains(t.cidr, dns);
      const dnsVlan = input.subnets.find((sn) => sn.vlanId && cidrContains(sn.cidr, dns))?.vlanId ?? null;
      for (const p of live) {
        if (inTunnel) continue;
        const routed = peerClientAllowedIps(p, t, nets).some((c) => cidrContains(c, dns));
        const allowed =
          !zone ||
          !dnsVlan ||
          dnsVlan === zone.id ||
          policyAction(input.policies, zone.id, dnsVlan) !== 'deny';
        if (!routed || !allowed)
          out.push({
            code: 'dns-unreachable',
            severity: 'warning',
            tunnelId: t.id,
            peerId: p.id,
            message: `${p.name} is told to use DNS ${dns}, but ${!routed ? "that address isn't routed into its tunnel" : `the policy ${zone!.name} → ${vname(dnsVlan!)} is deny`}, so names won't resolve while connected.`,
          });
      }
    }

    // Peers can only connect if the listen port is forwarded from the internet.
    if (
      live.length &&
      !input.exposures.some((e) => e.enabled && e.protocol !== 'tcp' && portIn(e.externalPort, t.listenPort))
    )
      out.push({
        code: 'no-port-forward',
        severity: 'info',
        tunnelId: t.id,
        message: `No port forward for ${t.listenPort}/udp is recorded under Security › Exposure, so peers outside can't reach ${t.name}.`,
      });
  }
  return out;
}

/** Each VLAN's networks, from the plan's subnets. */
export function vlanNetworks(subnets: VpnCheckInput['subnets']): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const sn of subnets) {
    if (!sn.vlanId) continue;
    const list = m.get(sn.vlanId);
    if (list) list.push(sn.cidr);
    else m.set(sn.vlanId, [sn.cidr]);
  }
  return m;
}

/** The VPN page: each tunnel with its peers, what each peer routes, and the checks. */
export interface VpnView {
  tunnels: Array<
    VpnTunnel & {
      serverAddress: string | null;
      serverName: string | null;
      peers: Array<VpnPeer & { allowedIps: string[]; deviceName: string | null }>;
      findings: VpnFinding[];
    }
  >;
}
