/**
 * IPv4/IPv6 address math, shared by the server (validation, conflict checks, lint rules) and the
 * browser (subnet calculator, carving planner, address grids), so both always agree.
 *
 * Addresses are held as BigInt so one code path covers both families. Nothing here touches the
 * network; it is pure arithmetic.
 */

export type IpFamily = 4 | 6;

export interface ParsedIp {
  family: IpFamily;
  value: bigint;
}

export interface Cidr {
  family: IpFamily;
  /** Network address (host bits zero). */
  network: bigint;
  prefix: number;
}

const BITS: Record<IpFamily, number> = { 4: 32, 6: 128 };
const MAX: Record<IpFamily, bigint> = { 4: (1n << 32n) - 1n, 6: (1n << 128n) - 1n };

export const bitsOf = (family: IpFamily): number => BITS[family];

// ---------------------------------------------------------------- parsing & formatting

function parseV4(s: string): bigint | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let v = 0n;
  for (const p of parts) {
    // Decimal only, no leading zeros (they are octal in some parsers, so reject the ambiguity).
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    v = (v << 8n) | BigInt(n);
  }
  return v;
}

function parseV6(input: string): bigint | null {
  let s = input;
  if (s.includes('%')) return null; // zone ids don't belong in a plan
  // Trailing embedded IPv4 (e.g. ::ffff:192.0.2.1) becomes two hex groups.
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.', lastColon)) {
    const v4 = parseV4(s.slice(lastColon + 1));
    if (v4 == null) return null;
    s = `${s.slice(0, lastColon + 1)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const group = (h: string): string[] | null => {
    if (h === '') return [];
    const g = h.split(':');
    return g.every((x) => /^[0-9a-fA-F]{1,4}$/.test(x)) ? g : null;
  };
  const head = group(halves[0]!);
  const tail = halves.length === 2 ? group(halves[1]!) : [];
  if (!head || !tail) return null;
  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    groups = [...head, ...Array<string>(fill).fill('0'), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
}

export function parseIp(s: string): ParsedIp | null {
  const t = s.trim();
  if (t.includes(':')) {
    const v = parseV6(t);
    return v == null ? null : { family: 6, value: v };
  }
  const v = parseV4(t);
  return v == null ? null : { family: 4, value: v };
}

export const isIp = (s: string): boolean => parseIp(s) != null;

/** Format an address. IPv6 follows RFC 5952 (lowercase, longest zero run compressed). */
export function formatIp(value: bigint, family: IpFamily): string {
  if (family === 4) {
    return [24n, 16n, 8n, 0n].map((sh) => ((value >> sh) & 0xffn).toString()).join('.');
  }
  const groups = Array.from({ length: 8 }, (_, i) => Number((value >> BigInt((7 - i) * 16)) & 0xffffn));
  // Longest run of zero groups, length >= 2, first one wins ties.
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestStart < 0) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`;
}

/** Canonical text form of an address (or null if it isn't one). */
export function normalizeIp(s: string): string | null {
  const p = parseIp(s);
  return p ? formatIp(p.value, p.family) : null;
}

const hostMask = (family: IpFamily, prefix: number): bigint =>
  prefix >= BITS[family] ? 0n : (1n << BigInt(BITS[family] - prefix)) - 1n;

/**
 * Parse "addr/prefix". With `strict`, host bits must be zero; otherwise they are cleared
 * (so "10.0.20.5/24" reads as 10.0.20.0/24). A bare address is a /32 or /128.
 */
export function parseCidr(s: string, strict = false): Cidr | null {
  const [addr, len, extra] = s.trim().split('/');
  if (extra !== undefined || !addr) return null;
  const ip = parseIp(addr);
  if (!ip) return null;
  let prefix = BITS[ip.family];
  if (len !== undefined) {
    if (!/^\d{1,3}$/.test(len)) return null;
    prefix = Number(len);
    if (prefix > BITS[ip.family]) return null;
  }
  const mask = hostMask(ip.family, prefix);
  if (strict && (ip.value & mask) !== 0n) return null;
  return { family: ip.family, network: ip.value & ~mask & MAX[ip.family], prefix };
}

export const isCidr = (s: string): boolean => parseCidr(s) != null;

export const formatCidr = (c: Cidr): string => `${formatIp(c.network, c.family)}/${c.prefix}`;

/** Canonical "network/prefix" form, clearing host bits. */
export function normalizeCidr(s: string): string | null {
  const c = parseCidr(s);
  return c ? formatCidr(c) : null;
}

const toCidr = (c: Cidr | string): Cidr | null => (typeof c === 'string' ? parseCidr(c) : c);
const toIp = (a: ParsedIp | string): ParsedIp | null => (typeof a === 'string' ? parseIp(a) : a);

// ---------------------------------------------------------------- facts about a block

export const cidrSize = (c: Cidr): bigint => 1n << BigInt(BITS[c.family] - c.prefix);
export const cidrLast = (c: Cidr): bigint => c.network + cidrSize(c) - 1n;

/**
 * Whether the network and broadcast addresses are unusable. True for IPv4 up to /30; /31
 * (point-to-point, RFC 3021) and /32 use every address. IPv6 has no broadcast.
 */
const v4Reserved = (c: Cidr): boolean => c.family === 4 && c.prefix <= 30;

export interface CidrInfo {
  cidr: string;
  family: IpFamily;
  prefix: number;
  network: string;
  /** IPv4 broadcast; null for IPv6 and /31-/32. */
  broadcast: string | null;
  firstHost: string;
  lastHost: string;
  /** Total addresses (as a string: IPv6 counts overflow Number). */
  size: string;
  usable: string;
  netmask: string | null;
  wildcard: string | null;
  scope: AddressScope;
  /** in-addr.arpa / ip6.arpa zone for reverse DNS (on octet/nibble boundaries). */
  reverseZone: string;
}

export function cidrInfo(input: Cidr | string): CidrInfo | null {
  const c = toCidr(input);
  if (!c) return null;
  const size = cidrSize(c);
  const last = cidrLast(c);
  const reserved = v4Reserved(c);
  const first = reserved ? c.network + 1n : c.network;
  const lastHost = reserved ? last - 1n : last;
  const mask = MAX[c.family] ^ hostMask(c.family, c.prefix);
  return {
    cidr: formatCidr(c),
    family: c.family,
    prefix: c.prefix,
    network: formatIp(c.network, c.family),
    broadcast: reserved ? formatIp(last, c.family) : null,
    firstHost: formatIp(first, c.family),
    lastHost: formatIp(lastHost, c.family),
    size: size.toString(),
    usable: (reserved ? size - 2n : size).toString(),
    netmask: c.family === 4 ? formatIp(mask, 4) : null,
    wildcard: c.family === 4 ? formatIp(hostMask(4, c.prefix), 4) : null,
    scope: addressScope({ family: c.family, value: c.network }),
    reverseZone: reverseZone(c),
  };
}

function reverseZone(c: Cidr): string {
  if (c.family === 4) {
    const octets = Math.floor(c.prefix / 8);
    const parts = formatIp(c.network, 4).split('.').slice(0, octets).reverse();
    return [...parts, 'in-addr.arpa'].join('.');
  }
  const nibbles = Math.floor(c.prefix / 4);
  const hex = c.network.toString(16).padStart(32, '0').slice(0, nibbles).split('').reverse();
  return [...hex, 'ip6.arpa'].join('.');
}

export type AddressScope =
  | 'private'
  | 'cgnat'
  | 'loopback'
  | 'link-local'
  | 'ula'
  | 'multicast'
  | 'documentation'
  | 'unspecified'
  | 'public';

const SCOPES: Array<[string, AddressScope]> = [
  ['10.0.0.0/8', 'private'],
  ['172.16.0.0/12', 'private'],
  ['192.168.0.0/16', 'private'],
  ['100.64.0.0/10', 'cgnat'],
  ['127.0.0.0/8', 'loopback'],
  ['169.254.0.0/16', 'link-local'],
  ['224.0.0.0/4', 'multicast'],
  ['192.0.2.0/24', 'documentation'],
  ['198.51.100.0/24', 'documentation'],
  ['203.0.113.0/24', 'documentation'],
  ['0.0.0.0/32', 'unspecified'],
  ['::/128', 'unspecified'],
  ['::1/128', 'loopback'],
  ['fe80::/10', 'link-local'],
  ['fc00::/7', 'ula'],
  ['ff00::/8', 'multicast'],
  ['2001:db8::/32', 'documentation'],
];

export function addressScope(input: ParsedIp | string): AddressScope {
  const ip = toIp(input);
  if (!ip) return 'public';
  for (const [block, scope] of SCOPES) {
    if (cidrContains(block, ip)) return scope;
  }
  return 'public';
}

// ---------------------------------------------------------------- relations

export function cidrContains(block: Cidr | string, addr: ParsedIp | string): boolean {
  const c = toCidr(block);
  const ip = toIp(addr);
  if (!c || !ip || c.family !== ip.family) return false;
  return ip.value >= c.network && ip.value <= cidrLast(c);
}

export function cidrContainsCidr(outer: Cidr | string, inner: Cidr | string): boolean {
  const a = toCidr(outer);
  const b = toCidr(inner);
  if (!a || !b || a.family !== b.family) return false;
  return a.prefix <= b.prefix && b.network >= a.network && cidrLast(b) <= cidrLast(a);
}

export function cidrOverlaps(x: Cidr | string, y: Cidr | string): boolean {
  const a = toCidr(x);
  const b = toCidr(y);
  if (!a || !b || a.family !== b.family) return false;
  return a.network <= cidrLast(b) && b.network <= cidrLast(a);
}

/** -1/0/1 ordering; IPv4 sorts before IPv6. Unparseable strings sort last. */
export function compareIps(x: string, y: string): number {
  const a = parseIp(x);
  const b = parseIp(y);
  if (!a || !b) return a ? -1 : b ? 1 : x.localeCompare(y);
  if (a.family !== b.family) return a.family - b.family;
  return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
}

export function compareCidrs(x: string, y: string): number {
  const a = parseCidr(x);
  const b = parseCidr(y);
  if (!a || !b) return a ? -1 : b ? 1 : x.localeCompare(y);
  if (a.family !== b.family) return a.family - b.family;
  if (a.network !== b.network) return a.network < b.network ? -1 : 1;
  return a.prefix - b.prefix;
}

export interface IpRange {
  start: string;
  end: string;
}

export function parseRange(r: IpRange): { family: IpFamily; start: bigint; end: bigint } | null {
  const a = parseIp(r.start);
  const b = parseIp(r.end);
  if (!a || !b || a.family !== b.family || a.value > b.value) return null;
  return { family: a.family, start: a.value, end: b.value };
}

export function rangeContains(r: IpRange, addr: string): boolean {
  const p = parseRange(r);
  const ip = parseIp(addr);
  return !!p && !!ip && p.family === ip.family && ip.value >= p.start && ip.value <= p.end;
}

export function rangesOverlap(x: IpRange, y: IpRange): boolean {
  const a = parseRange(x);
  const b = parseRange(y);
  return !!a && !!b && a.family === b.family && a.start <= b.end && b.start <= a.end;
}

export function rangeSize(r: IpRange): bigint {
  const p = parseRange(r);
  return p ? p.end - p.start + 1n : 0n;
}

/** Whether the address is the IPv4 network or broadcast address of the block. */
export function isReservedInCidr(block: Cidr | string, addr: string): boolean {
  const c = toCidr(block);
  const ip = parseIp(addr);
  if (!c || !ip || !v4Reserved(c) || !cidrContains(c, ip)) return false;
  return ip.value === c.network || ip.value === cidrLast(c);
}

export function ipAdd(addr: string, n: number | bigint): string | null {
  const ip = parseIp(addr);
  if (!ip) return null;
  const v = ip.value + BigInt(n);
  if (v < 0n || v > MAX[ip.family]) return null;
  return formatIp(v, ip.family);
}

// ---------------------------------------------------------------- allocation

/**
 * The first usable address in `block` that isn't in `used` and isn't inside any `avoid` range
 * (typically DHCP pools). Skips the IPv4 network/broadcast addresses. Returns null when full.
 */
export function nextFreeIp(
  block: Cidr | string,
  used: Iterable<string>,
  avoid: IpRange[] = [],
  from?: string,
): string | null {
  const c = toCidr(block);
  if (!c) return null;
  const taken = new Set<bigint>();
  for (const u of used) {
    const p = parseIp(u);
    if (p && p.family === c.family) taken.add(p.value);
  }
  const ranges = avoid
    .map(parseRange)
    .filter((r): r is NonNullable<typeof r> => !!r && r.family === c.family)
    .sort((a, b) => (a.start < b.start ? -1 : 1));
  const reserved = v4Reserved(c);
  const last = reserved ? cidrLast(c) - 1n : cidrLast(c);
  // For IPv6, skip the subnet-router anycast address (the all-zero host).
  let v = reserved || c.family === 6 ? c.network + 1n : c.network;
  const start = from ? parseIp(from) : null;
  if (start && start.family === c.family && start.value > v) v = start.value;
  // Terminates quickly even for IPv6: every iteration that doesn't return either steps past a
  // used address or jumps past a whole avoided range.
  while (v <= last) {
    const inRange = ranges.find((r) => v >= r.start && v <= r.end);
    if (inRange) {
      v = inRange.end + 1n;
      continue;
    }
    if (!taken.has(v)) return formatIp(v, c.family);
    v++;
  }
  return null;
}

/** Split a block into children of `newPrefix`. Capped to `limit` results. */
export function splitCidr(block: Cidr | string, newPrefix: number, limit = 4096): string[] {
  const c = toCidr(block);
  if (!c || newPrefix < c.prefix || newPrefix > BITS[c.family]) return [];
  const step = 1n << BigInt(BITS[c.family] - newPrefix);
  const count = 1n << BigInt(newPrefix - c.prefix);
  const out: string[] = [];
  for (let i = 0n; i < count && out.length < limit; i++) {
    out.push(formatCidr({ family: c.family, network: c.network + i * step, prefix: newPrefix }));
  }
  return out;
}

/**
 * The free space of `parent` once `used` blocks are taken out, as the fewest aligned CIDR
 * blocks (buddy decomposition). Used blocks outside the parent are ignored.
 */
export function freeBlocks(parent: Cidr | string, used: Array<Cidr | string>): string[] {
  const p = toCidr(parent);
  if (!p) return [];
  const taken = used.map(toCidr).filter((u): u is Cidr => !!u && cidrOverlaps(p, u));
  const out: string[] = [];
  const walk = (c: Cidr, depth: number): void => {
    const hits = taken.filter((u) => cidrOverlaps(c, u));
    if (!hits.length) {
      out.push(formatCidr(c));
      return;
    }
    if (hits.some((u) => cidrContainsCidr(u, c))) return; // fully used
    if (c.prefix >= BITS[c.family] || depth > 128) return;
    const half = 1n << BigInt(BITS[c.family] - c.prefix - 1);
    walk({ family: c.family, network: c.network, prefix: c.prefix + 1 }, depth + 1);
    walk({ family: c.family, network: c.network + half, prefix: c.prefix + 1 }, depth + 1);
  };
  walk(p, 0);
  return out;
}

/** The longest prefix (smallest block) with at least `hosts` usable addresses. */
export function prefixForHosts(hosts: number, family: IpFamily = 4): number | null {
  if (!Number.isFinite(hosts) || hosts < 1) return null;
  if (family === 6) return 64; // SLAAC needs a /64 regardless of size
  for (let prefix = 32; prefix >= 0; prefix--) {
    const size = 2 ** (32 - prefix);
    const usable = prefix <= 30 ? size - 2 : size;
    if (usable >= hosts) return prefix;
  }
  return null;
}

export interface CarveRequest {
  name: string;
  /** Usable addresses wanted (rounded up to a block), or give `prefix` directly. */
  hosts?: number;
  prefix?: number;
}

export interface CarveResult {
  name: string;
  prefix: number | null;
  cidr: string | null;
  error?: string;
}

/**
 * Plan child subnets inside `parent`, around blocks that are already `used`. Requests are
 * placed largest-first at the lowest aligned free address (which keeps free space contiguous),
 * then returned in the original order.
 */
export function carve(
  parent: Cidr | string,
  requests: CarveRequest[],
  used: Array<Cidr | string> = [],
): { results: CarveResult[]; free: string[] } {
  const p = toCidr(parent);
  if (!p)
    return {
      results: requests.map((r) => ({
        name: r.name,
        prefix: null,
        cidr: null,
        error: 'Invalid parent block',
      })),
      free: [],
    };
  const taken: Cidr[] = used.map(toCidr).filter((u): u is Cidr => !!u && cidrOverlaps(p, u));
  const sized = requests.map((r, i) => {
    const prefix = r.prefix ?? (r.hosts != null ? prefixForHosts(r.hosts, p.family) : null);
    return { i, r, prefix };
  });
  const results: CarveResult[] = requests.map((r) => ({ name: r.name, prefix: null, cidr: null }));
  const order = [...sized].sort((a, b) => (a.prefix ?? 999) - (b.prefix ?? 999) || a.i - b.i);
  for (const { i, r, prefix } of order) {
    const res = results[i]!;
    res.prefix = prefix;
    if (prefix == null) {
      res.error = 'Give a host count or a prefix';
      continue;
    }
    if (prefix < p.prefix || prefix > BITS[p.family]) {
      res.error = `/${prefix} doesn't fit in ${formatCidr(p)}`;
      continue;
    }
    let placed: Cidr | null = null;
    for (const free of freeBlocks(p, taken).map((f) => parseCidr(f)!)) {
      if (free.prefix > prefix) continue;
      placed = { family: p.family, network: free.network, prefix };
      break;
    }
    if (!placed) {
      res.error = `No free /${prefix} left for ${r.name}`;
      continue;
    }
    taken.push(placed);
    res.cidr = formatCidr(placed);
  }
  return { results, free: freeBlocks(p, taken) };
}
