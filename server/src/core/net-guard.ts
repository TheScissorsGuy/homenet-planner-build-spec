/**
 * Outbound network guard — enforces the "no runtime calls to external services" constraint.
 *
 * It wraps global fetch and http(s).request so any request to a non-LAN host throws and is
 * logged, unless the host is explicitly allowed (ALLOW_OUTBOUND_HOSTS, or an opt-in feature
 * calling `allowOutboundHost`). LAN destinations (private IPs, .local/.lan/.home.arpa, single-label
 * hostnames like "nas") are always allowed because integrations talk to local devices.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const extraAllowed = new Set<string>();
const blocked: Array<{ host: string; at: string }> = [];
let installed = false;
let rawFetch: typeof fetch = (...a) => globalThis.fetch(...a);
let logger: (msg: string) => void = (m) => console.warn(m);

export function allowOutboundHost(host: string): void {
  extraAllowed.add(host.toLowerCase());
}

/**
 * fetch without the guard, for the extension host only: it checks the destination against the hosts
 * the user approved for that extension before calling this.
 */
export function unguardedFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  return rawFetch(input, init);
}

export function blockedAttempts(): ReadonlyArray<{ host: string; at: string }> {
  return blocked;
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

function inV4(ip: string, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

const V4_PRIVATE: Array<[string, number]> = [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['100.64.0.0', 10], // CGNAT / Tailscale
  ['0.0.0.0', 32],
];

const LAN_SUFFIXES = ['.local', '.lan', '.home.arpa', '.internal', '.localdomain', '.home', '.localhost'];

/** True if `host` is a LAN/loopback destination (or explicitly allowed). */
export function isAllowedHost(rawHost: string, extra: Iterable<string> = extraAllowed): boolean {
  let host = rawHost.toLowerCase().trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) return true;
  for (const h of extra) if (host === h || host.endsWith(`.${h}`)) return true;
  if (host === 'localhost') return true;
  const ipType = net.isIP(host);
  if (ipType === 4) return V4_PRIVATE.some(([b, n]) => inV4(host, b, n));
  if (ipType === 6) {
    if (host === '::1' || host === '::') return true;
    const first = parseInt(host.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isAllowedHost(mapped[1]!, []) : false;
  }
  if (!host.includes('.')) return true; // single-label LAN names ("nas", docker service names)
  return LAN_SUFFIXES.some((s) => host.endsWith(s));
}

function check(host: string | null | undefined): void {
  if (host == null || isAllowedHost(host)) return;
  blocked.push({ host, at: new Date().toISOString() });
  if (blocked.length > 500) blocked.shift();
  logger(`[net-guard] blocked outbound request to "${host}" (local-first mode)`);
  throw new Error(
    `Outbound request to ${host} blocked: HomeNet only talks to LAN hosts unless a feature is opted in`,
  );
}

function hostFromArgs(args: unknown[]): string | undefined {
  const [a, b] = args;
  if (typeof a === 'string') return new URL(a).hostname;
  if (a instanceof URL) return a.hostname;
  const opts = (a ?? b) as { hostname?: string; host?: string } | undefined;
  return opts?.hostname ?? opts?.host?.split(':')[0];
}

export function installNetGuard(log?: (msg: string) => void): void {
  if (installed) return;
  installed = true;
  if (log) logger = log;

  const origFetch = globalThis.fetch;
  rawFetch = origFetch;
  globalThis.fetch = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    check(new URL(url).hostname);
    return origFetch(input, init);
  };

  for (const mod of [http, https] as const) {
    const origRequest = mod.request;
    const origGet = mod.get;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (mod as any).request = (...args: unknown[]) => {
      check(hostFromArgs(args));
      return (origRequest as (...a: unknown[]) => http.ClientRequest)(...args);
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (mod as any).get = (...args: unknown[]) => {
      check(hostFromArgs(args));
      return (origGet as (...a: unknown[]) => http.ClientRequest)(...args);
    };
  }
}
