/**
 * Import parsers (§13.2): nmap XML, DHCP lease files and CSV, plus the matcher that lines what
 * they found up with the plan. Everything here is pure, so the server can re-run the same plan
 * when an import is applied (the preview and the result can't drift apart) and tests need no DB.
 *
 * - Discovery imports (nmap, leases) produce DiscoveredHost rows. planDiscovery() matches each to
 *   a device by MAC, then IP, then host name, and says what would change.
 * - CSV imports go through a column mapping (guessed from the header, editable) into device rows.
 */
import {
  DEVICE_STATUSES,
  DEVICE_TYPE_LABELS,
  DEVICE_TYPES,
  type DeviceStatus,
  type DeviceType,
} from './enums.js';
import { isIp, normalizeIp } from './ipam.js';
import { normalizeMac, parseSightingsText } from './security.js';

// ================================================================== tiny XML reader

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** The element's own text (CDATA included), trimmed; '' when it has none. */
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });

/**
 * Elements, attributes and each element's own text (nmap keeps everything in attributes;
 * pfSense/OPNsense config.xml keeps it in text). Tolerates a truncated file (a scan stopped half
 * way) by closing whatever is still open.
 */
export function parseXml(text: string): XmlElement | null {
  const root: XmlElement = { name: '#root', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  const re =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<\/\s*([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  const attrRe = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let last = 0;
  const addText = (raw: string) => {
    const t = raw.trim();
    if (t) {
      const cur = stack[stack.length - 1]!;
      cur.text = cur.text ? `${cur.text} ${t}` : t;
    }
  };
  for (let m = re.exec(text); m; m = re.exec(text)) {
    addText(decodeXml(text.slice(last, m.index)));
    last = re.lastIndex;
    const [all, close, open, attrText, selfClose] = m;
    if (all.startsWith('<![CDATA[')) {
      addText(all.slice(9, -3));
      continue;
    }
    if (close) {
      // Pop to the matching element; ignore a stray closing tag.
      const i = stack.map((e) => e.name).lastIndexOf(close);
      if (i > 0) stack.length = i;
      continue;
    }
    if (!open) continue;
    const attrs: Record<string, string> = {};
    for (let a = attrRe.exec(attrText ?? ''); a; a = attrRe.exec(attrText ?? ''))
      attrs[a[1]!] = decodeXml(a[2] ?? a[3] ?? '');
    attrRe.lastIndex = 0;
    const el: XmlElement = { name: open, attrs, children: [], text: '' };
    stack[stack.length - 1]!.children.push(el);
    if (!selfClose) stack.push(el);
  }
  return root.children[0] ?? null;
}

const kids = (el: XmlElement | undefined, name: string): XmlElement[] =>
  el ? el.children.filter((c) => c.name === name) : [];
const kid = (el: XmlElement | undefined, name: string): XmlElement | undefined =>
  el?.children.find((c) => c.name === name);

// ================================================================== discovered hosts

export const DISCOVERY_FORMATS = ['nmap', 'dnsmasq', 'isc', 'kea', 'generic'] as const;
export type DiscoveryFormat = (typeof DISCOVERY_FORMATS)[number];
export const DISCOVERY_FORMAT_LABELS: Record<DiscoveryFormat, string> = {
  nmap: 'nmap XML (-oX)',
  dnsmasq: 'dnsmasq / OpenWrt / Pi-hole leases',
  isc: 'ISC dhcpd leases or host blocks (pfSense, OPNsense)',
  kea: 'Kea lease CSV',
  generic: 'Any lease or ARP table (one host per line)',
};

export interface DiscoveredPort {
  port: number;
  protocol: 'tcp' | 'udp';
  service: string | null;
  product: string | null;
}

export interface DiscoveredHost {
  /** Stable within one file: the MAC, else the IP, else the host name. */
  key: string;
  mac: string | null;
  /** IPv4 first, then IPv6. */
  ips: string[];
  hostname: string | null;
  /** NIC vendor from nmap's OUI lookup. */
  vendor: string | null;
  os: string | null;
  ports: DiscoveredPort[];
  /** A DHCP reservation (host block, fixed address) rather than a dynamic lease. */
  reserved: boolean;
}

const cleanHost = (h: string | null | undefined): string | null => {
  const v = (h ?? '').trim().replace(/^"|"$/g, '').replace(/\.$/, '');
  return v && v !== '*' && v !== '-' ? v : null;
};

function host(partial: Partial<DiscoveredHost> & Pick<DiscoveredHost, 'ips'>): DiscoveredHost | null {
  const mac = partial.mac ? normalizeMac(partial.mac) : null;
  const ips = [...new Set(partial.ips.map((i) => normalizeIp(i)).filter((i): i is string => !!i))].sort(
    (a, b) => Number(a.includes(':')) - Number(b.includes(':')),
  );
  const hostname = cleanHost(partial.hostname);
  const key = mac ?? ips[0] ?? hostname?.toLowerCase();
  if (!key) return null;
  return {
    key,
    mac,
    ips,
    hostname,
    vendor: partial.vendor?.trim() || null,
    os: partial.os?.trim() || null,
    ports: partial.ports ?? [],
    reserved: partial.reserved ?? false,
  };
}

/** Merge rows with the same key; later values win, IPs and ports accumulate. */
function dedupe(hosts: Array<DiscoveredHost | null>): DiscoveredHost[] {
  const out = new Map<string, DiscoveredHost>();
  for (const h of hosts) {
    if (!h) continue;
    const cur = out.get(h.key);
    if (!cur) out.set(h.key, h);
    else
      out.set(h.key, {
        ...cur,
        ...Object.fromEntries(Object.entries(h).filter(([, v]) => v != null && v !== '')),
        ips: [...new Set([...cur.ips, ...h.ips])],
        ports: [
          ...cur.ports,
          ...h.ports.filter((p) => !cur.ports.some((c) => c.port === p.port && c.protocol === p.protocol)),
        ],
        reserved: cur.reserved || h.reserved,
      } as DiscoveredHost);
  }
  return [...out.values()];
}

/** nmap -oX output. Hosts that were down are skipped; only open ports are kept. */
export function parseNmapXml(text: string): DiscoveredHost[] {
  const root = parseXml(text);
  if (!root || root.name !== 'nmaprun') throw new Error('Not an nmap XML file (expected <nmaprun>)');
  return dedupe(
    kids(root, 'host').map((h) => {
      if (kid(h, 'status')?.attrs.state === 'down') return null;
      const addrs = kids(h, 'address');
      const macEl = addrs.find((a) => a.attrs.addrtype === 'mac');
      const names = kids(kid(h, 'hostnames'), 'hostname');
      const hostname = (names.find((n) => n.attrs.type === 'user') ?? names[0])?.attrs.name;
      const osMatch = kids(kid(h, 'os'), 'osmatch').sort(
        (a, b) => Number(b.attrs.accuracy ?? 0) - Number(a.attrs.accuracy ?? 0),
      )[0];
      const ports = kids(kid(h, 'ports'), 'port')
        .filter((p) => kid(p, 'state')?.attrs.state === 'open')
        .map((p): DiscoveredPort => {
          const svc = kid(p, 'service');
          const product = [svc?.attrs.product, svc?.attrs.version].filter(Boolean).join(' ');
          return {
            port: Number(p.attrs.portid),
            protocol: p.attrs.protocol === 'udp' ? 'udp' : 'tcp',
            service: svc?.attrs.name ?? null,
            product: product || null,
          };
        })
        .filter((p) => p.port > 0 && p.port < 65536);
      return host({
        mac: macEl?.attrs.addr ?? null,
        vendor: macEl?.attrs.vendor ?? null,
        ips: addrs
          .filter((a) => a.attrs.addrtype === 'ipv4' || a.attrs.addrtype === 'ipv6')
          .map((a) => a.attrs.addr!),
        hostname,
        os: osMatch?.attrs.name ?? null,
        ports,
      });
    }),
  );
}

/**
 * dnsmasq's lease file (also OpenWrt's /tmp/dhcp.leases and Pi-hole's dhcp.leases):
 * `expiry mac ip hostname client-id`. DHCPv6 lines carry an IAID where the MAC goes, and are
 * kept by address only.
 */
export function parseDnsmasqLeases(text: string): DiscoveredHost[] {
  const rows: Array<DiscoveredHost | null> = [];
  for (const line of text.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 3 || f[0] === 'duid' || !/^\d+$/.test(f[0]!)) continue;
    const mac = normalizeMac(f[1]!);
    if (!isIp(f[2]!)) continue;
    rows.push(host({ mac, ips: [f[2]!], hostname: f[3] }));
  }
  return dedupe(rows);
}

/**
 * ISC dhcpd: `lease <ip> { … }` blocks from dhcpd.leases (the file is append-only, so the last
 * block for an address wins; free and expired leases are skipped) and `host <name> { … }` blocks
 * from dhcpd.conf, which are reservations.
 */
export function parseIscLeases(text: string): DiscoveredHost[] {
  const noComments = text.replace(/#[^\n]*/g, '');
  const byIp = new Map<string, DiscoveredHost | null>();
  const reservations: Array<DiscoveredHost | null> = [];
  const re = /\b(lease|host)\s+("[^"]*"|[^\s{]+)\s*\{([^}]*)\}/g;
  for (let m = re.exec(noComments); m; m = re.exec(noComments)) {
    const [, kind, head, body = ''] = m;
    const stmt = (name: string) => new RegExp(`(?:^|;)\\s*${name}\\s+([^;]+);`, 'i').exec(body)?.[1]?.trim();
    const mac = stmt('hardware ethernet') ?? null;
    if (kind === 'lease') {
      const state = stmt('binding state');
      const ip = head!.replace(/"/g, '');
      if (state && state !== 'active' && state !== 'static') {
        byIp.set(ip, null);
        continue;
      }
      byIp.set(ip, host({ mac, ips: [ip], hostname: stmt('client-hostname') }));
    } else {
      const fixed = stmt('fixed-address') ?? stmt('fixed-address6');
      reservations.push(
        host({
          mac,
          ips: fixed ? fixed.split(/\s*,\s*/).filter(isIp) : [],
          hostname: stmt('option host-name') ?? head!.replace(/"/g, ''),
          reserved: true,
        }),
      );
    }
  }
  return dedupe([...byIp.values(), ...reservations]);
}

/** Kea's memfile CSV (kea-leases4.csv / kea-leases6.csv); columns are found by header name. */
export function parseKeaCsv(text: string): DiscoveredHost[] {
  const rows = parseCsv(text);
  const head = rows.shift()?.map((h) => h.trim().toLowerCase()) ?? [];
  const col = (r: string[], name: string) => {
    const i = head.indexOf(name);
    return i < 0 ? undefined : r[i];
  };
  if (!head.includes('address')) throw new Error('Not a Kea lease CSV (no "address" column)');
  return dedupe(
    rows.map((r) => {
      // state 0 = default (leased), 1 = declined, 2 = expired-reclaimed.
      if ((col(r, 'state') ?? '0') !== '0') return null;
      const ip = col(r, 'address') ?? '';
      return isIp(ip)
        ? host({ mac: col(r, 'hwaddr') ?? null, ips: [ip], hostname: col(r, 'hostname') })
        : null;
    }),
  );
}

/** Anything else with a MAC per line (a router's lease page, `ip neigh`, `arp -a`). */
export function parseGenericLeases(text: string): DiscoveredHost[] {
  return dedupe(
    parseSightingsText(text).map((s) => host({ mac: s.mac, ips: s.ip ? [s.ip] : [], hostname: s.hostname })),
  );
}

export function detectDiscoveryFormat(text: string): DiscoveryFormat {
  const head = text.slice(0, 4000);
  if (/<nmaprun\b/.test(head)) return 'nmap';
  if (/^\s*address\s*,\s*(hwaddr|duid)\b/i.test(head)) return 'kea';
  if (/\b(lease\s+[\d.:a-f]+|host\s+\S+)\s*\{/i.test(head)) return 'isc';
  if (/^\d{9,11}\s+([0-9a-f]{2}:){5}[0-9a-f]{2}\s+\S+/im.test(head)) return 'dnsmasq';
  return 'generic';
}

export function parseDiscovery(
  text: string,
  format: DiscoveryFormat | 'auto' = 'auto',
): {
  format: DiscoveryFormat;
  hosts: DiscoveredHost[];
} {
  const f = format === 'auto' ? detectDiscoveryFormat(text) : format;
  const parse = {
    nmap: parseNmapXml,
    dnsmasq: parseDnsmasqLeases,
    isc: parseIscLeases,
    kea: parseKeaCsv,
    generic: parseGenericLeases,
  }[f];
  return { format: f, hosts: parse(text) };
}

// ================================================================== guessing a device type

const VENDOR_TYPES: Array<[RegExp, DeviceType]> = [
  [/raspberry pi/i, 'sbc'],
  [/synology|qnap|asustor|terramaster/i, 'nas'],
  [
    /espressif|tuya|shelly|sonoff|itead|tasmota|lifx|wiz |signify|philips lighting|ecobee|nest labs/i,
    'iot_device',
  ],
  [/hikvision|dahua|axis comm|reolink|amcrest|wyze|arlo/i, 'camera'],
  [/sonos|roku|nvidia|amazon technologies|google.*chromecast/i, 'tv'],
  [/brother|epson|canon|lexmark|kyocera|xerox|hewlett packard.*print/i, 'printer'],
  [/apc |american power conv|cyberpower|eaton/i, 'ups'],
];
const NAME_TYPES: Array<[RegExp, DeviceType]> = [
  [/iphone|android|pixel|galaxy|oneplus|-phone\b/i, 'phone'],
  [/ipad|tablet|kindle/i, 'tablet'],
  [/macbook|laptop|thinkpad|notebook/i, 'laptop'],
  [/printer|^hp[0-9a-f]{6}|^brn[0-9a-f]+|epson/i, 'printer'],
  [/\bcam|camera/i, 'camera'],
  [/proxmox|pve|esxi|hyperv/i, 'hypervisor'],
  [/\bnas\b|synology|diskstation/i, 'nas'],
  [/pihole|pi-hole|raspberry|\brpi/i, 'sbc'],
  [/\btv\b|roku|chromecast|appletv|apple-tv|firetv/i, 'tv'],
  [/\bap\b|access-point|unifi-ap|uap/i, 'access_point'],
  [/switch|\bsw-/i, 'switch'],
];

/** A first guess at a device type from what a scan or lease saw; "other" when nothing fits. */
export function guessDeviceType(h: Pick<DiscoveredHost, 'hostname' | 'vendor' | 'os' | 'ports'>): DeviceType {
  const ports = new Set(h.ports.map((p) => p.port));
  if (ports.has(9100) || ports.has(631)) return 'printer';
  if (ports.has(554) && !ports.has(22)) return 'camera';
  if (ports.has(8006)) return 'hypervisor';
  if (ports.has(5000) && ports.has(5001)) return 'nas';
  for (const [re, t] of VENDOR_TYPES) if (h.vendor && re.test(h.vendor)) return t;
  for (const [re, t] of NAME_TYPES) if (h.hostname && re.test(h.hostname)) return t;
  if (h.os && /routeros|opnsense|pfsense|openwrt/i.test(h.os)) return 'router';
  if (h.os && /ios|android/i.test(h.os)) return 'phone';
  return 'other';
}

// ================================================================== matching against the plan

export interface PlanDeviceRef {
  id: string;
  name: string;
  type: string;
  status: string;
  hostname: string | null;
  vendor: string | null;
  os: string | null;
  macs: string[];
}

export interface PlanIndex {
  devices: PlanDeviceRef[];
  /** Interface MACs, which count as the device's. */
  interfaceMacs: Array<{ deviceId: string; mac: string }>;
  ips: Array<{ deviceId: string | null; address: string; dnsName: string | null }>;
}

export type MatchedBy = 'mac' | 'ip' | 'hostname';

export interface DiscoveryRow {
  key: string;
  host: DiscoveredHost;
  match: { deviceId: string; name: string; by: MatchedBy } | null;
  /** What applying would do by default. */
  action: 'update' | 'create' | 'skip';
  /** Human-readable changes for "update", or the new device's fields for "create". */
  changes: string[];
  /** For "create": a unique name and a guessed type. */
  proposed: { name: string; type: DeviceType } | null;
  /** Something to look at before applying (e.g. the IP belongs to another device). */
  warnings: string[];
}

const lc = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
const shortName = (h: string) => h.split('.')[0]!;

/** `base`, or `base-2`, `base-3`… whichever isn't taken (case-insensitive). */
export function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}`;
  taken.add(name.toLowerCase());
  return name;
}

/**
 * Line discovered hosts up with the plan. MAC is the strongest match; IP comes next (a dynamic
 * lease can move, so an IP match that disagrees with a MAC match is a warning, not a match);
 * host name last. Unmatched hosts become "create" rows with a unique name.
 */
export function planDiscovery(hosts: DiscoveredHost[], plan: PlanIndex): DiscoveryRow[] {
  const byId = new Map(plan.devices.map((d) => [d.id, d]));
  const byMac = new Map<string, string>();
  for (const d of plan.devices) for (const m of d.macs) byMac.set(lc(m), d.id);
  for (const i of plan.interfaceMacs) if (!byMac.has(lc(i.mac))) byMac.set(lc(i.mac), i.deviceId);
  const byIp = new Map<string, string | null>();
  for (const ip of plan.ips) byIp.set(normalizeIp(ip.address) ?? ip.address, ip.deviceId);
  const byName = new Map<string, string>();
  for (const d of plan.devices) {
    for (const n of [d.name, d.hostname]) if (n) byName.set(lc(shortName(n)), d.id);
  }
  for (const ip of plan.ips)
    if (ip.dnsName && ip.deviceId) byName.set(lc(shortName(ip.dnsName)), ip.deviceId);
  const taken = new Set(plan.devices.map((d) => d.name.toLowerCase()));

  return hosts.map((h): DiscoveryRow => {
    const warnings: string[] = [];
    const macId = h.mac ? byMac.get(h.mac) : undefined;
    const ipIds = h.ips.map((ip) => byIp.get(ip)).filter((id): id is string => !!id);
    const nameId = h.hostname ? byName.get(lc(shortName(h.hostname))) : undefined;
    let match: DiscoveryRow['match'] = null;
    if (macId) match = { deviceId: macId, name: byId.get(macId)!.name, by: 'mac' };
    else if (ipIds[0]) match = { deviceId: ipIds[0], name: byId.get(ipIds[0])?.name ?? '?', by: 'ip' };
    else if (nameId) match = { deviceId: nameId, name: byId.get(nameId)!.name, by: 'hostname' };
    if (match && !byId.has(match.deviceId)) match = null;

    for (const ip of h.ips) {
      const owner = byIp.get(ip);
      if (owner && match && owner !== match.deviceId)
        warnings.push(`${ip} is assigned to ${byId.get(owner)?.name ?? 'another device'} in the plan`);
      else if (owner === null && byIp.has(ip))
        warnings.push(`${ip} is reserved in the plan without a device`);
    }

    if (match) {
      const d = byId.get(match.deviceId)!;
      const changes: string[] = [];
      if (h.mac && !macId) changes.push(`add MAC ${h.mac}`);
      for (const ip of h.ips) if (!byIp.has(ip)) changes.push(`add IP ${ip}`);
      if (h.hostname && !d.hostname) changes.push(`set host name ${shortName(h.hostname)}`);
      if (h.os && !d.os) changes.push(`set OS "${h.os}"`);
      if (h.vendor && !d.vendor) changes.push(`set vendor "${h.vendor}"`);
      if (d.status === 'retired')
        warnings.push(`${d.name} is retired in the plan but was seen on the network`);
      return {
        key: h.key,
        host: h,
        match,
        action: changes.length ? 'update' : 'skip',
        changes,
        proposed: null,
        warnings,
      };
    }

    const type = guessDeviceType(h);
    const base =
      (h.hostname && shortName(h.hostname)) ||
      `${(h.vendor?.split(/[\s,]/)[0] ?? DEVICE_TYPE_LABELS[type]).toLowerCase()}-${(h.ips[0] ?? h.mac ?? h.key).replace(/[.:]/g, '-').split('-').slice(-2).join('-')}`;
    const name = uniqueName(base.slice(0, 70), taken);
    const changes = [
      `new ${DEVICE_TYPE_LABELS[type].toLowerCase()} "${name}"`,
      ...(h.mac ? [`MAC ${h.mac}`] : []),
      ...h.ips.map((ip) => `IP ${ip}`),
    ];
    return {
      key: h.key,
      host: h,
      match: null,
      action: 'create',
      changes,
      proposed: { name, type },
      warnings,
    };
  });
}

// ================================================================== CSV

/** RFC 4180 CSV. The delimiter (comma, semicolon or tab) is taken from the first line. */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const d =
    delimiter ??
    ([',', ';', '\t'] as const)
      .map((c) => [c, firstLine.split(c).length] as const)
      .sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === d) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** One CSV cell, quoted when it has to be. */
export const csvCell = (v: string | number | boolean | null | undefined): string => {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: Array<Array<string | number | boolean | null | undefined>>): string =>
  rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';

export const CSV_DEVICE_FIELDS = [
  { key: 'name', label: 'Name', aliases: ['device', 'device name', 'asset', 'label'] },
  { key: 'type', label: 'Type', aliases: ['device type', 'kind', 'category', 'role'] },
  { key: 'status', label: 'Status', aliases: ['state'] },
  { key: 'vendor', label: 'Vendor', aliases: ['manufacturer', 'make', 'brand'] },
  { key: 'model', label: 'Model', aliases: ['model number', 'device_type', 'product'] },
  { key: 'serial', label: 'Serial', aliases: ['serial number', 'serial no', 'sn', 's/n'] },
  { key: 'hostname', label: 'Host name', aliases: ['host', 'dns name', 'fqdn'] },
  { key: 'mac', label: 'MAC', aliases: ['mac address', 'hwaddr', 'hardware address', 'ethernet'] },
  { key: 'ip', label: 'IP address', aliases: ['ip', 'ipv4', 'address', 'ip address'] },
  { key: 'os', label: 'OS', aliases: ['operating system', 'platform'] },
  { key: 'firmware', label: 'Firmware', aliases: ['firmware version', 'version'] },
  { key: 'room', label: 'Room', aliases: ['location', 'area'] },
  { key: 'rack', label: 'Rack', aliases: [] },
  { key: 'rackU', label: 'Rack U', aliases: ['position', 'u', 'rack position', 'rack unit'] },
  { key: 'purchaseDate', label: 'Purchase date', aliases: ['purchased', 'bought', 'date purchased'] },
  { key: 'price', label: 'Price', aliases: ['cost', 'purchase price', 'paid'] },
  {
    key: 'warrantyUntil',
    label: 'Warranty until',
    aliases: ['warranty', 'warranty end', 'warranty expires'],
  },
  { key: 'tags', label: 'Tags', aliases: ['labels'] },
  { key: 'notes', label: 'Notes', aliases: ['description', 'comments', 'comment'] },
] as const;
export type CsvDeviceField = (typeof CSV_DEVICE_FIELDS)[number]['key'];
export type CsvMapping = Record<string, CsvDeviceField | ''>;

const norm = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ');

/** Map each header to a field by name or alias; each field is used once, first column wins. */
export function guessCsvMapping(headers: string[]): CsvMapping {
  const used = new Set<string>();
  const out: CsvMapping = {};
  for (const h of headers) {
    const n = norm(h);
    const f = CSV_DEVICE_FIELDS.find(
      (f) =>
        !used.has(f.key) &&
        (norm(f.key) === n || norm(f.label) === n || f.aliases.some((a) => norm(a) === n)),
    );
    out[h] = f?.key ?? '';
    if (f) used.add(f.key);
  }
  return out;
}

const TYPE_SYNONYMS: Record<string, DeviceType> = {
  ap: 'access_point',
  wap: 'access_point',
  'wireless access point': 'access_point',
  gateway: 'router',
  'cable modem': 'modem',
  fw: 'firewall',
  vm: 'server',
  host: 'server',
  pc: 'desktop',
  computer: 'desktop',
  workstation: 'desktop',
  'raspberry pi': 'sbc',
  rpi: 'sbc',
  pi: 'sbc',
  hub: 'iot_hub',
  iot: 'iot_device',
  sensor: 'iot_device',
  'smart plug': 'iot_device',
  'media player': 'tv',
  television: 'tv',
  'patch panel': 'patch_panel',
  'wall plate': 'wall_plate',
  phone: 'phone',
  mobile: 'phone',
  'mini pc': 'mini_pc',
  nuc: 'mini_pc',
};

export function parseDeviceType(raw: string): DeviceType | null {
  const exact = (n: string) =>
    DEVICE_TYPES.find((t) => norm(t) === n || norm(DEVICE_TYPE_LABELS[t]) === n) ?? TYPE_SYNONYMS[n] ?? null;
  const n = norm(raw);
  if (!n) return null;
  // Plurals: "Switches", "Access points".
  return (
    exact(n) ??
    (n.endsWith('es') ? exact(n.slice(0, -2)) : null) ??
    (n.endsWith('s') ? exact(n.slice(0, -1)) : null)
  );
}

/** "$1,299.50", "1299,50 €", "1299" → cents. */
export function parseMoneyCents(raw: string): number | null {
  const s = raw.replace(/[^\d.,-]/g, '');
  if (!s) return null;
  // A comma followed by exactly two digits at the end is a decimal comma.
  const normalized =
    /,\d{2}$/.test(s) && !/\.\d{2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

/** ISO dates, plus the unambiguous-ish forms people export: 2024/3/1, 1 Mar 2024, Mar 1 2024. */
export function parseLooseDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  const iso = (y: number, mo: number, d: number) => {
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
      ? dt.toISOString().slice(0, 10)
      : null;
  };
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!);
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  m = /^(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})$/i.exec(s);
  if (m) return iso(+m[3]!, months.indexOf(m[2]!.toLowerCase()) + 1, +m[1]!);
  m = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(s);
  if (m) return iso(+m[3]!, months.indexOf(m[1]!.toLowerCase()) + 1, +m[2]!);
  return null;
}

export interface CsvDeviceRow {
  /** 1-based line in the file, counting the header. */
  line: number;
  name: string;
  type: DeviceType;
  status: DeviceStatus;
  vendor: string | null;
  model: string | null;
  serial: string | null;
  hostname: string | null;
  mac: string | null;
  ip: string | null;
  os: string | null;
  firmware: string | null;
  room: string | null;
  rack: string | null;
  rackU: number | null;
  purchaseDate: string | null;
  purchasePriceCents: number | null;
  warrantyUntil: string | null;
  tags: string[];
  notes: string | null;
  errors: string[];
}

/** One mapped row → typed device fields, with a readable error per bad cell (the row is kept). */
export function mapCsvRow(
  headers: string[],
  cells: string[],
  mapping: CsvMapping,
  line: number,
): CsvDeviceRow {
  const get = (f: CsvDeviceField): string => {
    const i = headers.findIndex((h) => mapping[h] === f);
    return i < 0 ? '' : (cells[i] ?? '').trim();
  };
  const errors: string[] = [];
  const opt = (s: string, max = 200) => (s ? s.slice(0, max) : null);
  const typeRaw = get('type');
  const type = typeRaw ? parseDeviceType(typeRaw) : 'other';
  if (!type) errors.push(`unknown type "${typeRaw}" (imported as Other)`);
  const statusRaw = norm(get('status'));
  const status = (DEVICE_STATUSES as readonly string[]).includes(statusRaw)
    ? (statusRaw as DeviceStatus)
    : statusRaw === 'in use' || statusRaw === 'online' || statusRaw === 'deployed'
      ? 'active'
      : statusRaw === 'decommissioned' || statusRaw === 'offline'
        ? 'retired'
        : 'active';
  if (
    statusRaw &&
    !['in use', 'online', 'deployed', 'decommissioned', 'offline', ...DEVICE_STATUSES].includes(statusRaw)
  )
    errors.push(`unknown status "${get('status')}" (imported as active)`);
  const macRaw = get('mac');
  const mac = macRaw ? normalizeMac(macRaw) : null;
  if (macRaw && !mac) errors.push(`"${macRaw}" isn't a MAC address`);
  const ipRaw = get('ip').replace(/\/\d+$/, '');
  const ip = ipRaw ? normalizeIp(ipRaw) : null;
  if (ipRaw && !ip) errors.push(`"${ipRaw}" isn't an IP address`);
  const date = (f: CsvDeviceField, label: string) => {
    const raw = get(f);
    const v = raw ? parseLooseDate(raw) : null;
    if (raw && !v) errors.push(`${label} "${raw}" isn't a date (use YYYY-MM-DD)`);
    return v;
  };
  const uRaw = get('rackU');
  const rackU = uRaw ? Number(uRaw.replace(/^u/i, '')) : null;
  if (uRaw && (!Number.isInteger(rackU) || rackU! < 1 || rackU! > 60))
    errors.push(`rack U "${uRaw}" isn't 1–60`);
  const priceRaw = get('price');
  const price = priceRaw ? parseMoneyCents(priceRaw) : null;
  if (priceRaw && price == null) errors.push(`price "${priceRaw}" isn't a number`);
  const host = get('hostname');
  if (host && !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(host))
    errors.push(`host name "${host}" has characters DNS doesn't allow`);
  const name = get('name').slice(0, 80) || host || '';
  if (!name) errors.push('no name');
  return {
    line,
    name,
    type: type ?? 'other',
    status,
    vendor: opt(get('vendor'), 80),
    model: opt(get('model'), 80),
    serial: opt(get('serial'), 80),
    hostname:
      host && !errors.some((e) => e.startsWith('host name')) ? host.toLowerCase().slice(0, 253) : null,
    mac,
    ip,
    os: opt(get('os'), 80),
    firmware: opt(get('firmware'), 80),
    room: opt(get('room'), 80),
    rack: opt(get('rack'), 80),
    rackU: errors.some((e) => e.startsWith('rack U')) ? null : rackU,
    purchaseDate: date('purchaseDate', 'purchase date'),
    purchasePriceCents: price,
    warrantyUntil: date('warrantyUntil', 'warranty date'),
    tags: get('tags')
      .split(/[;|,]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 50),
    notes: opt(get('notes'), 20000),
    errors,
  };
}

/** Errors that stop a row from importing; the rest are warnings and the row still goes in. */
export const isBlockingCsvError = (e: string) => e === 'no name';
