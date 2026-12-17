import { describe, expect, it } from 'vitest';
import {
  detectDiscoveryFormat,
  guessCsvMapping,
  guessDeviceType,
  mapCsvRow,
  parseCsv,
  parseDiscovery,
  parseDnsmasqLeases,
  parseIscLeases,
  parseKeaCsv,
  parseLooseDate,
  parseMoneyCents,
  parseNmapXml,
  parseXml,
  planDiscovery,
  toCsv,
  type PlanIndex,
} from './importers.js';
import {
  dnsLabel,
  dnsRecords,
  genAnsible,
  genDnsmasq,
  genHosts,
  genMarkdown,
  genMikrotik,
  genNetbox,
  genOpenwrt,
  genOpnsense,
  genPihole,
  netboxIfType,
  type ExportHost,
  type ExportPlan,
} from './generators.js';
import { coreServices, type CoreInput } from './coreservices.js';
import { suggestName } from './docs.js';
import { zStandards } from './schemas/docs.js';

const NMAP = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE nmaprun>
<nmaprun scanner="nmap" args="nmap -oX - 192.168.10.0/24">
<host><status state="up" reason="arp-response"/>
<address addr="192.168.10.20" addrtype="ipv4"/>
<address addr="00:11:32:AA:BB:CC" addrtype="mac" vendor="Synology Incorporated"/>
<hostnames><hostname name="nas-01.lan" type="PTR"/></hostnames>
<ports><port protocol="tcp" portid="22"><state state="open"/><service name="ssh" product="OpenSSH" version="8.2"/></port>
<port protocol="tcp" portid="5000"><state state="open"/><service name="http"/></port>
<port protocol="tcp" portid="23"><state state="closed"/></port></ports>
<os><osmatch name="Linux 4.X" accuracy="90"/><osmatch name="Linux 5.X" accuracy="96"/></os>
</host>
<host><status state="down"/><address addr="192.168.10.21" addrtype="ipv4"/></host>
<host><status state="up"/><address addr="192.168.10.99" addrtype="ipv4"/>
<address addr="b8:27:eb:01:02:03" addrtype="mac" vendor="Raspberry Pi Foundation"/>
<hostnames/></host>
<host><status state="up"/><address addr="192.168.10.50" addrtype="ipv4"/><address addr="aa:bb:cc:00:00:50" addrtype="mac" vendor="Hewlett Packard"/>
<ports><port protocol="tcp" portid="9100"><state state="open"/></port></ports></host>
</nmaprun>`;

describe('XML and nmap', () => {
  it('reads elements and decodes attribute entities', () => {
    const r = parseXml(`<a x="1 &amp; 2"><b y='&lt;&#65;&gt;'/><!-- c --><c/></a>`)!;
    expect(r.attrs.x).toBe('1 & 2');
    expect(r.children.map((c) => c.name)).toEqual(['b', 'c']);
    expect(r.children[0]!.attrs.y).toBe('<A>');
  });
  it('tolerates a truncated file', () => {
    expect(parseXml('<nmaprun><host><address addr="1.2.3.4"')!.children[0]!.name).toBe('host');
  });
  it('parses hosts that are up, with open ports and the best OS match', () => {
    const hosts = parseNmapXml(NMAP);
    expect(hosts).toHaveLength(3);
    const nas = hosts[0]!;
    expect(nas).toMatchObject({
      key: '00:11:32:aa:bb:cc',
      mac: '00:11:32:aa:bb:cc',
      ips: ['192.168.10.20'],
      hostname: 'nas-01.lan',
      vendor: 'Synology Incorporated',
      os: 'Linux 5.X',
    });
    expect(nas.ports.map((p) => p.port)).toEqual([22, 5000]);
    expect(nas.ports[0]!.product).toBe('OpenSSH 8.2');
    expect(() => parseNmapXml('<foo/>')).toThrow(/nmap/);
  });
  it('guesses device types from vendor, ports and names', () => {
    const [nas, pi, printer] = parseNmapXml(NMAP);
    expect(guessDeviceType(nas!)).toBe('nas');
    expect(guessDeviceType(pi!)).toBe('sbc');
    expect(guessDeviceType(printer!)).toBe('printer');
    expect(guessDeviceType({ hostname: 'Janes-iPhone', vendor: null, os: null, ports: [] })).toBe('phone');
    expect(guessDeviceType({ hostname: null, vendor: null, os: null, ports: [] })).toBe('other');
  });
});

describe('lease files', () => {
  it('dnsmasq: skips the duid line and keeps v6 leases by address', () => {
    const t = `1735689600 aa:bb:cc:dd:ee:01 192.168.20.31 plug-1 01:aa:bb:cc:dd:ee:01
1735689600 aa:bb:cc:dd:ee:02 192.168.20.32 * *
duid 00:01:00:01:2c:aa
1735689600 12345678 fd00::31 plug-1 00:01:00:01:2c:aa`;
    const h = parseDnsmasqLeases(t);
    expect(h.map((x) => [x.key, x.hostname, x.ips])).toEqual([
      ['aa:bb:cc:dd:ee:01', 'plug-1', ['192.168.20.31']],
      ['aa:bb:cc:dd:ee:02', null, ['192.168.20.32']],
      ['fd00::31', 'plug-1', ['fd00::31']],
    ]);
    expect(detectDiscoveryFormat(t)).toBe('dnsmasq');
  });
  it('ISC: the last block for an address wins, free leases drop out, host blocks are reservations', () => {
    const t = `# comment
lease 192.168.1.10 { starts 1 2024/01/01 00:00:00; binding state active; hardware ethernet aa:00:00:00:00:10; client-hostname "laptop"; }
lease 192.168.1.11 { binding state active; hardware ethernet aa:00:00:00:00:11; }
lease 192.168.1.11 { binding state free; hardware ethernet aa:00:00:00:00:11; }
host printer { hardware ethernet aa:00:00:00:00:99; fixed-address 192.168.1.5; }`;
    const h = parseIscLeases(t);
    expect(h.map((x) => [x.key, x.hostname, x.reserved])).toEqual([
      ['aa:00:00:00:00:10', 'laptop', false],
      ['aa:00:00:00:00:99', 'printer', true],
    ]);
    expect(detectDiscoveryFormat(t)).toBe('isc');
  });
  it('Kea: columns by header, only live leases', () => {
    const t = `address,hwaddr,client_id,valid_lifetime,expire,subnet_id,fqdn_fwd,fqdn_rev,hostname,state
192.168.5.10,aa:bb:cc:00:00:10,,3600,1735689600,1,0,0,tv,0
192.168.5.11,aa:bb:cc:00:00:11,,3600,1735689600,1,0,0,old,2`;
    expect(parseKeaCsv(t).map((x) => x.hostname)).toEqual(['tv']);
    expect(detectDiscoveryFormat(t)).toBe('kea');
  });
  it('falls back to any line with a MAC', () => {
    const r = parseDiscovery('192.168.1.7 at 0:1b:63:84:45:e6 on en0 ifscope [ethernet]\nfoo bar');
    expect(r.format).toBe('generic');
    expect(r.hosts).toHaveLength(0); // "0:1b" isn't a full MAC: nothing invented
    const ok = parseDiscovery('kitchen-speaker 192.168.1.7 00:1b:63:84:45:e6');
    expect(ok.hosts[0]).toMatchObject({
      mac: '00:1b:63:84:45:e6',
      ips: ['192.168.1.7'],
      hostname: 'kitchen-speaker',
    });
  });
});

describe('planDiscovery', () => {
  const plan: PlanIndex = {
    devices: [
      {
        id: 'd-nas',
        name: 'nas-01',
        type: 'nas',
        status: 'active',
        hostname: null,
        vendor: null,
        os: null,
        macs: ['00:11:32:aa:bb:cc'],
      },
      {
        id: 'd-pi',
        name: 'pihole',
        type: 'sbc',
        status: 'active',
        hostname: 'pihole',
        vendor: 'Raspberry Pi',
        os: 'Debian',
        macs: [],
      },
      {
        id: 'd-old',
        name: 'old-pc',
        type: 'desktop',
        status: 'retired',
        hostname: null,
        vendor: null,
        os: null,
        macs: [],
      },
    ],
    interfaceMacs: [{ deviceId: 'd-pi', mac: 'b8:27:eb:01:02:03' }],
    ips: [
      { deviceId: 'd-nas', address: '192.168.10.20', dnsName: null },
      { deviceId: 'd-old', address: '192.168.10.50', dnsName: null },
    ],
  };
  it('matches by MAC, then IP, and proposes only real changes', () => {
    const rows = planDiscovery(parseNmapXml(NMAP), plan);
    const [nas, pi, printer] = rows;
    expect(nas!.match).toMatchObject({ deviceId: 'd-nas', by: 'mac' });
    expect(nas!.action).toBe('update');
    expect(nas!.changes).toEqual([
      'set host name nas-01',
      'set OS "Linux 5.X"',
      'set vendor "Synology Incorporated"',
    ]);
    expect(pi!.match).toMatchObject({ deviceId: 'd-pi', by: 'mac' });
    expect(pi!.changes).toEqual(['add IP 192.168.10.99']);
    expect(printer!.match).toMatchObject({ deviceId: 'd-old', by: 'ip' });
    expect(printer!.warnings[0]).toMatch(/retired/);
  });
  it('creates unmatched hosts with unique names and warns about taken IPs', () => {
    const rows = planDiscovery(
      [
        {
          key: 'aa:00:00:00:00:01',
          mac: 'aa:00:00:00:00:01',
          ips: ['192.168.10.20'],
          hostname: 'nas-01',
          vendor: null,
          os: null,
          ports: [],
          reserved: false,
        },
      ],
      {
        ...plan,
        devices: plan.devices.map((d) => (d.id === 'd-nas' ? { ...d, macs: ['aa:00:00:00:00:99'] } : d)),
      },
    );
    // The IP matches nas-01, so it's an update, but the MAC is new.
    expect(rows[0]!.match?.by).toBe('ip');
    expect(rows[0]!.changes).toContain('add MAC aa:00:00:00:00:01');
    const fresh = planDiscovery(
      [
        {
          key: 'x',
          mac: null,
          ips: ['10.9.9.9'],
          hostname: 'pihole',
          vendor: null,
          os: null,
          ports: [],
          reserved: false,
        },
      ],
      { devices: [], interfaceMacs: [], ips: [] },
    );
    expect(fresh[0]!.proposed).toEqual({ name: 'pihole', type: 'sbc' });
    const clash = planDiscovery(
      [
        {
          key: 'y',
          mac: 'aa:aa:aa:aa:aa:aa',
          ips: ['10.0.0.9'],
          hostname: 'old-pc',
          vendor: null,
          os: null,
          ports: [],
          reserved: false,
        },
      ],
      { devices: [plan.devices[2]!].map((d) => ({ ...d, name: 'other' })), interfaceMacs: [], ips: [] },
    );
    expect(clash[0]!.proposed?.name).toBe('old-pc');
  });
});

describe('CSV', () => {
  it('parses quotes, doubled quotes, CRLF, BOM and semicolons', () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\r\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
    ]);
    expect(parseCsv('a;b\n1;2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseCsv('a,b\n"multi\nline",2\n\n')).toEqual([
      ['a', 'b'],
      ['multi\nline', '2'],
    ]);
    expect(toCsv([['a,b', 'c"d', null, 3]])).toBe('"a,b","c""d",,3\n');
  });
  it('guesses the mapping from headers and aliases', () => {
    expect(
      guessCsvMapping(['Device Name', 'Manufacturer', 'MAC Address', 'IP', 'Location', 'Cost', 'Junk']),
    ).toEqual({
      'Device Name': 'name',
      Manufacturer: 'vendor',
      'MAC Address': 'mac',
      IP: 'ip',
      Location: 'room',
      Cost: 'price',
      Junk: '',
    });
  });
  it('maps and validates a row', () => {
    const headers = ['name', 'type', 'mac', 'ip', 'purchased', 'price', 'tags', 'U'];
    const mapping = guessCsvMapping(headers);
    expect(mapping.U).toBe('rackU');
    const ok = mapCsvRow(
      headers,
      [
        'Core switch',
        'Switches',
        'AA-BB-CC-00-11-22',
        '192.168.1.2/24',
        '3 Mar 2024',
        '$1,299.50',
        'core; rack',
        '12',
      ],
      mapping,
      2,
    );
    expect(ok).toMatchObject({
      name: 'Core switch',
      type: 'switch',
      mac: 'aa:bb:cc:00:11:22',
      ip: '192.168.1.2',
      purchaseDate: '2024-03-03',
      purchasePriceCents: 129950,
      tags: ['core', 'rack'],
      rackU: 12,
      errors: [],
    });
    const bad = mapCsvRow(
      headers,
      ['', 'spaceship', 'nope', '999.1.1.1', '31/31/2024', 'free', '', '99'],
      mapping,
      3,
    );
    expect(bad.type).toBe('other');
    expect(bad.errors).toEqual([
      'unknown type "spaceship" (imported as Other)',
      '"nope" isn\'t a MAC address',
      '"999.1.1.1" isn\'t an IP address',
      'rack U "99" isn\'t 1–60',
      'price "free" isn\'t a number',
      'no name',
      'purchase date "31/31/2024" isn\'t a date (use YYYY-MM-DD)',
    ]);
  });
  it('parses money and loose dates', () => {
    expect(parseMoneyCents('1.299,50 €')).toBe(129950);
    expect(parseMoneyCents('12')).toBe(1200);
    expect(parseLooseDate('2024/2/30')).toBeNull();
    expect(parseLooseDate('Feb 29, 2024')).toBe('2024-02-29');
  });
});

// ---------------------------------------------------------------- generators

const hostBase = (over: Partial<ExportHost>): ExportHost => ({
  id: over.name ?? 'h',
  name: 'h',
  type: 'server',
  status: 'active',
  hostname: null,
  vendor: null,
  model: null,
  serial: null,
  os: null,
  firmware: null,
  room: null,
  floor: null,
  rack: null,
  rackU: null,
  rackUnits: null,
  critical: false,
  macs: [],
  tags: [],
  notes: null,
  ips: [],
  ...over,
});

const PLAN: ExportPlan = {
  site: 'Home',
  domain: 'lan',
  generatedAt: '2026-01-01',
  vlans: [
    { vid: 10, name: 'Management', role: 'management', purpose: null, internet: 'allow' },
    { vid: 20, name: 'IoT', role: 'iot', purpose: null, internet: 'deny' },
  ],
  subnets: [
    {
      cidr: '192.168.10.0/24',
      family: 4,
      vid: 10,
      vlanName: 'Management',
      gateway: '192.168.10.1',
      dns: ['192.168.10.53', '2606:4700::1111'],
      ntp: ['192.168.10.1'],
      domain: null,
      ranges: [{ start: '192.168.10.100', end: '192.168.10.199' }],
      dhcpServer: null,
      notes: null,
    },
    {
      cidr: '192.168.20.0/24',
      family: 4,
      vid: 20,
      vlanName: 'IoT',
      gateway: '192.168.20.1',
      dns: ['192.168.10.53'],
      ntp: [],
      domain: 'iot.lan',
      ranges: [{ start: '192.168.20.50', end: '192.168.20.150' }],
      dhcpServer: null,
      notes: null,
    },
  ],
  hosts: [
    hostBase({
      name: 'Pi Hole',
      type: 'sbc',
      macs: ['b8:27:eb:00:00:53'],
      ips: [
        {
          address: '192.168.10.53',
          kind: 'reservation',
          dnsName: null,
          mac: null,
          interface: 'eth0',
          cidr: '192.168.10.0/24',
          vid: 10,
        },
      ],
    }),
    hostBase({
      name: 'nas-01',
      type: 'nas',
      vendor: 'Synology',
      model: 'DS920+',
      tags: ['backup'],
      room: 'Office',
      ips: [
        {
          address: '192.168.10.20',
          kind: 'static',
          dnsName: null,
          mac: null,
          interface: null,
          cidr: '192.168.10.0/24',
          vid: 10,
        },
        {
          address: '192.168.20.20',
          kind: 'reservation',
          dnsName: null,
          mac: null,
          interface: null,
          cidr: '192.168.20.0/24',
          vid: 20,
        },
        {
          address: 'fd00::20',
          kind: 'static',
          dnsName: null,
          mac: null,
          interface: null,
          cidr: null,
          vid: null,
        },
      ],
    }),
    hostBase({
      name: 'plug',
      type: 'iot_device',
      ips: [
        {
          address: '192.168.20.77',
          kind: 'dynamic',
          dnsName: null,
          mac: null,
          interface: null,
          cidr: '192.168.20.0/24',
          vid: 20,
        },
      ],
    }),
    hostBase({
      name: 'retired-box',
      status: 'retired',
      ips: [
        {
          address: '192.168.10.9',
          kind: 'static',
          dnsName: null,
          mac: null,
          interface: null,
          cidr: null,
          vid: 10,
        },
      ],
    }),
  ],
  interfaces: [
    {
      device: 'nas-01',
      name: 'eth0',
      media: 'rj45',
      speedMbps: 2500,
      mac: null,
      mode: 'access',
      untaggedVid: 10,
      taggedVids: [],
    },
  ],
  links: [
    {
      aDevice: 'nas-01',
      aPort: 'eth0',
      aPassive: false,
      bDevice: 'sw-core',
      bPort: 'p1',
      bPassive: false,
      cableType: 'cat6',
      status: 'installed',
      label: 'C-01',
      color: '#3B82F6',
      lengthM: 2.5,
    },
    {
      aDevice: 'nas-01',
      aPort: 'eth1',
      aPassive: false,
      bDevice: 'pp-1',
      bPort: '1',
      bPassive: true,
      cableType: 'cat6',
      status: 'installed',
      label: null,
      color: null,
      lengthM: null,
    },
  ],
  policies: [
    { src: 20, dst: 10, action: 'limited', ports: ['53/udp', '8000-8100/tcp'] },
    { src: 10, dst: 20, action: 'allow', ports: [] },
  ],
  racks: [{ name: 'Rack A', units: 12, room: 'Office' }],
  services: [
    {
      name: 'Pi-hole',
      kind: 'container',
      host: 'Pi Hole',
      parent: null,
      version: '6',
      ports: ['53/udp'],
      exposure: 'lan',
      url: null,
      provides: ['dns'],
    },
  ],
  ssids: [{ name: 'Home', vid: 10, security: 'wpa3', bands: ['5'], hidden: false, isolation: false }],
};

describe('DNS records', () => {
  it('names records uniquely, skips dynamic and retired, keeps A and AAAA together', () => {
    expect(dnsLabel('Pi Hole (main)')).toBe('pi-hole-main');
    expect(dnsLabel('---')).toBe('host');
    const recs = dnsRecords(PLAN);
    expect(recs.map((r) => [r.name, r.address, r.kind])).toEqual([
      ['nas-01', '192.168.10.20', 'static'],
      ['pi-hole', '192.168.10.53', 'reservation'],
      ['nas-01-2', '192.168.20.20', 'reservation'],
      ['nas-01', 'fd00::20', 'static'],
    ]);
    expect(recs[1]!.mac).toBe('b8:27:eb:00:00:53');
  });
});

describe('generators', () => {
  it('dnsmasq: scopes per VLAN, IPv4-only options, reservations and records', () => {
    const c = genDnsmasq(PLAN, { leaseTime: '24h' })[0]!.content;
    expect(c).toContain('dhcp-range=set:vlan10,192.168.10.100,192.168.10.199,255.255.255.0,24h');
    expect(c).toContain('dhcp-option=tag:vlan10,option:dns-server,192.168.10.53\n');
    expect(c).toContain('dhcp-option=tag:vlan10,option:ntp-server,192.168.10.1');
    expect(c).toContain('dhcp-option=tag:vlan20,option:domain-name,iot.lan');
    expect(c).toContain('dhcp-host=b8:27:eb:00:00:53,192.168.10.53,pi-hole');
    expect(c).toMatch(/# nas-01 192\.168\.20\.20: reservation without a MAC/);
    expect(c).toContain('host-record=nas-01.lan,nas-01,192.168.10.20,fd00::20');
    expect(c).not.toContain('192.168.20.77');
    expect(c).not.toContain('retired');
  });
  it('hosts and Pi-hole', () => {
    expect(genHosts(PLAN)[0]!.content).toMatch(/192\.168\.10\.53\s+pi-hole\.lan pi-hole/);
    const v6 = genPihole(PLAN)[0]!;
    expect(v6.name).toBe('pihole.toml');
    expect(v6.content).toContain('"192.168.10.53 pi-hole.lan pi-hole",');
    expect(v6.content).toContain('"b8:27:eb:00:00:53,192.168.10.53,pi-hole",');
    expect(genPihole(PLAN, { version: '5' }).map((f) => f.name)).toEqual([
      'custom.list',
      '04-pihole-static-dhcp.conf',
    ]);
  });
  it('MikroTik: VLANs, pools, leases, policy and the default drop', () => {
    const c = genMikrotik(PLAN)[0]!.content;
    expect(c).toContain('add interface=bridge name=vlan20 vlan-id=20 comment="IoT"');
    expect(c).toContain('add address=192.168.10.1/24 interface=vlan10');
    expect(c).toContain('add name=pool-vlan10 ranges=192.168.10.100-192.168.10.199');
    expect(c).toContain(
      'add address=192.168.10.53 mac-address=B8:27:EB:00:00:53 server=dhcp-vlan10 comment="Pi Hole"',
    );
    expect(c).toContain('protocol=udp dst-port=53 in-interface=vlan20 out-interface=vlan10');
    expect(c).toContain('protocol=tcp dst-port=8000-8100');
    expect(c.indexOf('action=accept in-interface=vlan10 out-interface=vlan20')).toBeGreaterThan(0);
    expect(c).toContain('in-interface-list=homenet-vlans out-interface-list=homenet-vlans');
    expect(c).toContain('in-interface=vlan20 out-interface-list=WAN');
    expect(c).not.toMatch(/\$[a-z]/i);
  });
  it('OpenWrt: offsets, zones and forwardings', () => {
    const [net, dhcp, fw] = genOpenwrt(PLAN);
    expect(net!.content).toContain("option device 'br-lan.10'");
    expect(dhcp!.content).toContain("option start '100'");
    expect(dhcp!.content).toContain("option limit '100'");
    expect(dhcp!.content).toContain("list dhcp_option '6,192.168.10.53'");
    expect(fw!.content).toMatch(/name 'vlan20'[\s\S]*?option input 'REJECT'/);
    expect(fw!.content).toContain("option dest_port '8000:8100'");
    expect(fw!.content).toMatch(/config forwarding\n\toption src 'vlan10'\n\toption dest 'wan'/);
    expect(fw!.content).not.toMatch(/option src 'vlan20'\n\toption dest 'wan'/);
  });
  it('OPNsense and pfSense XML', () => {
    const o = genOpnsense(PLAN, { parent: 'igc1' })[0]!;
    expect(o.name).toBe('opnsense-homenet.xml');
    expect(o.content).toContain('<vlanif>igc1.10</vlanif>');
    expect(o.content).toContain('<staticmap><mac>b8:27:eb:00:00:53</mac><ipaddr>192.168.10.53</ipaddr>');
    expect(o.content).toContain('<rr>AAAA</rr><server>fd00::20</server>');
    expect(o.content).toMatch(
      /<type>pass<\/type><interface>opt2<\/interface>.*<protocol>udp<\/protocol>.*<port>53<\/port>/,
    );
    expect(o.content).toMatch(/<type>block<\/type><interface>opt2<\/interface>/);
    expect(o.content).not.toMatch(/IoT to anywhere/);
    const p = genOpnsense(PLAN, { variant: 'pfsense' })[0]!;
    expect(p.content).toContain('<pfsense>');
    expect(p.content).toContain('<hosts><host>pi-hole</host>');
  });
  it('Ansible YAML and INI', () => {
    const y = genAnsible(PLAN)[0]!.content;
    expect(y).toContain('    nas-01:\n      ansible_host: "192.168.10.20"');
    expect(y).toContain('    type_nas:\n      hosts:\n        nas-01: {}');
    expect(y).toContain('    room_office:');
    expect(y).toContain('    vlan_10_management:');
    expect(y).toContain('1 device(s) have no static or reserved address');
    const ini = genAnsible(PLAN, { format: 'ini' })[0]!.content;
    expect(ini).toContain('[tag_backup]\nnas-01');
  });
  it('NetBox CSVs', () => {
    expect(netboxIfType('rj45', 2500)).toBe('2.5gbase-t');
    const files = genNetbox(PLAN);
    const byName = Object.fromEntries(files.map((f) => [f.name, f.content]));
    expect(Object.keys(byName)).toContain('devices.csv');
    expect(byName['devices.csv']).toContain('nas-01,NAS,Synology,DS920+,Home,active');
    expect(byName['devices.csv']).toContain('retired-box,Server,Generic,Server,Home,decommissioning');
    expect(byName['ip_addresses.csv']).toContain('192.168.20.77/24,dhcp');
    expect(byName['ip_addresses.csv']).toContain('fd00::20/128,active');
    expect(byName['cables.csv']!.trim().split('\n')).toHaveLength(2);
    expect(byName['cables.csv']).toContain('cat6,connected,C-01,3b82f6,2.5,m');
  });
  it('Markdown documentation', () => {
    const [doc, wiki] = genMarkdown(PLAN, { wiki: [{ title: 'Restore', slug: 'restore', body: 'Steps' }] });
    expect(doc!.name).toBe('home-network.md');
    expect(doc!.content).toContain('| 10 | Management | Management | allow | 192.168.10.0/24 |');
    expect(doc!.content).toContain('limited (53/udp, 8000-8100/tcp)');
    expect(doc!.content).not.toMatch(/passphrase|password:/i);
    expect(wiki).toEqual({ name: 'wiki/restore.md', mime: 'text/markdown', content: '# Restore\n\nSteps\n' });
  });
});

describe('core services', () => {
  const input: CoreInput = {
    devices: [
      { id: 'fw', name: 'fw-01', type: 'firewall', status: 'active', onUps: true },
      { id: 'pve', type: 'other', name: 'pve-01', status: 'active', onUps: false },
      { id: 'tv', type: 'other', name: 'tv', status: 'active', onUps: false },
      { id: 'cam', type: 'other', name: 'cam-1', status: 'active', onUps: false },
    ],
    services: [
      { id: 'vm', name: 'docker-vm', hostDeviceId: 'pve', parentServiceId: null, provides: [] },
      { id: 'pihole', name: 'Pi-hole', hostDeviceId: null, parentServiceId: 'vm', provides: ['dns'] },
      { id: 'proxy', name: 'Caddy', hostDeviceId: null, parentServiceId: 'vm', provides: ['reverse_proxy'] },
      { id: 'ha', name: 'Home Assistant', hostDeviceId: 'pve', parentServiceId: null, provides: [] },
      { id: 'addon', name: 'HA add-on', hostDeviceId: null, parentServiceId: 'ha', provides: [] },
    ],
    serviceDeps: [{ serviceId: 'ha', dependsOnServiceId: 'proxy' }],
    subnets: [
      {
        id: 's10',
        cidr: '192.168.10.0/24',
        label: 'VLAN 10',
        vlanId: 'v10',
        gateway: '192.168.10.1',
        dns: ['192.168.10.53'],
        ntp: [],
        dhcpServerId: null,
        hasDhcpRange: true,
      },
      {
        id: 's30',
        cidr: '192.168.30.0/24',
        label: 'VLAN 30',
        vlanId: 'v30',
        gateway: '192.168.30.1',
        dns: ['192.168.10.53', '192.168.10.99', '9.9.9.9'],
        ntp: [],
        dhcpServerId: 'fw',
        hasDhcpRange: true,
      },
    ],
    ips: [
      { deviceId: 'fw', address: '192.168.10.1', subnetId: 's10', kind: 'static' },
      { deviceId: 'fw', address: '192.168.30.1', subnetId: 's30', kind: 'static' },
      { deviceId: 'pve', address: '192.168.10.53', subnetId: 's10', kind: 'dynamic' },
      { deviceId: 'tv', address: '192.168.10.70', subnetId: 's10', kind: 'dynamic' },
      { deviceId: 'cam', address: '192.168.30.5', subnetId: 's30', kind: 'static' },
    ],
    policies: [],
  };
  it('resolves DNS to the service, walks the host chain and finds what breaks', () => {
    const r = coreServices(input);
    const dns = r.providers.find((p) => p.key === 'service:pihole')!;
    expect(dns.roles).toEqual(['dns']);
    expect(dns.runsOn).toEqual(['pve-01', 'docker-vm']);
    expect(dns.onUps).toBe(false);
    expect(dns.subnetIds).toEqual(['s10', 's30']);
    expect(dns.affectedDeviceIds.sort()).toEqual(['cam', 'fw', 'tv']);
    expect(dns.warnings.join(' ')).toMatch(/dynamic address/);
    const proxy = r.providers.find((p) => p.key === 'service:proxy')!;
    expect(proxy.affectedServiceIds.sort()).toEqual(['addon', 'ha']);
    expect(r.providers.find((p) => p.key === 'addr:9.9.9.9')!.kind).toBe('external');
    expect(r.providers.find((p) => p.key === 'addr:192.168.10.99')!.kind).toBe('unknown');
  });
  it('assumes the gateway serves DHCP and raises subnet warnings', () => {
    const r = coreServices(input);
    const s10 = r.subnets.find((s) => s.id === 's10')!;
    expect(s10.dhcp).toBe('device:fw');
    expect(s10.dhcpAssumed).toBe(true);
    expect(s10.warnings.map((w) => w.code).sort()).toEqual(['dns-single', 'provider-dynamic']);
    const s30 = r.subnets.find((s) => s.id === 's30')!;
    expect(s30.dhcpAssumed).toBe(false);
    // Default policy denies VLAN 30 → VLAN 10, where its DNS lives.
    expect(s30.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['dns-unknown', 'dns-blocked']));
    expect(s10.gatewayAssumed).toBe(false);
    const fw = r.providers.find((p) => p.key === 'device:fw')!;
    expect(fw.roles).toEqual(['gateway', 'dhcp']);
    // DHCP affects only clients with dynamic or reserved addresses (plus the gateway role's devices).
    expect(fw.affectedDeviceIds.sort()).toEqual(['cam', 'pve', 'tv']);
  });
  it("a gateway address on no device is the router's", () => {
    const r = coreServices({ ...input, ips: input.ips.filter((ip) => ip.address !== '192.168.30.1') });
    const s30 = r.subnets.find((s) => s.id === 's30')!;
    expect(s30.gateway).toBe('device:fw');
    expect(s30.gatewayAssumed).toBe(true);
    expect(s30.warnings.map((w) => w.code)).not.toContain('gateway-unknown');
    // DNS/NTP handed out at that unheld gateway address resolve to the router too.
    const r2 = coreServices({
      ...input,
      ips: input.ips.filter((ip) => ip.address !== '192.168.30.1'),
      subnets: input.subnets.map((s) =>
        s.id === 's30' ? { ...s, dns: ['192.168.30.1'], ntp: ['192.168.30.1'] } : s,
      ),
    });
    const v30 = r2.subnets.find((s) => s.id === 's30')!;
    expect(v30.dns).toEqual(['device:fw']);
    expect(v30.ntp).toEqual(['device:fw']);
  });
  it('a limited policy that allows 53/udp clears the blocked warning', () => {
    const r = coreServices({
      ...input,
      policies: [{ srcVlanId: 'v30', dstVlanId: 'v10', action: 'limited', ports: ['53/udp'] }],
    });
    expect(r.subnets.find((s) => s.id === 's30')!.warnings.map((w) => w.code)).not.toContain('dns-blocked');
  });
});

describe('suggestName', () => {
  const naming = zStandards.parse({ naming: { enabled: true, prefixes: { switch: 'sw-' } } }).naming;
  it('uses the default pattern and the type when there is no prefix', () => {
    expect(suggestName(naming, { type: 'switch', room: 'Living Room' }, ['sw-living-room-1'])).toBe(
      'sw-living-room-2',
    );
    expect(suggestName(naming, { type: 'access_point' }, [])).toBe('access-point-1');
  });
  it('honours a custom pattern and the case', () => {
    const custom = { ...naming, case: 'snake' as const, pattern: '{floor}-{type}{nn}' };
    expect(suggestName(custom, { type: 'camera', floor: 'Ground' }, ['ground_camera01'])).toBe(
      'ground_camera02',
    );
    const fixed = { ...naming, pattern: '{prefix}core' };
    expect(suggestName(fixed, { type: 'switch' }, ['sw-core'])).toBe('sw-core-2');
  });
});
