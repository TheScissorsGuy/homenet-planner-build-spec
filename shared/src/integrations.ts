/**
 * Integrations (§13.1, Phase 16): Home Assistant, OPNsense/pfSense, UniFi/Omada, Proxmox, Docker,
 * SNMP/LLDP, Pi-hole/AdGuard, NUT and Uptime Kuma.
 *
 * How data flows:
 *   1. A LAN agent fetches a fixed set of read-only requests for the integration's kind (or the
 *      user pastes the same responses). The credentials stay in the agent host's
 *      credentials.json; the server only knows the credential's name.
 *   2. The responses (a "bundle": request id → text) are masked on the agent, masked again on the
 *      server, and parsed here into one normalized shape, `IntegrationData`. The bundle itself is
 *      never stored.
 *   3. `reconcileIntegration` lines the data up with the plan and proposes changes (new devices,
 *      links from LLDP and controller uplinks, VMs and containers as services, VLANs, DHCP…) plus
 *      drift (the device disagrees with the plan). Nothing changes until someone approves.
 *   4. Live facts (port status, batteries, DNS counts, UPS readings, monitors, automations) are
 *      shown as they are, matched to plan devices at read time.
 */
import { z } from 'zod';
import { DEVICE_TYPES, IOT_PROTOCOLS, type DeviceType, type PolicyAction } from './enums.js';
import { cidrContains, normalizeCidr, normalizeIp, parseCidr, formatIp, compareIps } from './ipam.js';
import { normalizeMac } from './security.js';
import { uniqueName } from './importers.js';
import { toPatch } from './schemas/common.js';
import { MASKED, maskSecrets } from './ops.js';

// =============================================================================== kinds

export const INTEGRATION_KINDS = [
  'home-assistant',
  'opnsense',
  'pfsense',
  'unifi',
  'omada',
  'proxmox',
  'docker',
  'snmp',
  'pihole',
  'adguard',
  'nut',
  'uptime-kuma',
] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

/** How the agent reaches the system. */
export const INTEGRATION_TRANSPORTS = ['https', 'http', 'ssh', 'snmp', 'nut', 'socket'] as const;
export type IntegrationTransport = (typeof INTEGRATION_TRANSPORTS)[number];

export type IntegrationFeature =
  | 'devices'
  | 'links'
  | 'services'
  | 'networks'
  | 'ssids'
  | 'firewall'
  | 'clients'
  | 'ports'
  | 'batteries'
  | 'automations'
  | 'mesh'
  | 'dns'
  | 'ups'
  | 'monitors';

export interface IntegrationRequestDef {
  id: string;
  label: string;
  /** How to produce the same text by hand, for pasting. */
  hint: string;
  required: boolean;
}

export interface IntegrationDef {
  kind: IntegrationKind;
  label: string;
  description: string;
  transports: IntegrationTransport[];
  defaultTransport: IntegrationTransport;
  defaultPort: number;
  credential: 'required' | 'optional' | 'none';
  /** What the credential in credentials.json needs (shown when adding one). */
  credentialHint: string;
  requests: IntegrationRequestDef[];
  features: IntegrationFeature[];
  /** Default sync interval, minutes (0 = on request only). */
  everyMin: number;
  /** Extra options this kind understands (site name for UniFi, …). */
  options: Array<{ key: string; label: string; placeholder?: string }>;
}

export const INTEGRATION_DEFS: Record<IntegrationKind, IntegrationDef> = {
  'home-assistant': {
    kind: 'home-assistant',
    label: 'Home Assistant',
    description:
      'Devices, areas, batteries, the Zigbee (ZHA), Z-Wave (Z-Wave JS) and Thread (OpenThread Border Router) mesh, and the automations that use each device. IoT devices and their hubs become plan devices on approval.',
    transports: ['http', 'https'],
    defaultTransport: 'http',
    defaultPort: 8123,
    credential: 'required',
    credentialHint: '"token": a long-lived access token (Profile → Security). Read-only use.',
    requests: [
      {
        id: 'devices',
        label: 'Device registry',
        hint: 'WebSocket config/device_registry/list (result)',
        required: true,
      },
      {
        id: 'entities',
        label: 'Entity registry',
        hint: 'WebSocket config/entity_registry/list (result)',
        required: false,
      },
      { id: 'areas', label: 'Areas', hint: 'WebSocket config/area_registry/list (result)', required: false },
      { id: 'states', label: 'States', hint: 'GET /api/states', required: false },
      {
        id: 'zha',
        label: 'ZHA devices',
        hint: 'WebSocket zha/devices (result), if you use ZHA',
        required: false,
      },
      {
        id: 'zwave',
        label: 'Z-Wave routes',
        hint: 'If you use Z-Wave JS: {"controller_node_id": 1, "nodes": [...]} where each node is the first event of zwave_js/subscribe_node_statistics plus its "device_id"',
        required: false,
      },
      {
        id: 'thread',
        label: 'Thread diagnostics',
        hint: 'OpenThread Border Router REST: GET /diagnostics (the routers, their links and children)',
        required: false,
      },
      {
        id: 'thread_node',
        label: 'Thread border router',
        hint: 'OpenThread Border Router REST: GET /node',
        required: false,
      },
      {
        id: 'matter',
        label: 'Matter diagnostics',
        hint: 'A JSON array of WebSocket matter/node_diagnostics results, each with its "device_id" (Thread addresses of Matter devices)',
        required: false,
      },
      {
        id: 'automations',
        label: 'Automations',
        hint: 'A JSON array of {"entity_id", "config"} from WebSocket automation/config',
        required: false,
      },
    ],
    features: ['devices', 'batteries', 'automations', 'mesh'],
    everyMin: 60,
    options: [
      {
        key: 'otbrPort',
        label: 'OTBR REST port',
        placeholder: '8081 (leave empty if you have no Thread border router)',
      },
    ],
  },
  opnsense: {
    kind: 'opnsense',
    label: 'OPNsense',
    description:
      'VLANs, interface subnets, DHCP ranges and reservations (ISC, Kea or dnsmasq) and firewall rules, read from config.xml, with drift against the plan and its VLAN policy.',
    transports: ['https'],
    defaultTransport: 'https',
    defaultPort: 443,
    credential: 'required',
    credentialHint:
      '"username": the API key, "password": the API secret (System → Access → Users → API keys).',
    requests: [
      {
        id: 'config',
        label: 'config.xml',
        hint: 'GET /api/core/backup/download/this, or System → Configuration → Backups → Download',
        required: true,
      },
      { id: 'leases', label: 'DHCP leases', hint: 'GET /api/dhcpv4/leases/searchLease', required: false },
    ],
    features: ['networks', 'firewall', 'clients'],
    everyMin: 360,
    options: [],
  },
  pfsense: {
    kind: 'pfsense',
    label: 'pfSense',
    description:
      'VLANs, interface subnets, DHCP ranges and static mappings and firewall rules, read from config.xml over SSH, with drift against the plan.',
    transports: ['ssh'],
    defaultTransport: 'ssh',
    defaultPort: 22,
    credential: 'required',
    credentialHint:
      '"username" and "password" or "privateKeyFile"; optionally "commands": ["cat /conf/config.xml"].',
    requests: [
      { id: 'config', label: 'config.xml', hint: 'ssh admin@pfsense cat /conf/config.xml', required: true },
    ],
    features: ['networks', 'firewall'],
    everyMin: 360,
    options: [],
  },
  unifi: {
    kind: 'unifi',
    label: 'UniFi Network',
    description:
      'Switches, APs and gateways with their uplinks (links on approval), networks and VLANs, Wi-Fi networks and wired clients by switch port. A local controller or UniFi OS console.',
    transports: ['https'],
    defaultTransport: 'https',
    defaultPort: 443,
    credential: 'required',
    credentialHint:
      '"username" and "password" of a local read-only admin. Port 8443 for a self-hosted controller, 443 for a UniFi OS console.',
    requests: [
      { id: 'devices', label: 'Devices', hint: 'GET /api/s/<site>/stat/device', required: true },
      { id: 'networks', label: 'Networks', hint: 'GET /api/s/<site>/rest/networkconf', required: false },
      { id: 'wlans', label: 'Wi-Fi networks', hint: 'GET /api/s/<site>/rest/wlanconf', required: false },
      { id: 'clients', label: 'Clients', hint: 'GET /api/s/<site>/stat/sta', required: false },
    ],
    features: ['devices', 'links', 'networks', 'ssids', 'clients', 'ports'],
    everyMin: 60,
    options: [{ key: 'site', label: 'Controller site', placeholder: 'default' }],
  },
  omada: {
    kind: 'omada',
    label: 'Omada',
    description:
      'Switches, APs and gateways with their uplinks, LAN networks and clients from a local Omada controller (software or OC200/OC300).',
    transports: ['https'],
    defaultTransport: 'https',
    defaultPort: 443,
    credential: 'required',
    credentialHint:
      '"username" and "password" of a local viewer account. Port 8043 for the software controller.',
    requests: [
      {
        id: 'devices',
        label: 'Devices',
        hint: 'GET /{omadacId}/api/v2/sites/{siteId}/devices',
        required: true,
      },
      {
        id: 'networks',
        label: 'LAN networks',
        hint: 'GET /{omadacId}/api/v2/sites/{siteId}/setting/lan/networks',
        required: false,
      },
      {
        id: 'clients',
        label: 'Clients',
        hint: 'GET /{omadacId}/api/v2/sites/{siteId}/clients',
        required: false,
      },
    ],
    features: ['devices', 'links', 'networks', 'clients'],
    everyMin: 60,
    options: [{ key: 'site', label: 'Controller site', placeholder: 'Default' }],
  },
  proxmox: {
    kind: 'proxmox',
    label: 'Proxmox VE',
    description:
      'VMs and LXC containers become services under their node, with status, MAC and VLAN tag. Works with one node or a cluster.',
    transports: ['https'],
    defaultTransport: 'https',
    defaultPort: 8006,
    credential: 'required',
    credentialHint: '"token": "user@realm!tokenid=uuid", an API token with the PVEAuditor role.',
    requests: [
      {
        id: 'resources',
        label: 'Cluster resources',
        hint: 'pvesh get /cluster/resources --type vm --output-format json',
        required: true,
      },
      { id: 'nodes', label: 'Nodes', hint: 'pvesh get /nodes --output-format json', required: false },
      {
        id: 'configs',
        label: 'Guest configs',
        hint: 'A JSON object of "qemu/100": <pvesh get /nodes/N/qemu/100/config> per guest',
        required: false,
      },
    ],
    features: ['services'],
    everyMin: 60,
    options: [],
  },
  docker: {
    kind: 'docker',
    label: 'Docker',
    description:
      "Containers on the agent's own host become services, grouped by Compose project, with their published ports. Read through the local Docker socket.",
    transports: ['socket'],
    defaultTransport: 'socket',
    defaultPort: 0,
    credential: 'none',
    credentialHint: 'None: the agent reads its own host’s Docker socket (the agent user needs access to it).',
    requests: [
      {
        id: 'containers',
        label: 'Containers',
        hint: 'curl --unix-socket /var/run/docker.sock http://d/containers/json?all=1',
        required: true,
      },
      {
        id: 'info',
        label: 'Engine info',
        hint: 'curl --unix-socket /var/run/docker.sock http://d/info',
        required: false,
      },
    ],
    features: ['services'],
    everyMin: 30,
    options: [],
  },
  snmp: {
    kind: 'snmp',
    label: 'SNMP + LLDP',
    description:
      'Port status, speed and counters, LLDP neighbors (links on approval) and the MAC address table of a switch or router.',
    transports: ['snmp'],
    defaultTransport: 'snmp',
    defaultPort: 161,
    credential: 'required',
    credentialHint:
      'SNMPv2c: "community". SNMPv3: "username", "password" (auth), "authProtocol" (SHA, SHA256…), and "privPassword" with "privProtocol" (AES).',
    requests: [
      {
        id: 'walk',
        label: 'SNMP walk',
        hint: 'snmpbulkwalk -v2c -c <community> -On <switch> 1.3.6.1.2.1.1 1.3.6.1.2.1.2.2 1.3.6.1.2.1.31.1.1 1.0.8802.1.1.2 1.3.6.1.2.1.17',
        required: true,
      },
    ],
    features: ['ports', 'links', 'clients'],
    everyMin: 5,
    options: [],
  },
  pihole: {
    kind: 'pihole',
    label: 'Pi-hole',
    description: 'DNS queries and blocks per client, matched to plan devices (Pi-hole v6).',
    transports: ['http', 'https'],
    defaultTransport: 'http',
    defaultPort: 80,
    credential: 'required',
    credentialHint: '"password": the web interface or app password.',
    requests: [
      { id: 'clients', label: 'Top clients', hint: 'GET /api/stats/top_clients?count=500', required: true },
      {
        id: 'blocked',
        label: 'Top blocked clients',
        hint: 'GET /api/stats/top_clients?blocked=true&count=500',
        required: false,
      },
      { id: 'summary', label: 'Summary', hint: 'GET /api/stats/summary', required: false },
      { id: 'network', label: 'Network devices', hint: 'GET /api/network/devices', required: false },
    ],
    features: ['dns', 'clients'],
    everyMin: 15,
    options: [],
  },
  adguard: {
    kind: 'adguard',
    label: 'AdGuard Home',
    description: 'DNS queries per client, matched to plan devices.',
    transports: ['http', 'https'],
    defaultTransport: 'http',
    defaultPort: 80,
    credential: 'required',
    credentialHint: '"username" and "password" of the AdGuard Home admin.',
    requests: [
      { id: 'stats', label: 'Statistics', hint: 'GET /control/stats', required: true },
      { id: 'clients', label: 'Clients', hint: 'GET /control/clients', required: false },
    ],
    features: ['dns'],
    everyMin: 15,
    options: [],
  },
  nut: {
    kind: 'nut',
    label: 'NUT (UPS)',
    description:
      'Live charge, runtime, load and status of every UPS on a NUT server, matched to plan UPSes by NUT name. Feeds the power-loss playbook.',
    transports: ['nut'],
    defaultTransport: 'nut',
    defaultPort: 3493,
    credential: 'optional',
    credentialHint: 'Only if upsd requires a login: "username" and "password" from upsd.users.',
    requests: [
      {
        id: 'ups',
        label: 'UPS variables',
        hint: 'upsc <ups>@<host> (one UPS), or JSON {"ups": {"var": "value"}}',
        required: true,
      },
    ],
    features: ['ups'],
    everyMin: 1,
    options: [],
  },
  'uptime-kuma': {
    kind: 'uptime-kuma',
    label: 'Uptime Kuma',
    description:
      'Monitor status, response time and certificate expiry, matched to plan devices and services. Flags critical devices with no monitor.',
    transports: ['http', 'https'],
    defaultTransport: 'http',
    defaultPort: 3001,
    credential: 'optional',
    credentialHint: '"password": an API key (Settings → API Keys); the username is ignored.',
    requests: [{ id: 'metrics', label: 'Metrics', hint: 'GET /metrics', required: true }],
    features: ['monitors'],
    everyMin: 5,
    options: [],
  },
};

export const integrationDef = (kind: string): IntegrationDef | undefined =>
  (INTEGRATION_DEFS as Record<string, IntegrationDef>)[kind];

// =============================================================================== settings

const str = (max: number) => z.string().trim().max(max);

export const zIntegrationCreate = z.object({
  siteId: z.string().min(1),
  /** A built-in kind, or `ext:<extensionId>:<id>` for one an extension contributes (paste only). */
  kind: str(120).min(1),
  name: str(80).min(1),
  /** The plan device this is about (the firewall, switch, hypervisor, Docker or NUT host…). */
  deviceId: z.string().nullish(),
  agentId: z.string().nullish(),
  transport: z.enum(INTEGRATION_TRANSPORTS).nullish(),
  host: str(253).default(''),
  port: z.number().int().min(0).max(65535).default(0),
  credentialRef: str(64).default(''),
  options: z.record(z.string().max(40), str(200)).default({}),
  everyMin: z
    .number()
    .int()
    .min(0)
    .max(7 * 24 * 60)
    .nullish(),
  enabled: z.boolean().default(true),
  notes: str(2000).nullish(),
});
export type IntegrationCreate = z.infer<typeof zIntegrationCreate>;
export const zIntegrationUpdate = toPatch(zIntegrationCreate.omit({ siteId: true, kind: true }));

/** The job the agent runs. The agent knows each kind's fixed, read-only requests. */
export const zIntegrationFetchParams = z.object({
  kind: z.literal('integration-fetch'),
  integration: z.enum(INTEGRATION_KINDS),
  transport: z.enum(INTEGRATION_TRANSPORTS),
  host: str(253).default(''),
  port: z.number().int().min(0).max(65535).default(0),
  credentialRef: str(64).default(''),
  /** TLS certificate / SSH host key SHA-256, pinned on the first fetch. Empty: trust and report. */
  fingerprint: str(200).default(''),
  options: z.record(z.string().max(40), str(200)).default({}),
});
export type IntegrationFetchParams = z.infer<typeof zIntegrationFetchParams>;

/** What the agent sends back: request id → response text, masked on the host. */
export const zIntegrationBundle = z.record(z.string().max(64), z.string().max(8_000_000));
export type IntegrationBundle = Record<string, string>;
export const BUNDLE_MAX_BYTES = 16_000_000;

/** A paste or upload of the same responses (each request's text). */
export const zIntegrationPaste = z.object({ bundle: zIntegrationBundle });

export function integrationOption(options: Record<string, string> | null | undefined, key: string, def = '') {
  const v = options?.[key]?.trim();
  return v ? v : def;
}

// =============================================================================== masking

/** Keys whose value is always a secret, in any JSON a system returns. */
const SECRET_KEY =
  /^(?:.*[_-])?(?:pass(?:word|wd|phrase)?|secret|token|psk|api[_-]?key|apikey|private[_-]?key|privkey|key|community|cookie|session|sid|csrf(?:[_-]?token)?|auth(?:[_-]?key|[_-]?pass)?|security[_-]?key|wpa[_-]?key|credentials?|x[_-]iapp[_-]key|radius[_-]?secret|psk[_-]?setting)$/i;
const SECRET_SUBSTR = /pass(?:word|phrase)|secret|token|psk|private[_-]?key/i;

export const isSecretKey = (k: string): boolean => SECRET_KEY.test(k) || SECRET_SUBSTR.test(k);

/**
 * Mask secrets in parsed JSON: values under secret-looking keys become `<masked>`, and strings
 * get the config masking rules (a `?token=` in a URL, a PEM key). Structure is kept so parsers
 * still work. Arrays and objects under a secret key are masked whole.
 */
export function maskJson(v: unknown, depth = 0): unknown {
  if (depth > 64) return MASKED;
  if (typeof v === 'string') return v.length > 3 ? maskSecrets(v) : v;
  if (Array.isArray(v)) return v.map((x) => maskJson(x, depth + 1));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (isSecretKey(k) && x !== null && x !== '' && typeof x !== 'boolean' && typeof x !== 'number')
        out[k] = MASKED;
      else if (isSecretKey(k) && typeof x === 'number') out[k] = MASKED;
      else out[k] = maskJson(x, depth + 1);
    }
    return out;
  }
  return v;
}

/** Mask one response: JSON structurally, anything else (config.xml, NUT, Prometheus) as text. */
export function maskResponse(text: string): string {
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      return JSON.stringify(maskJson(JSON.parse(t)));
    } catch {
      /* not JSON after all */
    }
  }
  return maskSecrets(text);
}

export function maskBundle(b: IntegrationBundle): IntegrationBundle {
  const out: IntegrationBundle = {};
  for (const [k, v] of Object.entries(b)) out[k] = maskResponse(v);
  return out;
}

// =============================================================================== normalized data

const zKey = z.string().min(1).max(200);
const zOptStr = (max: number) => z.string().max(max).nullish();

export const zNDevice = z.object({
  key: zKey,
  name: z.string().min(1).max(120),
  type: z.enum(DEVICE_TYPES).nullish(),
  mac: zOptStr(17),
  /** Extra MACs (other ports, the LLDP chassis id). */
  macs: z.array(z.string().max(17)).max(64).default([]),
  ips: z.array(z.string().max(45)).max(32).default([]),
  vendor: zOptStr(120),
  model: zOptStr(120),
  firmware: zOptStr(120),
  serial: zOptStr(120),
  hostname: zOptStr(120),
  os: zOptStr(120),
  area: zOptStr(120),
  online: z.boolean().nullish(),
  /** Home Assistant entity domains (light, switch, sensor…): a light is a bulb that a wall switch can cut. */
  domains: z.array(z.string().max(40)).max(20).nullish(),
  /** IoT radio and the hub/coordinator it pairs with (another device key). */
  iot: z
    .object({ protocol: z.enum(IOT_PROTOCOLS), parentKey: zOptStr(200), integration: zOptStr(60) })
    .nullish(),
  /** The integration's own device (the switch being polled, the firewall…). */
  self: z.boolean().default(false),
  /** Seen, but not worth proposing as a plan device on its own (Wi-Fi clients, LLDP phones…). */
  minor: z.boolean().default(false),
});
export type NDevice = z.infer<typeof zNDevice>;

export const LINK_SOURCES = ['lldp', 'uplink', 'client', 'mesh'] as const;
export const zNLink = z.object({
  aKey: zKey,
  aPort: zOptStr(80),
  bKey: zKey,
  bPort: zOptStr(80),
  source: z.enum(LINK_SOURCES),
  /** Mesh links: the radio protocol (older data has none, and is Zigbee). */
  protocol: z.enum(['zigbee', 'zwave', 'thread']).nullish(),
  /** Zigbee link quality (0–255) for mesh links. */
  lqi: z.number().nullish(),
  /** Z-Wave: signal strength of the hop in dBm. */
  rssi: z.number().nullish(),
  /** Thread: link quality 0–3 (the lower of in and out). */
  lq: z.number().nullish(),
  wireless: z.boolean().default(false),
});

export type MeshProtocol = NonNullable<NLink['protocol']>;

/** A mesh link's quality, as people read it for its protocol ("LQI 210", "-62 dBm", "LQ 3/3"). */
export function meshQuality(l: Pick<NLink, 'lqi' | 'rssi' | 'lq'>): string | null {
  if (l.lqi != null) return `LQI ${l.lqi}`;
  if (l.rssi != null) return `${l.rssi} dBm`;
  if (l.lq != null) return `LQ ${l.lq}/3`;
  return null;
}
export type NLink = z.infer<typeof zNLink>;

export const zNService = z.object({
  key: zKey,
  name: z.string().min(1).max(120),
  kind: z.enum(['vm', 'container', 'app', 'service']),
  /** The device it runs on: a device key, or null for the integration's own device. */
  hostKey: zOptStr(200),
  /** Host name as the source knows it (Proxmox node), matched to plan devices by name. */
  hostName: zOptStr(120),
  parentKey: zOptStr(200),
  status: zOptStr(40),
  image: zOptStr(300),
  version: zOptStr(80),
  mac: zOptStr(17),
  vlan: z.number().int().nullish(),
  ports: z
    .array(z.object({ port: z.number().int(), protocol: z.enum(['tcp', 'udp']) }))
    .max(64)
    .default([]),
  cpu: z.number().nullish(),
  memBytes: z.number().nullish(),
});
export type NService = z.infer<typeof zNService>;

export const zNNetwork = z.object({
  key: zKey,
  name: z.string().max(120),
  /** 802.1Q tag; null = untagged (the parent interface itself). */
  vid: z.number().int().min(1).max(4094).nullish(),
  /** The interface the firewall knows it by (lan, opt1…), used by its rules. */
  iface: zOptStr(60),
  cidr: zOptStr(50),
  gateway: zOptStr(45),
  dhcp: z
    .array(z.object({ start: z.string().max(45), end: z.string().max(45) }))
    .max(16)
    .default([]),
  enabled: z.boolean().default(true),
  /** WAN interfaces are kept for rules but never proposed as VLANs. */
  wan: z.boolean().default(false),
});
export type NNetwork = z.infer<typeof zNNetwork>;

export const zNReservation = z.object({
  mac: z.string().max(17),
  ip: z.string().max(45),
  hostname: zOptStr(120),
});
export type NReservation = z.infer<typeof zNReservation>;

export const zNSsid = z.object({
  name: z.string().min(1).max(64),
  vid: z.number().int().nullish(),
  security: z.enum(['open', 'wpa2', 'wpa3', 'wpa2_wpa3', 'enterprise']).default('wpa2'),
  bands: z.array(z.enum(['2.4', '5', '6'])).default([]),
  hidden: z.boolean().default(false),
  isolation: z.boolean().default(false),
  enabled: z.boolean().default(true),
});
export type NSsid = z.infer<typeof zNSsid>;

const zRuleEnd = z.object({
  kind: z.enum(['any', 'net', 'ifaddr', 'addr', 'alias']),
  /** Interface name for net/ifaddr, IP or CIDR for addr, alias name for alias. */
  value: z.string().max(200).default(''),
  not: z.boolean().default(false),
  port: z.string().max(100).default(''),
});
export type RuleEnd = z.infer<typeof zRuleEnd>;

export const zNRule = z.object({
  order: z.number().int(),
  /** Interfaces it's on (several for floating rules). */
  ifaces: z.array(z.string().max(60)).max(64),
  floating: z.boolean().default(false),
  action: z.enum(['pass', 'block', 'reject']),
  protocol: z.string().max(20).default('any'),
  source: zRuleEnd,
  destination: zRuleEnd,
  disabled: z.boolean().default(false),
  description: z.string().max(300).default(''),
  /** Interface rules apply first match; non-quick floating rules last match. */
  quick: z.boolean().default(true),
});
export type NRule = z.infer<typeof zNRule>;

export const zNClient = z.object({
  mac: z.string().max(17),
  ip: zOptStr(45),
  hostname: zOptStr(120),
  /** Where it's plugged in or associated: a device key and port. */
  seenOnKey: zOptStr(200),
  seenOnPort: zOptStr(80),
  wireless: z.boolean().default(false),
});
export type NClient = z.infer<typeof zNClient>;

export const zNPort = z.object({
  deviceKey: zKey,
  index: z.number().int(),
  name: z.string().max(80),
  alias: zOptStr(120),
  up: z.boolean(),
  adminUp: z.boolean().default(true),
  speedMbps: z.number().nullish(),
  mac: zOptStr(17),
  inOctets: z.number().nullish(),
  outOctets: z.number().nullish(),
  inErrors: z.number().nullish(),
  outErrors: z.number().nullish(),
  /** Set from the previous sync, bits per second. */
  inBps: z.number().nullish(),
  outBps: z.number().nullish(),
  poeW: z.number().nullish(),
});
export type NPort = z.infer<typeof zNPort>;

export const zNBattery = z.object({
  deviceKey: zKey,
  entityId: z.string().max(200),
  pct: z.number().min(0).max(100),
});
export const zNAutomation = z.object({
  id: z.string().max(200),
  name: z.string().max(200),
  deviceKeys: z.array(zKey).max(200),
  enabled: z.boolean().default(true),
});
export type NAutomation = z.infer<typeof zNAutomation>;

export const zNDnsClient = z.object({
  ip: zOptStr(45),
  mac: zOptStr(17),
  name: zOptStr(120),
  queries: z.number().nonnegative(),
  blocked: z.number().nonnegative().nullish(),
});
export type NDnsClient = z.infer<typeof zNDnsClient>;

export const zNUps = z.object({
  name: z.string().max(80),
  status: z.string().max(80),
  chargePct: z.number().nullish(),
  runtimeSec: z.number().nullish(),
  loadPct: z.number().nullish(),
  model: zOptStr(120),
  vendor: zOptStr(120),
  serial: zOptStr(120),
  inputVoltage: z.number().nullish(),
});
export type NUps = z.infer<typeof zNUps>;

export const MONITOR_STATES = ['up', 'down', 'pending', 'maintenance'] as const;
export const zNMonitor = z.object({
  name: z.string().max(200),
  type: z.string().max(40),
  /** URL, or host[:port]. */
  target: z.string().max(500).default(''),
  status: z.enum(MONITOR_STATES),
  rttMs: z.number().nullish(),
  certDays: z.number().nullish(),
});
export type NMonitor = z.infer<typeof zNMonitor>;

export const zIntegrationData = z.object({
  source: z.object({ product: zOptStr(80), version: zOptStr(80), hostname: zOptStr(120) }).default({}),
  devices: z.array(zNDevice).max(5000).default([]),
  links: z.array(zNLink).max(10000).default([]),
  services: z.array(zNService).max(5000).default([]),
  networks: z.array(zNNetwork).max(512).default([]),
  reservations: z.array(zNReservation).max(5000).default([]),
  ssids: z.array(zNSsid).max(64).default([]),
  rules: z.array(zNRule).max(5000).default([]),
  clients: z.array(zNClient).max(10000).default([]),
  ports: z.array(zNPort).max(5000).default([]),
  batteries: z.array(zNBattery).max(5000).default([]),
  automations: z.array(zNAutomation).max(2000).default([]),
  dns: z
    .object({
      total: z.number().nullish(),
      blocked: z.number().nullish(),
      clients: z.array(zNDnsClient).max(5000).default([]),
    })
    .nullish(),
  ups: z.array(zNUps).max(64).default([]),
  monitors: z.array(zNMonitor).max(2000).default([]),
  /** Parser notes: requests that were missing or couldn't be read. */
  notes: z.array(z.string().max(300)).max(100).default([]),
});
export type IntegrationData = z.infer<typeof zIntegrationData>;
export type IntegrationDataInput = z.input<typeof zIntegrationData>;

export const emptyIntegrationData = (): IntegrationData => zIntegrationData.parse({});

/** Bits per second on each port since the previous sync (64-bit counters; a reset gives null). */
export function withPortRates(cur: NPort[], prev: NPort[] | null | undefined, dtSec: number): NPort[] {
  if (!prev?.length || !(dtSec > 0)) return cur;
  const old = new Map(prev.map((p) => [`${p.deviceKey}#${p.index}`, p]));
  const rate = (a: number | null | undefined, b: number | null | undefined) =>
    a != null && b != null && a >= b ? ((a - b) * 8) / dtSec : null;
  return cur.map((p) => {
    const o = old.get(`${p.deviceKey}#${p.index}`);
    return o ? { ...p, inBps: rate(p.inOctets, o.inOctets), outBps: rate(p.outOctets, o.outOctets) } : p;
  });
}

// =============================================================================== the plan

export interface IntegrationPlan {
  devices: Array<{
    id: string;
    name: string;
    type: string;
    status: string;
    hostname: string | null;
    vendor: string | null;
    model: string | null;
    firmware: string | null;
    serial: string | null;
    os: string | null;
    macs: string[];
    critical?: boolean;
  }>;
  interfaces: Array<{ id: string; deviceId: string; name: string; mac: string | null }>;
  links: Array<{ aInterfaceId: string; bInterfaceId: string }>;
  ips: Array<{ deviceId: string | null; address: string; dnsName: string | null; kind: string }>;
  iot: Array<{
    deviceId: string;
    protocol: string;
    parentDeviceId: string | null;
    integration: string | null;
  }>;
  vlans: Array<{ id: string; vid: number; name: string }>;
  subnets: Array<{ id: string; vlanId: string | null; cidr: string; gateway: string | null }>;
  dhcpRanges: Array<{ subnetId: string; start: string; end: string }>;
  ssids: Array<{ name: string; vlanId: string | null; security: string }>;
  services: Array<{
    id: string;
    name: string;
    kind: string;
    hostDeviceId: string | null;
    parentServiceId: string | null;
    version: string | null;
    webUrl?: string | null;
  }>;
  policies: Array<{ srcVlanId: string; dstVlanId: string; action: string; ports: string[] }>;
}

export interface DeviceMatch {
  deviceId: string;
  name: string;
  by: 'self' | 'mac' | 'ip' | 'name';
}

const lc = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
const short = (h: string) => lc(h.split('.')[0]);
const macOf = (m: string | null | undefined) => (m ? normalizeMac(m) : null);

/** Line integration devices up with plan devices: the integration's own device, MAC, IP, name. */
export function matchDevices(
  data: Pick<IntegrationData, 'devices'>,
  plan: Pick<IntegrationPlan, 'devices' | 'interfaces' | 'ips'>,
  selfDeviceId?: string | null,
): Map<string, DeviceMatch> {
  const byId = new Map(plan.devices.map((d) => [d.id, d]));
  const byMac = new Map<string, string>();
  for (const d of plan.devices) for (const m of d.macs) if (macOf(m)) byMac.set(macOf(m)!, d.id);
  for (const i of plan.interfaces)
    if (macOf(i.mac) && !byMac.has(macOf(i.mac)!)) byMac.set(macOf(i.mac)!, i.deviceId);
  const byIp = new Map<string, string>();
  for (const ip of plan.ips) if (ip.deviceId) byIp.set(normalizeIp(ip.address) ?? ip.address, ip.deviceId);
  const byName = new Map<string, string>();
  for (const d of plan.devices) for (const n of [d.name, d.hostname]) if (n) byName.set(short(n), d.id);
  for (const ip of plan.ips) if (ip.dnsName && ip.deviceId) byName.set(short(ip.dnsName), ip.deviceId);

  const out = new Map<string, DeviceMatch>();
  for (const n of data.devices) {
    let hit: { id: string; by: DeviceMatch['by'] } | null = null;
    if (n.self && selfDeviceId && byId.has(selfDeviceId)) hit = { id: selfDeviceId, by: 'self' };
    for (const m of [n.mac, ...n.macs]) {
      if (hit) break;
      const id = macOf(m) ? byMac.get(macOf(m)!) : undefined;
      if (id) hit = { id, by: 'mac' };
    }
    for (const ip of n.ips) {
      if (hit) break;
      const id = byIp.get(normalizeIp(ip) ?? ip);
      if (id) hit = { id, by: 'ip' };
    }
    for (const nm of [n.hostname, n.name]) {
      if (hit || !nm) continue;
      const id = byName.get(short(nm));
      if (id) hit = { id, by: 'name' };
    }
    if (hit) out.set(n.key, { deviceId: hit.id, name: byId.get(hit.id)!.name, by: hit.by });
  }
  return out;
}

// =============================================================================== proposals

export const PROPOSAL_KINDS = [
  'device.create',
  'device.update',
  'iot.update',
  'vlan.create',
  'subnet.create',
  'dhcp.create',
  'ip.create',
  'ssid.create',
  'service.create',
  'service.update',
  'link.create',
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

/** A device in a payload: one in the plan, or one another proposal creates. */
export type DeviceRef = { deviceId: string } | { proposalId: string };

export type ProposalPayload =
  | {
      kind: 'device.create';
      key: string;
      name: string;
      type: DeviceType;
      vendor: string | null;
      model: string | null;
      firmware: string | null;
      serial: string | null;
      hostname: string | null;
      macs: string[];
      ips: string[];
    }
  | {
      kind: 'device.update';
      deviceId: string;
      set: Partial<Record<'vendor' | 'model' | 'firmware' | 'serial' | 'hostname' | 'os', string>>;
      addMacs: string[];
      addIps: string[];
    }
  | {
      kind: 'iot.update';
      device: DeviceRef;
      protocol: (typeof IOT_PROTOCOLS)[number];
      parent: DeviceRef | null;
      integration: string | null;
    }
  | { kind: 'vlan.create'; vid: number; name: string }
  | {
      kind: 'subnet.create';
      vid: number | null;
      vlan: { vlanId: string } | { proposalId: string } | null;
      cidr: string;
      gateway: string | null;
    }
  | { kind: 'dhcp.create'; subnet: { subnetId: string } | { proposalId: string }; start: string; end: string }
  | {
      kind: 'ip.create';
      address: string;
      device: DeviceRef | null;
      mac: string;
      dnsName: string | null;
      ipKind: 'reservation' | 'static';
    }
  | {
      kind: 'ssid.create';
      name: string;
      vlan: { vlanId: string } | { proposalId: string } | null;
      security: string;
      bands: string[];
      hidden: boolean;
      isolation: boolean;
    }
  | {
      kind: 'service.create';
      key: string;
      name: string;
      serviceKind: 'vm' | 'container' | 'app' | 'service';
      host: DeviceRef | null;
      parent: { serviceId: string } | { proposalId: string } | null;
      version: string | null;
      ports: Array<{ port: number; protocol: 'tcp' | 'udp' }>;
      notes: string | null;
    }
  | { kind: 'service.update'; serviceId: string; set: { version?: string; hostDeviceId?: string } }
  | {
      kind: 'link.create';
      a: DeviceRef;
      aPort: string;
      b: DeviceRef;
      bPort: string;
      source: (typeof LINK_SOURCES)[number];
    };

export interface Proposal {
  /** Stable across syncs, so ignoring one sticks. */
  id: string;
  kind: ProposalKind;
  title: string;
  detail: string[];
  warnings: string[];
  /** Ticked by default in the review list. */
  suggested: boolean;
  /** Other proposals this one needs (created first, or skipped with it). */
  needs: string[];
  payload: ProposalPayload;
}

export type DriftArea =
  | 'vlan'
  | 'subnet'
  | 'dhcp'
  | 'reservation'
  | 'firewall'
  | 'ssid'
  | 'service'
  | 'device'
  | 'monitor'
  | 'link';
export interface DriftItem {
  id: string;
  area: DriftArea;
  severity: 'warning' | 'info';
  message: string;
  /** A proposal that would bring the plan in line, when there is one. */
  proposalId?: string;
}

export interface ReconcileResult {
  matches: Record<string, DeviceMatch>;
  proposals: Proposal[];
  drift: DriftItem[];
}

export interface ReconcileOptions {
  integrationKind: string;
  /** Integration display name, used in IoT "integration" fields. */
  label: string;
  selfDeviceId?: string | null;
}

/** Trailing number of a port name: "Port 7", "ge-0/0/7", "eth7", "7" → 7. */
export function portNumber(name: string | null | undefined): number | null {
  const m = /(\d+)\D*$/.exec(name ?? '');
  return m ? Number(m[1]) : null;
}

/** The plan interface a port name means: same name, else same trailing number. */
export function findInterface(
  ifaces: IntegrationPlan['interfaces'],
  deviceId: string,
  port: string | null | undefined,
): IntegrationPlan['interfaces'][number] | null {
  if (!port) return null;
  const mine = ifaces.filter((i) => i.deviceId === deviceId);
  const exact = mine.find((i) => lc(i.name) === lc(port));
  if (exact) return exact;
  const n = portNumber(port);
  if (n == null) return null;
  const same = mine.filter((i) => portNumber(i.name) === n);
  return same.length === 1 ? same[0]! : null;
}

const TYPE_ORDER: Record<string, number> = {
  modem: 0,
  ont: 0,
  router: 1,
  firewall: 1,
  switch: 2,
  access_point: 3,
};

function guessType(n: NDevice): DeviceType {
  if (n.type) return n.type;
  if (n.iot) return 'iot_device';
  return 'other';
}

const networkVlanName = (n: NNetwork) => n.name || (n.vid ? `VLAN ${n.vid}` : (n.iface ?? 'LAN'));

/**
 * Compare integration data with the plan: what to add or fill in (proposals) and where the source
 * and the plan disagree (drift). Pure: the server applies the proposals someone picks.
 */
export function reconcileIntegration(
  data: IntegrationData,
  plan: IntegrationPlan,
  opts: ReconcileOptions,
): ReconcileResult {
  const proposals: Proposal[] = [];
  const drift: DriftItem[] = [];
  const add = (p: Proposal) => proposals.push(p);
  const matches = matchDevices(data, plan, opts.selfDeviceId);
  const devById = new Map(plan.devices.map((d) => [d.id, d]));
  const taken = new Set(plan.devices.map((d) => d.name.toLowerCase()));
  const planMacs = new Set<string>();
  for (const d of plan.devices) for (const m of d.macs) if (macOf(m)) planMacs.add(macOf(m)!);
  for (const i of plan.interfaces) if (macOf(i.mac)) planMacs.add(macOf(i.mac)!);
  const planIps = new Map(plan.ips.map((ip) => [normalizeIp(ip.address) ?? ip.address, ip]));

  // ------------------------------------------------------------------- devices
  const createdFor = new Map<string, string>(); // device key → proposal id
  const sorted = [...data.devices].sort(
    (a, b) =>
      (TYPE_ORDER[a.type ?? ''] ?? 9) - (TYPE_ORDER[b.type ?? ''] ?? 9) || a.name.localeCompare(b.name),
  );
  for (const n of sorted) {
    const m = matches.get(n.key);
    const mac = macOf(n.mac);
    if (m) {
      const d = devById.get(m.deviceId)!;
      const set: Partial<Record<'vendor' | 'model' | 'firmware' | 'serial' | 'hostname' | 'os', string>> = {};
      const detail: string[] = [];
      const fill = (
        field: 'vendor' | 'model' | 'serial' | 'hostname' | 'os',
        v: string | null | undefined,
      ) => {
        if (v && !d[field]) {
          set[field] = v;
          detail.push(`set ${field} "${v}"`);
        }
      };
      fill('vendor', n.vendor);
      fill('model', n.model);
      fill('serial', n.serial);
      fill('hostname', n.hostname ? n.hostname.split('.')[0] : null);
      fill('os', n.os);
      if (n.firmware && n.firmware !== d.firmware) {
        set.firmware = n.firmware;
        detail.push(d.firmware ? `firmware ${d.firmware} → ${n.firmware}` : `set firmware "${n.firmware}"`);
      }
      const addMacs = [mac, ...n.macs.map(macOf)].filter(
        (x, i, a): x is string => !!x && !planMacs.has(x) && a.indexOf(x) === i,
      );
      for (const x of addMacs) detail.push(`add MAC ${x}`);
      const warnings: string[] = [];
      const addIps = n.ips
        .map((ip) => normalizeIp(ip) ?? ip)
        .filter((ip) => {
          const owner = planIps.get(ip);
          if (owner && owner.deviceId && owner.deviceId !== d.id) {
            warnings.push(
              `${ip} belongs to ${devById.get(owner.deviceId)?.name ?? 'another device'} in the plan`,
            );
            return false;
          }
          return !owner;
        });
      for (const ip of addIps) detail.push(`add IP ${ip}`);
      if (d.status === 'retired')
        warnings.push(`${d.name} is retired in the plan but ${opts.label} still has it`);
      if (detail.length)
        add({
          id: `device.update:${d.id}`,
          kind: 'device.update',
          title: `Update ${d.name}`,
          detail,
          warnings,
          suggested: true,
          needs: [],
          payload: { kind: 'device.update', deviceId: d.id, set, addMacs, addIps },
        });
      continue;
    }
    if (n.minor) continue;
    const type = guessType(n);
    const name = uniqueName((n.name || n.hostname || n.key).slice(0, 70), taken);
    const id = `device.create:${n.key}`;
    createdFor.set(n.key, id);
    add({
      id,
      kind: 'device.create',
      title: `Add ${name}`,
      detail: [
        `new ${type.replace(/_/g, ' ')}`,
        ...(n.vendor || n.model ? [[n.vendor, n.model].filter(Boolean).join(' ')] : []),
        ...(mac ? [`MAC ${mac}`] : []),
        ...n.ips.map((ip) => `IP ${ip}`),
        ...(n.area ? [`area: ${n.area}`] : []),
      ],
      warnings: n.online === false ? [`${opts.label} reports it unavailable`] : [],
      suggested: !n.iot || n.online !== false,
      needs: [],
      payload: {
        kind: 'device.create',
        key: n.key,
        name,
        type,
        vendor: n.vendor ?? null,
        model: n.model ?? null,
        firmware: n.firmware ?? null,
        serial: n.serial ?? null,
        hostname: n.hostname ? n.hostname.split('.')[0]! : null,
        macs: [mac, ...n.macs.map(macOf)].filter((x, i, a): x is string => !!x && a.indexOf(x) === i),
        ips: n.ips.map((ip) => normalizeIp(ip) ?? ip).filter((ip) => !planIps.has(ip)),
      },
    });
  }

  const refFor = (key: string | null | undefined): DeviceRef | null => {
    if (!key) return null;
    const m = matches.get(key);
    if (m) return { deviceId: m.deviceId };
    const p = createdFor.get(key);
    return p ? { proposalId: p } : null;
  };
  const refName = (r: DeviceRef | null) =>
    !r
      ? '?'
      : 'deviceId' in r
        ? (devById.get(r.deviceId)?.name ?? '?')
        : ((proposals.find((p) => p.id === r.proposalId)?.payload as { name?: string })?.name ?? '?');
  const needsOf = (...refs: Array<DeviceRef | null | undefined>) =>
    refs.flatMap((r) => (r && 'proposalId' in r ? [r.proposalId] : []));

  // ------------------------------------------------------------------- IoT details
  const iotByDevice = new Map(plan.iot.map((x) => [x.deviceId, x]));
  for (const n of data.devices) {
    if (!n.iot) continue;
    const dev = refFor(n.key);
    if (!dev) continue;
    const parent = refFor(n.iot.parentKey);
    const cur = 'deviceId' in dev ? iotByDevice.get(dev.deviceId) : undefined;
    const parentId = parent && 'deviceId' in parent ? parent.deviceId : null;
    const integration = n.iot.integration ?? opts.label;
    // A parent the source doesn't name leaves the plan's alone; a new hub (a proposal) is a change.
    const sameParent = !parent || (parentId !== null && cur?.parentDeviceId === parentId);
    if (cur && cur.protocol === n.iot.protocol && sameParent && (cur.integration ?? '') === integration)
      continue;
    const detail = [
      `protocol ${n.iot.protocol}`,
      ...(parent ? [`paired with ${refName(parent)}`] : []),
      `integration ${integration}`,
    ];
    add({
      id: `iot.update:${n.key}`,
      kind: 'iot.update',
      title: `IoT details for ${refName(dev)}`,
      detail,
      warnings:
        cur && cur.parentDeviceId && parentId && cur.parentDeviceId !== parentId
          ? [`the plan pairs it with ${devById.get(cur.parentDeviceId)?.name ?? 'another hub'}`]
          : [],
      suggested: true,
      needs: needsOf(dev, parent),
      payload: { kind: 'iot.update', device: dev, protocol: n.iot.protocol, parent, integration },
    });
  }

  // ------------------------------------------------------------------- networks
  const vlanByVid = new Map(plan.vlans.map((v) => [v.vid, v]));
  const subnetOf = (cidr: string) => plan.subnets.find((s) => normalizeCidr(s.cidr) === normalizeCidr(cidr));
  for (const n of data.networks) {
    if (n.wan || !n.enabled) continue;
    const cidr = n.cidr ? normalizeCidr(n.cidr) : null;
    const planSubnet = cidr ? subnetOf(cidr) : undefined;
    let vlanRef: { vlanId: string } | { proposalId: string } | null = null;
    let vid = n.vid ?? null;
    if (vid == null && planSubnet?.vlanId) {
      // An untagged network matches the plan's VLAN for that subnet.
      vlanRef = { vlanId: planSubnet.vlanId };
      vid = plan.vlans.find((v) => v.id === planSubnet.vlanId)?.vid ?? null;
    } else if (vid != null) {
      const v = vlanByVid.get(vid);
      if (v) {
        vlanRef = { vlanId: v.id };
        if (n.name && lc(n.name) !== lc(v.name))
          drift.push({
            id: `vlan.name:${vid}`,
            area: 'vlan',
            severity: 'info',
            message: `VLAN ${vid} is "${n.name}" on ${opts.label} and "${v.name}" in the plan`,
          });
      } else {
        const id = `vlan.create:${vid}`;
        add({
          id,
          kind: 'vlan.create',
          title: `Add VLAN ${vid} ${networkVlanName(n)}`,
          detail: cidr ? [`subnet ${cidr}`] : [],
          warnings: [],
          suggested: true,
          needs: [],
          payload: { kind: 'vlan.create', vid, name: networkVlanName(n) },
        });
        drift.push({
          id: `vlan.missing:${vid}`,
          area: 'vlan',
          severity: 'warning',
          message: `VLAN ${vid} (${networkVlanName(n)}) is on ${opts.label} but not in the plan`,
          proposalId: id,
        });
        vlanRef = { proposalId: id };
      }
    }
    if (!cidr) continue;
    let subnetRef: { subnetId: string } | { proposalId: string };
    if (planSubnet) {
      subnetRef = { subnetId: planSubnet.id };
      const pv = planSubnet.vlanId ? plan.vlans.find((v) => v.id === planSubnet.vlanId) : undefined;
      if (n.vid != null && pv && pv.vid !== n.vid)
        drift.push({
          id: `subnet.vlan:${cidr}`,
          area: 'subnet',
          severity: 'warning',
          message: `${cidr} is on VLAN ${n.vid} on ${opts.label} but VLAN ${pv.vid} in the plan`,
        });
      if (n.gateway && planSubnet.gateway && normalizeIp(planSubnet.gateway) !== normalizeIp(n.gateway))
        drift.push({
          id: `subnet.gw:${cidr}`,
          area: 'subnet',
          severity: 'warning',
          message: `${cidr}: gateway ${n.gateway} on ${opts.label}, ${planSubnet.gateway} in the plan`,
        });
    } else {
      const overlap = plan.subnets.find((s) => {
        const c = parseCidr(s.cidr);
        const x = parseCidr(cidr);
        return (
          c &&
          x &&
          c.family === x.family &&
          (cidrContains(c, formatIp(x.network, x.family)) || cidrContains(x, formatIp(c.network, c.family)))
        );
      });
      const id = `subnet.create:${cidr}`;
      add({
        id,
        kind: 'subnet.create',
        title: `Add subnet ${cidr}`,
        detail: [...(vid != null ? [`on VLAN ${vid}`] : []), ...(n.gateway ? [`gateway ${n.gateway}`] : [])],
        warnings: overlap ? [`overlaps ${overlap.cidr} in the plan`] : [],
        suggested: !overlap,
        needs: vlanRef && 'proposalId' in vlanRef ? [vlanRef.proposalId] : [],
        payload: { kind: 'subnet.create', vid, vlan: vlanRef, cidr, gateway: n.gateway ?? null },
      });
      drift.push({
        id: `subnet.missing:${cidr}`,
        area: 'subnet',
        severity: 'warning',
        message: `${cidr} (${networkVlanName(n)}) is on ${opts.label} but not in the plan`,
        proposalId: id,
      });
      subnetRef = { proposalId: id };
    }
    // DHCP ranges
    const planRanges = planSubnet ? plan.dhcpRanges.filter((r) => r.subnetId === planSubnet.id) : [];
    for (const r of n.dhcp) {
      const same = planRanges.find(
        (p) => normalizeIp(p.start) === normalizeIp(r.start) && normalizeIp(p.end) === normalizeIp(r.end),
      );
      if (same) continue;
      const id = `dhcp.create:${cidr}:${r.start}-${r.end}`;
      if (planRanges.length)
        drift.push({
          id: `dhcp.diff:${cidr}:${r.start}`,
          area: 'dhcp',
          severity: 'warning',
          message: `${cidr}: DHCP ${r.start}–${r.end} on ${opts.label}, ${planRanges.map((p) => `${p.start}–${p.end}`).join(', ')} in the plan`,
        });
      else
        add({
          id,
          kind: 'dhcp.create',
          title: `Add DHCP range ${r.start}–${r.end}`,
          detail: [`in ${cidr}`],
          warnings: [],
          suggested: true,
          needs: 'proposalId' in subnetRef ? [subnetRef.proposalId] : [],
          payload: { kind: 'dhcp.create', subnet: subnetRef, start: r.start, end: r.end },
        });
    }
    if (!n.dhcp.length && planRanges.length && data.networks.some((x) => x.dhcp.length))
      drift.push({
        id: `dhcp.off:${cidr}`,
        area: 'dhcp',
        severity: 'info',
        message: `${cidr}: the plan has a DHCP range but ${opts.label} serves none here`,
      });
  }
  // Plan VLANs the source doesn't have (only when it reports tagged networks at all).
  if (data.networks.some((n) => n.vid != null)) {
    const seen = new Set(data.networks.map((n) => n.vid).filter((v): v is number => v != null));
    const seenCidrs = new Set(data.networks.map((n) => (n.cidr ? normalizeCidr(n.cidr) : null)));
    for (const v of plan.vlans) {
      if (seen.has(v.vid)) continue;
      const covered = plan.subnets.some((s) => s.vlanId === v.id && seenCidrs.has(normalizeCidr(s.cidr)));
      if (!covered)
        drift.push({
          id: `vlan.absent:${v.vid}`,
          area: 'vlan',
          severity: 'warning',
          message: `VLAN ${v.vid} (${v.name}) is in the plan but not on ${opts.label}`,
        });
    }
  }

  // ------------------------------------------------------------------- reservations
  for (const r of data.reservations) {
    const mac = macOf(r.mac);
    const ip = normalizeIp(r.ip);
    if (!mac || !ip) continue;
    const owner = planIps.get(ip);
    const macDevice = (() => {
      for (const d of plan.devices) if (d.macs.some((m) => macOf(m) === mac)) return d.id;
      return plan.interfaces.find((i) => macOf(i.mac) === mac)?.deviceId ?? null;
    })();
    if (owner) {
      if (owner.deviceId && macDevice && owner.deviceId !== macDevice)
        drift.push({
          id: `res.conflict:${ip}`,
          area: 'reservation',
          severity: 'warning',
          message: `${ip} is reserved for ${r.hostname ?? mac} on ${opts.label} but assigned to ${devById.get(owner.deviceId)?.name ?? 'another device'} in the plan`,
        });
      continue;
    }
    const device: DeviceRef | null = macDevice ? { deviceId: macDevice } : null;
    add({
      id: `ip.create:${ip}`,
      kind: 'ip.create',
      title: `Add reservation ${ip}`,
      detail: [
        `MAC ${mac}`,
        ...(r.hostname ? [`host ${r.hostname}`] : []),
        device ? `for ${refName(device)}` : 'no matching device',
      ],
      warnings: [],
      suggested: !!device,
      needs: [],
      payload: {
        kind: 'ip.create',
        address: ip,
        device,
        mac,
        dnsName: r.hostname ?? null,
        ipKind: 'reservation',
      },
    });
  }

  // ------------------------------------------------------------------- SSIDs
  const planSsid = new Map(plan.ssids.map((x) => [lc(x.name), x]));
  for (const w of data.ssids) {
    if (!w.enabled) continue;
    const vlanRef: { vlanId: string } | { proposalId: string } | null =
      w.vid != null
        ? vlanByVid.get(w.vid)
          ? { vlanId: vlanByVid.get(w.vid)!.id }
          : proposals.some((p) => p.id === `vlan.create:${w.vid}`)
            ? { proposalId: `vlan.create:${w.vid}` }
            : null
        : null;
    const cur = planSsid.get(lc(w.name));
    if (cur) {
      const pv = cur.vlanId ? plan.vlans.find((v) => v.id === cur.vlanId)?.vid : null;
      if ((w.vid ?? null) !== (pv ?? null) && (w.vid != null || pv != null))
        drift.push({
          id: `ssid.vlan:${w.name}`,
          area: 'ssid',
          severity: 'warning',
          message: `Wi-Fi "${w.name}" is on VLAN ${w.vid ?? 'untagged'} on ${opts.label} and VLAN ${pv ?? 'untagged'} in the plan`,
        });
      if (cur.security !== w.security)
        drift.push({
          id: `ssid.sec:${w.name}`,
          area: 'ssid',
          severity: w.security === 'open' ? 'warning' : 'info',
          message: `Wi-Fi "${w.name}" uses ${w.security} on ${opts.label} and ${cur.security} in the plan`,
        });
      continue;
    }
    add({
      id: `ssid.create:${w.name}`,
      kind: 'ssid.create',
      title: `Add Wi-Fi "${w.name}"`,
      detail: [
        w.security,
        ...(w.vid != null ? [`VLAN ${w.vid}`] : []),
        ...(w.bands.length ? [`${w.bands.join(' / ')} GHz`] : []),
      ],
      warnings: [],
      suggested: true,
      needs: vlanRef && 'proposalId' in vlanRef ? [vlanRef.proposalId] : [],
      payload: {
        kind: 'ssid.create',
        name: w.name,
        vlan: vlanRef,
        security: w.security,
        bands: w.bands,
        hidden: w.hidden,
        isolation: w.isolation,
      },
    });
  }

  // ------------------------------------------------------------------- services
  const svcProposalFor = new Map<string, string>();
  const matchedSvc = new Map<string, string>(); // service key → plan service id
  const hostOf = (sv: NService): DeviceRef | null => {
    if (sv.hostKey) return refFor(sv.hostKey);
    if (sv.hostName) {
      const d = plan.devices.find(
        (x) =>
          short(x.name) === short(sv.hostName!) || (x.hostname && short(x.hostname) === short(sv.hostName!)),
      );
      if (d) return { deviceId: d.id };
      const key = data.devices.find((x) => short(x.name) === short(sv.hostName!))?.key;
      if (key) return refFor(key);
    }
    return opts.selfDeviceId && devById.has(opts.selfDeviceId) ? { deviceId: opts.selfDeviceId } : null;
  };
  // Parents (stacks) first.
  const svcs = [...data.services].sort((a, b) => Number(!!a.parentKey) - Number(!!b.parentKey));
  for (const sv of svcs) {
    const host = hostOf(sv);
    const hostId = host && 'deviceId' in host ? host.deviceId : null;
    const cands = plan.services.filter((p) => lc(p.name) === lc(sv.name));
    const cur =
      cands.find((p) => hostId && p.hostDeviceId === hostId) ??
      (cands.length === 1 && !cands[0]!.hostDeviceId ? cands[0] : undefined);
    if (cur) {
      matchedSvc.set(sv.key, cur.id);
      const set: { version?: string; hostDeviceId?: string } = {};
      const detail: string[] = [];
      if (sv.version && sv.version !== cur.version) {
        set.version = sv.version;
        detail.push(cur.version ? `version ${cur.version} → ${sv.version}` : `set version ${sv.version}`);
      }
      if (hostId && !cur.hostDeviceId) {
        set.hostDeviceId = hostId;
        detail.push(`runs on ${devById.get(hostId)?.name}`);
      }
      if (detail.length)
        add({
          id: `service.update:${cur.id}`,
          kind: 'service.update',
          title: `Update ${cur.name}`,
          detail,
          warnings: [],
          suggested: true,
          needs: [],
          payload: { kind: 'service.update', serviceId: cur.id, set },
        });
      continue;
    }
    const parent: { serviceId: string } | { proposalId: string } | null = sv.parentKey
      ? matchedSvc.has(sv.parentKey)
        ? { serviceId: matchedSvc.get(sv.parentKey)! }
        : svcProposalFor.has(sv.parentKey)
          ? { proposalId: svcProposalFor.get(sv.parentKey)! }
          : null
      : null;
    const id = `service.create:${sv.key}`;
    svcProposalFor.set(sv.key, id);
    const notes = [
      sv.image ? `image ${sv.image}` : null,
      sv.mac ? `MAC ${sv.mac}` : null,
      sv.vlan != null ? `VLAN ${sv.vlan}` : null,
      sv.cpu ? `${sv.cpu} vCPU` : null,
      sv.memBytes ? `${Math.round(sv.memBytes / 2 ** 30)} GiB RAM` : null,
    ].filter(Boolean);
    add({
      id,
      kind: 'service.create',
      title: `Add ${sv.kind === 'vm' ? 'VM' : sv.kind} ${sv.name}`,
      detail: [
        host ? `on ${refName(host)}` : 'no matching host in the plan',
        ...(sv.status ? [sv.status] : []),
        ...(sv.ports.length ? [`ports ${sv.ports.map((p) => `${p.port}/${p.protocol}`).join(', ')}`] : []),
        ...notes.map(String),
      ],
      warnings: [],
      suggested: !!host && sv.status !== 'template',
      needs: [...needsOf(host), ...(parent && 'proposalId' in parent ? [parent.proposalId] : [])],
      payload: {
        kind: 'service.create',
        key: sv.key,
        name: sv.name.slice(0, 120),
        serviceKind: sv.kind,
        host,
        parent,
        version: sv.version ?? null,
        ports: sv.ports,
        notes: notes.length ? `From ${opts.label}: ${notes.join(', ')}` : null,
      },
    });
  }
  // Plan VMs/containers on a host this source covers that it didn't report.
  const coveredHosts = new Set(
    data.services.map((sv) => hostOf(sv)).flatMap((r) => (r && 'deviceId' in r ? [r.deviceId] : [])),
  );
  const kinds = new Set(data.services.map((sv) => sv.kind));
  for (const p of plan.services) {
    if (!p.hostDeviceId || !coveredHosts.has(p.hostDeviceId) || !kinds.has(p.kind as NService['kind']))
      continue;
    if ([...matchedSvc.values()].includes(p.id)) continue;
    drift.push({
      id: `service.absent:${p.id}`,
      area: 'service',
      severity: 'info',
      message: `${p.name} on ${devById.get(p.hostDeviceId)?.name} is in the plan but ${opts.label} doesn't report it`,
    });
  }

  // ------------------------------------------------------------------- links
  const ifaceById = new Map(plan.interfaces.map((i) => [i.id, i]));
  const linked = new Set<string>();
  const deviceLinks = new Set<string>();
  for (const l of plan.links) {
    linked.add(l.aInterfaceId);
    linked.add(l.bInterfaceId);
    const a = ifaceById.get(l.aInterfaceId)?.deviceId;
    const b = ifaceById.get(l.bInterfaceId)?.deviceId;
    if (a && b) deviceLinks.add([a, b].sort().join('|'));
  }
  const seenPairs = new Set<string>();
  const portLabel = (r: DeviceRef, port: string | null | undefined) =>
    `${refName(r)}${port ? ` ${port}` : ''}`;
  for (const l of [
    ...data.links,
    ...data.clients
      .filter((c) => c.seenOnKey && c.seenOnPort && !c.wireless)
      .map((c): NLink => ({
        aKey: `mac:${macOf(c.mac)}`,
        aPort: null,
        bKey: c.seenOnKey!,
        bPort: c.seenOnPort,
        source: 'client',
        wireless: false,
      })),
  ]) {
    if (l.source === 'mesh' || l.wireless) continue;
    let a = refFor(l.aKey);
    if (!a && l.aKey.startsWith('mac:')) {
      const mac = l.aKey.slice(4);
      const id =
        plan.devices.find((d) => d.macs.some((m) => macOf(m) === mac))?.id ??
        plan.interfaces.find((i) => macOf(i.mac) === mac)?.deviceId;
      if (id) a = { deviceId: id };
    }
    const b = refFor(l.bKey);
    if (!a || !b) continue;
    const ida = 'deviceId' in a ? a.deviceId : a.proposalId;
    const idb = 'deviceId' in b ? b.deviceId : b.proposalId;
    if (ida === idb) continue;
    const pair = [ida, idb].sort().join('|');
    if (seenPairs.has(pair)) continue;
    seenPairs.add(pair);
    if ('deviceId' in a && 'deviceId' in b) {
      const ia = findInterface(plan.interfaces, a.deviceId, l.aPort);
      const ib = findInterface(plan.interfaces, b.deviceId, l.bPort);
      if (deviceLinks.has(pair)) {
        // Already cabled in the plan: check it's the ports the source sees.
        const planned = plan.links.find((x) => {
          const da = ifaceById.get(x.aInterfaceId)?.deviceId;
          const db = ifaceById.get(x.bInterfaceId)?.deviceId;
          return [da, db].sort().join('|') === pair;
        })!;
        const ends = [ifaceById.get(planned.aInterfaceId)!, ifaceById.get(planned.bInterfaceId)!];
        const onB = ends.find((e) => e.deviceId === b.deviceId)!;
        if (ib && onB.id !== ib.id && l.bPort)
          drift.push({
            id: `link.port:${pair}`,
            area: 'link',
            severity: 'warning',
            message: `${refName(a)} is on ${refName(b)} ${l.bPort} per ${opts.label}, but cabled to ${onB.name} in the plan`,
          });
        continue;
      }
      const busy = [ia, ib].filter((x) => x && linked.has(x.id));
      add({
        id: `link.create:${pair}`,
        kind: 'link.create',
        title: `Link ${portLabel(a, l.aPort)} ↔ ${portLabel(b, l.bPort)}`,
        detail: [
          `seen by ${l.source === 'lldp' ? 'LLDP' : l.source === 'uplink' ? 'the controller (uplink)' : 'the switch (client port)'}`,
          ...(!ia && l.aPort ? [`adds port ${l.aPort} on ${refName(a)}`] : []),
          ...(!ib && l.bPort ? [`adds port ${l.bPort} on ${refName(b)}`] : []),
        ],
        warnings: busy.map(
          (x) => `${x!.name} on ${devById.get(x!.deviceId)?.name} already has a cable in the plan`,
        ),
        suggested: busy.length === 0,
        needs: [],
        payload: { kind: 'link.create', a, aPort: l.aPort ?? '', b, bPort: l.bPort ?? '', source: l.source },
      });
    } else {
      add({
        id: `link.create:${pair}`,
        kind: 'link.create',
        title: `Link ${portLabel(a, l.aPort)} ↔ ${portLabel(b, l.bPort)}`,
        detail: [
          `seen by ${l.source === 'lldp' ? 'LLDP' : l.source === 'uplink' ? 'the controller (uplink)' : 'the switch'}`,
        ],
        warnings: [],
        suggested: true,
        needs: needsOf(a, b),
        payload: { kind: 'link.create', a, aPort: l.aPort ?? '', b, bPort: l.bPort ?? '', source: l.source },
      });
    }
  }

  // ------------------------------------------------------------------- firewall policy
  if (data.rules.length && data.networks.length) drift.push(...firewallDrift(data, plan, opts.label));

  // ------------------------------------------------------------------- monitors
  if (data.monitors.length) {
    const watched = new Set<string>();
    for (const mon of data.monitors) for (const id of monitorDevices(mon, plan)) watched.add(id);
    for (const d of plan.devices) {
      if (d.critical && d.status === 'active' && !watched.has(d.id))
        drift.push({
          id: `monitor.none:${d.id}`,
          area: 'monitor',
          severity: 'info',
          message: `${d.name} is critical but no ${opts.label} monitor watches it`,
        });
    }
    for (const mon of data.monitors)
      if (mon.status === 'down')
        drift.push({
          id: `monitor.down:${mon.name}`,
          area: 'monitor',
          severity: 'warning',
          message: `${mon.name} is down`,
        });
  }

  // Proposals whose prerequisites aren't proposed (filtered upstream) can't apply.
  const ids = new Set(proposals.map((p) => p.id));
  for (const p of proposals) p.needs = [...new Set(p.needs)].filter((n) => ids.has(n));
  return { matches: Object.fromEntries(matches), proposals, drift };
}

// =============================================================================== monitors

/** Plan devices a monitor watches: its URL host or host name, by IP, DNS name or device name. */
export function monitorDevices(
  mon: NMonitor,
  plan: Pick<IntegrationPlan, 'devices' | 'ips' | 'services'>,
): string[] {
  let host = mon.target.trim();
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) host = new URL(host).hostname;
  } catch {
    /* keep it */
  }
  host = host.replace(/^\[|\]$/g, '').replace(/:\d+$/, '');
  if (!host) return [];
  const ip = normalizeIp(host);
  const out = new Set<string>();
  for (const x of plan.ips) {
    if (!x.deviceId) continue;
    if (ip && normalizeIp(x.address) === ip) out.add(x.deviceId);
    else if (!ip && x.dnsName && lc(x.dnsName) === lc(host)) out.add(x.deviceId);
  }
  if (!ip)
    for (const d of plan.devices)
      if (short(d.name) === short(host) || (d.hostname && short(d.hostname) === short(host))) out.add(d.id);
  for (const s of plan.services)
    if (
      s.hostDeviceId &&
      s.webUrl &&
      mon.target &&
      lc(s.webUrl).replace(/\/$/, '') === lc(mon.target).replace(/\/$/, '')
    )
      out.add(s.hostDeviceId);
  return [...out];
}

// =============================================================================== firewall drift

export type RuleVerdict = {
  action: 'pass' | 'block' | 'none';
  ports: string[];
  rule: NRule | null;
  unknown: boolean;
};

function endMatches(
  e: RuleEnd,
  side: { iface: string | null; cidr: string | null },
  ifaceCidr: Map<string, string>,
): boolean | null {
  let hit: boolean | null;
  switch (e.kind) {
    case 'any':
      hit = true;
      break;
    case 'net':
      if (side.iface && lc(e.value) === lc(side.iface)) hit = true;
      else {
        const c = ifaceCidr.get(lc(e.value));
        hit = c && side.cidr ? normalizeCidr(c) === normalizeCidr(side.cidr) : false;
      }
      break;
    case 'ifaddr':
      hit = false; // the firewall's own address, never a whole VLAN
      break;
    case 'addr': {
      const c = parseCidr(e.value.includes('/') ? e.value : `${e.value}/${e.value.includes(':') ? 128 : 32}`);
      const s = side.cidr ? parseCidr(side.cidr) : null;
      if (!c || !s) {
        hit = null;
        break;
      }
      // A rule covering the whole subnet counts; a single host inside it doesn't.
      hit = c.family === s.family && c.prefix <= s.prefix && cidrContains(c, formatIp(s.network, s.family));
      break;
    }
    case 'alias':
      hit = null; // contents unknown: say so instead of guessing
      break;
  }
  if (hit == null) return null;
  return e.not ? !hit : hit;
}

/**
 * What a firewall does with traffic from one network to another, judged on its rules: the first
 * matching enabled rule on the source interface (floating quick rules first, then interface rules,
 * then non-quick floating rules where the last match wins). A rule naming an alias makes the verdict
 * `unknown`, since alias contents aren't parsed.
 */
export function evaluateRules(
  rules: NRule[],
  src: { iface: string | null; cidr: string | null },
  dst: { iface: string | null; cidr: string | null },
  ifaceCidr: Map<string, string>,
): RuleVerdict {
  const applies = (r: NRule) => !r.disabled && (!src.iface || r.ifaces.some((i) => lc(i) === lc(src.iface)));
  const ordered = [...rules].filter(applies).sort((a, b) => a.order - b.order);
  const quickFloat = ordered.filter((r) => r.floating && r.quick);
  const iface = ordered.filter((r) => !r.floating);
  const lateFloat = ordered.filter((r) => r.floating && !r.quick);
  let unknown = false;
  const test = (r: NRule): boolean | null => {
    const s = endMatches(r.source, src, ifaceCidr);
    const d = endMatches(r.destination, dst, ifaceCidr);
    if (s === false || d === false) return false;
    if (s == null || d == null) return null;
    return true;
  };
  const verdictOf = (r: NRule): RuleVerdict => ({
    action: r.action === 'pass' ? 'pass' : 'block',
    ports:
      r.action === 'pass' && r.destination.port
        ? r.destination.port
            .split(/[,\s]+/)
            .filter(Boolean)
            .map((p) => `${p}/${r.protocol === 'any' || !r.protocol ? 'tcp' : r.protocol.split('/')[0]}`)
        : [],
    rule: r,
    unknown,
  });
  for (const list of [quickFloat, iface]) {
    for (const r of list) {
      const t = test(r);
      if (t == null) {
        unknown = true;
        continue;
      }
      if (!t) continue;
      // A pass rule limited to some ports lets only those through; keep looking for a later
      // rule that passes everything only if this one is port-limited.
      return verdictOf(r);
    }
  }
  let last: NRule | null = null;
  for (const r of lateFloat) {
    const t = test(r);
    if (t == null) unknown = true;
    else if (t) last = r;
  }
  if (last) return verdictOf(last);
  return { action: 'none', ports: [], rule: null, unknown };
}

const portsKey = (ports: string[]) =>
  [...new Set(ports.map((p) => lc(p).replace(/\s+/g, '')))].sort().join(',');

/** Plan VLAN policy vs the firewall's rules, for every pair of VLANs both know. */
export function firewallDrift(data: IntegrationData, plan: IntegrationPlan, label: string): DriftItem[] {
  const out: DriftItem[] = [];
  const ifaceCidr = new Map<string, string>();
  for (const n of data.networks) if (n.iface && n.cidr) ifaceCidr.set(lc(n.iface), n.cidr);
  // Plan VLAN → the firewall network for it (by tag, else by subnet).
  const side = new Map<string, { iface: string | null; cidr: string | null; name: string }>();
  for (const v of plan.vlans) {
    const cidrs = plan.subnets.filter((s) => s.vlanId === v.id).map((s) => normalizeCidr(s.cidr));
    const n =
      data.networks.find((x) => !x.wan && x.vid === v.vid) ??
      data.networks.find((x) => !x.wan && x.cidr && cidrs.includes(normalizeCidr(x.cidr)));
    if (n) side.set(v.id, { iface: n.iface ?? null, cidr: n.cidr ?? cidrs[0] ?? null, name: v.name });
  }
  const policy = new Map(plan.policies.map((p) => [`${p.srcVlanId}|${p.dstVlanId}`, p]));
  for (const [sid, s] of side)
    for (const [did, d] of side) {
      if (sid === did) continue;
      const p = policy.get(`${sid}|${did}`);
      const want = (p?.action ?? 'deny') as PolicyAction;
      const got = evaluateRules(data.rules, s, d, ifaceCidr);
      const id = `fw:${sid}:${did}`;
      const ruleName = got.rule
        ? `"${got.rule.description || `rule ${got.rule.order + 1}`}"`
        : 'the default (block)';
      if (got.action === 'pass' && !got.ports.length) {
        if (want === 'deny')
          out.push({
            id,
            area: 'firewall',
            severity: 'warning',
            message: `${s.name} → ${d.name}: the plan denies it, but ${label} passes everything (${ruleName})`,
          });
        else if (want === 'limited')
          out.push({
            id,
            area: 'firewall',
            severity: 'warning',
            message: `${s.name} → ${d.name}: the plan allows only ${p!.ports.join(', ')}, but ${label} passes everything (${ruleName})`,
          });
      } else if (got.action === 'pass') {
        if (want === 'deny')
          out.push({
            id,
            area: 'firewall',
            severity: 'warning',
            message: `${s.name} → ${d.name}: the plan denies it, but ${label} passes ${got.ports.join(', ')} (${ruleName})`,
          });
        else if (want === 'allow')
          out.push({
            id,
            area: 'firewall',
            severity: 'info',
            message: `${s.name} → ${d.name}: the plan allows it, but ${label} passes only ${got.ports.join(', ')}`,
          });
        else if (portsKey(got.ports) !== portsKey(p!.ports))
          out.push({
            id,
            area: 'firewall',
            severity: 'info',
            message: `${s.name} → ${d.name}: ports ${got.ports.join(', ')} on ${label}, ${p!.ports.join(', ')} in the plan`,
          });
      } else if (want !== 'deny') {
        if (got.unknown)
          out.push({
            id,
            area: 'firewall',
            severity: 'info',
            message: `${s.name} → ${d.name}: can't tell (a rule uses an alias); the plan ${want === 'allow' ? 'allows' : 'limits'} it`,
          });
        else
          out.push({
            id,
            area: 'firewall',
            severity: 'warning',
            message: `${s.name} → ${d.name}: the plan ${want === 'allow' ? 'allows' : 'limits'} it, but ${label} blocks it (${ruleName})`,
          });
      }
    }
  return out;
}

// =============================================================================== live facts

/** Everything integrations know about one plan device, for its page and the blast radius. */
export interface DeviceIntegrationFacts {
  integrationId: string;
  integrationName: string;
  kind: string;
  at: string | null;
  online: boolean | null;
  firmware: string | null;
  batteryPct: number | null;
  ports: NPort[];
  /** Where it's plugged in, from a switch's MAC table or a controller's client list. */
  seenOn: Array<{
    deviceKey: string;
    deviceId: string | null;
    deviceName: string;
    port: string | null;
    wireless: boolean;
  }>;
  automations: Array<{ id: string; name: string; enabled: boolean }>;
  dns: NDnsClient | null;
  ups: NUps | null;
  monitors: NMonitor[];
  services: Array<{ name: string; kind: string; status: string | null }>;
  mesh: Array<{
    peerKey: string;
    peerName: string;
    peerDeviceId: string | null;
    protocol: MeshProtocol;
    lqi: number | null;
    /** "LQI 210", "-62 dBm" or "LQ 3/3". */
    quality: string | null;
  }>;
}

/** A reported radio link between two plan devices, for the IoT map. */
export interface PlanMeshLink {
  aDeviceId: string;
  bDeviceId: string;
  protocol: MeshProtocol;
  quality: string | null;
  /** The raw figures behind `quality`, for the mesh health checks. */
  lqi?: number | null;
  rssi?: number | null;
  lq?: number | null;
}

/**
 * The mesh links whose two ends both match plan devices, one per pair (several integrations, or
 * a link reported from both sides, collapse into one; the first one's quality is kept).
 */
export function planMeshLinks(
  data: IntegrationData,
  matches: Record<string, DeviceMatch>,
  seen = new Set<string>(),
): PlanMeshLink[] {
  const out: PlanMeshLink[] = [];
  for (const l of data.links) {
    if (l.source !== 'mesh') continue;
    const a = matches[l.aKey]?.deviceId;
    const b = matches[l.bKey]?.deviceId;
    if (!a || !b || a === b) continue;
    const pair = [a, b].sort().join('|');
    if (seen.has(pair)) continue;
    seen.add(pair);
    out.push({
      aDeviceId: a,
      bDeviceId: b,
      protocol: l.protocol ?? 'zigbee',
      quality: meshQuality(l),
      lqi: l.lqi ?? null,
      rssi: l.rssi ?? null,
      lq: l.lq ?? null,
    });
  }
  return out;
}

export function deviceFacts(
  deviceId: string,
  data: IntegrationData,
  matches: Record<string, DeviceMatch>,
  plan: Pick<IntegrationPlan, 'devices' | 'interfaces' | 'ips' | 'services'>,
  meta: {
    integrationId: string;
    integrationName: string;
    kind: string;
    at: string | null;
    upsNames?: string[];
  },
): DeviceIntegrationFacts | null {
  const keys = new Set(
    Object.entries(matches)
      .filter(([, m]) => m.deviceId === deviceId)
      .map(([k]) => k),
  );
  const dev = plan.devices.find((d) => d.id === deviceId);
  const macs = new Set<string>();
  for (const m of dev?.macs ?? []) if (macOf(m)) macs.add(macOf(m)!);
  for (const i of plan.interfaces) if (i.deviceId === deviceId && macOf(i.mac)) macs.add(macOf(i.mac)!);
  const ips = new Set(
    plan.ips.filter((x) => x.deviceId === deviceId).map((x) => normalizeIp(x.address) ?? x.address),
  );
  const nameOf = (key: string) => data.devices.find((d) => d.key === key)?.name ?? key;
  const devIdOf = (key: string) => matches[key]?.deviceId ?? null;

  const n = data.devices.find((d) => keys.has(d.key));
  const ports = data.ports.filter((p) => keys.has(p.deviceKey));
  const seenOn = data.clients
    .filter((c) => macs.has(macOf(c.mac) ?? '') && c.seenOnKey && !keys.has(c.seenOnKey))
    .map((c) => ({
      deviceKey: c.seenOnKey!,
      deviceId: devIdOf(c.seenOnKey!),
      deviceName: matches[c.seenOnKey!]?.name ?? nameOf(c.seenOnKey!),
      port: c.seenOnPort ?? null,
      wireless: c.wireless,
    }));
  const automations = data.automations
    .filter((a) => a.deviceKeys.some((k) => keys.has(k)))
    .map((a) => ({ id: a.id, name: a.name, enabled: a.enabled }));
  const battery = data.batteries.filter((b) => keys.has(b.deviceKey)).map((b) => b.pct);
  const dns =
    data.dns?.clients.find(
      (c) => (c.mac && macs.has(macOf(c.mac) ?? '')) || (c.ip && ips.has(normalizeIp(c.ip) ?? c.ip)),
    ) ?? null;
  const upsNames = new Set((meta.upsNames ?? []).map(lc));
  const ups = data.ups.find((u) => upsNames.has(lc(u.name))) ?? null;
  const monitors = data.monitors.filter((m) => monitorDevices(m, plan).includes(deviceId));
  const services = data.services
    .filter((s) => {
      if (s.hostKey) return keys.has(s.hostKey);
      if (s.hostName)
        return (
          !!dev &&
          (short(dev.name) === short(s.hostName) ||
            (!!dev.hostname && short(dev.hostname) === short(s.hostName)))
        );
      return false;
    })
    .map((s) => ({ name: s.name, kind: s.kind, status: s.status ?? null }));
  const mesh = data.links
    .filter((l) => l.source === 'mesh' && (keys.has(l.aKey) || keys.has(l.bKey)))
    .map((l) => {
      const peer = keys.has(l.aKey) ? l.bKey : l.aKey;
      return {
        peerKey: peer,
        peerName: matches[peer]?.name ?? nameOf(peer),
        peerDeviceId: devIdOf(peer),
        protocol: l.protocol ?? 'zigbee',
        lqi: l.lqi ?? null,
        quality: meshQuality(l),
      };
    });
  if (
    !n &&
    !ports.length &&
    !seenOn.length &&
    !automations.length &&
    !dns &&
    !ups &&
    !monitors.length &&
    !services.length &&
    !mesh.length
  )
    return null;
  return {
    integrationId: meta.integrationId,
    integrationName: meta.integrationName,
    kind: meta.kind,
    at: meta.at,
    online: n?.online ?? null,
    firmware: n?.firmware ?? null,
    batteryPct: battery.length ? Math.min(...battery) : null,
    ports: ports.sort((a, b) => a.index - b.index),
    seenOn,
    automations,
    dns,
    ups,
    monitors,
    services,
    mesh,
  };
}

/** Sort helper for IPs in tables. */
export const byIp = (a: string | null | undefined, b: string | null | undefined) =>
  a && b ? compareIps(a, b) : a ? -1 : b ? 1 : 0;
