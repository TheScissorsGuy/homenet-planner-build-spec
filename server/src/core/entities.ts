/**
 * Entity registry: maps an entity type name to its table plus how to label it, index it for
 * search, find its site, and link to it in the UI. mutate(), audit, search and (later) branches
 * and the timeline all work off this one table, so adding an entity is one entry here.
 */
import { eq } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { DEVICE_TYPE_LABELS, categoryLabel, type DeviceType } from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { DbTx } from './mutate.js';

export type Row = Record<string, unknown>;

export interface EntityDef {
  table: SQLiteTable;
  /** Primary-key property name. Defaults to "id" (a UUIDv7 the app assigns). */
  idKey?: string;
  label: (row: Row) => string;
  /** Resolve the owning site (for audit filtering) when the row has no siteId column. */
  siteOf?: (row: Row, tx: DbTx) => string | null;
  /** Full-text search document, or omit to keep the entity out of search. */
  search?: (row: Row) => { title: string; body: string };
  url?: (row: Row) => string;
}

const str = (v: unknown): string => (v == null ? '' : Array.isArray(v) ? v.join(' ') : String(v));
const join = (...parts: unknown[]): string => parts.map(str).filter(Boolean).join(' · ');

function deviceSite(tx: DbTx, deviceId: unknown): string | null {
  if (typeof deviceId !== 'string') return null;
  const d = tx.select({ siteId: s.devices.siteId }).from(s.devices).where(eq(s.devices.id, deviceId)).get();
  return d?.siteId ?? null;
}

function projectSite(tx: DbTx, projectId: unknown): string | null {
  if (typeof projectId !== 'string') return null;
  return (
    tx.select({ siteId: s.projects.siteId }).from(s.projects).where(eq(s.projects.id, projectId)).get()
      ?.siteId ?? null
  );
}

export const ENTITIES = {
  site: {
    table: s.sites,
    label: (r) => str(r.name),
    siteOf: (r) => str(r.id),
    search: (r) => ({ title: str(r.name), body: join('Site', r.address, r.notes) }),
    url: () => `/settings/sites`,
  },
  floor: { table: s.floors, label: (r) => str(r.name), url: () => `/settings/sites` },
  room: {
    table: s.rooms,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Room', r.kind, r.notes) }),
    url: () => `/settings/sites`,
  },
  rack: {
    table: s.racks,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Rack', `${str(r.uHeight)}U`, r.notes) }),
    url: () => `/build/racks`,
  },
  device: {
    table: s.devices,
    label: (r) => str(r.name),
    search: (r) => ({
      title: str(r.name),
      body: join(
        DEVICE_TYPE_LABELS[r.type as DeviceType] ?? r.type,
        r.vendor,
        r.model,
        r.hostname,
        r.serial,
        r.macs,
        r.tags,
        r.status,
        r.notes,
      ),
    }),
    url: (r) => `/inventory/devices/${str(r.id)}`,
  },
  interface: {
    table: s.interfaces,
    label: (r) => str(r.name),
    siteOf: (r, tx) => deviceSite(tx, r.deviceId),
    url: (r) => `/inventory/devices/${str(r.deviceId)}`,
  },
  link: {
    table: s.links,
    label: (r) => str(r.label) || `link ${str(r.id).slice(-6)}`,
    url: () => `/inventory/cabling`,
  },
  service: {
    table: s.services,
    label: (r) => str(r.name),
    search: (r) => ({
      title: str(r.name),
      body: join(r.kind, r.version, r.webUrl, r.exposure, r.tags, r.notes),
    }),
    url: (r) => `/inventory/services?focus=${str(r.id)}`,
  },
  iot_details: {
    table: s.iotDetails,
    idKey: 'deviceId',
    label: (r) => `IoT ${str(r.protocol)}`,
    siteOf: (r, tx) => deviceSite(tx, r.deviceId),
  },
  wan_link: {
    table: s.wanLinks,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('internet connection', r.role, r.kind, r.notes) }),
    url: (r) => `/network/backup-internet?link=${str(r.id)}`,
  },
  subscription: {
    table: s.subscriptions,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('subscription', r.category, r.paidWith, r.notes) }),
    url: (r) => `/docs/subscriptions?sub=${str(r.id)}`,
  },
  price_watch: {
    table: s.priceWatches,
    label: (r) => `Price watch: ${str(r.store)}`,
    siteOf: () => null,
    url: (r) => `/build/deals?watch=${str(r.id)}`,
  },
  offer: {
    table: s.offers,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('offer deal', r.provider, r.category, r.notes) }),
    url: (r) => `/build/deals?tab=bills&offer=${str(r.id)}`,
  },
  camera_view: {
    table: s.cameraViews,
    idKey: 'deviceId',
    label: () => 'Camera view',
    siteOf: (r, tx) => deviceSite(tx, r.deviceId),
    url: (r) => `/security/cameras?camera=${str(r.deviceId)}`,
  },
  vlan: {
    table: s.vlans,
    label: (r) => `${str(r.vid)} ${str(r.name)}`,
    search: (r) => ({ title: `VLAN ${str(r.vid)} ${str(r.name)}`, body: join(r.role, r.purpose, r.notes) }),
    url: () => `/network/vlans`,
  },
  subnet: {
    table: s.subnets,
    label: (r) => str(r.cidr),
    search: (r) => ({ title: str(r.cidr), body: join('Subnet', r.gateway, r.notes) }),
    url: (r) => `/network/ip-plan?subnet=${str(r.id)}`,
  },
  ip_assignment: {
    table: s.ipAssignments,
    label: (r) => str(r.address),
    search: (r) => ({ title: str(r.address), body: join('IP', r.dnsName, r.kind) }),
    url: (r) =>
      r.deviceId
        ? `/inventory/devices/${str(r.deviceId)}?tab=ips`
        : `/network/ip-plan${r.subnetId ? `?subnet=${str(r.subnetId)}` : ''}`,
  },
  dhcp_range: {
    table: s.dhcpRanges,
    label: (r) => `DHCP ${str(r.start)}–${str(r.end)}`,
    siteOf: (r, tx) => {
      const sub = tx
        .select({ siteId: s.subnets.siteId })
        .from(s.subnets)
        .where(eq(s.subnets.id, str(r.subnetId)))
        .get();
      return sub?.siteId ?? null;
    },
    url: () => `/network/ip-plan`,
  },
  firewall_policy: {
    table: s.firewallPolicies,
    label: (r) => `policy ${str(r.action)}`,
    url: () => `/network/vlans?tab=policy`,
  },
  policy_exception: {
    table: s.policyExceptions,
    label: (r) => `${str(r.action)} ${str(r.direction)} ${str(r.targetType)} ${str(r.target)}`,
    url: (r) => `/inventory/devices/${str(r.deviceId)}?tab=access`,
  },
  access_profile: {
    table: s.accessProfiles,
    idKey: 'deviceId',
    label: () => 'access profile',
    siteOf: (r, tx) => deviceSite(tx, r.deviceId),
    url: (r) => `/inventory/devices/${str(r.deviceId)}?tab=access`,
  },
  schedule: {
    table: s.schedules,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: 'Schedule' }),
    url: () => `/network/vlans?tab=schedules`,
  },
  ssid: {
    table: s.ssids,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Wi-Fi network (SSID)', r.security, r.notes) }),
    url: () => `/network/wifi`,
  },
  wifi_radio: {
    table: s.wifiRadios,
    label: (r) => `${str(r.band)} GHz radio`,
    url: (r) => `/network/wifi?ap=${str(r.deviceId)}`,
  },
  wifi_reading: {
    table: s.wifiReadings,
    label: (r) => `${str(r.dbm)} dBm reading`,
    url: () => `/network/wifi`,
  },
  vpn_tunnel: {
    table: s.vpnTunnels,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('WireGuard VPN tunnel', r.cidr, r.endpoint, r.notes) }),
    url: (r) => `/network/vpn?tunnel=${str(r.id)}`,
  },
  vpn_peer: {
    table: s.vpnPeers,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('VPN peer', r.kind, r.address, r.notes) }),
    url: (r) => `/network/vpn?tunnel=${str(r.tunnelId)}`,
  },
  exposure: {
    table: s.natRules,
    label: (r) =>
      `${str(r.kind).replace('_', ' ')}${r.externalPort ? ` ${str(r.externalPort)}/${str(r.protocol)}` : ''}`,
    search: (r) => ({
      title: `Exposure ${str(r.externalPort)}`.trim(),
      body: join('Internet exposure', r.kind, r.protocol, r.owner, r.reason),
    }),
    url: () => `/security/exposure`,
  },
  certificate: {
    table: s.certificates,
    label: (r) => str(r.commonName),
    search: (r) => ({ title: str(r.commonName), body: join('Certificate', r.sans, r.issuer, r.notAfter) }),
    url: () => `/security/certificates`,
  },
  firmware_record: {
    table: s.firmwareRecords,
    label: (r) => `firmware ${str(r.latest)}`.trim(),
    siteOf: (r, tx) => deviceSite(tx, r.deviceId),
    url: () => `/security/certificates?tab=firmware`,
  },
  hardening_check: {
    table: s.hardeningChecks,
    label: (r) => `check ${str(r.checkKey)}`,
    siteOf: (r, tx) => deviceSite(tx, r.deviceId),
    url: (r) => `/security/hardening?device=${str(r.deviceId)}`,
  },
  compliance_control: {
    table: s.complianceControls,
    label: (r) => `${str(r.controlKey)} ${str(r.title)}`,
    search: (r) => ({
      title: str(r.title),
      body: join('Compliance control', r.framework, r.controlKey, r.description),
    }),
    url: () => `/security/compliance`,
  },
  mac_sighting: {
    table: s.macSightings,
    label: (r) => str(r.mac),
    url: () => `/security/hardening?tab=macs`,
  },
  agent: {
    table: s.agents,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Agent', r.hostname, r.platform, r.arch, r.version) }),
    url: () => `/connect/agents`,
  },
  alert: { table: s.alerts, label: (r) => str(r.message).slice(0, 80), url: () => `/overview` },
  // Phase 15: operations. Edited on main only (/api/v1/ops), see app.ts.
  incident: {
    table: s.incidents,
    label: (r) => str(r.title),
    search: (r) => ({ title: str(r.title), body: join('Incident', r.cause, r.fix) }),
    url: (r) => `/operations/incidents?incident=${str(r.id)}`,
  },
  family_report: {
    table: s.familyReports,
    label: (r) => `Family report${r.who ? ` from ${str(r.who)}` : ''}`,
    url: (r) => `/operations/incidents?incident=${str(r.incidentId)}`,
  },
  advisory_dismissal: {
    table: s.advisoryDismissals,
    label: (r) => `advisory dismissed (${str(r.reason)})`,
    url: (r) => `/security/advisories?device=${str(r.deviceId)}`,
  },
  maintenance_window: {
    table: s.maintenanceWindows,
    label: (r) => str(r.title),
    search: (r) => ({ title: str(r.title), body: join('Maintenance window', r.startsAt, r.notes) }),
    url: () => `/operations/incidents?tab=maintenance`,
  },
  config_target: {
    table: s.configTargets,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Config backup', r.preset, r.host, r.notes) }),
    url: (r) => `/operations/config-backups?target=${str(r.id)}`,
  },
  // Phase 16: integrations. Edited on main only (/api/v1/integrations).
  integration: {
    table: s.integrations,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Integration', r.kind, r.host, r.notes) }),
    url: (r) => `/connect/integrations?integration=${str(r.id)}`,
  },
  backup_plan: {
    table: s.backupPlans,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Backup plan', r.schedule, r.notes) }),
    url: () => `/operations/backups`,
  },
  playbook_run: {
    table: s.playbookRuns,
    label: (r) => `${str(r.kind)} playbook run`,
    url: () => `/operations/power-playbook`,
  },
  outlet: { table: s.outlets, label: (r) => str(r.label), url: () => `/inventory/power` },
  ups: { table: s.upses, label: () => 'UPS details', url: () => `/inventory/power` },
  pdu: { table: s.pdus, label: () => 'PDU details', url: () => `/inventory/power` },
  rack_item: {
    table: s.rackItems,
    label: (r) => str(r.label) || `${str(r.kind).replace('_', ' ')} (U${str(r.rackU)})`,
    url: () => `/build/racks`,
  },
  catalog_item: {
    table: s.catalogItems,
    label: (r) => str(r.name),
    siteOf: () => null,
    search: (r) => ({
      title: str(r.name),
      body: join('Catalog', categoryLabel(str(r.category)), r.vendor, r.model, r.tags, r.notes),
    }),
    url: (r) => `/build/catalog?item=${str(r.id)}`,
  },
  catalog_price: {
    table: s.catalogPrices,
    label: (r) => `${str(r.store)} ${str(r.observedAt)}`,
    siteOf: () => null,
    url: (r) => `/build/catalog?item=${str(r.itemId)}`,
  },
  catalog_pack: {
    table: s.catalogPacks,
    label: (r) => str(r.name),
    siteOf: () => null,
    url: () => `/build/catalog`,
  },
  build: {
    table: s.builds,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Build', r.kind, r.notes) }),
    url: (r) => `/build/part-picker?build=${str(r.id)}`,
  },
  build_item: {
    table: s.buildItems,
    label: (r) => `build line ${str(r.id).slice(-6)}`,
    siteOf: (r, tx) =>
      tx
        .select({ siteId: s.builds.siteId })
        .from(s.builds)
        .where(eq(s.builds.id, str(r.buildId)))
        .get()?.siteId ?? null,
    url: (r) => `/build/part-picker?build=${str(r.buildId)}`,
  },
  project: {
    table: s.projects,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Project', r.status, r.goal, r.tags, r.notes) }),
    url: (r) => `/build/projects?project=${str(r.id)}`,
  },
  bom_line: {
    table: s.bomLines,
    label: (r) => str(r.description) || `BOM line ${str(r.id).slice(-6)}`,
    siteOf: (r, tx) => projectSite(tx, r.projectId),
    url: (r) => `/build/projects?project=${str(r.projectId)}&tab=bom`,
  },
  project_task: {
    table: s.projectTasks,
    label: (r) => str(r.title),
    siteOf: (r, tx) => projectSite(tx, r.projectId),
    search: (r) => ({ title: str(r.title), body: join('Task', r.status, r.notes) }),
    url: (r) => `/build/projects?project=${str(r.projectId)}&tab=tasks`,
  },
  journal_entry: {
    table: s.journalEntries,
    label: (r) => `Journal ${str(r.date)}`,
    search: (r) => ({ title: `Journal ${str(r.date)}`, body: str(r.body).slice(0, 2000) }),
    url: (r) =>
      r.projectId
        ? `/build/projects?project=${str(r.projectId)}&tab=notes`
        : `/inventory/devices/${str(r.deviceId)}`,
  },
  wiki_page: {
    table: s.wikiPages,
    label: (r) => str(r.title),
    search: (r) => ({ title: str(r.title), body: join('Wiki', r.tags, str(r.body).slice(0, 4000)) }),
    url: (r) => `/docs/wiki?page=${str(r.slug)}`,
  },
  contact: {
    table: s.contacts,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Contact', r.kind, r.phone, r.email, r.plan, r.notes) }),
    url: (r) => `/docs/contacts?focus=${str(r.id)}`,
  },
  attachment: { table: s.attachments, label: (r) => str(r.filename) },
  spare: {
    table: s.spares,
    label: (r) => str(r.description),
    search: (r) => ({
      title: str(r.description),
      body: join('Spare', `qty ${str(r.qty)}`, r.location, r.notes),
    }),
    url: () => `/inventory/spares`,
  },
  wall: { table: s.walls, label: (r) => `${str(r.material)} wall`, url: () => `/build/floor-planner` },
  opening: { table: s.openings, label: (r) => str(r.kind), url: () => `/build/floor-planner` },
  riser: {
    table: s.risers,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Riser', r.kind, r.notes) }),
    url: () => `/build/floor-planner`,
  },
  plan_path: {
    table: s.planPaths,
    label: (r) => str(r.name) || (r.kind === 'power' ? 'power line' : 'ceiling path'),
    url: () => `/build/floor-planner`,
  },
  conduit: {
    table: s.conduits,
    label: (r) => str(r.name),
    search: (r) => ({ title: str(r.name), body: join('Conduit', r.kind, r.notes) }),
    url: () => `/build/floor-planner`,
  },
  cable_route: { table: s.cableRoutes, label: () => 'cable route', url: () => `/build/floor-planner` },
  user: { table: s.users, label: (r) => str(r.username), siteOf: () => null },
  saved_view: { table: s.savedViews, label: (r) => str(r.name), siteOf: () => null },
  plan_branch: { table: s.planBranches, label: (r) => str(r.name), url: () => `/build/branches` },
  // Phase 17: issued credentials and outbound hooks (audited; not plan data, so not branched).
  api_token: { table: s.apiTokens, label: (r) => str(r.name), siteOf: () => null, url: () => `/connect/api` },
  webhook: { table: s.webhooks, label: (r) => str(r.name), url: () => `/connect/api` },
  share_link: { table: s.shareLinks, label: (r) => str(r.name), url: () => `/settings/users` },
  template: {
    table: s.templates,
    label: (r) => str(r.name),
    siteOf: () => null,
    url: () => `/settings/templates`,
  },
} satisfies Record<string, EntityDef>;

export type EntityType = keyof typeof ENTITIES;

export function entityDef(type: string): EntityDef {
  const def = (ENTITIES as Record<string, EntityDef>)[type];
  if (!def) throw new Error(`Unknown entity type "${type}"`);
  return def;
}

/** The primary-key column object of an entity's table. */
export function idColumn(def: EntityDef): SQLiteColumn {
  return (def.table as unknown as Record<string, SQLiteColumn>)[def.idKey ?? 'id']!;
}
