import { describe, expect, it } from 'vitest';
import {
  buildNetworkSheet,
  clipText,
  networkSheetSvg,
  packColumns,
  type NetworkSheetInput,
  type SheetInputDevice,
} from './netsheet.js';

const dev = (over: Partial<SheetInputDevice> & { id: string }): SheetInputDevice => ({
  name: over.id,
  type: 'server',
  status: 'active',
  vendor: null,
  model: null,
  hostname: null,
  ...over,
});

const input = (over: Partial<NetworkSheetInput> = {}): NetworkSheetInput => ({
  siteName: 'Home',
  domain: 'home.arpa',
  generatedAt: '2026-12-29T10:00:00.000Z',
  devices: [
    dev({ id: 'nas', type: 'nas', vendor: 'Synology', model: 'DS923+' }),
    dev({ id: 'hub', type: 'iot_hub', vendor: 'Home Assistant', model: 'Home Assistant Green' }),
    dev({ id: 'fw', type: 'firewall', model: 'OPNsense' }),
    dev({ id: 'cam', type: 'camera', status: 'planned' }),
    dev({ id: 'pp', type: 'patch_panel' }),
    dev({ id: 'old', status: 'retired' }),
    dev({ id: 'tv', type: 'tv' }),
    dev({ id: 'ap', type: 'access_point' }),
  ],
  vlans: [
    { id: 'v20', vid: 20, name: 'IoT', color: null, purpose: 'Smart home', internet: 'deny' },
    { id: 'v10', vid: 10, name: 'Trusted', color: '#123456', purpose: null, internet: 'allow' },
  ],
  subnets: [
    {
      id: 's10',
      vlanId: 'v10',
      cidr: '10.0.10.0/24',
      gateway: '10.0.10.1',
      domain: null,
      dhcpRanges: [{ start: '10.0.10.100', end: '10.0.10.199' }],
    },
    { id: 's10v6', vlanId: 'v10', cidr: 'fd00:10::/64', gateway: null, domain: null, dhcpRanges: [] },
    { id: 's20', vlanId: 'v20', cidr: '10.0.20.0/24', gateway: '10.0.20.1', domain: null, dhcpRanges: [] },
  ],
  ips: [
    { deviceId: 'nas', subnetId: 's10', address: '10.0.10.20', kind: 'static' },
    { deviceId: 'nas', subnetId: 's10v6', address: 'fd00:10::20', kind: 'static' },
    { deviceId: 'fw', subnetId: 's10', address: '10.0.10.1', kind: 'static' },
    { deviceId: 'cam', subnetId: 's20', address: '10.0.20.9', kind: 'dhcp_reservation' },
  ],
  portVlan: [{ deviceId: 'ap', vlanId: 'v10' }],
  services: [
    { id: 'vm', name: 'Docker VM', hostDeviceId: 'nas', parentServiceId: null },
    { id: 'ph', name: 'Pi-hole', hostDeviceId: null, parentServiceId: 'vm' },
    { id: 'loop', name: 'Loop', hostDeviceId: null, parentServiceId: 'loop' },
  ],
  ssids: [
    { name: 'Home', security: 'wpa2_wpa3', vlanId: 'v10', hidden: false, isolation: false },
    { name: 'Things', security: 'wpa2', vlanId: 'v20', hidden: true, isolation: true },
  ],
  isp: { name: 'Fiber Co', plan: 'Gig', downMbps: 1000, upMbps: 1000, phone: '555-0100' },
  core: [
    { role: 'Gateway', providers: ['fw'] },
    { role: 'DNS', providers: ['Pi-hole'] },
  ],
  vpn: [{ name: 'Home VPN', endpoint: 'vpn.example.net', cidr: '10.8.0.0/24', peers: 1 }],
  exposures: [{ label: 'TCP 443', target: 'nas:443' }],
  ...over,
});

describe('buildNetworkSheet', () => {
  it('groups devices by VLAN, in VLAN order, with a card for loose devices last', () => {
    const sheet = buildNetworkSheet(input());
    expect(sheet.groups.map((g) => g.title)).toEqual(['VLAN 10 · Trusted', 'VLAN 20 · IoT', 'Not on a VLAN']);
    // Infrastructure first, then by address: firewall, AP (no address), NAS.
    expect(sheet.groups[0]!.devices.map((d) => d.id)).toEqual(['fw', 'ap', 'nas']);
    expect(sheet.groups[1]!.devices.map((d) => d.id)).toEqual(['cam']);
    expect(sheet.groups[2]!.devices.map((d) => d.id)).toEqual(['hub', 'tv']);
    expect(sheet.groups[2]!.devices[0]!.detail).toBe('Home Assistant Green');
    expect(sheet.counts).toEqual({ devices: 6, vlans: 2, services: 2 });
  });

  it('leaves out cabling and retired devices, and marks planned ones', () => {
    const ids = buildNetworkSheet(input()).groups.flatMap((g) => g.devices.map((d) => d.id));
    expect(ids).not.toContain('pp');
    expect(ids).not.toContain('old');
    const cam = buildNetworkSheet(input()).groups[1]!.devices[0]!;
    expect(cam.planned).toBe(true);
    expect(buildNetworkSheet(input(), { planned: false }).groups[1]!.devices).toEqual([]);
  });

  it('shows the IPv4 address, model and services that run on the device, nested ones too', () => {
    const nas = buildNetworkSheet(input()).groups[0]!.devices.find((d) => d.id === 'nas')!;
    expect(nas).toMatchObject({
      address: '10.0.10.20',
      detail: 'Synology DS923+',
      typeLabel: 'NAS',
      services: ['Docker VM', 'Pi-hole'],
    });
    const bare = buildNetworkSheet(input(), { services: false }).groups[0]!.devices.find(
      (d) => d.id === 'nas',
    )!;
    expect(bare.services).toEqual([]);
  });

  it('describes each VLAN: addressing, DHCP, internet access, Wi-Fi and purpose', () => {
    const [trusted, iot] = buildNetworkSheet(input()).groups;
    expect(trusted!.color).toBe('#123456');
    expect(trusted!.lines).toEqual([
      '10.0.10.0/24 · gateway 10.0.10.1',
      'DHCP 10.0.10.100 – 10.0.10.199',
      'fd00:10::/64',
      'Internet: allowed',
      'Wi-Fi: Home',
    ]);
    expect(iot!.lines).toEqual([
      '10.0.20.0/24 · gateway 10.0.20.1',
      'Internet: blocked',
      'Wi-Fi: Things',
      'Smart home',
    ]);
  });

  it('fills the panels and never mentions secrets', () => {
    const sheet = buildNetworkSheet(input());
    const panel = (t: string) => sheet.panels.find((p) => p.title === t)!.lines;
    expect(panel('Internet')).toEqual(['Fiber Co', 'Gig', '1000 ↓ / 1000 ↑ Mbps', 'Support: 555-0100']);
    expect(panel('Core services')).toEqual(['Gateway: fw', 'DNS: Pi-hole']);
    expect(panel('Wi-Fi')).toEqual([
      'Home → VLAN 10 (WPA2/WPA3)',
      'Things → VLAN 20 (WPA2, hidden, isolated)',
    ]);
    expect(panel('Remote access')).toEqual([
      'VPN Home VPN: 10.8.0.0/24, 1 peer via vpn.example.net',
      'Open: TCP 443 → nas:443',
    ]);
    expect(sheet.subtitle).toBe('Domain home.arpa · Updated 2026-12-29');
  });

  it('says so when there is nothing to show', () => {
    const sheet = buildNetworkSheet(
      input({ devices: [], vlans: [], ssids: [], isp: null, core: [], vpn: [], exposures: [] }),
    );
    expect(sheet.groups).toEqual([]);
    expect(sheet.panels.map((p) => p.lines[0])).toEqual([
      'No ISP contact recorded',
      'None recorded',
      'No Wi-Fi networks',
      'Nothing open to the internet',
    ]);
    expect(networkSheetSvg(sheet)).toContain('<svg');
  });
});

describe('layout', () => {
  it('packs cards into the shortest column', () => {
    expect(packColumns([100, 50, 30, 40], 2, 10)).toEqual([
      { col: 0, y: 0 },
      { col: 1, y: 0 },
      { col: 1, y: 60 },
      { col: 1, y: 100 },
    ]);
  });

  it('clips long text with an ellipsis', () => {
    expect(clipText('short', 200, 12)).toBe('short');
    const c = clipText('a very long service list that goes on and on', 100, 12);
    expect(c.endsWith('…')).toBe(true);
    expect(c.length).toBeLessThanOrEqual(14);
  });

  it('draws a self-contained, escaped SVG', () => {
    const svg = networkSheetSvg(buildNetworkSheet(input({ siteName: 'Tom & <Jerry>' })), { theme: 'dark' });
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="1600" height="\d+"/);
    expect(svg).toContain('Tom &amp; &lt;Jerry&gt;: network');
    expect(svg).toContain('VLAN 10 · Trusted');
    expect(svg).toContain('10.0.10.20');
    expect(svg).toContain('stroke-dasharray="3 2"'); // the planned camera
    expect(svg).not.toMatch(/href=|<image|url\(/);
  });
});
