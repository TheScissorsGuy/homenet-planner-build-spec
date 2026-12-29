/**
 * The Network Sheet: the whole network on one page. Panels for the internet connection, core
 * services, Wi-Fi and remote access across the top, then a card per VLAN with its addressing and
 * every device on it (address, model, services). It's documentation rather than topology (the Map
 * shows how things are wired), so it reads well printed on the wall of the network closet.
 *
 * Pure: the server gathers the input from a site snapshot, `buildNetworkSheet` groups it, and
 * `networkSheetSvg` lays it out as a self-contained SVG for the screen, PNG and the print presets.
 * No secrets: Wi-Fi passwords, credential references and account numbers are never part of it.
 */
import { DEVICE_TYPE_LABELS, type DeviceType } from './enums.js';

// ---------- input ----------

export interface SheetInputDevice {
  id: string;
  name: string;
  type: DeviceType;
  status: string;
  vendor: string | null;
  model: string | null;
  hostname: string | null;
}

export interface SheetInputVlan {
  id: string;
  vid: number;
  name: string;
  color: string | null;
  purpose: string | null;
  /** 'allow' | 'deny' | anything else the policy page uses ("limited"). */
  internet: string;
}

export interface SheetInputSubnet {
  id: string;
  vlanId: string | null;
  cidr: string;
  gateway: string | null;
  domain: string | null;
  dhcpRanges: Array<{ start: string; end: string }>;
}

export interface NetworkSheetInput {
  siteName: string;
  /** The site's local DNS domain ("lan", "home.arpa"). */
  domain: string | null;
  generatedAt: string;
  devices: SheetInputDevice[];
  vlans: SheetInputVlan[];
  subnets: SheetInputSubnet[];
  ips: Array<{ deviceId: string | null; subnetId: string | null; address: string; kind: string }>;
  /** A device's own VLAN when it has no address: its interface's native VLAN, or the switch port's. */
  portVlan: Array<{ deviceId: string; vlanId: string }>;
  services: Array<{ id: string; name: string; hostDeviceId: string | null; parentServiceId: string | null }>;
  ssids: Array<{
    name: string;
    security: string;
    vlanId: string | null;
    hidden: boolean;
    isolation: boolean;
  }>;
  isp: {
    name: string;
    plan: string | null;
    downMbps: number | null;
    upMbps: number | null;
    phone: string | null;
  } | null;
  core: Array<{ role: string; providers: string[] }>;
  vpn: Array<{ name: string; endpoint: string | null; cidr: string; peers: number }>;
  exposures: Array<{ label: string; target: string }>;
}

export interface SheetOptions {
  /** Include planned devices (drawn dashed). Default true. */
  planned?: boolean;
  /** List each device's services. Default true. */
  services?: boolean;
}

// ---------- output ----------

export interface SheetDevice {
  id: string;
  name: string;
  typeLabel: string;
  address: string | null;
  /** Model or hostname, whichever says more. */
  detail: string | null;
  services: string[];
  planned: boolean;
}

export interface SheetGroup {
  /** null for the devices without a VLAN. */
  vlanId: string | null;
  title: string;
  color: string;
  lines: string[];
  devices: SheetDevice[];
}

export interface SheetPanel {
  title: string;
  lines: string[];
}

export interface NetworkSheet {
  title: string;
  subtitle: string;
  panels: SheetPanel[];
  groups: SheetGroup[];
  counts: { devices: number; vlans: number; services: number };
}

/** Devices that are part of the cabling, not the network: left off the sheet. */
const PASSIVE: ReadonlySet<DeviceType> = new Set(['patch_panel', 'wall_plate', 'keystone']);

/** Device order inside a card: infrastructure first, then servers, then everything else. */
const TYPE_RANK: Partial<Record<DeviceType, number>> = {
  modem: 0,
  ont: 0,
  router: 1,
  firewall: 1,
  switch: 2,
  access_point: 3,
  hypervisor: 4,
  server: 4,
  nas: 4,
  nvr: 5,
  iot_hub: 5,
};

export const SHEET_PALETTE = [
  '#3b82f6',
  '#22c55e',
  '#f59e0b',
  '#a855f7',
  '#ef4444',
  '#14b8a6',
  '#ec4899',
  '#84cc16',
];
const NO_VLAN_COLOR = '#94a3b8';

const ipNum = (a: string): number => {
  const p = a.split('.').map(Number);
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n < 256)
    ? ((p[0]! << 24) >>> 0) + (p[1]! << 16) + (p[2]! << 8) + p[3]!
    : Number.MAX_SAFE_INTEGER;
};

function internetLine(v: string): string {
  if (v === 'allow') return 'Internet: allowed';
  if (v === 'deny') return 'Internet: blocked';
  return `Internet: ${v}`;
}

export function buildNetworkSheet(input: NetworkSheetInput, opts: SheetOptions = {}): NetworkSheet {
  const showPlanned = opts.planned ?? true;
  const showServices = opts.services ?? true;
  const subnet = new Map(input.subnets.map((s) => [s.id, s]));
  const vlanById = new Map(input.vlans.map((v) => [v.id, v]));

  const devices = input.devices.filter(
    (d) => !PASSIVE.has(d.type) && (d.status === 'active' || (showPlanned && d.status === 'planned')),
  );

  // Services by the device they ultimately run on (a container in a VM on a host → that host).
  const svc = new Map(input.services.map((s) => [s.id, s]));
  const hostOf = (id: string, seen = new Set<string>()): string | null => {
    const s = svc.get(id);
    if (!s || seen.has(id)) return null;
    if (s.hostDeviceId) return s.hostDeviceId;
    seen.add(id);
    return s.parentServiceId ? hostOf(s.parentServiceId, seen) : null;
  };
  const servicesByDevice = new Map<string, string[]>();
  for (const s of input.services) {
    const host = hostOf(s.id);
    if (!host) continue;
    const list = servicesByDevice.get(host) ?? [];
    list.push(s.name);
    servicesByDevice.set(host, list);
  }

  // Each device's address and VLAN: its first static (else any) address, and that subnet's VLAN.
  const ipsByDevice = new Map<string, NetworkSheetInput['ips']>();
  for (const ip of input.ips) {
    if (!ip.deviceId) continue;
    const list = ipsByDevice.get(ip.deviceId) ?? [];
    list.push(ip);
    ipsByDevice.set(ip.deviceId, list);
  }
  const portVlan = new Map(input.portVlan.map((p) => [p.deviceId, p.vlanId]));

  const byGroup = new Map<string | null, SheetDevice[]>();
  for (const d of devices) {
    const ips = [...(ipsByDevice.get(d.id) ?? [])].sort(
      (a, b) =>
        Number(b.kind === 'static') - Number(a.kind === 'static') || ipNum(a.address) - ipNum(b.address),
    );
    const primary = ips.find((ip) => !ip.address.includes(':')) ?? ips[0];
    const sub = primary?.subnetId ? subnet.get(primary.subnetId) : undefined;
    const vlanId = sub?.vlanId ?? portVlan.get(d.id) ?? null;
    const group = vlanId && vlanById.has(vlanId) ? vlanId : null;
    // "Home Assistant" + "Home Assistant Green" reads as just the model.
    const model =
      d.vendor && d.model?.toLowerCase().startsWith(d.vendor.toLowerCase())
        ? d.model
        : [d.vendor, d.model].filter(Boolean).join(' ') || null;
    const entry: SheetDevice = {
      id: d.id,
      name: d.name,
      typeLabel: DEVICE_TYPE_LABELS[d.type] ?? d.type,
      address: primary?.address ?? null,
      detail: model ?? d.hostname,
      services: showServices
        ? [...(servicesByDevice.get(d.id) ?? [])].sort((a, b) => a.localeCompare(b))
        : [],
      planned: d.status === 'planned',
    };
    const list = byGroup.get(group) ?? [];
    list.push(entry);
    byGroup.set(group, list);
  }

  const rank = new Map(devices.map((d) => [d.id, TYPE_RANK[d.type] ?? 9]));
  const sortDevices = (list: SheetDevice[]) =>
    list.sort(
      (a, b) =>
        rank.get(a.id)! - rank.get(b.id)! ||
        ipNum(a.address ?? '') - ipNum(b.address ?? '') ||
        a.name.localeCompare(b.name),
    );

  const ssidsByVlan = new Map<string, string[]>();
  for (const s of input.ssids) {
    if (!s.vlanId) continue;
    const list = ssidsByVlan.get(s.vlanId) ?? [];
    list.push(s.name);
    ssidsByVlan.set(s.vlanId, list);
  }

  const groups: SheetGroup[] = [...input.vlans]
    .sort((a, b) => a.vid - b.vid)
    .map((v, i) => {
      const subs = input.subnets.filter((s) => s.vlanId === v.id && !s.cidr.includes(':'));
      const lines: string[] = [];
      for (const s of subs) {
        lines.push([s.cidr, s.gateway ? `gateway ${s.gateway}` : null].filter(Boolean).join(' · '));
        for (const r of s.dhcpRanges) lines.push(`DHCP ${r.start} – ${r.end}`);
      }
      const v6 = input.subnets.filter((s) => s.vlanId === v.id && s.cidr.includes(':')).map((s) => s.cidr);
      if (v6.length) lines.push(v6.join(', '));
      lines.push(internetLine(v.internet));
      const ssids = ssidsByVlan.get(v.id);
      if (ssids?.length) lines.push(`Wi-Fi: ${ssids.join(', ')}`);
      if (v.purpose) lines.push(v.purpose);
      return {
        vlanId: v.id,
        title: `VLAN ${v.vid} · ${v.name}`,
        color: v.color ?? SHEET_PALETTE[i % SHEET_PALETTE.length]!,
        lines,
        devices: sortDevices(byGroup.get(v.id) ?? []),
      };
    });
  const loose = byGroup.get(null);
  if (loose?.length)
    groups.push({
      vlanId: null,
      title: 'Not on a VLAN',
      color: NO_VLAN_COLOR,
      lines: ['No LAN address: mesh radios, the WAN side, or not set yet'],
      devices: sortDevices(loose),
    });

  const panels: SheetPanel[] = [];
  const isp = input.isp;
  panels.push({
    title: 'Internet',
    lines: isp
      ? [
          isp.name,
          isp.plan,
          isp.downMbps || isp.upMbps ? `${isp.downMbps ?? '?'} ↓ / ${isp.upMbps ?? '?'} ↑ Mbps` : null,
          isp.phone ? `Support: ${isp.phone}` : null,
        ].filter((l): l is string => !!l)
      : ['No ISP contact recorded'],
  });
  panels.push({
    title: 'Core services',
    lines: input.core.length
      ? input.core.map((c) => `${c.role}: ${c.providers.join(', ') || 'not set'}`)
      : ['None recorded'],
  });
  panels.push({
    title: 'Wi-Fi',
    lines: input.ssids.length
      ? input.ssids.map((s) => {
          const v = s.vlanId ? vlanById.get(s.vlanId) : undefined;
          const extra = [
            s.security.toUpperCase().replace(/_/g, '/'),
            s.hidden ? 'hidden' : null,
            s.isolation ? 'isolated' : null,
          ]
            .filter(Boolean)
            .join(', ');
          return `${s.name} → ${v ? `VLAN ${v.vid}` : 'untagged'} (${extra})`;
        })
      : ['No Wi-Fi networks'],
  });
  const remote: string[] = [];
  for (const t of input.vpn)
    remote.push(
      `VPN ${t.name}: ${t.cidr}, ${t.peers} peer${t.peers === 1 ? '' : 's'}${t.endpoint ? ` via ${t.endpoint}` : ''}`,
    );
  for (const e of input.exposures) remote.push(`Open: ${e.label} → ${e.target}`);
  panels.push({ title: 'Remote access', lines: remote.length ? remote : ['Nothing open to the internet'] });

  const shown = groups.reduce((n, g) => n + g.devices.length, 0);
  const serviceCount = groups.reduce((n, g) => n + g.devices.reduce((m, d) => m + d.services.length, 0), 0);
  return {
    title: `${input.siteName}: network`,
    subtitle: [input.domain ? `Domain ${input.domain}` : null, `Updated ${input.generatedAt.slice(0, 10)}`]
      .filter(Boolean)
      .join(' · '),
    panels,
    groups,
    counts: { devices: shown, vlans: input.vlans.length, services: serviceCount },
  };
}

// ---------- layout ----------

export interface SheetSvgOptions {
  theme?: 'light' | 'dark';
  /** Overall width in px; the height follows the content. */
  width?: number;
}

const xml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Cut text to roughly fit a width, using an average glyph width for the font size. */
export function clipText(text: string, width: number, fontSize: number): string {
  const max = Math.max(1, Math.floor(width / (fontSize * 0.56)));
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

const PAD = 14;
const LINE = 15;
const DEVICE_H = 34;
const DEVICE_H_SHORT = 20;

const cardHeight = (g: SheetGroup) =>
  44 +
  g.lines.length * LINE +
  8 +
  g.devices.reduce((h, d) => h + (d.detail || d.services.length ? DEVICE_H : DEVICE_H_SHORT), 0) +
  (g.devices.length ? 0 : LINE) +
  PAD;

/** Place cards in columns, each into the currently shortest one, keeping the order readable. */
export function packColumns(
  heights: number[],
  columns: number,
  gap: number,
): Array<{ col: number; y: number }> {
  const bottoms = Array.from({ length: columns }, () => 0);
  return heights.map((h) => {
    let col = 0;
    for (let c = 1; c < columns; c++) if (bottoms[c]! < bottoms[col]!) col = c;
    const y = bottoms[col]!;
    bottoms[col] = y + h + gap;
    return { col, y };
  });
}

export function networkSheetSvg(sheet: NetworkSheet, opts: SheetSvgOptions = {}): string {
  const dark = opts.theme === 'dark';
  const C = dark
    ? { bg: '#0b0f17', panel: '#111827', fg: '#e5e9f0', muted: '#8b95a7', border: '#263044', soft: '#1a2232' }
    : {
        bg: '#ffffff',
        panel: '#ffffff',
        fg: '#111827',
        muted: '#5b6577',
        border: '#d1d5db',
        soft: '#f3f4f6',
      };
  const W = opts.width ?? 1600;
  const M = 32;
  const GAP = 16;
  const inner = W - 2 * M;
  const out: string[] = [];

  // Header
  let y = M;
  out.push(
    `<text x="${M}" y="${y + 24}" font-size="26" font-weight="700" fill="${C.fg}">${xml(sheet.title)}</text>`,
    `<text x="${M}" y="${y + 46}" font-size="13" fill="${C.muted}">${xml(
      `${sheet.subtitle} · ${sheet.counts.devices} devices · ${sheet.counts.vlans} VLANs · ${sheet.counts.services} services`,
    )}</text>`,
  );
  y += 66;

  // Info panels in one row
  const pw = (inner - GAP * (sheet.panels.length - 1)) / Math.max(1, sheet.panels.length);
  const ph = 40 + Math.max(1, ...sheet.panels.map((p) => p.lines.length)) * LINE + 8;
  sheet.panels.forEach((p, i) => {
    const x = M + i * (pw + GAP);
    out.push(
      `<rect x="${x}" y="${y}" width="${pw}" height="${ph}" rx="8" fill="${C.soft}" stroke="${C.border}"/>`,
      `<text x="${x + PAD}" y="${y + 24}" font-size="14" font-weight="700" fill="${C.fg}">${xml(p.title)}</text>`,
      ...p.lines.map(
        (l, j) =>
          `<text x="${x + PAD}" y="${y + 44 + j * LINE}" font-size="12" fill="${C.fg}">${xml(clipText(l, pw - 2 * PAD, 12))}</text>`,
      ),
    );
  });
  y += ph + GAP + 4;

  // VLAN cards
  const cols = Math.max(1, Math.min(sheet.groups.length, Math.floor((inner + GAP) / (320 + GAP))));
  const cw = (inner - GAP * (cols - 1)) / cols;
  const heights = sheet.groups.map(cardHeight);
  const spots = packColumns(heights, cols, GAP);
  let bottom = y;
  sheet.groups.forEach((g, i) => {
    const x = M + spots[i]!.col * (cw + GAP);
    const top = y + spots[i]!.y;
    const h = heights[i]!;
    bottom = Math.max(bottom, top + h);
    out.push(
      `<g>`,
      `<rect x="${x}" y="${top}" width="${cw}" height="${h}" rx="8" fill="${C.panel}" stroke="${g.color}" stroke-width="1.5"/>`,
      `<rect x="${x}" y="${top}" width="${cw}" height="34" rx="8" fill="${g.color}"/>`,
      `<rect x="${x}" y="${top + 26}" width="${cw}" height="8" fill="${g.color}"/>`,
      `<text x="${x + PAD}" y="${top + 22}" font-size="15" font-weight="700" fill="#ffffff">${xml(clipText(g.title, cw - 70, 15))}</text>`,
      `<text x="${x + cw - PAD}" y="${top + 22}" font-size="12" text-anchor="end" fill="#ffffff">${g.devices.length}</text>`,
    );
    let ly = top + 34 + 18;
    for (const l of g.lines) {
      out.push(
        `<text x="${x + PAD}" y="${ly}" font-size="11.5" fill="${C.muted}">${xml(clipText(l, cw - 2 * PAD, 11.5))}</text>`,
      );
      ly += LINE;
    }
    ly += 4;
    out.push(
      `<line x1="${x + PAD}" y1="${ly - 8}" x2="${x + cw - PAD}" y2="${ly - 8}" stroke="${C.border}"/>`,
    );
    if (!g.devices.length)
      out.push(
        `<text x="${x + PAD}" y="${ly + 8}" font-size="11.5" font-style="italic" fill="${C.muted}">No devices</text>`,
      );
    for (const d of g.devices) {
      const addrW = d.address ? Math.min(130, d.address.length * 7 + 8) : 0;
      const dash = d.planned ? ' stroke-dasharray="3 2"' : '';
      out.push(
        `<rect x="${x + PAD}" y="${ly}" width="6" height="6" rx="1" fill="${d.planned ? 'none' : g.color}" stroke="${g.color}"${dash} transform="translate(0 4)"/>`,
        `<text x="${x + PAD + 12}" y="${ly + 11}" font-size="12.5" font-weight="600" fill="${C.fg}">${xml(
          clipText(`${d.name}${d.planned ? ' (planned)' : ''}`, cw - 2 * PAD - 12 - addrW, 12.5),
        )}</text>`,
      );
      if (d.address)
        out.push(
          `<text x="${x + cw - PAD}" y="${ly + 11}" font-size="12" text-anchor="end" font-family="DejaVu Sans Mono, Menlo, Consolas, monospace" fill="${C.fg}">${xml(d.address)}</text>`,
        );
      const second = [d.typeLabel, d.detail, d.services.length ? d.services.join(', ') : null]
        .filter(Boolean)
        .join(' · ');
      if (d.detail || d.services.length) {
        out.push(
          `<text x="${x + PAD + 12}" y="${ly + 25}" font-size="10.5" fill="${C.muted}">${xml(clipText(second, cw - 2 * PAD - 12, 10.5))}</text>`,
        );
        ly += DEVICE_H;
      } else ly += DEVICE_H_SHORT;
    }
    out.push(`</g>`);
  });

  // Legend
  const ly = bottom + GAP + 10;
  out.push(
    `<rect x="${M}" y="${ly - 9}" width="8" height="8" rx="1" fill="${C.muted}"/>`,
    `<text x="${M + 14}" y="${ly}" font-size="11" fill="${C.muted}">In use</text>`,
    `<rect x="${M + 70}" y="${ly - 9}" width="8" height="8" rx="1" fill="none" stroke="${C.muted}" stroke-dasharray="3 2"/>`,
    `<text x="${M + 84}" y="${ly}" font-size="11" fill="${C.muted}">Planned</text>`,
    `<text x="${M + inner}" y="${ly}" font-size="11" text-anchor="end" fill="${C.muted}">HomeNet Planner · no passwords on this sheet</text>`,
  );
  const H = Math.ceil(ly + M);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter, DejaVu Sans, Segoe UI, Helvetica, Arial, sans-serif">`,
    `<title>${xml(sheet.title)}</title>`,
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`,
    ...out,
    `</svg>`,
    '',
  ].join('\n');
}
