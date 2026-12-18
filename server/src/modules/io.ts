/**
 * Connect › Import / Export (§13.2) and Core Services (§7.5).
 *
 * Every import has a preview and an apply. Both take the same file text and run the same parser
 * and matcher, so what's applied is exactly what was shown; the server keeps no upload between
 * the two calls. Applies go through mutate() (audited, indexed, live) as one transaction, with a
 * savepoint per row so one bad row is reported instead of sinking the rest.
 */
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  addressScope,
  cidrContains,
  dnsLabel,
  guessCsvMapping,
  isBlockingCsvError,
  mapCsvRow,
  normalizeIp,
  parseCsv,
  parseDiscovery,
  planDiscovery,
  rangeContains,
  suggestName,
  uniqueName,
  zBackupFile,
  zBackupQuery,
  zCsvApply,
  zCsvPreview,
  zDeviceCreate,
  zDiscoveryApply,
  zDiscoveryPreview,
  zExportParams,
  zExportRequest,
  zId,
  zRestoreRequest,
  DEVICE_TYPES,
  type CsvDeviceRow,
  type CsvImportResult,
  type CsvMapping,
  type DiscoveredHost,
  type DiscoveryApplyResult,
  type DiscoveryFormat,
  type ExporterInfo,
  type PlanIndex,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { inspectBackup, makeBackup, restoreBackup } from '../core/backup.js';
import { badRequest, notFound } from '../core/errors.js';
import '../core/exporters.js';
import { coreReport } from '../core/exportplan.js';
import { serverRegistries } from '../core/registry.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { loadSnapshot, type SiteSnapshot } from '../core/snapshot.js';
import { zip } from '../core/zip.js';
import { syncMacAlerts } from '../core/alerts.js';
import { createDevice, updateDevice } from './devices/service.js';
import { resolveIp } from './network/ipam.js';
import { recordSightings } from './security.js';
import { putSetting } from './misc.js';
import { standardsOf } from './docs.js';

const tags = ['Import / Export'];
const BIG = 256 * 1024 * 1024;

const safeName = (n: string) => n.replace(/[^\w.@-]+/g, '-').replace(/^-+|-+$/g, '') || 'export';

export function planIndex(snap: SiteSnapshot): PlanIndex {
  return {
    devices: snap.devices.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      status: d.status,
      hostname: d.hostname,
      vendor: d.vendor,
      os: d.os,
      macs: d.macs,
    })),
    interfaceMacs: snap.interfaces.filter((i) => i.mac).map((i) => ({ deviceId: i.deviceId, mac: i.mac! })),
    ips: snap.ips.map((ip) => ({ deviceId: ip.deviceId, address: ip.address, dnsName: ip.dnsName })),
  };
}

const requireSite = (m: Mutator | { tx: Mutator['tx'] }, siteId: string) => {
  if (!m.tx.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
    throw notFound('site', siteId);
};

/** Run one row's writes in a savepoint; a failure is reported and rolled back alone. */
function attempt(m: Mutator, onError: (msg: string) => void, work: () => void): boolean {
  try {
    m.tx.transaction(() => work());
    return true;
  } catch (e) {
    onError(e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** Add an address to a device unless the site already has it; returns a warning when it can't. */
export function addIp(
  m: Mutator,
  snap: SiteSnapshot,
  siteId: string,
  deviceId: string,
  address: string,
  kind: string,
): string | null {
  const addr = normalizeIp(address) ?? address;
  if (addressScope(addr) === 'link-local') return null;
  try {
    const derived = resolveIp(m, { siteId, address: addr, deviceId });
    m.create('ip_assignment', { siteId, address: addr, kind, ...derived });
    return null;
  } catch (e) {
    return `${addr}: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** What kind of address a discovered one is: reservations from host blocks; inside a DHCP pool → dynamic. */
function discoveredKind(
  snap: SiteSnapshot,
  h: DiscoveredHost,
  address: string,
  format: DiscoveryFormat,
): string {
  if (h.reserved) return 'reservation';
  const inPool = snap.subnets.some(
    (sub) =>
      cidrContains(sub.cidr, address) &&
      (snap.rangesBySubnet.get(sub.id) ?? []).some((r) => rangeContains(r, address)),
  );
  if (inPool) return 'dynamic';
  return format === 'nmap' ? 'static' : 'dynamic';
}

const shortHost = (h: string | null) => {
  if (!h) return null;
  const v = dnsLabel(h.split('.')[0]!);
  return v === 'host' && !/^host$/i.test(h.split('.')[0]!) ? null : v;
};

export async function ioRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const uploadsDir = app.config.uploadsDir;

  // ---------------------------------------------------------------- exporters

  r.get('/io/exporters', { schema: { tags } }, async (): Promise<ExporterInfo[]> =>
    serverRegistries.exporters.list().map((e) => ({
      id: e.id,
      label: e.label,
      description: e.description,
      category: e.category,
      options: e.options,
    })),
  );

  const runExporter = async (id: string, siteId: string, options: Record<string, string | boolean>) => {
    const ex = serverRegistries.exporters.get(id);
    if (!ex) throw notFound('exporter', id);
    if (!app.db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
      throw notFound('site', siteId);
    const defaults = Object.fromEntries(ex.options.map((o) => [o.key, o.default]));
    return { ex, files: await ex.run({ db: app.db, siteId, options: { ...defaults, ...options } }) };
  };

  r.post(
    '/io/export/:id',
    { config: { role: 'viewer' }, schema: { tags, params: zExportParams, body: zExportRequest } },
    async (req) => {
      const { files } = await runExporter(req.params.id, req.body.siteId, req.body.options);
      return { files };
    },
  );

  r.post(
    '/io/export/:id/download',
    { config: { role: 'viewer' }, schema: { tags, params: zExportParams, body: zExportRequest } },
    async (req, reply) => {
      const { ex, files } = await runExporter(req.params.id, req.body.siteId, req.body.options);
      const one = req.body.file
        ? files.find((f) => f.name === req.body.file)
        : files.length === 1
          ? files[0]
          : undefined;
      if (req.body.file && !one) throw notFound('file', req.body.file);
      reply.header('cache-control', 'no-store');
      if (one)
        return reply
          .header('content-type', `${one.mime}; charset=utf-8`)
          .header('content-disposition', `attachment; filename="${safeName(one.name.split('/').pop()!)}"`)
          .send(one.content);
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="${safeName(ex.id)}.zip"`)
        .send(zip(files.map((f) => ({ name: f.name, data: f.content }))));
    },
  );

  // ---------------------------------------------------------------- backup / restore

  r.get(
    '/io/backup',
    { config: { role: 'editor' }, schema: { tags, querystring: zBackupQuery } },
    async (req, reply) => {
      const { siteId, files } = req.query;
      if (siteId && !app.db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
        throw notFound('site', siteId);
      const backup = makeBackup(app.db, app.mainDb, { siteId, files, uploadsDir });
      const name = siteId && backup.sites[0] ? String(backup.sites[0].site.name) : 'all-sites';
      return reply
        .header('content-type', 'application/json; charset=utf-8')
        .header(
          'content-disposition',
          `attachment; filename="homenet-${safeName(name)}-${backup.exportedAt.slice(0, 10)}.json"`,
        )
        .header('cache-control', 'no-store')
        .send(JSON.stringify(backup));
    },
  );

  r.post(
    '/io/backup/inspect',
    { bodyLimit: BIG, config: { role: 'editor' }, schema: { tags, body: z.object({ backup: zBackupFile }) } },
    async (req) => inspectBackup(app.db, req.body.backup),
  );

  r.post('/io/backup/restore', { bodyLimit: BIG, schema: { tags, body: zRestoreRequest } }, async (req) => {
    const out = restoreBackup(app.db, req.actor, req.body.backup, { sites: req.body.sites, uploadsDir });
    if (req.body.settings) {
      for (const [key, value] of Object.entries(req.body.backup.settings)) {
        putSetting(app.mainDb, 'global', key, value);
        out.settingsApplied.push(key);
      }
      app.lint.refreshAll();
    } else for (const x of out.sites) app.lint.refresh(x.id);
    return out;
  });

  // ---------------------------------------------------------------- discovery: nmap and leases

  r.post(
    '/io/discover/preview',
    { bodyLimit: BIG, config: { role: 'viewer' }, schema: { tags, body: zDiscoveryPreview } },
    async (req) => {
      const { siteId, text, format } = req.body;
      requireSite({ tx: app.db as unknown as Mutator['tx'] }, siteId);
      const parsed = parseOrThrow(text, format);
      const snap = loadSnapshot(app.db, siteId);
      return { format: parsed.format, rows: planDiscovery(parsed.hosts, planIndex(snap)) };
    },
  );

  r.post(
    '/io/discover/apply',
    { bodyLimit: BIG, schema: { tags, body: zDiscoveryApply } },
    async (req): Promise<DiscoveryApplyResult> => {
      const { siteId, text, format, picks, recordSightings: sightings } = req.body;
      const parsed = parseOrThrow(text, format);
      const out: DiscoveryApplyResult = { created: 0, updated: 0, skipped: 0, sightings: 0, warnings: [] };
      mutate(app.db, { actor: req.actor }, (m) => {
        requireSite(m, siteId);
        const snap = loadSnapshot(m.tx, siteId);
        const rows = new Map(planDiscovery(parsed.hosts, planIndex(snap)).map((x) => [x.key, x]));
        const taken = new Set(snap.devices.map((d) => d.name.toLowerCase()));
        for (const pick of picks) {
          const row = rows.get(pick.key);
          if (!row || pick.action === 'skip') {
            out.skipped++;
            continue;
          }
          const h = row.host;
          const label = h.hostname ?? h.ips[0] ?? h.key;
          const fail = (msg: string) => {
            out.skipped++;
            out.warnings.push(`${label}: ${msg}`);
          };
          if (pick.action === 'update') {
            if (!row.match) {
              fail('nothing in the plan to update');
              continue;
            }
            const deviceId = row.match.deviceId;
            const ok = attempt(m, fail, () => {
              const d = snap.device.get(deviceId)!;
              const ifaceMacs = (snap.ifacesByDevice.get(deviceId) ?? []).map((i) => i.mac?.toLowerCase());
              const patch: Record<string, unknown> = {};
              if (h.mac && !d.macs.includes(h.mac) && !ifaceMacs.includes(h.mac))
                patch.macs = [...d.macs, h.mac];
              if (!d.hostname && shortHost(h.hostname)) patch.hostname = shortHost(h.hostname);
              if (!d.os && h.os) patch.os = h.os.slice(0, 80);
              if (!d.vendor && h.vendor) patch.vendor = h.vendor.slice(0, 80);
              if (Object.keys(patch).length) updateDevice(m, deviceId, patch);
              for (const ip of h.ips) {
                if (snap.ips.some((x) => x.address === ip)) continue;
                const w = addIp(m, snap, siteId, deviceId, ip, discoveredKind(snap, h, ip, parsed.format));
                if (w) out.warnings.push(`${label}: ${w}`);
              }
            });
            if (ok) out.updated++;
          } else {
            if (row.match) {
              fail(`already in the plan as ${row.match.name}; choose update instead`);
              continue;
            }
            const ok = attempt(m, fail, () => {
              const name = uniqueName((pick.name ?? row.proposed!.name).slice(0, 80), taken);
              const device = createDevice(
                m,
                zDeviceCreate.parse({
                  siteId,
                  name,
                  type: pick.type ?? row.proposed!.type,
                  status: 'active',
                  macs: h.mac ? [h.mac] : [],
                  hostname: shortHost(h.hostname),
                  vendor: h.vendor?.slice(0, 80) ?? null,
                  os: h.os?.slice(0, 80) ?? null,
                  notes: h.ports.length
                    ? `Open ports seen by nmap: ${h.ports.map((p) => `${p.port}/${p.protocol}${p.service ? ` (${p.service})` : ''}`).join(', ')}`
                    : null,
                }),
              );
              for (const ip of h.ips) {
                const w = addIp(m, snap, siteId, device.id, ip, discoveredKind(snap, h, ip, parsed.format));
                if (w) out.warnings.push(`${name}: ${w}`);
              }
            });
            if (ok) out.created++;
          }
        }
        if (sightings) {
          const seen = parsed.hosts
            .filter((h) => h.mac)
            .map((h) => ({
              mac: h.mac!,
              ip: h.ips.find((i) => !i.includes(':')) ?? null,
              hostname: h.hostname,
            }));
          if (seen.length) {
            recordSightings(m, siteId, `import:${parsed.format}`, seen);
            out.sightings = seen.length;
          }
        }
        syncMacAlerts(m, siteId);
      });
      app.lint.refresh(siteId);
      return out;
    },
  );

  // ---------------------------------------------------------------- CSV

  const csvPlan = (snap: SiteSnapshot, text: string, mapping?: CsvMapping) => {
    const table = parseCsv(text);
    const headers = (table.shift() ?? []).map((h, i) => h.trim() || `Column ${i + 1}`);
    if (!headers.length) throw badRequest('The file is empty');
    const map = mapping ?? guessCsvMapping(headers);
    const byName = new Map(snap.devices.map((d) => [d.name.toLowerCase(), d]));
    const bySerial = new Map(snap.devices.filter((d) => d.serial).map((d) => [d.serial!.toLowerCase(), d]));
    const byMac = new Map<string, (typeof snap.devices)[number]>();
    for (const d of snap.devices) for (const mac of d.macs) byMac.set(mac, d);
    for (const i of snap.interfaces)
      if (i.mac && snap.device.has(i.deviceId)) byMac.set(i.mac.toLowerCase(), snap.device.get(i.deviceId)!);
    const room = (n: string | null) =>
      n ? snap.rooms.find((x) => x.name.toLowerCase() === n.toLowerCase()) : undefined;
    const rack = (n: string | null) =>
      n ? snap.racks.find((x) => x.name.toLowerCase() === n.toLowerCase()) : undefined;
    const seen = new Set<string>();
    const rows = table.map((cells, i) => {
      const row: CsvDeviceRow = mapCsvRow(headers, cells, map, i + 2);
      const match =
        (row.serial && bySerial.get(row.serial.toLowerCase())) ||
        (row.mac && byMac.get(row.mac)) ||
        byName.get(row.name.toLowerCase());
      const warnings: string[] = [];
      const roomRow = room(row.room);
      const rackRow = rack(row.rack);
      if (row.room && !roomRow) warnings.push(`no room called "${row.room}" (left empty)`);
      if (row.rack && !rackRow) warnings.push(`no rack called "${row.rack}" (left empty)`);
      const key = row.name.toLowerCase();
      let action: 'create' | 'update' | 'skip' = match ? 'update' : 'create';
      if (row.errors.some(isBlockingCsvError)) action = 'skip';
      else if (seen.has(key)) {
        action = 'skip';
        warnings.push('same name as an earlier row');
      }
      seen.add(key);
      return {
        ...row,
        action,
        match: match ? { id: match.id, name: match.name } : null,
        roomId: roomRow?.id ?? null,
        rackId: rackRow?.id ?? null,
        warnings,
      };
    });
    return { headers, mapping: map, rows };
  };

  r.post(
    '/io/csv/preview',
    { bodyLimit: BIG, config: { role: 'viewer' }, schema: { tags, body: zCsvPreview } },
    async (req) => {
      requireSite({ tx: app.db as unknown as Mutator['tx'] }, req.body.siteId);
      return csvPlan(
        loadSnapshot(app.db, req.body.siteId),
        req.body.text,
        req.body.mapping as CsvMapping | undefined,
      );
    },
  );

  r.post(
    '/io/csv/apply',
    { bodyLimit: BIG, schema: { tags, body: zCsvApply } },
    async (req): Promise<CsvImportResult> => {
      const { siteId, text, mapping, updateExisting, lines } = req.body;
      const out: CsvImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };
      const pick = lines ? new Set(lines) : null;
      mutate(app.db, { actor: req.actor }, (m) => {
        requireSite(m, siteId);
        const snap = loadSnapshot(m.tx, siteId);
        const plan = csvPlan(snap, text, mapping as CsvMapping | undefined);
        const mapped = new Set(Object.values(plan.mapping).filter(Boolean));
        for (const row of plan.rows) {
          if (pick && !pick.has(row.line)) {
            out.skipped++;
            continue;
          }
          // Report the row's problems: blocking ones skip it, the rest leave a field empty.
          for (const message of row.errors) out.errors.push({ line: row.line, message });
          if (row.action === 'skip' || (row.action === 'update' && !updateExisting)) {
            out.skipped++;
            continue;
          }
          const fail = (message: string) => {
            out.skipped++;
            out.errors.push({ line: row.line, message });
          };
          // Only fields the file filled in; an update never blanks what's already there.
          const fields = Object.fromEntries(
            Object.entries({
              name: row.name,
              // Type and status have defaults when their column is missing; an update keeps the device's own.
              type:
                row.action === 'create' || (mapped.has('type') && row.type !== 'other')
                  ? row.type
                  : undefined,
              status: row.action === 'create' || mapped.has('status') ? row.status : undefined,
              vendor: row.vendor,
              model: row.model,
              serial: row.serial,
              hostname: row.hostname,
              os: row.os,
              firmware: row.firmware,
              roomId: row.roomId,
              rackId: row.rackId,
              rackU: row.rackId ? row.rackU : null,
              purchaseDate: row.purchaseDate,
              purchasePriceCents: row.purchasePriceCents,
              warrantyUntil: row.warrantyUntil,
              notes: row.notes,
            }).filter(([, v]) => v != null && v !== ''),
          );
          const ok = attempt(m, fail, () => {
            let deviceId: string;
            if (row.action === 'update' && row.match) {
              const cur = snap.device.get(row.match.id)!;
              const tagsMerged = [...new Set([...cur.tags, ...row.tags])];
              const macs = row.mac && !cur.macs.includes(row.mac) ? [...cur.macs, row.mac] : undefined;
              updateDevice(m, cur.id, {
                ...fields,
                ...(tagsMerged.length !== cur.tags.length ? { tags: tagsMerged } : {}),
                ...(macs ? { macs } : {}),
              });
              deviceId = cur.id;
            } else {
              const d = createDevice(
                m,
                zDeviceCreate.parse({ siteId, ...fields, tags: row.tags, macs: row.mac ? [row.mac] : [] }),
              );
              deviceId = d.id;
            }
            if (row.ip && !snap.ips.some((x) => x.address === row.ip && x.deviceId === deviceId)) {
              const w = addIp(m, snap, siteId, deviceId, row.ip, 'static');
              if (w) out.errors.push({ line: row.line, message: w });
            }
          });
          if (ok) {
            if (row.action === 'update') out.updated++;
            else out.created++;
          }
        }
      });
      app.lint.refresh(siteId);
      return out;
    },
  );

  // ---------------------------------------------------------------- Core Services and naming

  r.get(
    '/core-services',
    { schema: { tags: ['Core Services'], querystring: z.object({ siteId: zId }) } },
    async (req) => {
      const snap = loadSnapshot(app.db, req.query.siteId);
      const report = coreReport(app.db, snap);
      return {
        ...report,
        devices: Object.fromEntries(
          snap.devices.map((d) => [d.id, { name: d.name, type: d.type, status: d.status }]),
        ),
        services: Object.fromEntries(
          snap.services.map((x) => [x.id, { name: x.name, hostDeviceId: x.hostDeviceId }]),
        ),
      };
    },
  );

  r.get(
    '/naming/suggest',
    {
      schema: {
        tags: ['Core Services'],
        querystring: z.object({
          siteId: zId,
          type: z.enum(DEVICE_TYPES),
          roomId: zId.optional(),
          rackId: zId.optional(),
        }),
      },
    },
    async (req) => {
      const { siteId, type, roomId, rackId } = req.query;
      const snap = loadSnapshot(app.db, siteId);
      const roomOf = roomId ?? (rackId ? snap.rack.get(rackId)?.roomId : null) ?? null;
      const room = roomOf ? snap.room.get(roomOf) : undefined;
      const floor = room?.floorId ? snap.floor.get(room.floorId) : undefined;
      const naming = standardsOf(app.mainDb).naming;
      return {
        name: suggestName(
          naming,
          { type, room: room?.name, floor: floor?.name },
          snap.devices.map((d) => d.name),
        ),
        pattern: naming.pattern || null,
      };
    },
  );
}

function parseOrThrow(text: string, format: DiscoveryFormat | 'auto') {
  try {
    const out = parseDiscovery(text, format);
    if (!out.hosts.length) throw new Error(`Found no hosts (read as ${out.format})`);
    return out;
  } catch (e) {
    throw badRequest(e instanceof Error ? e.message : String(e));
  }
}
