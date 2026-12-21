import { describe, expect, it } from 'vitest';
import {
  nextPeerAddress,
  peerClientAllowedIps,
  tunnelServerAddress,
  vlanNetworks,
  vpnChecks,
  wgPeerConfig,
  wgServerConfig,
  zVpnPeerCreate,
  zVpnTunnelCreate,
  type VpnCheckInput,
  type VpnPeer,
  type VpnTunnel,
} from './vpn.js';

const tunnel: VpnTunnel = {
  id: 't1',
  siteId: 's',
  name: 'Home VPN',
  interfaceName: 'wg0',
  serverDeviceId: null,
  endpoint: 'vpn.example.net',
  listenPort: 51820,
  cidr: '10.8.0.0/24',
  dns: ['10.0.20.1'],
  zoneVlanId: 'vpn',
  mtu: null,
  publicKey: null,
  credentialRef: 'Bitwarden › wg server',
  notes: null,
};

const peer = (over: Partial<VpnPeer>): VpnPeer => ({
  id: 'p1',
  siteId: 's',
  tunnelId: 't1',
  name: 'alex-phone',
  kind: 'phone',
  deviceId: null,
  address: '10.8.0.2',
  mode: 'split',
  reachVlanIds: ['trusted'],
  remoteCidrs: [],
  keepalive: null,
  publicKey: null,
  credentialRef: null,
  enabled: true,
  notes: null,
  ...over,
});

const base = (over: Partial<VpnCheckInput> = {}): VpnCheckInput => ({
  tunnels: [tunnel],
  peers: [peer({})],
  vlans: [
    { id: 'vpn', name: 'VPN', role: 'other', internet: 'allow' },
    { id: 'trusted', name: 'Trusted', role: 'trusted', internet: 'allow' },
    { id: 'iot', name: 'IoT', role: 'iot', internet: 'allow' },
  ],
  subnets: [
    { cidr: '10.8.0.0/24', vlanId: 'vpn' },
    { cidr: '10.0.20.0/24', vlanId: 'trusted' },
    { cidr: '10.0.40.0/24', vlanId: 'iot' },
  ],
  policies: [{ srcVlanId: 'vpn', dstVlanId: 'trusted', action: 'allow' }],
  exposures: [{ protocol: 'udp', externalPort: '51820', enabled: true }],
  ...over,
});

const codes = (i: VpnCheckInput) => vpnChecks(i).map((f) => f.code);

describe('addresses', () => {
  it('gives the server the first address and peers the next free ones', () => {
    expect(tunnelServerAddress('10.8.0.0/24')).toBe('10.8.0.1');
    expect(nextPeerAddress('10.8.0.0/24', [])).toBe('10.8.0.2');
    expect(nextPeerAddress('10.8.0.0/24', ['10.8.0.2', '10.8.0.4'])).toBe('10.8.0.3');
    expect(nextPeerAddress('10.8.0.0/30', ['10.8.0.2'])).toBeNull();
  });
});

describe('allowed IPs', () => {
  const nets = vlanNetworks(base().subnets);
  it('routes only the tunnel and the reached VLANs for a split tunnel', () => {
    expect(peerClientAllowedIps(peer({ reachVlanIds: ['trusted', 'iot'] }), tunnel, nets)).toEqual([
      '10.8.0.0/24',
      '10.0.20.0/24',
      '10.0.40.0/24',
    ]);
  });
  it('routes everything for a full tunnel', () => {
    expect(peerClientAllowedIps(peer({ mode: 'full' }), tunnel, nets)).toEqual(['0.0.0.0/0', '::/0']);
  });
});

describe('configs', () => {
  const nets = vlanNetworks(base().subnets);
  it('writes a server config with placeholders for keys it does not hold', () => {
    const site = peer({
      id: 'p2',
      name: 'parents',
      kind: 'site',
      address: '10.8.0.3',
      remoteCidrs: ['192.168.178.0/24'],
    });
    const off = peer({ id: 'p3', name: 'old-laptop', address: '10.8.0.4', enabled: false });
    const conf = wgServerConfig(tunnel, [peer({ publicKey: 'A'.repeat(43) + '=' }), site, off], 'opnsense');
    expect(conf).toContain('Address = 10.8.0.1/24');
    expect(conf).toContain('ListenPort = 51820');
    expect(conf).toContain('PrivateKey = <server private key (kept in: Bitwarden › wg server)>');
    expect(conf).toContain(`PublicKey = ${'A'.repeat(43)}=`);
    expect(conf).toContain('AllowedIPs = 10.8.0.2/32\n');
    expect(conf).toContain('AllowedIPs = 10.8.0.3/32, 192.168.178.0/24');
    expect(conf).not.toContain('old-laptop');
  });
  it('writes a peer config a phone app can import once the key is filled in', () => {
    const conf = wgPeerConfig(tunnel, peer({ keepalive: 25 }), nets);
    expect(conf).toContain('PrivateKey = <alex-phone private key>');
    expect(conf).toContain('Address = 10.8.0.2/32');
    expect(conf).toContain('DNS = 10.0.20.1');
    expect(conf).toContain('PublicKey = <server public key>');
    expect(conf).toContain('Endpoint = vpn.example.net:51820');
    expect(conf).toContain('AllowedIPs = 10.8.0.0/24, 10.0.20.0/24');
    expect(conf).toContain('PersistentKeepalive = 25');
  });
  it('keeps names from breaking out of comments', () => {
    const conf = wgPeerConfig(tunnel, peer({ name: 'x\n[Peer]\nAllowedIPs = 0.0.0.0/0' }), nets);
    expect(conf.match(/^\[Peer\]$/gm)).toHaveLength(1);
  });
});

describe('vpnChecks', () => {
  it('is quiet for a plan that matches the firewall', () => {
    expect(vpnChecks(base())).toEqual([]);
  });

  it('asks whether a peer is meant to reach a VLAN the firewall opens to every peer', () => {
    const f = vpnChecks(
      base({ policies: [...base().policies, { srcVlanId: 'vpn', dstVlanId: 'iot', action: 'allow' }] }),
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ code: 'reach-wider', severity: 'warning', peerId: 'p1' });
    expect(f[0]!.message).toBe(
      "alex-phone can reach IoT (policy VPN → IoT: allow), but its plan doesn't list it. Is that intended?",
    );
  });

  it('lists every wider VLAN in one finding per peer', () => {
    const policies = [
      { srcVlanId: 'vpn', dstVlanId: 'trusted', action: 'allow' },
      { srcVlanId: 'vpn', dstVlanId: 'iot', action: 'limited' },
    ];
    const f = vpnChecks(base({ policies, peers: [peer({ reachVlanIds: [] })] })).filter(
      (x) => x.code === 'reach-wider',
    );
    expect(f.map((x) => x.message)).toEqual([
      "alex-phone can reach Trusted (policy VPN → Trusted: allow) and IoT (policy VPN → IoT: limited), but its plan doesn't list them. Is that intended?",
    ]);
  });

  it('flags a VLAN the plan lists but the firewall denies', () => {
    expect(codes(base({ peers: [peer({ reachVlanIds: ['trusted', 'iot'] })] }))).toEqual(['reach-blocked']);
  });

  it('flags a tunnel subnet that overlaps a LAN', () => {
    expect(codes(base({ tunnels: [{ ...tunnel, cidr: '10.0.40.0/23' }], peers: [] }))).toEqual([
      'tunnel-overlap',
    ]);
  });

  it('flags bad peer addresses', () => {
    const peers = [
      peer({ id: 'a', address: '10.9.0.2' }),
      peer({ id: 'b', address: '10.8.0.1' }),
      peer({ id: 'c', address: '10.8.0.5' }),
      peer({ id: 'd', name: 'dup', address: '10.8.0.5' }),
      peer({ id: 'e', address: '10.8.0.255' }),
    ];
    const f = vpnChecks(base({ peers })).filter((x) => x.code === 'peer-address');
    expect(f.map((x) => x.peerId)).toEqual(['a', 'b', 'd', 'e']);
    expect(f[2]!.message).toContain('also used by alex-phone');
  });

  it("catches another site's LAN clashing with ours", () => {
    const f = vpnChecks(
      base({
        peers: [
          peer({ kind: 'site', name: 'parents', reachVlanIds: ['trusted'], remoteCidrs: ['10.0.20.0/23'] }),
        ],
      }),
    );
    expect(f.map((x) => x.code)).toEqual(['remote-overlap']);
    expect(f[0]!.message).toContain('overlaps 10.0.20.0/24');
  });

  it('notes a full tunnel into a zone without internet', () => {
    const vlans = base().vlans.map((v) => (v.id === 'vpn' ? { ...v, internet: 'deny' } : v));
    expect(codes(base({ vlans, peers: [peer({ mode: 'full' })] }))).toEqual(['full-no-internet']);
  });

  it("flags a DNS server the peer can't reach", () => {
    // Not routed: the split tunnel doesn't include the IoT network where the DNS server lives.
    expect(codes(base({ tunnels: [{ ...tunnel, dns: ['10.0.40.53'] }] }))).toEqual(['dns-unreachable']);
    // Routed (full tunnel) but the firewall denies VPN → IoT.
    expect(
      codes(base({ tunnels: [{ ...tunnel, dns: ['10.0.40.53'] }], peers: [peer({ mode: 'full' })] })),
    ).toEqual(['dns-unreachable']);
    // A resolver on the tunnel itself always works.
    expect(codes(base({ tunnels: [{ ...tunnel, dns: ['10.8.0.1'] }] }))).toEqual([]);
  });

  it('says when the policy matrix has no VLAN for the tunnel', () => {
    expect(codes(base({ tunnels: [{ ...tunnel, zoneVlanId: null }] }))).toEqual(['no-zone']);
  });

  it('wants a UDP port forward for the listen port', () => {
    expect(codes(base({ exposures: [] }))).toEqual(['no-port-forward']);
    expect(codes(base({ exposures: [{ protocol: 'tcp', externalPort: '51820', enabled: true }] }))).toEqual([
      'no-port-forward',
    ]);
    expect(
      codes(base({ exposures: [{ protocol: 'both', externalPort: '51000-52000', enabled: true }] })),
    ).toEqual([]);
  });

  it('ignores disabled peers for reach checks', () => {
    expect(codes(base({ exposures: [], peers: [peer({ enabled: false, reachVlanIds: ['iot'] })] }))).toEqual(
      [],
    );
  });
});

describe('schemas', () => {
  it('normalizes CIDRs and refuses keys that are not WireGuard keys', () => {
    expect(zVpnTunnelCreate.parse({ siteId: 's', name: 'x', cidr: '10.8.0.7/24' }).cidr).toBe('10.8.0.0/24');
    expect(zVpnTunnelCreate.safeParse({ siteId: 's', name: 'x', cidr: 'fd00::/64' }).success).toBe(false);
    expect(zVpnPeerCreate.safeParse({ tunnelId: 't', name: 'p', publicKey: 'not-a-key' }).success).toBe(
      false,
    );
    expect(zVpnPeerCreate.parse({ tunnelId: 't', name: 'p' })).toMatchObject({
      mode: 'split',
      enabled: true,
    });
  });
});
