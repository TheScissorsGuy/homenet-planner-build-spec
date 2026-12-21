/**
 * Parsers for each integration kind: a bundle of raw responses (request id → text) becomes
 * `IntegrationData`. They read only the fields they need and tolerate missing requests, extra
 * fields and older versions; anything they can't read becomes a note, not an error, unless the
 * required request is unusable.
 *
 * The shapes follow each product's documented or long-stable local API: Home Assistant's WebSocket
 * registries, pfSense/OPNsense config.xml, the UniFi Network controller API, Omada's v2 controller
 * API, Proxmox VE's /api2/json, the Docker Engine API, IF-MIB / LLDP-MIB / BRIDGE-MIB over SNMP,
 * Pi-hole v6, AdGuard Home, NUT's `upsc` variables and Uptime Kuma's Prometheus metrics.
 */
import type { DeviceType } from './enums.js';
import { normalizeCidr, normalizeIp, parseCidr, formatIp } from './ipam.js';
import { normalizeMac } from './security.js';
import { parseXml, type XmlElement } from './importers.js';
import {
  emptyIntegrationData,
  type IntegrationBundle,
  type IntegrationData,
  type IntegrationKind,
  type NDevice,
  type NNetwork,
  type NRule,
  type NSsid,
  type RuleEnd,
} from './integrations.js';

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => !!v && typeof v === 'object' && !Array.isArray(v);
const s = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null;
const n = (v: unknown): number | null => {
  const x = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(x) ? x : null;
};
const mac = (v: unknown) => (typeof v === 'string' ? normalizeMac(v) : null);
const ip = (v: unknown) => (typeof v === 'string' ? normalizeIp(v.split('/')[0]!.trim()) : null);

export class IntegrationParseError extends Error {}

function json(bundle: IntegrationBundle, id: string, data: IntegrationData, required = false): unknown {
  const t = bundle[id];
  if (t == null || !t.trim()) {
    if (required) throw new IntegrationParseError(`"${id}" is missing`);
    return undefined;
  }
  try {
    return JSON.parse(t);
  } catch {
    if (required) throw new IntegrationParseError(`"${id}" isn't JSON`);
    data.notes.push(`"${id}" isn't JSON; skipped`);
    return undefined;
  }
}

/** The array inside common envelopes: {data: []}, {result: []}, {result: {data: []}}, []. */
function list(v: unknown, ...keys: string[]): J[] {
  let x: unknown = v;
  for (let i = 0; i < 3 && !Array.isArray(x) && isObj(x); i++) {
    const k = [...keys, 'data', 'result', 'rows', 'devices', 'clients'].find((k2) => k2 in (x as J));
    if (!k) break;
    x = (x as J)[k];
  }
  return Array.isArray(x) ? x.filter(isObj) : [];
}

export function parseIntegration(kind: IntegrationKind, bundle: IntegrationBundle): IntegrationData {
  const data = emptyIntegrationData();
  PARSERS[kind](bundle, data);
  return data;
}

const PARSERS: Record<IntegrationKind, (b: IntegrationBundle, d: IntegrationData) => void> = {
  'home-assistant': parseHomeAssistant,
  opnsense: (b, d) => parseFirewallConfig(b, d, 'OPNsense'),
  pfsense: (b, d) => parseFirewallConfig(b, d, 'pfSense'),
  unifi: parseUnifi,
  omada: parseOmada,
  proxmox: parseProxmox,
  docker: parseDocker,
  snmp: parseSnmp,
  pihole: parsePihole,
  adguard: parseAdguard,
  nut: parseNut,
  'uptime-kuma': parseKuma,
};

// =============================================================================== Home Assistant

const HA_PROTOCOLS: Array<[RegExp, NonNullable<NDevice['iot']>['protocol']]> = [
  [/^(zha|zigbee2mqtt|deconz)$/, 'zigbee'],
  [/^(zwave_js|zwave)$/, 'zwave'],
  [/^matter$/, 'matter'],
  [/^(thread|otbr)$/, 'thread'],
  [/^(bluetooth|bthome|ble_monitor|switchbot|xiaomi_ble|govee_ble|inkbird)$/, 'ble'],
  [/^(rfxtrx|rflink)$/, 'rf433'],
];

function haProtocol(dev: J): NonNullable<NDevice['iot']>['protocol'] | null {
  const ids = Array.isArray(dev.identifiers) ? (dev.identifiers as unknown[]) : [];
  const conns = Array.isArray(dev.connections) ? (dev.connections as unknown[]) : [];
  for (const pair of [...ids, ...conns]) {
    if (!Array.isArray(pair)) continue;
    const domain = String(pair[0] ?? '').toLowerCase();
    const value = String(pair[1] ?? '').toLowerCase();
    if (domain === 'mqtt' && value.startsWith('zigbee2mqtt')) return 'zigbee';
    if (domain === 'zigbee') return 'zigbee';
    for (const [re, p] of HA_PROTOCOLS) if (re.test(domain)) return p;
  }
  for (const pair of conns) if (Array.isArray(pair) && pair[0] === 'mac') return 'wifi';
  return null;
}

/** One mesh link per pair of devices; the first report of a pair wins. */
function pushMesh(
  d: IntegrationData,
  seen: Set<string>,
  link: Omit<IntegrationData['links'][number], 'source' | 'wireless' | 'aPort' | 'bPort'>,
) {
  if (link.aKey === link.bKey) return;
  const pair = [link.aKey, link.bKey].sort().join('|');
  if (seen.has(pair)) return;
  seen.add(pair);
  d.links.push({ ...link, aPort: null, bPort: null, source: 'mesh', wireless: true });
}

/** Z-Wave JS identifiers are "<home id>-<node id>" (optionally followed by "-<product>"). */
function zwaveNodeId(dev: J): number | null {
  for (const pair of Array.isArray(dev.identifiers) ? (dev.identifiers as unknown[]) : []) {
    if (!Array.isArray(pair) || pair[0] !== 'zwave_js' || typeof pair[1] !== 'string') continue;
    const m = /^\d+-(\d+)(?:-|$)/.exec(pair[1]);
    if (m) return Number(m[1]);
  }
  return null;
}

/** Z-Wave JS reports an unavailable RSSI as 125–127; real readings are negative dBm. */
const zwaveRssi = (v: unknown) => {
  const x = n(v);
  return x != null && x < 0 && x > -128 ? x : null;
};

/**
 * Z-Wave mesh from Z-Wave JS node statistics. Z-Wave has no neighbour tables in Home Assistant,
 * but each node reports its last working route (LWR: the repeaters a frame took to the
 * controller), so the links are the hops of those routes: node → repeater … → controller. A node
 * with no repeaters talks to the controller directly. Repeaters may be HA device ids or node ids.
 */
function haZwaveMesh(raw: unknown, devices: J[], known: Set<string>, d: IntegrationData) {
  if (raw == null) return;
  const nodes = Array.isArray(raw) ? raw.filter(isObj) : list(raw, 'nodes');
  if (!nodes.length) return;
  const byNode = new Map<number, string>();
  for (const dev of devices) {
    const id = s(dev.id);
    const node = zwaveNodeId(dev);
    if (id && known.has(id) && node != null) byNode.set(node, `ha:${id}`);
  }
  const keyOf = (v: unknown): string | null => {
    if (typeof v === 'number') return byNode.get(v) ?? null;
    const id = s(v);
    if (!id) return null;
    if (known.has(id)) return `ha:${id}`;
    return /^\d+$/.test(id) ? (byNode.get(Number(id)) ?? null) : null;
  };
  let controller: string | null = null;
  const ctrlNode = isObj(raw) ? n(raw.controller_node_id) : null;
  if (ctrlNode != null) controller = byNode.get(ctrlNode) ?? null;
  for (const x of nodes)
    if (!controller && (x.is_controller_node === true || x.isControllerNode === true))
      controller = keyOf(x.device_id) ?? keyOf(n(x.node_id));
  controller ??= byNode.get(1) ?? null;
  if (!controller) {
    d.notes.push('Z-Wave routes: no controller found, so no Z-Wave mesh links');
    return;
  }
  const seen = new Set<string>();
  let skipped = 0;
  for (const x of nodes) {
    const me = keyOf(x.device_id) ?? keyOf(n(x.node_id));
    if (!me || me === controller) continue;
    const lwr = isObj(x.lwr) ? x.lwr : isObj(x.nlwr) ? x.nlwr : null;
    if (!lwr) {
      skipped++;
      continue;
    }
    const reps = Array.isArray(lwr.repeaters) ? lwr.repeaters : [];
    const path = [me, ...reps.map(keyOf)];
    if (path.some((k) => !k)) {
      skipped++;
      continue;
    }
    path.push(controller);
    const repRssi = Array.isArray(lwr.repeater_rssi) ? lwr.repeater_rssi : [];
    for (let i = 0; i < path.length - 1; i++) {
      // Hop i arrives at repeater i (its RSSI), the last hop at the controller (the route's RSSI).
      const rssi = i < reps.length ? zwaveRssi(repRssi[i]) : zwaveRssi(lwr.rssi);
      pushMesh(d, seen, { aKey: path[i]!, bKey: path[i + 1]!, protocol: 'zwave', rssi });
    }
  }
  if (skipped) d.notes.push(`Z-Wave routes: ${skipped} node(s) had no usable route yet`);
}

/** Thread extended addresses and RLOC16s, in whatever spelling the source used. */
const extAddr = (v: unknown) => {
  const x = s(v)
    ?.toLowerCase()
    .replace(/^0x/, '')
    .replace(/[^0-9a-f]/g, '');
  return x && x.length === 16 ? x : null;
};
const rloc = (v: unknown): number | null => {
  if (typeof v === 'string' && /^0x[0-9a-f]+$/i.test(v.trim())) return parseInt(v.trim(), 16);
  const x = n(v);
  return x != null && x >= 0 && x <= 0xffff ? x : null;
};

/**
 * Thread mesh from the OpenThread Border Router's network diagnostics. Each router lists the
 * routers it hears directly (route data with a link quality) and its children. Thread nodes are
 * matched to Home Assistant devices by extended address or RLOC16 from Matter diagnostics, and
 * the border router itself by its /node extended address (or the HA "otbr" device).
 */
function haThreadMesh(
  raw: unknown,
  nodeRaw: unknown,
  matter: J[],
  devices: J[],
  known: Set<string>,
  d: IntegrationData,
) {
  if (raw == null) return;
  const routers = Array.isArray(raw) ? raw.filter(isObj) : list(raw, 'diagnostics', 'routers');
  if (!routers.length) return;
  const byExt = new Map<string, string>();
  const byRloc = new Map<number, string>();
  for (const m of matter) {
    const id = s(m.device_id);
    if (!id || !known.has(id)) continue;
    const ext = extAddr(m.ext_address ?? m.extended_address ?? m.mac_address);
    if (ext) byExt.set(ext, `ha:${id}`);
    const r = rloc(m.rloc16);
    if (r != null) byRloc.set(r, `ha:${id}`);
  }
  const brExt = isObj(nodeRaw) ? extAddr(nodeRaw.ExtAddress ?? nodeRaw.ext_address) : null;
  if (brExt && !byExt.has(brExt)) {
    const otbr = devices.filter((dev) =>
      (Array.isArray(dev.identifiers) ? (dev.identifiers as unknown[]) : []).some(
        (p) => Array.isArray(p) && p[0] === 'otbr',
      ),
    );
    const id = otbr.length === 1 ? s(otbr[0]!.id) : null;
    if (id && known.has(id)) byExt.set(brExt, `ha:${id}`);
  }
  // Router id → device key (RLOC16 of a router is its id << 10).
  const routerKey = new Map<number, string>();
  for (const r of routers) {
    const r16 = rloc(r.Rloc16 ?? r.rloc16);
    if (r16 == null) continue;
    const key = byExt.get(extAddr(r.ExtAddress ?? r.ext_address) ?? '') ?? byRloc.get(r16);
    if (key) routerKey.set(r16 >> 10, key);
  }
  const seen = new Set<string>();
  let unmatched = 0;
  for (const r of routers) {
    const r16 = rloc(r.Rloc16 ?? r.rloc16);
    if (r16 == null) continue;
    const me = routerKey.get(r16 >> 10);
    if (!me) {
      unmatched++;
      continue;
    }
    const route = isObj(r.Route) ? r.Route : isObj(r.route) ? r.route : {};
    for (const rd of list(route.RouteData ?? route.route_data)) {
      const peer = routerKey.get(n(rd.RouteId ?? rd.route_id) ?? -1);
      const lin = n(rd.LinkQualityIn ?? rd.link_quality_in) ?? 0;
      const lout = n(rd.LinkQualityOut ?? rd.link_quality_out) ?? 0;
      // Route data covers every router; a direct neighbour is one with a link quality.
      if (!peer || (lin <= 0 && lout <= 0)) continue;
      const q = [lin, lout].filter((x) => x > 0);
      pushMesh(d, seen, { aKey: me, bKey: peer, protocol: 'thread', lq: Math.min(...q) });
    }
    for (const c of list(r.ChildTable ?? r.child_table)) {
      const childId = n(c.ChildId ?? c.child_id);
      if (childId == null) continue;
      const child = byRloc.get((r16 & 0xfc00) | childId);
      if (child) pushMesh(d, seen, { aKey: child, bKey: me, protocol: 'thread' });
    }
  }
  if (unmatched)
    d.notes.push(
      `Thread: ${unmatched} router(s) not matched to a Home Assistant device (add "matter" diagnostics to match them)`,
    );
}

/** Every device_id and entity_id mentioned anywhere in an automation's config. */
function automationRefs(v: unknown, out: { devices: Set<string>; entities: Set<string> }, depth = 0) {
  if (depth > 40) return;
  if (Array.isArray(v)) for (const x of v) automationRefs(x, out, depth + 1);
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      if (k === 'device_id')
        for (const id of Array.isArray(x) ? x : [x]) if (typeof id === 'string') out.devices.add(id);
      if (k === 'entity_id')
        for (const id of Array.isArray(x) ? x : String(x ?? '').split(','))
          if (typeof id === 'string' && id.includes('.')) out.entities.add(id.trim());
      automationRefs(x, out, depth + 1);
    }
}

function parseHomeAssistant(b: IntegrationBundle, d: IntegrationData) {
  const devices = list(json(b, 'devices', d, true));
  const entities = list(json(b, 'entities', d));
  const areas = new Map(list(json(b, 'areas', d)).map((a) => [s(a.area_id), s(a.name)]));
  const states = list(json(b, 'states', d));
  const zha = list(json(b, 'zha', d));
  const autos = list(json(b, 'automations', d));
  d.source.product = 'Home Assistant';

  const stateOf = new Map(states.map((x) => [s(x.entity_id), x]));
  const entityDevice = new Map<string, string>();
  const entitiesOf = new Map<string, string[]>();
  for (const e of entities) {
    const id = s(e.entity_id);
    const dev = s(e.device_id);
    if (!id || !dev) continue;
    entityDevice.set(id, dev);
    entitiesOf.set(dev, [...(entitiesOf.get(dev) ?? []), id]);
  }
  const children = new Set(devices.map((x) => s(x.via_device_id)).filter(Boolean));
  const known = new Set<string>();
  for (const dev of devices) {
    const id = s(dev.id);
    if (!id || dev.entry_type === 'service' || dev.disabled_by) continue;
    known.add(id);
    const conns = Array.isArray(dev.connections) ? (dev.connections as unknown[][]) : [];
    const macs = conns
      .filter((c) => Array.isArray(c) && c[0] === 'mac')
      .map((c) => mac(c[1]))
      .filter((x): x is string => !!x);
    const protocol = haProtocol(dev);
    const ents = entitiesOf.get(id) ?? [];
    const st = ents.map((e) => stateOf.get(e)).filter(isObj);
    const online = st.length ? st.some((x) => x.state !== 'unavailable') : null;
    const isHub =
      children.has(id) ||
      /coordinator|bridge|hub|gateway|border router/i.test(`${s(dev.model) ?? ''} ${s(dev.name) ?? ''}`);
    const type: DeviceType = isHub ? 'iot_hub' : protocol || ents.length ? 'iot_device' : 'other';
    const name = s(dev.name_by_user) ?? s(dev.name) ?? s(dev.model) ?? id;
    d.devices.push({
      key: `ha:${id}`,
      name: name.slice(0, 120),
      type,
      mac: macs[0] ?? null,
      macs: macs.slice(1),
      ips: [],
      vendor: s(dev.manufacturer),
      model: s(dev.model),
      firmware: s(dev.sw_version),
      serial: s(dev.serial_number),
      hostname: null,
      os: null,
      area: areas.get(s(dev.area_id)) ?? null,
      online,
      domains: [...new Set(ents.map((e) => e.split('.')[0]!).filter(Boolean))].slice(0, 20),
      iot: protocol
        ? {
            protocol,
            parentKey: s(dev.via_device_id) ? `ha:${s(dev.via_device_id)}` : null,
            integration: 'Home Assistant',
          }
        : null,
      self: false,
      minor: !protocol && !macs.length,
    });
    for (const e of ents) {
      const x = stateOf.get(e);
      if (!isObj(x)) continue;
      const attrs = isObj(x.attributes) ? x.attributes : {};
      if (attrs.device_class === 'battery' && attrs.unit_of_measurement === '%') {
        const pct = n(x.state);
        if (pct != null && pct >= 0 && pct <= 100)
          d.batteries.push({ deviceKey: `ha:${id}`, entityId: e, pct });
      }
    }
  }
  // Drop via-device links to devices that aren't kept (service entries).
  for (const x of d.devices)
    if (x.iot?.parentKey && !known.has(x.iot.parentKey.slice(3))) x.iot.parentKey = null;

  // Zigbee mesh from ZHA: neighbour tables by IEEE.
  const byIeee = new Map<string, string>();
  for (const dev of devices) {
    const id = s(dev.id);
    if (!id || !known.has(id)) continue;
    for (const pair of Array.isArray(dev.identifiers) ? (dev.identifiers as unknown[]) : [])
      if (Array.isArray(pair) && pair[0] === 'zha' && typeof pair[1] === 'string')
        byIeee.set(pair[1].toLowerCase(), `ha:${id}`);
  }
  for (const z of zha) {
    const ieee = s(z.ieee);
    const reg = s(z.device_reg_id);
    if (ieee && reg && known.has(reg)) byIeee.set(ieee.toLowerCase(), `ha:${reg}`);
  }
  const seen = new Set<string>();
  for (const z of zha) {
    const a = byIeee.get(String(z.ieee ?? '').toLowerCase());
    if (!a) continue;
    for (const nb of Array.isArray(z.neighbors) ? (z.neighbors as unknown[]).filter(isObj) : []) {
      const bk = byIeee.get(String(nb.ieee ?? '').toLowerCase());
      if (!bk || bk === a) continue;
      const pair = [a, bk].sort().join('|');
      if (seen.has(pair)) continue;
      seen.add(pair);
      d.links.push({
        aKey: a,
        aPort: null,
        bKey: bk,
        bPort: null,
        source: 'mesh',
        protocol: 'zigbee',
        lqi: n(nb.lqi),
        wireless: true,
      });
    }
  }

  haZwaveMesh(json(b, 'zwave', d), devices, known, d);
  haThreadMesh(
    json(b, 'thread', d),
    json(b, 'thread_node', d),
    list(json(b, 'matter', d)),
    devices,
    known,
    d,
  );

  for (const a of autos) {
    const cfg = isObj(a.config) ? a.config : a;
    const refs = { devices: new Set<string>(), entities: new Set<string>() };
    automationRefs(cfg, refs);
    for (const e of refs.entities) {
      const dev = entityDevice.get(e);
      if (dev) refs.devices.add(dev);
    }
    const keys = [...refs.devices].filter((x) => known.has(x)).map((x) => `ha:${x}`);
    const entityId = s(a.entity_id) ?? s(cfg.id) ?? s(cfg.alias) ?? `automation-${d.automations.length + 1}`;
    const st = stateOf.get(entityId);
    d.automations.push({
      id: entityId,
      name: (
        s(cfg.alias) ??
        s(isObj(st) && isObj(st.attributes) ? st.attributes.friendly_name : null) ??
        entityId
      ).slice(0, 200),
      deviceKeys: keys,
      enabled: !(isObj(st) && st.state === 'off'),
    });
  }
}

// =============================================================================== OPNsense / pfSense

const kid = (el: XmlElement | undefined, name: string) => el?.children.find((c) => c.name === name);
const kids = (el: XmlElement | undefined, name: string) =>
  el ? el.children.filter((c) => c.name === name) : [];
const txt = (el: XmlElement | undefined, name: string) => kid(el, name)?.text.trim() ?? '';
const has = (el: XmlElement | undefined, name: string) => !!kid(el, name);

function ruleEnd(el: XmlElement | undefined): RuleEnd {
  if (!el) return { kind: 'any', value: '', not: false, port: '' };
  const not = has(el, 'not');
  const port = txt(el, 'port');
  if (has(el, 'any')) return { kind: 'any', value: '', not, port };
  const net = txt(el, 'network');
  if (net) {
    if (net === 'any') return { kind: 'any', value: '', not, port };
    if (net.endsWith('ip') && !net.includes('.') && !net.includes(':'))
      return { kind: 'ifaddr', value: net.slice(0, -2), not, port };
    if (net === '(self)') return { kind: 'ifaddr', value: '(self)', not, port };
    return { kind: 'net', value: net, not, port };
  }
  const addr = txt(el, 'address');
  if (addr) {
    const looksIp = /^[\d.:a-f]+(\/\d+)?$/i.test(addr) && (addr.includes('.') || addr.includes(':'));
    return { kind: looksIp ? 'addr' : 'alias', value: addr, not, port };
  }
  return { kind: 'any', value: '', not, port };
}

function prefixCidr(addr: string, bits: string): string | null {
  const a = normalizeIp(addr);
  if (!a || !/^\d+$/.test(bits)) return null;
  const c = parseCidr(`${a}/${bits}`);
  return c ? `${formatIp(c.network, c.family)}/${c.prefix}` : null;
}

function parseFirewallConfig(b: IntegrationBundle, d: IntegrationData, product: string) {
  const text = b.config;
  if (!text?.trim()) throw new IntegrationParseError('"config" (config.xml) is missing');
  const root = parseXml(text);
  if (!root || !/^(opnsense|pfsense)$/i.test(root.name))
    throw new IntegrationParseError('Not a pfSense/OPNsense config.xml');
  d.source.product = root.name.toLowerCase() === 'opnsense' ? 'OPNsense' : product;
  d.source.hostname =
    [txt(kid(root, 'system'), 'hostname'), txt(kid(root, 'system'), 'domain')].filter(Boolean).join('.') ||
    null;
  d.source.version = txt(root, 'version') || null;

  // VLAN devices: their interface name → tag.
  const vlanTag = new Map<string, { vid: number; descr: string }>();
  for (const v of kids(kid(root, 'vlans'), 'vlan')) {
    const vid = Number(txt(v, 'tag'));
    if (!Number.isInteger(vid)) continue;
    const parent = txt(v, 'if');
    const names = [txt(v, 'vlanif'), `${parent}_vlan${vid}`, `${parent}.${vid}`].filter(Boolean);
    for (const nm of names) vlanTag.set(nm, { vid, descr: txt(v, 'descr') });
  }

  const ifaceEls = kid(root, 'interfaces')?.children ?? [];
  const networks = new Map<string, NNetwork>();
  for (const el of ifaceEls) {
    const ifname = el.name;
    const dev = txt(el, 'if');
    const ipaddr = txt(el, 'ipaddr');
    const bits = txt(el, 'subnet');
    const cidr = ipaddr && bits ? prefixCidr(ipaddr, bits) : null;
    const tag = vlanTag.get(dev);
    const wan = ifname === 'wan' || /^wan\d*$/.test(ifname) || ipaddr === 'dhcp' || ipaddr === 'pppoe';
    networks.set(ifname, {
      key: `if:${ifname}`,
      name: txt(el, 'descr') || tag?.descr || ifname.toUpperCase(),
      vid: tag?.vid ?? null,
      iface: ifname,
      cidr,
      gateway: cidr ? normalizeIp(ipaddr) : null,
      dhcp: [],
      enabled: has(el, 'enable') || ifname === 'lan' || ifname === 'wan',
      wan,
    });
  }

  // DHCP: ISC dhcpd, then Kea and dnsmasq (OPNsense).
  for (const el of kid(root, 'dhcpd')?.children ?? []) {
    const net = networks.get(el.name);
    if (!net) continue;
    const range = kid(el, 'range');
    if (has(el, 'enable') && range && txt(range, 'from') && txt(range, 'to'))
      net.dhcp.push({ start: txt(range, 'from'), end: txt(range, 'to') });
    for (const m of kids(el, 'staticmap')) {
      const mm = mac(txt(m, 'mac'));
      const a = ip(txt(m, 'ipaddr'));
      if (mm && a)
        d.reservations.push({ mac: mm, ip: a, hostname: txt(m, 'hostname') || txt(m, 'descr') || null });
    }
  }
  const kea = kid(kid(kid(root, 'OPNsense'), 'Kea'), 'dhcp4');
  if (kea) {
    const subnetCidr = new Map<string, string>();
    for (const sn of kids(kid(kea, 'subnets'), 'subnet4')) {
      const cidr = normalizeCidr(txt(sn, 'subnet'));
      if (!cidr) continue;
      if (sn.attrs.uuid) subnetCidr.set(sn.attrs.uuid, cidr);
      const net = [...networks.values()].find((x) => x.cidr === cidr);
      for (const pool of txt(sn, 'pools').split(/[\n,]+/)) {
        const [a, z] = pool.split('-').map((x) => x.trim());
        if (net && a && z && ip(a) && ip(z)) net.dhcp.push({ start: ip(a)!, end: ip(z)! });
      }
    }
    for (const r of kids(kid(kea, 'reservations'), 'reservation')) {
      const mm = mac(txt(r, 'hw_address'));
      const a = ip(txt(r, 'ip_address'));
      if (mm && a)
        d.reservations.push({
          mac: mm,
          ip: a,
          hostname: txt(r, 'hostname') || txt(r, 'description') || null,
        });
    }
  }
  const dnsmasq = kid(root, 'dnsmasq');
  for (const r of kids(dnsmasq, 'dhcp_ranges')) {
    const net = networks.get(txt(r, 'interface'));
    if (net && ip(txt(r, 'start_addr')) && ip(txt(r, 'end_addr')))
      net.dhcp.push({ start: ip(txt(r, 'start_addr'))!, end: ip(txt(r, 'end_addr'))! });
  }
  for (const h of kids(dnsmasq, 'hosts')) {
    const mm = mac(txt(h, 'hwaddr'));
    const a = ip(txt(h, 'ip'));
    if (mm && a) d.reservations.push({ mac: mm, ip: a, hostname: txt(h, 'host') || null });
  }
  d.networks.push(...networks.values());

  // Firewall rules (the classic filter section, used by both).
  let order = 0;
  for (const r of kids(kid(root, 'filter'), 'rule')) {
    const type = txt(r, 'type') || 'pass';
    if (!['pass', 'block', 'reject'].includes(type)) continue;
    const ipproto = txt(r, 'ipprotocol') || 'inet';
    if (ipproto === 'inet6') {
      order++;
      continue;
    }
    const floating = txt(r, 'floating') === 'yes';
    const rule: NRule = {
      order: order++,
      ifaces: txt(r, 'interface')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
      floating,
      action: type as NRule['action'],
      protocol: txt(r, 'protocol') || 'any',
      source: ruleEnd(kid(r, 'source')),
      destination: ruleEnd(kid(r, 'destination')),
      disabled: has(r, 'disabled'),
      description: txt(r, 'descr').slice(0, 300),
      quick: floating ? has(r, 'quick') : true,
    };
    if (rule.ifaces.length || floating) d.rules.push(rule);
  }

  // OPNsense leases (optional).
  const leases = list(json(b, 'leases', d), 'rows');
  for (const l of leases) {
    const mm = mac(l.mac);
    if (mm)
      d.clients.push({
        mac: mm,
        ip: ip(l.address),
        hostname: s(l.hostname),
        seenOnKey: null,
        seenOnPort: null,
        wireless: false,
      });
  }
}

// =============================================================================== UniFi

const UNIFI_TYPES: Record<string, DeviceType> = {
  usw: 'switch',
  uap: 'access_point',
  ugw: 'router',
  udm: 'router',
  uxg: 'router',
  ubb: 'access_point',
  uph: 'phone',
};

function parseUnifi(b: IntegrationBundle, d: IntegrationData) {
  const devs = list(json(b, 'devices', d, true));
  const nets = list(json(b, 'networks', d));
  const wlans = list(json(b, 'wlans', d));
  const clients = list(json(b, 'clients', d));
  d.source.product = 'UniFi Network';
  const keyOf = (m: string) => `unifi:${m}`;
  const known = new Set<string>();
  for (const x of devs) {
    const m = mac(x.mac);
    if (!m) continue;
    known.add(m);
    const type = UNIFI_TYPES[String(x.type ?? '')] ?? 'other';
    d.devices.push({
      key: keyOf(m),
      name: (s(x.name) ?? s(x.model) ?? m).slice(0, 120),
      type,
      mac: m,
      macs: [],
      ips: ip(x.ip) ? [ip(x.ip)!] : [],
      vendor: 'Ubiquiti',
      model: s(x.model_name) ?? s(x.model),
      firmware: s(x.version),
      serial: s(x.serial),
      hostname: null,
      os: null,
      area: null,
      online: x.state == null ? null : n(x.state) === 1,
      iot: null,
      self: false,
      minor: false,
    });
    for (const p of Array.isArray(x.port_table) ? (x.port_table as unknown[]).filter(isObj) : []) {
      const idx = n(p.port_idx);
      if (idx == null) continue;
      d.ports.push({
        deviceKey: keyOf(m),
        index: idx,
        name: s(p.name) ?? `Port ${idx}`,
        alias: null,
        up: p.up === true,
        adminUp: p.enable !== false,
        speedMbps: n(p.speed),
        mac: null,
        inOctets: n(p.rx_bytes),
        outOctets: n(p.tx_bytes),
        inErrors: n(p.rx_errors),
        outErrors: n(p.tx_errors),
        inBps: null,
        outBps: null,
        poeW: n(p.poe_power),
      });
    }
  }
  for (const x of devs) {
    const m = mac(x.mac);
    const up = isObj(x.uplink) ? x.uplink : null;
    const parent = up ? mac(up.uplink_mac) : null;
    if (!m || !up || !parent || !known.has(parent)) continue;
    const wireless = up.type === 'wireless';
    const remote = n(up.uplink_remote_port);
    const local = n(up.port_idx);
    d.links.push({
      aKey: keyOf(m),
      aPort: local != null ? `Port ${local}` : null,
      bKey: keyOf(parent),
      bPort: remote != null ? `Port ${remote}` : null,
      source: 'uplink',
      lqi: null,
      wireless,
    });
  }
  const vlanOfNet = new Map<string, number | null>();
  for (const x of nets) {
    const purpose = String(x.purpose ?? '');
    const vid = x.vlan_enabled === false ? null : n(x.vlan);
    if (s(x._id)) vlanOfNet.set(s(x._id)!, vid);
    if (purpose === 'wan' || purpose === 'remote-user-vpn' || purpose === 'site-vpn') continue;
    const sub = s(x.ip_subnet);
    const cidr = sub ? normalizeCidr(sub) : null;
    d.networks.push({
      key: `unifi-net:${s(x._id) ?? s(x.name)}`,
      name: s(x.name) ?? '',
      vid: vid && vid > 1 ? vid : null,
      iface: null,
      cidr,
      gateway: sub ? ip(sub) : null,
      dhcp:
        x.dhcpd_enabled && ip(x.dhcpd_start) && ip(x.dhcpd_stop)
          ? [{ start: ip(x.dhcpd_start)!, end: ip(x.dhcpd_stop)! }]
          : [],
      enabled: x.enabled !== false,
      wan: false,
    });
  }
  for (const w of wlans) {
    const name = s(w.name);
    if (!name) continue;
    const sec = String(w.security ?? '');
    const security: NSsid['security'] =
      sec === 'open'
        ? 'open'
        : sec === 'wpaeap'
          ? 'enterprise'
          : w.wpa3_support
            ? w.wpa3_transition
              ? 'wpa2_wpa3'
              : 'wpa3'
            : 'wpa2';
    const bands = (Array.isArray(w.wlan_bands) ? (w.wlan_bands as string[]) : [s(w.wlan_band) ?? 'both'])
      .flatMap((x) =>
        x === 'both' ? ['2.4', '5'] : x === '2g' ? ['2.4'] : x === '5g' ? ['5'] : x === '6g' ? ['6'] : [],
      )
      .filter((x, i, a) => a.indexOf(x) === i) as NSsid['bands'];
    const netId = s(w.networkconf_id);
    d.ssids.push({
      name,
      vid: netId && vlanOfNet.has(netId) ? (vlanOfNet.get(netId) ?? null) : w.vlan_enabled ? n(w.vlan) : null,
      security,
      bands,
      hidden: w.hide_ssid === true,
      isolation: w.l2_isolation === true,
      enabled: w.enabled !== false,
    });
  }
  for (const c of clients) {
    const m = mac(c.mac);
    if (!m) continue;
    const sw = mac(c.sw_mac);
    const ap = mac(c.ap_mac);
    const wired = c.is_wired === true;
    d.clients.push({
      mac: m,
      ip: ip(c.ip),
      hostname: s(c.hostname) ?? s(c.name),
      seenOnKey: wired && sw && known.has(sw) ? keyOf(sw) : !wired && ap && known.has(ap) ? keyOf(ap) : null,
      seenOnPort: wired && n(c.sw_port) != null ? `Port ${n(c.sw_port)}` : null,
      wireless: !wired,
    });
  }
}

// =============================================================================== Omada

const OMADA_TYPES: Record<string, DeviceType> = {
  switch: 'switch',
  ap: 'access_point',
  gateway: 'router',
  olt: 'ont',
};

function parseOmada(b: IntegrationBundle, d: IntegrationData) {
  const devs = list(json(b, 'devices', d, true));
  const nets = list(json(b, 'networks', d));
  const clients = list(json(b, 'clients', d));
  d.source.product = 'Omada';
  const keyOf = (m: string) => `omada:${m}`;
  const known = new Set<string>();
  for (const x of devs) {
    const m = mac(x.mac);
    if (!m) continue;
    known.add(m);
    d.devices.push({
      key: keyOf(m),
      name: (s(x.name) ?? s(x.model) ?? m).slice(0, 120),
      type: OMADA_TYPES[String(x.type ?? '')] ?? 'other',
      mac: m,
      macs: [],
      ips: ip(x.ip) ? [ip(x.ip)!] : [],
      vendor: 'TP-Link',
      model: s(x.model) ?? s(x.showModel),
      firmware: s(x.firmwareVersion) ?? s(x.version),
      serial: s(x.sn),
      hostname: null,
      os: null,
      area: null,
      online: x.status == null ? null : n(x.status) === 1 || n(x.statusCategory) === 1,
      iot: null,
      self: false,
      minor: false,
    });
  }
  for (const x of devs) {
    const m = mac(x.mac);
    const parent = mac(x.uplinkDeviceMac);
    if (!m || !parent || !known.has(parent)) continue;
    const port = n(x.uplinkDevicePort);
    d.links.push({
      aKey: keyOf(m),
      aPort: n(x.uplinkPort) != null ? `Port ${n(x.uplinkPort)}` : null,
      bKey: keyOf(parent),
      bPort: port != null ? `Port ${port}` : null,
      source: 'uplink',
      lqi: null,
      wireless: x.wirelessLinked === true || x.uplinkType === 'wireless',
    });
  }
  for (const x of nets) {
    const sub = s(x.gatewaySubnet);
    const dh = isObj(x.dhcpSettings) ? x.dhcpSettings : {};
    const vid = n(x.vlan);
    d.networks.push({
      key: `omada-net:${s(x.id) ?? s(x.name)}`,
      name: s(x.name) ?? '',
      vid: vid && vid > 1 ? vid : null,
      iface: null,
      cidr: sub ? normalizeCidr(sub) : null,
      gateway: sub ? ip(sub) : null,
      dhcp:
        dh.enable && ip(dh.ipaddrStart) && ip(dh.ipaddrEnd)
          ? [{ start: ip(dh.ipaddrStart)!, end: ip(dh.ipaddrEnd)! }]
          : [],
      enabled: true,
      wan: false,
    });
  }
  for (const c of clients) {
    const m = mac(c.mac);
    if (!m) continue;
    const wireless = c.wireless === true;
    const sw = mac(c.switchMac);
    const ap = mac(c.apMac);
    d.clients.push({
      mac: m,
      ip: ip(c.ip),
      hostname: s(c.hostName) ?? s(c.name),
      seenOnKey:
        !wireless && sw && known.has(sw) ? keyOf(sw) : wireless && ap && known.has(ap) ? keyOf(ap) : null,
      seenOnPort: !wireless && n(c.port) != null ? `Port ${n(c.port)}` : null,
      wireless,
    });
  }
}

// =============================================================================== Proxmox

function parseProxmox(b: IntegrationBundle, d: IntegrationData) {
  const res = list(json(b, 'resources', d, true));
  const nodes = list(json(b, 'nodes', d));
  const cfgRaw = json(b, 'configs', d);
  const configs = isObj(cfgRaw) ? cfgRaw : {};
  d.source.product = 'Proxmox VE';
  for (const nd of nodes) {
    const name = s(nd.node);
    if (!name) continue;
    d.devices.push({
      key: `pve-node:${name}`,
      name,
      type: 'hypervisor',
      mac: null,
      macs: [],
      ips: [],
      vendor: null,
      model: null,
      firmware: null,
      serial: null,
      hostname: name,
      os: 'Proxmox VE',
      area: null,
      online: nd.status == null ? null : nd.status === 'online',
      iot: null,
      self: nodes.length === 1,
      minor: false,
    });
  }
  for (const r of res) {
    const type = String(r.type ?? '');
    if (type !== 'qemu' && type !== 'lxc') continue;
    const vmid = n(r.vmid);
    const node = s(r.node);
    if (vmid == null) continue;
    const id = s(r.id) ?? `${type}/${vmid}`;
    const cfg = isObj(configs[id])
      ? (configs[id] as J)
      : isObj(configs[String(vmid)])
        ? (configs[String(vmid)] as J)
        : {};
    let svcMac: string | null = null;
    let vlan: number | null = null;
    const net0 = s(cfg.net0);
    if (net0) {
      for (const part of net0.split(',')) {
        const [k, v] = part.split('=');
        if (!v) continue;
        if (k === 'hwaddr' || /^(virtio|e1000e?|rtl8139|vmxnet3)$/.test(k!)) svcMac = mac(v) ?? svcMac;
        if (k === 'tag') vlan = n(v);
      }
    }
    d.services.push({
      key: `pve:${vmid}`,
      name: (s(r.name) ?? `${type === 'qemu' ? 'vm' : 'ct'}-${vmid}`).slice(0, 120),
      kind: type === 'qemu' ? 'vm' : 'container',
      hostKey: node && nodes.length ? `pve-node:${node}` : null,
      hostName: node,
      parentKey: null,
      status: r.template ? 'template' : s(r.status),
      image: null,
      version: null,
      mac: svcMac,
      vlan,
      ports: [],
      cpu: n(r.maxcpu),
      memBytes: n(r.maxmem),
    });
  }
}

// =============================================================================== Docker

function parseDocker(b: IntegrationBundle, d: IntegrationData) {
  const cs = list(json(b, 'containers', d, true));
  const infoRaw = json(b, 'info', d);
  const info = isObj(infoRaw) ? infoRaw : {};
  d.source.product = 'Docker';
  d.source.version = s(info.ServerVersion);
  d.source.hostname = s(info.Name);
  const stacks = new Set<string>();
  for (const c of cs) {
    const names = Array.isArray(c.Names)
      ? (c.Names as unknown[]).map((x) => String(x).replace(/^\//, ''))
      : [];
    const name = names[0] ?? s(c.Id)?.slice(0, 12);
    if (!name) continue;
    const labels = isObj(c.Labels) ? c.Labels : {};
    const project = s(labels['com.docker.compose.project']);
    if (project && !stacks.has(project)) {
      stacks.add(project);
      d.services.push({
        key: `compose:${project}`,
        name: project,
        kind: 'app',
        hostKey: null,
        hostName: null,
        parentKey: null,
        status: null,
        image: null,
        version: null,
        mac: null,
        vlan: null,
        ports: [],
        cpu: null,
        memBytes: null,
      });
    }
    const ports = new Map<string, { port: number; protocol: 'tcp' | 'udp' }>();
    for (const p of Array.isArray(c.Ports) ? (c.Ports as unknown[]).filter(isObj) : []) {
      const pub = n(p.PublicPort);
      const proto = p.Type === 'udp' ? 'udp' : 'tcp';
      if (pub != null) ports.set(`${pub}/${proto}`, { port: pub, protocol: proto });
    }
    const image = s(c.Image);
    const tag = image?.includes(':') && !image.startsWith('sha256:') ? image.split(':').pop()! : null;
    d.services.push({
      key: `docker:${name}`,
      name,
      kind: 'container',
      hostKey: null,
      hostName: null,
      parentKey: project ? `compose:${project}` : null,
      status: s(c.State),
      image,
      version: tag && tag !== 'latest' ? tag : null,
      mac: null,
      vlan: null,
      ports: [...ports.values()].sort((a, z) => a.port - z.port),
      cpu: null,
      memBytes: null,
    });
  }
}

// =============================================================================== SNMP / LLDP

/**
 * The walk is {oid: value}: numbers as numbers, octet strings as text, or "hex:aabb…" when not
 * printable. `snmpwalk -On` text output ("OID = TYPE: value") is accepted too.
 */
export function parseSnmpWalk(text: string): Map<string, string | number> {
  const out = new Map<string, string | number>();
  const t = text.trim();
  if (t.startsWith('{')) {
    const o = JSON.parse(t) as J;
    for (const [k, v] of Object.entries(o))
      if (typeof v === 'string' || typeof v === 'number') out.set(k.replace(/^\./, ''), v);
    return out;
  }
  for (const line of t.split(/\r?\n/)) {
    const m = /^\.?([\d.]+)\s*=\s*(?:([A-Za-z0-9-]+):\s*)?(.*)$/.exec(line.trim());
    if (!m) continue;
    const [, oid, type, raw] = m;
    let v: string | number = raw!.trim();
    if (/^(INTEGER|Counter32|Counter64|Gauge32|Timeticks|Unsigned32)$/i.test(type ?? '')) {
      const num = /-?\d+/.exec(type === 'Timeticks' ? (/\((\d+)\)/.exec(v)?.[1] ?? v) : v);
      v = num ? Number(num[0]) : v;
    } else if (/^Hex-STRING$/i.test(type ?? '')) v = `hex:${v.replace(/\s+/g, '').toLowerCase()}`;
    else if (/^STRING$/i.test(type ?? '')) v = v.replace(/^"|"$/g, '');
    out.set(oid!, v);
  }
  return out;
}

const SYS = '1.3.6.1.2.1.1';
const IF = '1.3.6.1.2.1.2.2.1';
const IFX = '1.3.6.1.2.1.31.1.1.1';
const LLDP_LOC_CHASSIS = '1.0.8802.1.1.2.1.3.2.0';
const LLDP_LOC_PORT = '1.0.8802.1.1.2.1.3.7.1';
const LLDP_REM = '1.0.8802.1.1.2.1.4.1.1';
const BASE_PORT_IFINDEX = '1.3.6.1.2.1.17.1.4.1.2';
const FDB_PORT = '1.3.6.1.2.1.17.4.3.1.2';
const QFDB_PORT = '1.3.6.1.2.1.17.7.1.2.2.1.2';
/** Physical ports and LAGs; VLAN interfaces, loopbacks and tunnels are left out. */
const PORT_IF_TYPES = new Set([6, 62, 69, 117, 161]);

const hexMac = (v: string | number | undefined): string | null => {
  if (typeof v !== 'string') return null;
  if (v.startsWith('hex:')) return v.length === 16 ? normalizeMac(v.slice(4)) : null;
  return normalizeMac(v);
};
const textOf = (v: string | number | undefined): string | null => {
  if (v == null) return null;
  if (typeof v === 'number') return String(v);
  if (v.startsWith('hex:')) {
    const h = v.slice(4);
    if (h.length === 12) return normalizeMac(h);
    const bytes = h.match(/../g)?.map((x) => parseInt(x, 16)) ?? [];
    return bytes.every((x) => x >= 32 && x < 127) ? String.fromCharCode(...bytes) : h;
  }
  return v;
};

function column(walk: Map<string, string | number>, base: string): Map<string, string | number> {
  const out = new Map<string, string | number>();
  const p = `${base}.`;
  for (const [k, v] of walk) if (k.startsWith(p)) out.set(k.slice(p.length), v);
  return out;
}

function parseSnmp(b: IntegrationBundle, d: IntegrationData) {
  if (!b.walk?.trim()) throw new IntegrationParseError('"walk" is missing');
  let walk: Map<string, string | number>;
  try {
    walk = parseSnmpWalk(b.walk);
  } catch {
    throw new IntegrationParseError('"walk" isn\'t an SNMP walk');
  }
  const sysName = textOf(walk.get(`${SYS}.5.0`)) ?? 'switch';
  const sysDescr = textOf(walk.get(`${SYS}.1.0`));
  const chassis = hexMac(walk.get(LLDP_LOC_CHASSIS));
  d.source.product = sysDescr?.split(/[,\n]/)[0]?.slice(0, 80) ?? 'SNMP';
  d.source.hostname = sysName;
  const self = 'snmp:self';
  d.devices.push({
    key: self,
    name: sysName.slice(0, 120),
    type: null,
    mac: chassis,
    macs: [],
    ips: [],
    vendor: null,
    model: null,
    firmware: null,
    serial: null,
    hostname: sysName.split('.')[0] ?? null,
    os: sysDescr?.slice(0, 120) ?? null,
    area: null,
    online: true,
    iot: null,
    self: true,
    minor: false,
  });

  const ifType = column(walk, `${IF}.3`);
  const ifDescr = column(walk, `${IF}.2`);
  const ifName = column(walk, `${IFX}.1`);
  const nameOf = (idx: string) => textOf(ifName.get(idx)) ?? textOf(ifDescr.get(idx)) ?? `if${idx}`;
  const indexes = [...new Set([...ifDescr.keys(), ...ifName.keys()])].filter((k) => /^\d+$/.test(k));
  for (const idx of indexes) {
    const type = n(ifType.get(idx));
    if (type != null && !PORT_IF_TYPES.has(type)) continue;
    const hs = n(walk.get(`${IFX}.15.${idx}`));
    const sp = n(walk.get(`${IF}.5.${idx}`));
    d.ports.push({
      deviceKey: self,
      index: Number(idx),
      name: nameOf(idx).slice(0, 80),
      alias: textOf(walk.get(`${IFX}.18.${idx}`)) || null,
      up: n(walk.get(`${IF}.8.${idx}`)) === 1,
      adminUp: n(walk.get(`${IF}.7.${idx}`)) !== 2,
      speedMbps: hs != null && hs > 0 ? hs : sp != null && sp > 0 ? Math.round(sp / 1e6) : null,
      mac: hexMac(walk.get(`${IF}.6.${idx}`)),
      inOctets: n(walk.get(`${IFX}.6.${idx}`)) ?? n(walk.get(`${IF}.10.${idx}`)),
      outOctets: n(walk.get(`${IFX}.10.${idx}`)) ?? n(walk.get(`${IF}.16.${idx}`)),
      inErrors: n(walk.get(`${IF}.14.${idx}`)),
      outErrors: n(walk.get(`${IF}.20.${idx}`)),
      inBps: null,
      outBps: null,
      poeW: null,
    });
  }
  d.ports.sort((a, z) => a.index - z.index);

  // LLDP local port number → port name (lldpLocPortId / lldpLocPortDesc, else the ifIndex).
  const ifIdxByName = new Map(indexes.map((i) => [nameOf(i).toLowerCase(), i]));
  const ifIdxByDescr = new Map(indexes.map((i) => [String(textOf(ifDescr.get(i)) ?? '').toLowerCase(), i]));
  const basePort = column(walk, BASE_PORT_IFINDEX);
  const localPortName = (num: string): string | null => {
    for (const col of ['3', '4']) {
      const v = textOf(walk.get(`${LLDP_LOC_PORT}.${col}.${num}`));
      if (!v) continue;
      const i = ifIdxByName.get(v.toLowerCase()) ?? ifIdxByDescr.get(v.toLowerCase());
      if (i) return nameOf(i);
    }
    const viaBase = basePort.get(num);
    if (viaBase != null && indexes.includes(String(viaBase))) return nameOf(String(viaBase));
    if (indexes.includes(num)) return nameOf(num);
    return textOf(walk.get(`${LLDP_LOC_PORT}.3.${num}`));
  };
  const rem = new Map<string, Record<string, string | number>>();
  for (const [k, v] of column(walk, LLDP_REM)) {
    const [col, timeMark, local, index] = k.split('.');
    if (!col || !local || !index || timeMark == null) continue;
    const id = `${local}.${index}`;
    rem.set(id, { ...(rem.get(id) ?? {}), [col]: v, local });
  }
  let i = 0;
  for (const r of rem.values()) {
    const chassisSub = n(r['4']);
    const chassisId = chassisSub === 4 ? hexMac(r['5']) : textOf(r['5']);
    const portSub = n(r['6']);
    const portId = portSub === 3 ? hexMac(r['7']) : textOf(r['7']);
    const portDesc = textOf(r['8']);
    const sys = textOf(r['9']);
    const key = `lldp:${chassisId ?? sys ?? i++}`;
    if (!d.devices.some((x) => x.key === key)) {
      const remMac = chassisSub === 4 ? chassisId : null;
      d.devices.push({
        key,
        name: (sys ?? chassisId ?? 'neighbor').slice(0, 120),
        type: null,
        mac: remMac,
        macs: portSub === 3 && portId ? [portId] : [],
        ips: chassisSub === 5 && ip(r['5']) ? [ip(r['5'])!] : [],
        vendor: null,
        model: null,
        firmware: null,
        serial: null,
        hostname: sys?.split('.')[0] ?? null,
        os: null,
        area: null,
        online: true,
        iot: null,
        self: false,
        minor: !sys,
      });
    }
    d.links.push({
      aKey: self,
      aPort: localPortName(String(r.local)),
      bKey: key,
      bPort: (portSub === 3 ? portDesc : (portId ?? portDesc))?.slice(0, 80) ?? null,
      source: 'lldp',
      lqi: null,
      wireless: false,
    });
  }

  // MAC address table: learned MACs → port (BRIDGE-MIB or Q-BRIDGE-MIB).
  const fdb = new Map<string, number>();
  for (const [k, v] of column(walk, FDB_PORT)) {
    const parts = k.split('.').map(Number);
    if (parts.length === 6 && typeof v === 'number')
      fdb.set(parts.map((x) => x.toString(16).padStart(2, '0')).join(':'), v);
  }
  for (const [k, v] of column(walk, QFDB_PORT)) {
    const parts = k.split('.').map(Number).slice(-6);
    if (parts.length === 6 && typeof v === 'number')
      fdb.set(parts.map((x) => x.toString(16).padStart(2, '0')).join(':'), v);
  }
  // Count MACs per port: an uplink carries many, so only ports with few are trusted for "seen on".
  const perPort = new Map<number, number>();
  for (const p of fdb.values()) perPort.set(p, (perPort.get(p) ?? 0) + 1);
  for (const [m, port] of fdb) {
    if (port === 0) continue;
    const ifIdx = basePort.get(String(port));
    const name = ifIdx != null && indexes.includes(String(ifIdx)) ? nameOf(String(ifIdx)) : `Port ${port}`;
    d.clients.push({
      mac: m,
      ip: null,
      hostname: null,
      seenOnKey: (perPort.get(port) ?? 0) <= 4 ? self : null,
      seenOnPort: (perPort.get(port) ?? 0) <= 4 ? name : null,
      wireless: false,
    });
  }
}

// =============================================================================== Pi-hole / AdGuard

function parsePihole(b: IntegrationBundle, d: IntegrationData) {
  const top = json(b, 'clients', d, true);
  const blocked = json(b, 'blocked', d);
  const summary = json(b, 'summary', d);
  const network = json(b, 'network', d);
  d.source.product = 'Pi-hole';
  const blockedBy = new Map<string, number>();
  for (const c of list(blocked, 'clients')) if (s(c.ip)) blockedBy.set(s(c.ip)!, n(c.count) ?? 0);
  const names = new Map<string, { mac: string | null; name: string | null }>();
  for (const dev of list(network, 'devices')) {
    const m = mac(dev.hwaddr);
    for (const x of Array.isArray(dev.ips) ? (dev.ips as unknown[]).filter(isObj) : []) {
      if (s(x.ip)) names.set(s(x.ip)!, { mac: m, name: s(x.name) });
    }
    if (m) {
      const first = Array.isArray(dev.ips) ? (dev.ips as unknown[]).filter(isObj)[0] : undefined;
      d.clients.push({
        mac: m,
        ip: first ? ip(first.ip) : null,
        hostname: first ? s(first.name) : null,
        seenOnKey: null,
        seenOnPort: null,
        wireless: false,
      });
    }
  }
  const clients = list(top, 'clients').map((c) => {
    const addr = s(c.ip);
    const extra = addr ? names.get(addr) : undefined;
    return {
      ip: addr ? ip(addr) : null,
      mac: extra?.mac ?? null,
      name: s(c.name) ?? extra?.name ?? null,
      queries: n(c.count) ?? 0,
      blocked: addr ? (blockedBy.get(addr) ?? 0) : null,
    };
  });
  const q = isObj(summary) && isObj(summary.queries) ? summary.queries : {};
  d.dns = { total: n(q.total), blocked: n(q.blocked), clients };
}

function parseAdguard(b: IntegrationBundle, d: IntegrationData) {
  const stats = json(b, 'stats', d, true);
  const clients = json(b, 'clients', d);
  if (!isObj(stats)) throw new IntegrationParseError('"stats" isn\'t AdGuard Home statistics');
  d.source.product = 'AdGuard Home';
  const names = new Map<string, { name: string; mac: string | null }>();
  if (isObj(clients)) {
    for (const c of Array.isArray(clients.clients) ? (clients.clients as unknown[]).filter(isObj) : []) {
      const ids = Array.isArray(c.ids) ? (c.ids as unknown[]).map(String) : [];
      const m = ids.map((x) => normalizeMac(x)).find(Boolean) ?? null;
      for (const x of ids) if (ip(x)) names.set(ip(x)!, { name: s(c.name) ?? x, mac: m });
    }
    for (const c of Array.isArray(clients.auto_clients)
      ? (clients.auto_clients as unknown[]).filter(isObj)
      : [])
      if (ip(c.ip) && !names.has(ip(c.ip)!)) names.set(ip(c.ip)!, { name: s(c.name) ?? '', mac: null });
  }
  const top = Array.isArray(stats.top_clients) ? (stats.top_clients as unknown[]).filter(isObj) : [];
  const rows = top.flatMap((o) =>
    Object.entries(o).map(([addr, count]) => {
      const x = names.get(ip(addr) ?? addr);
      return {
        ip: ip(addr),
        mac: x?.mac ?? null,
        name: x?.name || null,
        queries: n(count) ?? 0,
        blocked: null,
      };
    }),
  );
  d.dns = { total: n(stats.num_dns_queries), blocked: n(stats.num_blocked_filtering), clients: rows };
}

// =============================================================================== NUT

function upsFromVars(name: string, v: Record<string, string>): IntegrationData['ups'][number] {
  const num = (k: string) => n(v[k]);
  return {
    name,
    status: v['ups.status'] ?? 'unknown',
    chargePct: num('battery.charge'),
    runtimeSec: num('battery.runtime'),
    loadPct: num('ups.load'),
    model: v['ups.model'] ?? v['device.model'] ?? null,
    vendor: v['ups.mfr'] ?? v['device.mfr'] ?? null,
    serial: v['ups.serial'] ?? v['device.serial'] ?? null,
    inputVoltage: num('input.voltage'),
  };
}

function parseNut(b: IntegrationBundle, d: IntegrationData) {
  const t = b.ups?.trim();
  if (!t) throw new IntegrationParseError('"ups" is missing');
  d.source.product = 'NUT';
  if (t.startsWith('{')) {
    const o = JSON.parse(t) as J;
    for (const [name, vars] of Object.entries(o)) {
      if (!isObj(vars)) continue;
      const flat: Record<string, string> = {};
      for (const [k, x] of Object.entries(vars)) flat[k] = String(x);
      d.ups.push(upsFromVars(name, flat));
    }
  } else {
    // upsc output for one UPS, or several, each under a "[name]" line.
    let name: string | null = null;
    let vars: Record<string, string> = {};
    const flush = () => {
      if (!vars['ups.status']) return;
      d.ups.push(upsFromVars(name ?? vars['ups.model'] ?? vars['device.model'] ?? 'ups', vars));
    };
    for (const line of t.split(/\r?\n/)) {
      const sec = /^\[([^\]]+)\]$/.exec(line.trim());
      if (sec) {
        flush();
        name = sec[1]!.trim();
        vars = {};
        continue;
      }
      const m = /^([a-z0-9_.]+):\s*(.*)$/i.exec(line.trim());
      if (m) vars[m[1]!] = m[2]!.trim();
    }
    flush();
    if (!d.ups.length) throw new IntegrationParseError('"ups" has no ups.status (expected upsc output)');
  }
}

// =============================================================================== Uptime Kuma

function parseLabels(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) out[m[1]!] = m[2]!.replace(/\\(.)/g, '$1');
  return out;
}

function parseKuma(b: IntegrationBundle, d: IntegrationData) {
  const t = b.metrics;
  if (!t?.trim()) throw new IntegrationParseError('"metrics" is missing');
  d.source.product = 'Uptime Kuma';
  const mons = new Map<string, IntegrationData['monitors'][number]>();
  const STATUS = ['down', 'up', 'pending', 'maintenance'] as const;
  for (const line of t.split(/\r?\n/)) {
    const m = /^(monitor_[a-z_]+)\{(.*)\}\s+(-?[\d.eE+]+|NaN)\s*$/.exec(line.trim());
    if (!m) continue;
    const [, metric, labels, val] = m;
    const l = parseLabels(labels!);
    const name = l.monitor_name;
    if (!name) continue;
    const url =
      l.monitor_url && l.monitor_url !== 'null' && l.monitor_url !== 'https://' ? l.monitor_url : '';
    const host = l.monitor_hostname && l.monitor_hostname !== 'null' ? l.monitor_hostname : '';
    const port = l.monitor_port && l.monitor_port !== 'null' ? `:${l.monitor_port}` : '';
    const cur = mons.get(name) ?? {
      name,
      type: l.monitor_type ?? '',
      target: url || (host ? `${host}${port}` : ''),
      status: 'pending' as const,
      rttMs: null,
      certDays: null,
    };
    const v = Number(val);
    if (metric === 'monitor_status') cur.status = STATUS[v] ?? 'pending';
    else if (metric === 'monitor_response_time') cur.rttMs = Number.isFinite(v) && v >= 0 ? v : null;
    else if (metric === 'monitor_cert_days_remaining') cur.certDays = Number.isFinite(v) ? v : null;
    mons.set(name, cur);
  }
  if (!mons.size)
    throw new IntegrationParseError('No monitor_status metrics found (is it Uptime Kuma /metrics?)');
  d.monitors.push(...mons.values());
}
