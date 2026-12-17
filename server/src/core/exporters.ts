/**
 * Built-in exporters and config generators, registered the way an extension would register its
 * own. Each one turns the site's plan into files; Connect › Import / Export previews them first.
 */
import { asc, eq } from 'drizzle-orm';
import {
  CSV_DEVICE_FIELDS,
  DEVICE_TYPE_LABELS,
  MAP_VIEW_LABELS,
  MAP_VIEWS,
  genAnsible,
  genDnsmasq,
  genHosts,
  genMarkdown,
  genMikrotik,
  genNetbox,
  genOpenwrt,
  genOpnsense,
  genPihole,
  slug,
  toCsv,
  toMermaid,
  type ExporterOption,
  type GeneratedFile,
  type GeneratorOptions,
  type MapView,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { buildExportPlan } from './exportplan.js';
import { buildMapGraph } from './mapgraph.js';
import { serverRegistries, type Exporter } from './registry.js';
import { loadSnapshot } from './snapshot.js';

const domainOpt: ExporterOption = {
  key: 'domain',
  label: 'Local domain',
  kind: 'text',
  default: '',
  help: 'Blank uses the site\'s domain (Settings › Sites), else "lan".',
};
const leaseOpt: ExporterOption = { key: 'leaseTime', label: 'Lease time', kind: 'text', default: '12h' };

const planFor = (db: Db, siteId: string, options: GeneratorOptions) =>
  buildExportPlan(
    db,
    loadSnapshot(db, siteId),
    typeof options.domain === 'string' ? options.domain.trim() : undefined,
  );

function devicesCsv(db: Db, siteId: string): GeneratedFile[] {
  const plan = buildExportPlan(db, loadSnapshot(db, siteId));
  const rows = plan.hosts.map((h) => {
    const ip = h.ips.find((i) => i.kind !== 'dynamic') ?? h.ips[0];
    const values: Record<(typeof CSV_DEVICE_FIELDS)[number]['key'], string | number | null> = {
      name: h.name,
      type: DEVICE_TYPE_LABELS[h.type],
      status: h.status,
      vendor: h.vendor,
      model: h.model,
      serial: h.serial,
      hostname: h.hostname,
      mac: h.macs[0] ?? null,
      ip: ip?.address ?? null,
      os: h.os,
      firmware: h.firmware,
      room: h.room,
      rack: h.rack,
      rackU: h.rackU,
      purchaseDate: null,
      price: null,
      warrantyUntil: null,
      tags: h.tags.join('; '),
      notes: h.notes,
    };
    return values;
  });
  // Dates and prices aren't in the export plan (it's for configs); read them here.
  const extra = new Map(
    db
      .select({
        id: s.devices.id,
        purchaseDate: s.devices.purchaseDate,
        price: s.devices.purchasePriceCents,
        warranty: s.devices.warrantyUntil,
      })
      .from(s.devices)
      .where(eq(s.devices.siteId, siteId))
      .all()
      .map((d) => [d.id, d]),
  );
  for (const [i, r] of rows.entries()) {
    const d = extra.get(plan.hosts[i]!.id);
    if (!d) continue;
    r.purchaseDate = d.purchaseDate;
    r.price = d.price != null ? (d.price / 100).toFixed(2) : null;
    r.warrantyUntil = d.warranty;
  }
  return [
    {
      name: `${slug(plan.site)}-devices.csv`,
      mime: 'text/csv',
      content: toCsv([
        CSV_DEVICE_FIELDS.map((f) => f.label),
        ...rows.map((r) => CSV_DEVICE_FIELDS.map((f) => r[f.key])),
      ]),
    },
  ];
}

export const BUILTIN_EXPORTERS: Exporter[] = [
  {
    id: 'markdown',
    label: 'Markdown documentation',
    description:
      'VLANs, subnets, devices, addresses, services, Wi-Fi, firewall policy and racks as one Markdown file.',
    category: 'docs',
    options: [{ key: 'wiki', label: 'Include wiki pages', kind: 'boolean', default: true }],
    run: ({ db, siteId, options }) => {
      const wiki =
        options.wiki === false
          ? []
          : db
              .select({ title: s.wikiPages.title, slug: s.wikiPages.slug, body: s.wikiPages.body })
              .from(s.wikiPages)
              .where(eq(s.wikiPages.siteId, siteId))
              .orderBy(asc(s.wikiPages.title))
              .all();
      return genMarkdown(planFor(db, siteId, options), { wiki });
    },
  },
  {
    id: 'devices-csv',
    label: 'Devices (CSV)',
    description: 'One row per device. The columns match the CSV import, so it round-trips.',
    category: 'inventory',
    options: [],
    run: ({ db, siteId }) => devicesCsv(db, siteId),
  },
  {
    id: 'ansible',
    label: 'Ansible inventory',
    description: 'Hosts with a fixed address, grouped by type, VLAN, room and tag.',
    category: 'inventory',
    options: [
      {
        key: 'format',
        label: 'Format',
        kind: 'select',
        default: 'yaml',
        choices: [
          { value: 'yaml', label: 'YAML' },
          { value: 'ini', label: 'INI' },
        ],
      },
      domainOpt,
    ],
    run: ({ db, siteId, options }) => genAnsible(planFor(db, siteId, options), options),
  },
  {
    id: 'netbox',
    label: 'NetBox import',
    description:
      'CSV files for NetBox bulk import: sites, manufacturers, roles, types, racks, devices, interfaces, VLANs, prefixes, IPs and cables.',
    category: 'inventory',
    options: [
      {
        key: 'site',
        label: 'NetBox site name',
        kind: 'text',
        default: '',
        help: 'Blank uses the site name here.',
      },
    ],
    run: ({ db, siteId, options }) => genNetbox(planFor(db, siteId, options), options),
  },
  {
    id: 'mermaid',
    label: 'Mermaid diagram',
    description:
      'The network map as a Mermaid flowchart. For draw.io, export from the Map, which keeps your layout.',
    category: 'diagram',
    options: [
      {
        key: 'view',
        label: 'View',
        kind: 'select',
        default: 'topdown',
        choices: MAP_VIEWS.map((v) => ({ value: v, label: MAP_VIEW_LABELS[v] })),
      },
    ],
    run: ({ db, siteId, options }) => {
      const view = (MAP_VIEWS as readonly string[]).includes(String(options.view))
        ? (options.view as MapView)
        : 'topdown';
      const snap = loadSnapshot(db, siteId);
      const name =
        db.select({ name: s.sites.name }).from(s.sites).where(eq(s.sites.id, siteId)).get()?.name ?? 'site';
      return [
        {
          name: `${slug(name)}-${view}.mmd`,
          mime: 'text/plain',
          content: toMermaid(buildMapGraph(snap, view)),
        },
      ];
    },
  },
  {
    id: 'dnsmasq',
    label: 'dnsmasq',
    description: 'DHCP scopes per VLAN, reservations and local DNS records.',
    category: 'dns-dhcp',
    options: [domainOpt, leaseOpt],
    run: ({ db, siteId, options }) => genDnsmasq(planFor(db, siteId, options), options),
  },
  {
    id: 'pihole',
    label: 'Pi-hole',
    description: 'Local DNS records and static DHCP leases.',
    category: 'dns-dhcp',
    options: [
      {
        key: 'version',
        label: 'Pi-hole version',
        kind: 'select',
        default: '6',
        choices: [
          { value: '6', label: 'v6 (pihole.toml)' },
          { value: '5', label: 'v5 (custom.list)' },
        ],
      },
      domainOpt,
    ],
    run: ({ db, siteId, options }) => genPihole(planFor(db, siteId, options), options),
  },
  {
    id: 'hosts',
    label: 'hosts file',
    description: 'Every fixed address with its name, for /etc/hosts.',
    category: 'dns-dhcp',
    options: [domainOpt],
    run: ({ db, siteId, options }) => genHosts(planFor(db, siteId, options)),
  },
  {
    id: 'mikrotik',
    label: 'MikroTik RouterOS',
    description:
      'VLAN interfaces, addresses, DHCP servers and leases, static DNS and firewall rules as a .rsc script.',
    category: 'router',
    options: [{ key: 'bridge', label: 'Bridge', kind: 'text', default: 'bridge' }, leaseOpt, domainOpt],
    run: ({ db, siteId, options }) => genMikrotik(planFor(db, siteId, options), options),
  },
  {
    id: 'openwrt',
    label: 'OpenWrt (UCI)',
    description: 'network, dhcp and firewall config sections for the plan’s VLANs.',
    category: 'router',
    options: [
      { key: 'device', label: 'Bridge device', kind: 'text', default: 'br-lan' },
      leaseOpt,
      domainOpt,
    ],
    run: ({ db, siteId, options }) => genOpenwrt(planFor(db, siteId, options), options),
  },
  {
    id: 'opnsense',
    label: 'OPNsense / pfSense',
    description:
      'config.xml sections: VLANs, interfaces, DHCP static maps, host overrides and firewall rules.',
    category: 'router',
    options: [
      {
        key: 'variant',
        label: 'Firewall',
        kind: 'select',
        default: 'opnsense',
        choices: [
          { value: 'opnsense', label: 'OPNsense' },
          { value: 'pfsense', label: 'pfSense' },
        ],
      },
      {
        key: 'parent',
        label: 'Parent interface',
        kind: 'text',
        default: 'igb1',
        help: 'The trunk port the VLANs ride on.',
      },
      domainOpt,
    ],
    run: ({ db, siteId, options }) => genOpnsense(planFor(db, siteId, options), options),
  },
];

BUILTIN_EXPORTERS.forEach((e, i) => serverRegistries.exporters.register({ ...e, order: i }));
