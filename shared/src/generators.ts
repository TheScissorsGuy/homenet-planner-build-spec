/**
 * Exporters and config generators (§13.2). Each takes an ExportPlan (a flat, name-based copy of
 * one site's plan that the server builds from its snapshot) and returns text files. They are pure
 * functions so the preview and the download are byte-for-byte the same and tests need no DB.
 *
 * What goes where:
 * - DNS: every static or reserved address of a device that's planned or active gets a record
 *   (dynamic leases are left out: they move). Names come from the address's DNS name, else the
 *   device's host name, else its name, made DNS-safe and unique.
 * - DHCP: IPv4 subnets with a DHCP range get a scope; reservations with a known MAC get a fixed
 *   lease. Reservations without a MAC are listed as comments so nothing is silently dropped.
 * - Firewall: the VLAN × VLAN policy matrix and each VLAN's internet setting.
 * Generated configs are a starting point: every file says to review it before applying.
 */
import {
  DEVICE_TYPE_LABELS,
  PASSIVE_DEVICE_TYPES,
  VLAN_ROLE_LABELS,
  type DeviceType,
  type VlanRole,
} from './enums.js';
import { cidrInfo, compareIps, parseCidr, parseIp } from './ipam.js';
import { parsePortSpec } from './security.js';
import { toCsv } from './importers.js';

export interface GeneratedFile {
  name: string;
  mime: string;
  content: string;
}

export interface ExportIp {
  address: string;
  kind: 'static' | 'reservation' | 'dynamic';
  dnsName: string | null;
  /** The interface's MAC when the address is on one. */
  mac: string | null;
  interface: string | null;
  cidr: string | null;
  vid: number | null;
}

export interface ExportHost {
  id: string;
  name: string;
  type: DeviceType;
  status: 'planned' | 'active' | 'spare' | 'retired';
  hostname: string | null;
  vendor: string | null;
  model: string | null;
  serial: string | null;
  os: string | null;
  firmware: string | null;
  room: string | null;
  floor: string | null;
  rack: string | null;
  rackU: number | null;
  rackUnits: number | null;
  critical: boolean;
  macs: string[];
  tags: string[];
  notes: string | null;
  ips: ExportIp[];
}

export interface ExportSubnet {
  cidr: string;
  family: 4 | 6;
  vid: number | null;
  vlanName: string | null;
  gateway: string | null;
  dns: string[];
  ntp: string[];
  domain: string | null;
  ranges: Array<{ start: string; end: string }>;
  /** Name of the device that serves DHCP here, if set. */
  dhcpServer: string | null;
  notes: string | null;
}

export interface ExportPlan {
  site: string;
  /** Local DNS domain, e.g. "lan" or "home.arpa". */
  domain: string;
  generatedAt: string;
  vlans: Array<{
    vid: number;
    name: string;
    role: VlanRole | null;
    purpose: string | null;
    internet: 'allow' | 'limited' | 'deny';
  }>;
  subnets: ExportSubnet[];
  hosts: ExportHost[];
  interfaces: Array<{
    device: string;
    name: string;
    media: string;
    speedMbps: number | null;
    mac: string | null;
    mode: string;
    untaggedVid: number | null;
    taggedVids: number[];
  }>;
  links: Array<{
    aDevice: string;
    aPort: string;
    aPassive: boolean;
    bDevice: string;
    bPort: string;
    bPassive: boolean;
    cableType: string;
    status: string;
    label: string | null;
    color: string | null;
    lengthM: number | null;
  }>;
  /** Policy matrix cells between VLANs, by VID. */
  policies: Array<{ src: number; dst: number; action: 'allow' | 'limited' | 'deny'; ports: string[] }>;
  racks: Array<{ name: string; units: number; room: string | null }>;
  services: Array<{
    name: string;
    kind: string;
    host: string | null;
    parent: string | null;
    version: string | null;
    ports: string[];
    exposure: string;
    url: string | null;
    provides: string[];
  }>;
  ssids: Array<{
    name: string;
    vid: number | null;
    security: string;
    bands: string[];
    hidden: boolean;
    isolation: boolean;
  }>;
}

export type GeneratorOptions = Record<string, string | boolean | undefined>;

// ------------------------------------------------------------------ shared helpers

const LIVE = new Set(['planned', 'active']);
export const liveHosts = (p: ExportPlan): ExportHost[] => p.hosts.filter((h) => LIVE.has(h.status));

/** A DNS label: lowercase letters, digits and hyphens, 1–63 long. */
export function dnsLabel(s: string): string {
  const v = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63)
    .replace(/-$/, '');
  return v || 'host';
}

/** A domain made of DNS labels (keeps the dots). */
export const dnsDomain = (s: string): string =>
  s
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean)
    .map(dnsLabel)
    .join('.') || 'lan';

export interface DnsRecord {
  name: string;
  fqdn: string;
  address: string;
  family: 4 | 6;
  /** For reservations: the MAC to pin, if known. */
  mac: string | null;
  kind: ExportIp['kind'];
  vid: number | null;
  cidr: string | null;
  host: string;
}

/**
 * One record per static or reserved address of a live device, with unique names. A device's
 * first address takes its name; further addresses use their own DNS name or get "-2", "-3"….
 * An IPv4 and an IPv6 address may share a name (A + AAAA).
 */
export function dnsRecords(plan: ExportPlan): DnsRecord[] {
  const domain = dnsDomain(plan.domain);
  const out: DnsRecord[] = [];
  const owner = new Map<string, string>(); // name → host id (A and AAAA of one host may share it)
  const taken = new Set<string>(); // `${name}/${family}`
  for (const h of liveHosts(plan)) {
    const base = dnsLabel(h.hostname?.split('.')[0] || h.name);
    for (const ip of h.ips) {
      if (ip.kind === 'dynamic') continue;
      const parsed = parseIp(ip.address);
      if (!parsed) continue;
      const family = parsed.family;
      const want = ip.dnsName ? dnsLabel(ip.dnsName.split('.')[0]!) : base;
      const free = (n: string) => (owner.get(n) ?? h.id) === h.id && !taken.has(`${n}/${family}`);
      let name = want;
      for (let i = 2; !free(name); i++) name = `${want}-${i}`;
      owner.set(name, h.id);
      taken.add(`${name}/${family}`);
      out.push({
        name,
        fqdn: `${name}.${domain}`,
        address: ip.address,
        family,
        mac: (ip.mac ?? h.macs[0] ?? null)?.toLowerCase() ?? null,
        kind: ip.kind,
        vid: ip.vid,
        cidr: ip.cidr,
        host: h.name,
      });
    }
  }
  return out.sort((a, b) => a.family - b.family || compareIps(a.address, b.address));
}

/** Short tag/interface name for a subnet: vlan<vid>, or net<n> for an untagged one. */
const netTag = (s: ExportSubnet, i: number) => (s.vid != null ? `vlan${s.vid}` : `net${i + 1}`);
const dhcpScopes = (plan: ExportPlan) =>
  plan.subnets
    .map((s, i) => ({ s, tag: netTag(s, i), info: cidrInfo(s.cidr) }))
    .filter((x) => x.s.family === 4 && x.info);
const subnetLabel = (s: ExportSubnet) =>
  `${s.vid != null ? `VLAN ${s.vid}${s.vlanName ? ` ${s.vlanName}` : ''}` : 'Untagged'} — ${s.cidr}`;
const v4 = (list: string[]) => list.filter((a) => parseIp(a)?.family === 4);

function header(c: string, title: string, plan: ExportPlan, extra: string[] = []): string {
  const lines = [
    `HomeNet Planner: ${title} for "${plan.site}"`,
    `Generated ${plan.generatedAt}. Review before applying; it hasn't been tested against your hardware.`,
    ...extra,
  ];
  if (c === '<!--') return `<!--\n${lines.map((l) => `  ${l.replace(/--+/g, '-')}`).join('\n')}\n-->\n`;
  return lines.map((l) => `${c} ${l}`).join('\n') + '\n';
}

const reservationsWithoutMac = (recs: DnsRecord[], c: string) =>
  recs
    .filter((r) => r.kind === 'reservation' && r.family === 4 && !r.mac)
    .map((r) => `${c} ${r.host} ${r.address}: reservation without a MAC in the plan, so it can't be pinned`);

// ------------------------------------------------------------------ dnsmasq

export function genDnsmasq(plan: ExportPlan, opts: GeneratorOptions = {}): GeneratedFile[] {
  const domain = dnsDomain(plan.domain);
  const lease = String(opts.leaseTime || '12h');
  const recs = dnsRecords(plan);
  const L: string[] = [
    header('#', 'dnsmasq config', plan, ['Drop into /etc/dnsmasq.d/homenet.conf and restart dnsmasq.']),
    '',
  ];
  L.push(`domain=${domain}`, `local=/${domain}/`, 'expand-hosts', '');
  for (const { s, tag, info } of dhcpScopes(plan)) {
    L.push(`# ${subnetLabel(s)}`);
    if (!s.ranges.length) L.push('# no DHCP range in the plan');
    for (const r of s.ranges) L.push(`dhcp-range=set:${tag},${r.start},${r.end},${info!.netmask},${lease}`);
    if (s.ranges.length) {
      if (s.gateway) L.push(`dhcp-option=tag:${tag},option:router,${s.gateway}`);
      if (v4(s.dns).length) L.push(`dhcp-option=tag:${tag},option:dns-server,${v4(s.dns).join(',')}`);
      if (v4(s.ntp).length) L.push(`dhcp-option=tag:${tag},option:ntp-server,${v4(s.ntp).join(',')}`);
      if (s.domain && dnsDomain(s.domain) !== domain)
        L.push(`dhcp-option=tag:${tag},option:domain-name,${dnsDomain(s.domain)}`);
    }
    L.push('');
  }
  const pinned = recs.filter((r) => r.kind === 'reservation' && r.family === 4 && r.mac);
  if (pinned.length || reservationsWithoutMac(recs, '#').length) {
    L.push('# Reservations');
    for (const r of pinned) L.push(`dhcp-host=${r.mac},${r.address},${r.name}`);
    L.push(...reservationsWithoutMac(recs, '#'), '');
  }
  L.push('# Local DNS');
  const byName = new Map<string, DnsRecord[]>();
  for (const r of recs) byName.set(r.name, [...(byName.get(r.name) ?? []), r]);
  for (const [name, rs] of byName) {
    const a = rs.find((r) => r.family === 4)?.address;
    const aaaa = rs.find((r) => r.family === 6)?.address;
    L.push(`host-record=${name}.${domain},${name}${a ? `,${a}` : ''}${aaaa ? `,${aaaa}` : ''}`);
  }
  return [{ name: 'homenet-dnsmasq.conf', mime: 'text/plain', content: L.join('\n') + '\n' }];
}

// ------------------------------------------------------------------ hosts

export function genHosts(plan: ExportPlan): GeneratedFile[] {
  const recs = dnsRecords(plan);
  const w = Math.max(15, ...recs.map((r) => r.address.length));
  const L = [
    header('#', 'hosts file', plan, [
      'Append to /etc/hosts (or C:\\Windows\\System32\\drivers\\etc\\hosts).',
    ]),
    '',
  ];
  for (const r of recs) L.push(`${r.address.padEnd(w)}  ${r.fqdn} ${r.name}`);
  return [{ name: 'hosts', mime: 'text/plain', content: L.join('\n') + '\n' }];
}

// ------------------------------------------------------------------ Pi-hole

export function genPihole(plan: ExportPlan, opts: GeneratorOptions = {}): GeneratedFile[] {
  const recs = dnsRecords(plan);
  const pinned = recs.filter((r) => r.kind === 'reservation' && r.family === 4 && r.mac);
  if (String(opts.version ?? '6') === '5') {
    const custom = [
      header('#', 'Pi-hole v5 local DNS (custom.list)', plan, [
        'Replace /etc/pihole/custom.list, then: pihole restartdns',
      ]),
      '',
    ];
    for (const r of recs) custom.push(`${r.address} ${r.fqdn} ${r.name}`);
    const dhcp = [
      header('#', 'Pi-hole v5 static DHCP leases', plan, [
        'Save as /etc/dnsmasq.d/04-pihole-static-dhcp.conf (only if Pi-hole serves DHCP).',
      ]),
      '',
      ...pinned.map((r) => `dhcp-host=${r.mac},${r.address},${r.name}`),
      ...reservationsWithoutMac(recs, '#'),
    ];
    return [
      { name: 'custom.list', mime: 'text/plain', content: custom.join('\n') + '\n' },
      { name: '04-pihole-static-dhcp.conf', mime: 'text/plain', content: dhcp.join('\n') + '\n' },
    ];
  }
  const q = (s: string) => JSON.stringify(s);
  const L = [
    header('#', 'Pi-hole v6 settings (pihole.toml)', plan, [
      'Merge these keys into /etc/pihole/pihole.toml, or paste the lists into Settings › Local DNS and Settings › DHCP.',
    ]),
    '',
    '[dns]',
    '  hosts = [',
    ...recs.map((r) => `    ${q(`${r.address} ${r.fqdn} ${r.name}`)},`),
    '  ]',
    '',
    '[dhcp]',
    '  hosts = [',
    ...pinned.map((r) => `    ${q(`${r.mac},${r.address},${r.name}`)},`),
    '  ]',
    ...reservationsWithoutMac(recs, '#'),
  ];
  return [{ name: 'pihole.toml', mime: 'text/plain', content: L.join('\n') + '\n' }];
}

// ------------------------------------------------------------------ firewall helpers

interface Rule {
  src: number;
  dst: number;
  action: 'accept' | 'drop';
  proto: 'tcp' | 'udp' | 'icmp' | null;
  ports: string | null;
  note: string;
}

/** The policy matrix as ordered rules: per pair, limited ports first, then the pair's accept/drop. */
function policyRules(plan: ExportPlan): Rule[] {
  const name = (vid: number) => plan.vlans.find((v) => v.vid === vid)?.name ?? `VLAN ${vid}`;
  const routed = new Set(plan.subnets.map((s) => s.vid).filter((v): v is number => v != null));
  const out: Rule[] = [];
  for (const p of [...plan.policies].sort((a, b) => a.src - b.src || a.dst - b.dst)) {
    if (p.src === p.dst || !routed.has(p.src) || !routed.has(p.dst)) continue;
    const note = `${name(p.src)} → ${name(p.dst)}: ${p.action}`;
    if (p.action === 'limited') {
      for (const spec of p.ports) {
        const ps = parsePortSpec(spec);
        if (!ps) continue;
        out.push({
          src: p.src,
          dst: p.dst,
          action: 'accept',
          proto: ps.kind === 'icmp' ? 'icmp' : ps.protocol,
          ports: ps.kind === 'range' ? (ps.from === ps.to ? String(ps.from) : `${ps.from}-${ps.to}`) : null,
          note: `${note} ${spec}`,
        });
      }
    }
    out.push({
      src: p.src,
      dst: p.dst,
      action: p.action === 'allow' ? 'accept' : 'drop',
      proto: null,
      ports: null,
      note,
    });
  }
  return out;
}

// ------------------------------------------------------------------ MikroTik RouterOS

const ros = (s: string) => `"${s.replace(/[\\"$?]/g, (c) => `\\${c}`)}"`;

export function genMikrotik(plan: ExportPlan, opts: GeneratorOptions = {}): GeneratedFile[] {
  const bridge = String(opts.bridge || 'bridge');
  const lease = String(opts.leaseTime || '12h');
  const domain = dnsDomain(plan.domain);
  const recs = dnsRecords(plan);
  const ifName = (vid: number | null) => (vid != null ? `vlan${vid}` : bridge);
  const vlanName = (vid: number) => plan.vlans.find((v) => v.vid === vid)?.name ?? `VLAN ${vid}`;
  const L = [
    header('#', 'RouterOS script', plan, [
      `Assumes a VLAN-filtering bridge named "${bridge}" and an interface list "WAN". Add your trunk and access ports to /interface bridge vlan yourself.`,
      'Import with: /import file-name=homenet.rsc',
    ]),
  ];
  const vids = [...new Set(plan.subnets.map((s) => s.vid).filter((v): v is number => v != null))].sort(
    (a, b) => a - b,
  );
  if (vids.length) {
    L.push('/interface vlan');
    for (const vid of vids)
      L.push(`add interface=${bridge} name=${ifName(vid)} vlan-id=${vid} comment=${ros(vlanName(vid))}`);
    L.push('/interface bridge vlan');
    for (const vid of vids) L.push(`add bridge=${bridge} tagged=${bridge} vlan-ids=${vid}`);
    L.push(
      '/interface list',
      'add name=homenet-vlans comment="VLANs from HomeNet Planner"',
      '/interface list member',
    );
    for (const vid of vids) L.push(`add list=homenet-vlans interface=${ifName(vid)}`);
  }
  L.push('/ip address');
  for (const s of plan.subnets) {
    const c = parseCidr(s.cidr);
    if (s.family === 4 && s.gateway && c)
      L.push(
        `add address=${s.gateway}/${c.prefix} interface=${ifName(s.vid)} comment=${ros(subnetLabel(s))}`,
      );
  }
  const scopes = dhcpScopes(plan).filter((x) => x.s.ranges.length);
  if (scopes.length) {
    L.push('/ip pool');
    for (const { s, tag } of scopes)
      L.push(`add name=pool-${tag} ranges=${s.ranges.map((r) => `${r.start}-${r.end}`).join(',')}`);
    L.push('/ip dhcp-server');
    for (const { s, tag } of scopes)
      L.push(`add address-pool=pool-${tag} interface=${ifName(s.vid)} lease-time=${lease} name=dhcp-${tag}`);
    L.push('/ip dhcp-server network');
    for (const { s } of scopes) {
      const parts = [`add address=${s.cidr}`];
      if (s.gateway) parts.push(`gateway=${s.gateway}`);
      if (v4(s.dns).length) parts.push(`dns-server=${v4(s.dns).join(',')}`);
      if (v4(s.ntp).length) parts.push(`ntp-server=${v4(s.ntp).join(',')}`);
      parts.push(`domain=${s.domain ? dnsDomain(s.domain) : domain}`);
      L.push(parts.join(' '));
    }
    const pinned = recs.filter((r) => r.kind === 'reservation' && r.family === 4 && r.mac);
    if (pinned.length) {
      L.push('/ip dhcp-server lease');
      for (const r of pinned) {
        const scope = scopes.find((x) => x.s.cidr === r.cidr);
        L.push(
          `add address=${r.address} mac-address=${r.mac!.toUpperCase()}${scope ? ` server=dhcp-${scope.tag}` : ''} comment=${ros(r.host)}`,
        );
      }
    }
    L.push(...reservationsWithoutMac(recs, '#'));
  }
  if (recs.length) {
    L.push('/ip dns static');
    for (const r of recs) L.push(`add address=${r.address} name=${r.fqdn} comment=${ros(r.host)}`);
  }
  const rules = policyRules(plan);
  const denyNet = plan.vlans.filter((v) => v.internet === 'deny' && vids.includes(v.vid));
  if (rules.length || denyNet.length || vids.length > 1) {
    L.push('/ip firewall filter');
    L.push(
      'add chain=forward action=accept connection-state=established,related comment="homenet: established"',
    );
    for (const r of rules) {
      const parts = ['add chain=forward', `action=${r.action}`];
      if (r.proto) parts.push(`protocol=${r.proto}`);
      if (r.ports) parts.push(`dst-port=${r.ports}`);
      parts.push(
        `in-interface=${ifName(r.src)}`,
        `out-interface=${ifName(r.dst)}`,
        `comment=${ros(`homenet: ${r.note}`)}`,
      );
      L.push(parts.join(' '));
    }
    if (vids.length > 1)
      L.push(
        'add chain=forward action=drop in-interface-list=homenet-vlans out-interface-list=homenet-vlans comment="homenet: anything else between VLANs (the plan\'s default is deny)"',
      );
    for (const v of denyNet)
      L.push(
        `add chain=forward action=drop in-interface=${ifName(v.vid)} out-interface-list=WAN comment=${ros(`homenet: ${v.name} has no internet`)}`,
      );
  }
  return [{ name: 'homenet.rsc', mime: 'text/plain', content: L.join('\n') + '\n' }];
}

// ------------------------------------------------------------------ OpenWrt (UCI)

const uci = (s: string | number) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const ipToBig = (a: string) => parseIp(a)!.value;

export function genOpenwrt(plan: ExportPlan, opts: GeneratorOptions = {}): GeneratedFile[] {
  const dev = String(opts.device || 'br-lan');
  const lease = String(opts.leaseTime || '12h');
  const recs = dnsRecords(plan);
  const lockedDown = new Set<VlanRole>(['iot', 'iot_isolated', 'cameras', 'guest', 'dmz']);
  const scopes = dhcpScopes(plan);
  const vlanOf = (vid: number | null) => plan.vlans.find((v) => v.vid === vid);

  const net = [
    header('#', 'OpenWrt /etc/config/network additions', plan, [
      `Bridge VLANs on "${dev}"; add your ports to each bridge-vlan.`,
    ]),
    '',
  ];
  for (const { s, tag, info } of scopes) {
    if (s.vid != null) {
      net.push(
        'config bridge-vlan',
        `\toption device ${uci(dev)}`,
        `\toption vlan ${uci(s.vid)}`,
        `\t# list ports 'lan1:t'`,
        '',
      );
    }
    net.push(
      `config interface ${uci(tag)}`,
      `\toption device ${uci(s.vid != null ? `${dev}.${s.vid}` : dev)}`,
      `\toption proto 'static'`,
    );
    if (s.gateway) net.push(`\toption ipaddr ${uci(s.gateway)}`, `\toption netmask ${uci(info!.netmask!)}`);
    else net.push('\t# no gateway address in the plan');
    net.push('');
  }

  const dhcp = [header('#', 'OpenWrt /etc/config/dhcp additions', plan), ''];
  for (const { s, tag, info } of scopes) {
    dhcp.push(`config dhcp ${uci(tag)}`, `\toption interface ${uci(tag)}`);
    const r = s.ranges[0];
    if (!r) dhcp.push(`\toption ignore '1'`);
    else {
      const base = parseIp(info!.network)!.value;
      dhcp.push(
        `\toption start ${uci(String(ipToBig(r.start) - base))}`,
        `\toption limit ${uci(String(ipToBig(r.end) - ipToBig(r.start) + 1n))}`,
        `\toption leasetime ${uci(lease)}`,
      );
      for (const extra of s.ranges.slice(1))
        dhcp.push(
          `\t# also in the plan: ${extra.start}-${extra.end} (OpenWrt takes one range per interface)`,
        );
      if (v4(s.dns).length) dhcp.push(`\tlist dhcp_option ${uci(`6,${v4(s.dns).join(',')}`)}`);
      if (v4(s.ntp).length) dhcp.push(`\tlist dhcp_option ${uci(`42,${v4(s.ntp).join(',')}`)}`);
    }
    dhcp.push('');
  }
  for (const r of recs.filter((r) => r.kind === 'reservation' && r.family === 4 && r.mac))
    dhcp.push(
      'config host',
      `\toption name ${uci(r.name)}`,
      `\toption mac ${uci(r.mac!)}`,
      `\toption ip ${uci(r.address)}`,
      '',
    );
  dhcp.push(...reservationsWithoutMac(recs, '#'));
  for (const r of recs)
    dhcp.push('config domain', `\toption name ${uci(r.name)}`, `\toption ip ${uci(r.address)}`, '');

  const fw = [header('#', 'OpenWrt /etc/config/firewall additions', plan), ''];
  for (const { s, tag } of scopes) {
    const role = vlanOf(s.vid)?.role ?? null;
    const strict = role != null && lockedDown.has(role);
    fw.push(
      'config zone',
      `\toption name ${uci(tag)}`,
      `\tlist network ${uci(tag)}`,
      `\toption input ${uci(strict ? 'REJECT' : 'ACCEPT')}`,
      `\toption output 'ACCEPT'`,
      `\toption forward 'REJECT'`,
      '',
    );
    if (strict)
      fw.push(
        'config rule',
        `\toption name ${uci(`${tag}-dhcp-dns`)}`,
        `\toption src ${uci(tag)}`,
        `\toption proto 'tcp udp'`,
        `\toption dest_port '53 67'`,
        `\toption target 'ACCEPT'`,
        '',
      );
    const internet = vlanOf(s.vid)?.internet ?? 'allow';
    if (internet === 'allow')
      fw.push('config forwarding', `\toption src ${uci(tag)}`, `\toption dest 'wan'`, '');
    else if (internet === 'limited')
      fw.push(`# ${tag}: internet is "limited" in the plan; add rules to wan by hand`, '');
  }
  const tagOf = (vid: number) => scopes.find((x) => x.s.vid === vid)?.tag;
  for (const r of policyRules(plan)) {
    const src = tagOf(r.src);
    const dst = tagOf(r.dst);
    if (!src || !dst) continue;
    if (r.action === 'accept' && !r.proto)
      fw.push(
        `# ${r.note}`,
        'config forwarding',
        `\toption src ${uci(src)}`,
        `\toption dest ${uci(dst)}`,
        '',
      );
    else if (r.action === 'accept')
      fw.push(
        'config rule',
        `\toption name ${uci(r.note.slice(0, 60))}`,
        `\toption src ${uci(src)}`,
        `\toption dest ${uci(dst)}`,
        `\toption proto ${uci(r.proto!)}`,
        ...(r.ports ? [`\toption dest_port ${uci(r.ports.replace('-', ':'))}`] : []),
        `\toption target 'ACCEPT'`,
        '',
      );
    // Drops need no rule: zones forward REJECT by default.
  }
  return [
    { name: 'network', mime: 'text/plain', content: net.join('\n') + '\n' },
    { name: 'dhcp', mime: 'text/plain', content: dhcp.join('\n') + '\n' },
    { name: 'firewall', mime: 'text/plain', content: fw.join('\n') + '\n' },
  ];
}

// ------------------------------------------------------------------ OPNsense / pfSense

const x = (s: string | number) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const el = (name: string, v: string | number | null | undefined) =>
  v == null || v === '' ? `<${name}/>` : `<${name}>${x(v)}</${name}>`;

export function genOpnsense(plan: ExportPlan, opts: GeneratorOptions = {}): GeneratedFile[] {
  const variant = opts.variant === 'pfsense' ? 'pfsense' : 'opnsense';
  const parent = String(opts.parent || 'igb1');
  const domain = dnsDomain(plan.domain);
  const recs = dnsRecords(plan);
  const nets = plan.subnets
    .map((s, i) => ({ s, tag: netTag(s, i) }))
    .filter((n) => n.s.family === 4 && n.s.vid != null);
  const opt = new Map(nets.map((n, i) => [n.s.vid!, `opt${i + 1}`]));
  const vlanName = (vid: number) => plan.vlans.find((v) => v.vid === vid)?.name ?? `VLAN${vid}`;
  const I = (n: number) => '  '.repeat(n);
  const L: string[] = [
    '<?xml version="1.0"?>',
    header('<!--', `${variant === 'pfsense' ? 'pfSense' : 'OPNsense'} config sections`, plan, [
      `VLANs on ${parent}; interfaces are numbered opt1… here: renumber them to free slots in your config.xml.`,
      'Restore one area at a time (Diagnostics/System › Backup › Restore area) or copy sections into config.xml.',
    ]).trimEnd(),
    `<${variant}>`,
  ];
  L.push(`${I(1)}<vlans>`);
  for (const { s } of nets)
    L.push(
      `${I(2)}<vlan>${el('if', parent)}${el('tag', s.vid!)}${el('pcp', 0)}${el('descr', vlanName(s.vid!))}${el('vlanif', `${parent}.${s.vid}`)}</vlan>`,
    );
  L.push(`${I(1)}</vlans>`, `${I(1)}<interfaces>`);
  for (const { s } of nets) {
    const c = parseCidr(s.cidr)!;
    const key = opt.get(s.vid!)!;
    L.push(
      `${I(2)}<${key}>${el('descr', dnsLabel(vlanName(s.vid!)).toUpperCase().replace(/-/g, '_'))}${el('if', `${parent}.${s.vid}`)}${el('enable', 1)}${el('ipaddr', s.gateway)}${el('subnet', c.prefix)}</${key}>`,
    );
  }
  L.push(`${I(1)}</interfaces>`, `${I(1)}<dhcpd>`);
  for (const { s } of nets) {
    const key = opt.get(s.vid!)!;
    const r = s.ranges[0];
    L.push(`${I(2)}<${key}>`);
    if (r)
      L.push(`${I(3)}${el('enable', 1)}`, `${I(3)}<range>${el('from', r.start)}${el('to', r.end)}</range>`);
    for (const d of v4(s.dns)) L.push(`${I(3)}${el('dnsserver', d)}`);
    for (const n of v4(s.ntp)) L.push(`${I(3)}${el('ntpserver', n)}`);
    L.push(`${I(3)}${el('domain', s.domain ? dnsDomain(s.domain) : domain)}`);
    for (const rec of recs.filter(
      (rec) => rec.kind === 'reservation' && rec.family === 4 && rec.mac && rec.cidr === s.cidr,
    ))
      L.push(
        `${I(3)}<staticmap>${el('mac', rec.mac)}${el('ipaddr', rec.address)}${el('hostname', rec.name)}${el('descr', rec.host)}</staticmap>`,
      );
    L.push(`${I(2)}</${key}>`);
  }
  L.push(`${I(1)}</dhcpd>`);
  const hostXml = (r: DnsRecord) =>
    variant === 'pfsense'
      ? `<hosts>${el('host', r.name)}${el('domain', domain)}${el('ip', r.address)}${el('descr', r.host)}</hosts>`
      : `<host>${el('enabled', 1)}${el('hostname', r.name)}${el('domain', domain)}${el('rr', r.family === 6 ? 'AAAA' : 'A')}${el('server', r.address)}${el('description', r.host)}</host>`;
  if (variant === 'pfsense') {
    L.push(`${I(1)}<unbound>`, ...recs.map((r) => `${I(2)}${hostXml(r)}`), `${I(1)}</unbound>`);
  } else {
    L.push(
      `${I(1)}<OPNsense><unboundplus><hosts>`,
      ...recs.map((r) => `${I(2)}${hostXml(r)}`),
      `${I(1)}</hosts></unboundplus></OPNsense>`,
    );
  }
  L.push(`${I(1)}<filter>`);
  const rule = (
    iface: string,
    type: 'pass' | 'block',
    dst: string | null,
    proto: string | null,
    port: string | null,
    descr: string,
  ) =>
    `${I(2)}<rule>${el('type', type)}${el('interface', iface)}${el('ipprotocol', 'inet')}${proto ? el('protocol', proto) : ''}<source>${el('network', iface)}</source><destination>${dst ? el('network', dst) : '<any/>'}${port ? el('port', port) : ''}</destination>${el('descr', descr)}</rule>`;
  for (const r of policyRules(plan)) {
    const src = opt.get(r.src);
    const dst = opt.get(r.dst);
    if (src && dst)
      L.push(
        rule(src, r.action === 'accept' ? 'pass' : 'block', dst, r.proto, r.ports, `homenet: ${r.note}`),
      );
  }
  for (const { s } of nets) {
    const v = plan.vlans.find((v) => v.vid === s.vid);
    if (v?.internet === 'allow')
      L.push(rule(opt.get(s.vid!)!, 'pass', null, null, null, `homenet: ${v.name} to anywhere else`));
    else if (v?.internet === 'limited')
      L.push(`${I(2)}<!-- ${x(v.name)}: internet is "limited" in the plan; add pass rules by hand -->`);
  }
  L.push(`${I(1)}</filter>`, `</${variant}>`);
  return [{ name: `${variant}-homenet.xml`, mime: 'application/xml', content: L.join('\n') + '\n' }];
}

// ------------------------------------------------------------------ Ansible

const group = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '') || 'x';
const yamlStr = (s: string) => JSON.stringify(s);

export function genAnsible(plan: ExportPlan, opts: GeneratorOptions = {}): GeneratedFile[] {
  const recs = dnsRecords(plan);
  const hosts = liveHosts(plan).filter((h) => !PASSIVE_DEVICE_TYPES.includes(h.type));
  const entries = hosts
    .map((h) => {
      const own = recs.filter((r) => r.host === h.name);
      const main = own.find((r) => r.family === 4) ?? own[0];
      return main ? { h, name: main.name, ip: main.address, vid: main.vid } : null;
    })
    .filter((e): e is NonNullable<typeof e> => !!e);
  const skipped = hosts.length - entries.length;
  const groups = new Map<string, string[]>();
  const add = (g: string, name: string) => groups.set(g, [...(groups.get(g) ?? []), name]);
  for (const e of entries) {
    add(`type_${group(e.h.type)}`, e.name);
    if (e.vid != null)
      add(
        `vlan_${e.vid}_${group(plan.vlans.find((v) => v.vid === e.vid)?.name ?? '')}`.replace(/_$/, ''),
        e.name,
      );
    if (e.h.room) add(`room_${group(e.h.room)}`, e.name);
    for (const t of e.h.tags) add(`tag_${group(t)}`, e.name);
  }
  const vars = (e: (typeof entries)[number]) => {
    const v: Array<[string, string]> = [
      ['ansible_host', e.ip],
      ['homenet_type', e.h.type],
      ['homenet_device', e.h.name],
    ];
    if (e.h.vendor) v.push(['homenet_vendor', e.h.vendor]);
    if (e.h.model) v.push(['homenet_model', e.h.model]);
    if (e.h.os) v.push(['homenet_os', e.h.os]);
    if (e.h.macs[0]) v.push(['homenet_mac', e.h.macs[0]]);
    return v;
  };
  const note = skipped ? [`${skipped} device(s) have no static or reserved address and are left out.`] : [];
  const sorted = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (opts.format === 'ini') {
    const L = [
      header('#', 'Ansible inventory', plan, note),
      '',
      '[all:vars]',
      `homenet_site=${yamlStr(plan.site)}`,
      '',
    ];
    L.push('[all]');
    for (const e of entries)
      L.push(
        `${e.name} ${vars(e)
          .map(([k, v]) => `${k}=${yamlStr(v)}`)
          .join(' ')}`,
      );
    for (const [g, names] of sorted) L.push('', `[${g}]`, ...names);
    return [{ name: 'inventory.ini', mime: 'text/plain', content: L.join('\n') + '\n' }];
  }
  const L = [
    header('#', 'Ansible inventory', plan, note).trimEnd(),
    'all:',
    '  vars:',
    `    homenet_site: ${yamlStr(plan.site)}`,
    '  hosts:',
  ];
  for (const e of entries) {
    L.push(`    ${e.name}:`);
    for (const [k, v] of vars(e)) L.push(`      ${k}: ${yamlStr(v)}`);
  }
  if (sorted.length) {
    L.push('  children:');
    for (const [g, names] of sorted) {
      L.push(`    ${g}:`, '      hosts:');
      for (const n of names) L.push(`        ${n}: {}`);
    }
  }
  return [{ name: 'inventory.yml', mime: 'text/yaml', content: L.join('\n') + '\n' }];
}

// ------------------------------------------------------------------ NetBox

export const slug = (s: string) => dnsLabel(s).slice(0, 50);

const NETBOX_STATUS: Record<ExportHost['status'], string> = {
  planned: 'planned',
  active: 'active',
  spare: 'inventory',
  retired: 'decommissioning',
};

/** NetBox interface type from media and speed. */
export function netboxIfType(media: string, speedMbps: number | null): string {
  const sp = speedMbps ?? 1000;
  switch (media) {
    case 'rj45':
      return sp >= 10000
        ? '10gbase-t'
        : sp >= 5000
          ? '5gbase-t'
          : sp >= 2500
            ? '2.5gbase-t'
            : sp >= 1000
              ? '1000base-t'
              : '100base-tx';
    case 'sfp':
      return '1000base-x-sfp';
    case 'sfp_plus':
      return '10gbase-x-sfpp';
    case 'sfp28':
      return '25gbase-x-sfp28';
    case 'qsfp':
      return '40gbase-x-qsfpp';
    case 'wifi':
      return 'ieee802.11ax';
    default:
      return 'other';
  }
}

const NETBOX_CABLE: Record<string, string> = {
  cat5e: 'cat5e',
  cat6: 'cat6',
  cat6a: 'cat6a',
  cat7: 'cat7',
  cat8: 'cat8',
  om3: 'mmf-om3',
  om4: 'mmf-om4',
  os2: 'smf-os2',
  dac: 'dac-passive',
  coax: 'coaxial',
};

export function genNetbox(plan: ExportPlan, opts: GeneratorOptions = {}): GeneratedFile[] {
  const site = String(opts.site || plan.site);
  const csv = (name: string, rows: Array<Array<string | number | null>>): GeneratedFile => ({
    name: `${name}.csv`,
    mime: 'text/csv',
    content: toCsv(rows),
  });
  const vendor = (h: ExportHost) => h.vendor || 'Generic';
  const model = (h: ExportHost) => h.model || DEVICE_TYPE_LABELS[h.type];
  const mfrs = [...new Set(plan.hosts.map(vendor))].sort();
  const roles = [...new Set(plan.hosts.map((h) => h.type))].sort();
  const types = [...new Map(plan.hosts.map((h) => [`${vendor(h)}|${model(h)}`, h])).values()];
  const files: GeneratedFile[] = [
    {
      name: 'README.txt',
      mime: 'text/plain',
      content: [
        header('#', 'NetBox import files', plan).trimEnd(),
        '',
        'Import in this order with Import on each object list (or nbshell / the API):',
        '  sites, manufacturers, device_roles, device_types, racks, devices, interfaces, vlans, prefixes, ip_addresses, cables',
        'Headers follow NetBox 4.0/4.1 bulk import. NetBox 4.2 moved MAC addresses off interfaces: drop the',
        'mac_address column from interfaces.csv there and add MACs separately.',
        'Cables through patch panels are left out: NetBox models those as front/rear ports, which this export',
        'does not create. Direct device-to-device cables are included.',
        '',
      ].join('\n'),
    },
    csv('sites', [
      ['name', 'slug', 'status'],
      [site, slug(site), 'active'],
    ]),
    csv('manufacturers', [['name', 'slug'], ...mfrs.map((m) => [m, slug(m)])]),
    csv('device_roles', [
      ['name', 'slug', 'color'],
      ...roles.map((r) => [DEVICE_TYPE_LABELS[r], slug(r), '9e9e9e']),
    ]),
    csv('device_types', [
      ['manufacturer', 'model', 'slug', 'u_height'],
      ...types.map((h) => [
        vendor(h),
        model(h),
        slug(`${vendor(h)}-${model(h)}`),
        h.rackUnits ?? (h.rack ? 1 : 0),
      ]),
    ]),
    csv('racks', [
      ['site', 'name', 'status', 'u_height'],
      ...plan.racks.map((r) => [site, r.name, 'active', r.units]),
    ]),
    csv('devices', [
      [
        'name',
        'role',
        'manufacturer',
        'device_type',
        'site',
        'status',
        'serial',
        'rack',
        'position',
        'face',
        'description',
      ],
      ...plan.hosts.map((h) => [
        h.name,
        DEVICE_TYPE_LABELS[h.type],
        vendor(h),
        model(h),
        site,
        NETBOX_STATUS[h.status],
        h.serial,
        h.rack,
        h.rack && h.rackU ? h.rackU : null,
        h.rack && h.rackU ? 'front' : null,
        h.room ? `Room: ${h.room}` : null,
      ]),
    ]),
    csv('interfaces', [
      ['device', 'name', 'type', 'enabled', 'mac_address', 'mode'],
      ...plan.interfaces.map((i) => [
        i.device,
        i.name,
        netboxIfType(i.media, i.speedMbps),
        'true',
        i.mac,
        i.mode === 'trunk' ? 'tagged' : i.mode === 'access' ? 'access' : null,
      ]),
    ]),
    csv('vlans', [
      ['site', 'vid', 'name', 'status', 'description'],
      ...plan.vlans.map((v) => [site, v.vid, v.name, 'active', v.purpose]),
    ]),
    csv('prefixes', [
      ['prefix', 'status', 'description'],
      ...plan.subnets.map((s) => [
        s.cidr,
        'active',
        s.vid != null ? `VLAN ${s.vid}${s.vlanName ? ` ${s.vlanName}` : ''}` : null,
      ]),
    ]),
    csv('ip_addresses', [
      ['address', 'status', 'dns_name', 'device', 'interface', 'description'],
      ...plan.hosts.flatMap((h) =>
        h.ips.map((ip) => {
          const prefix = ip.cidr ? parseCidr(ip.cidr)?.prefix : null;
          const fam = parseIp(ip.address)?.family ?? 4;
          return [
            `${ip.address}/${prefix ?? (fam === 4 ? 32 : 128)}`,
            ip.kind === 'dynamic' ? 'dhcp' : ip.kind === 'reservation' ? 'reserved' : 'active',
            ip.dnsName ?? (h.hostname ? `${h.hostname}.${dnsDomain(plan.domain)}` : null),
            ip.interface ? h.name : null,
            ip.interface,
            ip.interface ? null : `Device: ${h.name}`,
          ];
        }),
      ),
    ]),
    csv('cables', [
      [
        'side_a_device',
        'side_a_type',
        'side_a_name',
        'side_b_device',
        'side_b_type',
        'side_b_name',
        'type',
        'status',
        'label',
        'color',
        'length',
        'length_unit',
      ],
      ...plan.links
        .filter((l) => !l.aPassive && !l.bPassive)
        .map((l) => [
          l.aDevice,
          'dcim.interface',
          l.aPort,
          l.bDevice,
          'dcim.interface',
          l.bPort,
          NETBOX_CABLE[l.cableType] ?? null,
          l.status === 'installed' ? 'connected' : 'planned',
          l.label,
          l.color && /^#?[0-9a-f]{6}$/i.test(l.color) ? l.color.replace('#', '').toLowerCase() : null,
          l.lengthM != null ? Math.round(l.lengthM * 100) / 100 : null,
          l.lengthM != null ? 'm' : null,
        ]),
    ]),
  ];
  return files;
}

// ------------------------------------------------------------------ Markdown documentation

const md = (s: string | number | null | undefined) =>
  s == null || s === '' ? '—' : String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const table = (head: string[], rows: Array<Array<string | number | null | undefined>>) =>
  rows.length
    ? [
        `| ${head.join(' | ')} |`,
        `| ${head.map(() => '---').join(' | ')} |`,
        ...rows.map((r) => `| ${r.map(md).join(' | ')} |`),
      ].join('\n')
    : '_None._';

export function genMarkdown(
  plan: ExportPlan,
  extra: { wiki?: Array<{ title: string; slug: string; body: string }> } = {},
): GeneratedFile[] {
  const vlanName = (vid: number | null) =>
    vid == null ? 'untagged' : `${vid} ${plan.vlans.find((v) => v.vid === vid)?.name ?? ''}`.trim();
  const L: string[] = [
    `# ${plan.site}: network documentation`,
    '',
    `_Generated by HomeNet Planner on ${plan.generatedAt}. Wi-Fi passwords and credentials are never included._`,
    '',
    '## Contents',
    '',
    '- [VLANs and subnets](#vlans-and-subnets)',
    '- [Devices](#devices)',
    '- [IP addresses](#ip-addresses)',
    '- [Services](#services)',
    '- [Wi-Fi](#wi-fi)',
    '- [Firewall policy](#firewall-policy)',
    '- [Racks](#racks)',
    '',
    '## VLANs and subnets',
    '',
    table(
      ['VLAN', 'Name', 'Role', 'Internet', 'Subnet', 'Gateway', 'DHCP range', 'DNS'],
      plan.vlans.flatMap((v) => {
        const subs = plan.subnets.filter((s) => s.vid === v.vid);
        const row = (s?: ExportSubnet) => [
          v.vid,
          v.name,
          v.role ? VLAN_ROLE_LABELS[v.role] : null,
          v.internet,
          s?.cidr,
          s?.gateway,
          s?.ranges.map((r) => `${r.start}–${r.end}`).join(', '),
          s?.dns.join(', '),
        ];
        return subs.length ? subs.map(row) : [row()];
      }),
    ),
    '',
  ];
  const untagged = plan.subnets.filter((s) => s.vid == null);
  if (untagged.length) L.push('Untagged subnets: ' + untagged.map((s) => `\`${s.cidr}\``).join(', '), '');
  L.push(
    '## Devices',
    '',
    table(
      ['Name', 'Type', 'Status', 'Make / model', 'Location', 'Addresses', 'OS / firmware'],
      [...plan.hosts]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((h) => [
          h.name + (h.critical ? ' ⚡' : ''),
          DEVICE_TYPE_LABELS[h.type],
          h.status,
          [h.vendor, h.model].filter(Boolean).join(' '),
          [h.room, h.rack ? `${h.rack}${h.rackU ? ` U${h.rackU}` : ''}` : null].filter(Boolean).join(', '),
          h.ips.map((i) => i.address).join(', '),
          [h.os, h.firmware].filter(Boolean).join(' / '),
        ]),
    ),
    '',
    '⚡ = must stay up in a power cut.',
    '',
    '## IP addresses',
    '',
    table(
      ['Address', 'Device', 'Kind', 'DNS name', 'VLAN'],
      plan.hosts
        .flatMap((h) => h.ips.map((i) => ({ h, i })))
        .sort((a, b) => compareIps(a.i.address, b.i.address))
        .map(({ h, i }) => [i.address, h.name, i.kind, i.dnsName, vlanName(i.vid)]),
    ),
    '',
    '## Services',
    '',
    table(
      ['Service', 'Kind', 'Runs on', 'Version', 'Ports', 'Exposure', 'Provides'],
      plan.services.map((s) => [
        s.name,
        s.kind,
        s.parent ?? s.host,
        s.version,
        s.ports.join(', '),
        s.exposure,
        s.provides.join(', '),
      ]),
    ),
    '',
    '## Wi-Fi',
    '',
    table(
      ['SSID', 'VLAN', 'Security', 'Bands', 'Hidden', 'Client isolation'],
      plan.ssids.map((s) => [
        s.name,
        vlanName(s.vid),
        s.security,
        s.bands.join(', '),
        s.hidden ? 'yes' : 'no',
        s.isolation ? 'yes' : 'no',
      ]),
    ),
    '',
    '## Firewall policy',
    '',
  );
  const vids = plan.vlans.map((v) => v.vid);
  if (vids.length) {
    L.push('Rows are the source VLAN, columns the destination.', '');
    L.push(
      table(
        ['From \\ To', ...plan.vlans.map((v) => `${v.vid}`)],
        plan.vlans.map((src) => [
          `${src.vid} ${src.name}`,
          ...plan.vlans.map((dst) => {
            if (src.vid === dst.vid) return '·';
            const p = plan.policies.find((p) => p.src === src.vid && p.dst === dst.vid);
            return p ? (p.action === 'limited' ? `limited (${p.ports.join(', ')})` : p.action) : '—';
          }),
        ]),
      ),
    );
  } else L.push('_No VLANs._');
  L.push(
    '',
    '## Racks',
    '',
    table(
      ['Rack', 'Size', 'Room'],
      plan.racks.map((r) => [r.name, `${r.units}U`, r.room]),
    ),
    '',
  );
  const files: GeneratedFile[] = [
    { name: `${slug(plan.site)}-network.md`, mime: 'text/markdown', content: L.join('\n') },
  ];
  for (const p of extra.wiki ?? [])
    files.push({
      name: `wiki/${p.slug}.md`,
      mime: 'text/markdown',
      content: `# ${p.title}\n\n${p.body.trim()}\n`,
    });
  return files;
}
