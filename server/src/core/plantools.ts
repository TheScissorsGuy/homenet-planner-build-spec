/**
 * The plan as tools (§13.5, §13.6, Phase 17), shared by the MCP server and the AI assistant.
 *
 * Read tools work on main. `propose_changes` is the only write: it makes a NEW plan branch and
 * replays each change through the app's own REST routes on that branch, so every validation rule,
 * cascade and audit entry applies exactly as if a person had made the change in the UI. Those
 * replayed requests carry a one-time internal grant (see `grantFor`) that only works with that
 * branch's header, so a proposal can never touch main or any other branch.
 */
import crypto from 'node:crypto';
import { and, asc, eq, inArray, like, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  PLAN_TOOLS,
  resolveRefs,
  type Citation,
  type PlanChange,
  type PlanDigest,
  type PlanToolName,
  type ProposableType,
  type Role,
  type ToolResult,
  type User,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { entityDef, type Row } from './entities.js';
import { mutate, type Actor } from './mutate.js';
import { loadSnapshot, type SiteSnapshot } from './snapshot.js';
import { deviceVlans, effectiveAccess } from './access.js';
import { searchAll } from './search.js';
import { latestPrices } from '../modules/catalog.js';
import { deviceBlastRadius } from '../modules/integrations.js';

/** A tool failed in a way the model can act on (bad id, invalid change…). */
export class ToolError extends Error {}

/** Who is calling the tools. Proposals are made in their name, at most as an Editor. */
export interface ToolCaller {
  user: User;
  actor: Actor;
}

// ---------------------------------------------------------------------------- internal grants

interface Grant {
  user: User;
  actor: Actor;
  branch: string;
}
const grants = new Map<string, Grant>();

/** The grant behind an `x-homenet-internal` header, if it is live. */
export function grantFor(token: string): Grant | null {
  return grants.get(token) ?? null;
}

/** REST collection for each proposable type (firewall_policy goes through the matrix cell route). */
const ROUTE: Record<Exclude<ProposableType, 'firewall_policy'>, string> = {
  device: '/devices',
  interface: '/interfaces',
  link: '/links',
  service: '/services',
  vlan: '/vlans',
  subnet: '/subnets',
  dhcp_range: '/dhcp-ranges',
  ip_assignment: '/ips',
  ssid: '/ssids',
  project: '/projects',
  bom_line: '/bom-lines',
  project_task: '/project-tasks',
  wiki_page: '/wiki',
};

const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

const lower = (v: string) => v.trim().toLowerCase();

export class PlanTools {
  constructor(private readonly app: FastifyInstance) {}

  private get db(): Db {
    return this.app.mainDb;
  }

  // ------------------------------------------------------------------------ dispatch

  async call(name: string, raw: unknown, caller: ToolCaller): Promise<ToolResult> {
    if (!(name in PLAN_TOOLS)) throw new ToolError(`Unknown tool "${name}"`);
    const tool = PLAN_TOOLS[name as PlanToolName];
    const parsed = tool.input.safeParse(raw ?? {});
    if (!parsed.success)
      throw new ToolError(
        `Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`,
      );
    const a = parsed.data as Record<string, unknown>;
    switch (name as PlanToolName) {
      case 'search_plan':
        return this.searchPlan(a.query as string, (a.limit as number) ?? 15, a.siteId as string | undefined);
      case 'list_devices':
        return this.listDevices(
          a as { type?: string; vlan?: string; status?: string; limit?: number; siteId?: string },
        );
      case 'get_device':
        return this.getDevice(a.device as string, a.siteId as string | undefined);
      case 'network_summary':
        return this.networkSummary(a.siteId as string | undefined);
      case 'access_paths':
        return this.accessPaths(a as { device?: string; internet?: boolean; siteId?: string });
      case 'blast_radius':
        return this.blast(a.device as string, a.siteId as string | undefined);
      case 'lint_issues':
        return this.lintIssues(a.severity as string | undefined, a.siteId as string | undefined);
      case 'search_catalog':
        return this.searchCatalog(a.query as string, a.category as string | undefined);
      case 'propose_changes':
        return this.propose(
          a as { title: string; summary: string; changes: PlanChange[]; siteId?: string },
          caller,
        );
    }
  }

  // ------------------------------------------------------------------------ helpers

  private siteId(id?: string): string {
    if (id) {
      const row = this.db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, id)).get();
      if (!row) throw new ToolError(`No site with id ${id}`);
      return row.id;
    }
    const first = this.db.select({ id: s.sites.id }).from(s.sites).orderBy(asc(s.sites.createdAt)).get();
    if (!first) throw new ToolError('The plan has no sites yet');
    return first.id;
  }

  private cite(type: string, row: Row): Citation {
    const def = entityDef(type);
    return { type, id: String(row.id), name: def.label(row), url: def.url?.(row) ?? null };
  }

  /**
   * A device by id or by exact name (case-insensitive). Names are looked up in `siteId` when given
   * (the assistant always gives the site it's on, and two sites may both have a "nas-01"), else in any site.
   */
  private device(ref: string, siteId?: string): typeof s.devices.$inferSelect {
    const byId = this.db.select().from(s.devices).where(eq(s.devices.id, ref)).get();
    if (byId) return byId;
    const byName = sql`lower(${s.devices.name}) = ${lower(ref)}`;
    const named = this.db
      .select()
      .from(s.devices)
      .where(siteId ? and(byName, eq(s.devices.siteId, siteId)) : byName)
      .all();
    if (named.length === 1) return named[0]!;
    if (named.length > 1)
      throw new ToolError(
        `Several devices are named "${ref}": ${named.map((d) => d.id).join(', ')}. Use an id.`,
      );
    throw new ToolError(`No device "${ref}". Use search_plan or list_devices to find it.`);
  }

  private deviceBrief(snap: SiteSnapshot, d: SiteSnapshot['devices'][number]) {
    const acc = effectiveAccess(snap, d.id);
    return {
      id: d.id,
      name: d.name,
      type: d.type,
      status: d.status,
      room: d.roomId ? (snap.room.get(d.roomId)?.name ?? null) : null,
      vlans: deviceVlans(snap, d.id).map((v) => `${v.vid} ${v.name}`),
      ips: (snap.ipsByDevice.get(d.id) ?? []).map((ip) => ip.address),
      internet: acc ? acc.internet.action : null,
      model: [d.vendor, d.model].filter(Boolean).join(' ') || null,
    };
  }

  /** Devices this one is cabled to (peer device and both port names). */
  private peers(snap: SiteSnapshot, deviceId: string) {
    const out: Array<{ port: string; peer: string; peerId: string; peerPort: string }> = [];
    for (const i of snap.ifacesByDevice.get(deviceId) ?? [])
      for (const l of snap.linksByIface.get(i.id) ?? []) {
        const otherId = l.aInterfaceId === i.id ? l.bInterfaceId : l.aInterfaceId;
        const other = snap.iface.get(otherId);
        const dev = other ? snap.device.get(other.deviceId) : undefined;
        if (other && dev) out.push({ port: i.name, peer: dev.name, peerId: dev.id, peerPort: other.name });
      }
    return out;
  }

  // ------------------------------------------------------------------------ read tools

  private searchPlan(query: string, limit: number, site?: string): ToolResult {
    const hits = searchAll(this.db, this.siteId(site), query, limit);
    return {
      data: hits.map((h) => ({ type: h.entityType, id: h.entityId, title: h.title, snippet: h.snippet })),
      citations: hits.map((h) => ({ type: h.entityType, id: h.entityId, name: h.title, url: h.url })),
    };
  }

  private listDevices(a: { type?: string; vlan?: string; status?: string; limit?: number; siteId?: string }) {
    const snap = loadSnapshot(this.db, this.siteId(a.siteId));
    const vlan = a.vlan ? lower(a.vlan) : null;
    const rows = snap.devices
      .filter((d) => !a.type || d.type === a.type)
      .filter((d) => !a.status || d.status === a.status)
      .filter(
        (d) =>
          !vlan ||
          deviceVlans(snap, d.id).some(
            (v) => v.id === a.vlan || lower(v.name) === vlan || String(v.vid) === vlan,
          ),
      )
      .sort((x, y) => x.name.localeCompare(y.name));
    const limit = a.limit ?? 100;
    const shown = rows.slice(0, limit);
    return {
      data: {
        total: rows.length,
        shown: shown.length,
        devices: shown.map((d) => this.deviceBrief(snap, d)),
      },
      citations: shown.map((d) => this.cite('device', d)),
    } satisfies ToolResult;
  }

  private getDevice(ref: string, siteId?: string): ToolResult {
    const d = this.device(ref, siteId);
    const snap = loadSnapshot(this.db, d.siteId);
    const dev = snap.device.get(d.id)!;
    const services = snap.services.filter((x) => x.hostDeviceId === d.id);
    const access = effectiveAccess(snap, d.id);
    const iot = snap.iotByDevice.get(d.id);
    return {
      data: {
        ...this.deviceBrief(snap, dev),
        hostname: d.hostname,
        os: d.os,
        firmware: d.firmware,
        critical: d.critical,
        rack: d.rackId ? { name: snap.rack.get(d.rackId)?.name ?? null, u: d.rackU } : null,
        power: { idleW: d.powerIdleW, maxW: d.powerMaxW, poeDrawW: d.poeDrawW },
        ports: (snap.ifacesByDevice.get(d.id) ?? []).map((i) => ({
          name: i.name,
          mode: i.mode,
          speedMbps: i.speedMbps,
        })),
        connections: this.peers(snap, d.id),
        services: services.map((x) => ({ id: x.id, name: x.name, kind: x.kind, exposure: x.exposure })),
        iot: iot ?? null,
        access: access
          ? { internet: access.internet, outbound: access.outbound.length, inbound: access.inbound.length }
          : null,
        notes: d.notes,
      },
      citations: [
        this.cite('device', d),
        ...services.map((x) => this.cite('service', x)),
        ...this.peers(snap, d.id).map((p) => this.cite('device', snap.device.get(p.peerId)!)),
      ],
    };
  }

  private networkSummary(site?: string): ToolResult {
    const snap = loadSnapshot(this.db, this.siteId(site));
    const vname = (id: string | null) => (id ? (snap.vlan.get(id)?.name ?? '?') : null);
    return {
      data: {
        vlans: snap.vlans.map((v) => ({
          id: v.id,
          vid: v.vid,
          name: v.name,
          role: v.role,
          internet: v.internet,
          subnets: snap.subnets
            .filter((n) => n.vlanId === v.id)
            .map((n) => ({
              cidr: n.cidr,
              gateway: n.gateway,
              assigned: (snap.ipsBySubnet.get(n.id) ?? []).length,
              dhcp: (snap.rangesBySubnet.get(n.id) ?? []).map((r) => `${r.start}–${r.end}`),
            })),
        })),
        ssids: snap.ssids.map((x) => ({ name: x.name, security: x.security, vlan: vname(x.vlanId) })),
        policy: snap.policies.map((p) => ({
          from: vname(p.srcVlanId),
          to: vname(p.dstVlanId),
          action: p.action,
          ports: p.ports,
        })),
        note: 'VLAN pairs not in "policy" use the default for their roles.',
      },
      citations: snap.vlans.map((v) => this.cite('vlan', v)),
    };
  }

  private accessPaths(a: { device?: string; internet?: boolean; siteId?: string }): ToolResult {
    if (a.device) {
      const d = this.device(a.device, a.siteId);
      const snap = loadSnapshot(this.db, d.siteId);
      const acc = effectiveAccess(snap, d.id);
      if (!acc) throw new ToolError(`No access data for ${d.name}`);
      return { data: acc, citations: [this.cite('device', d)] };
    }
    if (a.internet) {
      const snap = loadSnapshot(this.db, this.siteId(a.siteId));
      const rows = snap.devices
        .filter((d) => d.status !== 'retired')
        .map((d) => ({ d, acc: effectiveAccess(snap, d.id) }))
        .filter((x) => x.acc && x.acc.internet.action !== 'deny');
      return {
        data: rows.map(({ d, acc }) => ({
          id: d.id,
          name: d.name,
          type: d.type,
          internet: acc!.internet.action,
          source: acc!.internet.source,
          vlans: acc!.vlans.map((v) => v.name),
        })),
        citations: rows.map(({ d }) => this.cite('device', d)),
      };
    }
    throw new ToolError('Give "device" (a device id or name) or "internet": true');
  }

  private blast(ref: string, siteId?: string): ToolResult {
    const d = this.device(ref, siteId);
    const r = deviceBlastRadius(this.db, this.app.integrations, d.siteId, d.id);
    const ids = [d.id, ...r.devices.map((x) => x.id)];
    const devs = this.db.select().from(s.devices).where(inArray(s.devices.id, ids)).all();
    const svcIds = r.services.map((x) => x.id);
    const svcs = svcIds.length
      ? this.db.select().from(s.services).where(inArray(s.services.id, svcIds)).all()
      : [];
    return {
      data: { device: d.name, ...r },
      citations: [...devs.map((x) => this.cite('device', x)), ...svcs.map((x) => this.cite('service', x))],
    };
  }

  private lintIssues(severity: string | undefined, site?: string): ToolResult {
    const report = this.app.lint.report(this.siteId(site));
    const rows = report.findings.filter((f) => !severity || f.severity === severity).slice(0, 100);
    const cites = new Map<string, Citation>();
    for (const f of rows)
      if (f.entity)
        cites.set(`${f.entity.type}:${f.entity.id}`, {
          type: f.entity.type,
          id: f.entity.id,
          name: f.entity.label,
          url: f.url,
        });
    return {
      data: {
        counts: report.counts,
        findings: rows.map((f) => ({
          severity: f.severity,
          rule: f.ruleId,
          message: f.message,
          about: f.entity?.label ?? null,
          fix: f.fixHint,
        })),
      },
      citations: [...cites.values()],
    };
  }

  private searchCatalog(query: string, category?: string): ToolResult {
    const pat = `%${query.trim().replace(/[%_]/g, '')}%`;
    const where: SQL[] = [
      or(like(s.catalogItems.name, pat), like(s.catalogItems.vendor, pat), like(s.catalogItems.model, pat))!,
    ];
    if (category) where.push(eq(s.catalogItems.category, category));
    const rows = this.db
      .select()
      .from(s.catalogItems)
      .where(and(...where))
      .orderBy(asc(s.catalogItems.category), asc(s.catalogItems.name))
      .limit(25)
      .all();
    const prices = latestPrices(
      this.db,
      rows.map((r) => r.id),
    );
    return {
      data: rows.map((r) => ({
        id: r.id,
        category: r.category,
        name: r.name,
        vendor: r.vendor,
        model: r.model,
        generic: r.isGeneric,
        price: prices.get(r.id) ?? null,
      })),
      citations: rows.map((r) => this.cite('catalog_item', r)),
    };
  }

  // ------------------------------------------------------------------------ the one write

  private async propose(
    a: { title: string; summary: string; changes: PlanChange[]; siteId?: string },
    caller: ToolCaller,
  ): Promise<ToolResult> {
    if (RANK[caller.user.role] < RANK.editor)
      throw new ToolError('Proposing changes needs an Editor or Owner account; this one is a Viewer');
    const siteId = this.siteId(a.siteId);
    const store = this.app.branches;
    const role: Role = 'editor';
    const actor: Actor = { ...caller.actor, role };
    const branch = mutate(this.db, { actor }, (m) =>
      m.create<typeof s.planBranches.$inferSelect>('plan_branch', {
        siteId,
        name: a.title,
        description: a.summary.slice(0, 500) || null,
        createdBy: caller.actor.name,
        status: 'open',
      }),
    );
    const drop = () => {
      store.removeFiles(branch.id);
      mutate(this.db, { actor }, (m) => m.delete('plan_branch', branch.id));
    };
    try {
      store.createFiles(branch.id);
    } catch (e) {
      mutate(this.db, { actor }, (m) => m.delete('plan_branch', branch.id));
      throw e;
    }

    const token = crypto.randomBytes(32).toString('base64url');
    grants.set(token, { user: { ...caller.user, role }, actor, branch: branch.id });
    const refs = new Map<string, string>();
    const cites: Citation[] = [];
    try {
      for (const [i, c] of a.changes.entries()) {
        const where = `Change ${i + 1} (${c.op} ${c.type})`;
        let values: Record<string, unknown> = {};
        try {
          values = c.op === 'delete' ? {} : resolveRefs(c.values, refs);
        } catch (e) {
          throw new ToolError(`${where}: ${(e as Error).message}`);
        }
        const req = this.request(c, values, siteId, branch.id);
        const res = await this.app.inject({
          method: req.method,
          url: `/api/v1${req.url}`,
          headers: {
            'x-homenet-internal': token,
            'x-homenet-branch': branch.id,
            ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          payload: req.body === undefined ? undefined : JSON.stringify(req.body),
        });
        if (res.statusCode >= 400) {
          let msg = res.body;
          try {
            const j = res.json() as { error?: { message?: string; details?: unknown }; message?: string };
            const err = j.error ?? j;
            msg = err.message ?? msg;
            if ('details' in err && err.details) msg += ` ${JSON.stringify(err.details).slice(0, 600)}`;
          } catch {
            /* plain text */
          }
          throw new ToolError(`${where} was refused: ${msg}`);
        }
        if (c.op === 'create' && res.body) {
          const row = res.json() as Row | null;
          if (row && typeof row.id === 'string') {
            if (c.ref) refs.set(c.ref, row.id);
            if (c.type !== 'firewall_policy') cites.push(this.cite(c.type, row));
          }
        }
      }
    } catch (e) {
      drop();
      throw e;
    } finally {
      grants.delete(token);
    }
    return {
      data: {
        branch: { id: branch.id, name: branch.name },
        changes: a.changes.length,
        created: Object.fromEntries(refs),
        note: 'The changes are on a new plan branch. Nothing on main changed until a person reviews and merges it.',
      },
      citations: cites,
      branch: { id: branch.id, name: branch.name, changes: a.changes.length },
    };
  }

  private request(
    c: PlanChange,
    values: Record<string, unknown>,
    siteId: string,
    branchId: string,
  ): { method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; url: string; body?: unknown } {
    if (c.type === 'firewall_policy') {
      // Policy is a VLAN × VLAN matrix: create/update set a cell, delete clears it.
      if (c.op === 'delete') {
        const cell = this.app.branches
          .db(branchId)
          ?.select()
          .from(s.firewallPolicies)
          .where(eq(s.firewallPolicies.id, c.id))
          .get();
        if (!cell) throw new ToolError(`No firewall policy cell ${c.id}`);
        return {
          method: 'PUT',
          url: '/policy/cells',
          body: { siteId, srcVlanId: cell.srcVlanId, dstVlanId: cell.dstVlanId, action: null, ports: [] },
        };
      }
      return { method: 'PUT', url: '/policy/cells', body: { siteId, ports: [], ...values } };
    }
    const base = ROUTE[c.type];
    if (c.op === 'create') return { method: 'POST', url: base, body: { siteId, ...values } };
    if (c.op === 'update')
      return { method: 'PATCH', url: `${base}/${encodeURIComponent(c.id)}`, body: values };
    return { method: 'DELETE', url: `${base}/${encodeURIComponent(c.id)}` };
  }

  // ------------------------------------------------------------------------ context mode

  /** The plan in brief, for models without tool support. */
  digest(siteId: string): PlanDigest {
    const snap = loadSnapshot(this.db, siteId);
    const site = this.db.select({ name: s.sites.name }).from(s.sites).where(eq(s.sites.id, siteId)).get();
    const vname = (id: string | null) => (id ? (snap.vlan.get(id)?.name ?? '?') : '?');
    const svcIds = snap.services.map((x) => x.id);
    const deps = svcIds.length
      ? this.db.select().from(s.serviceDeps).where(inArray(s.serviceDeps.serviceId, svcIds)).all()
      : [];
    const svcName = new Map(snap.services.map((x) => [x.id, x.name]));
    return {
      siteName: site?.name ?? siteId,
      vlans: snap.vlans.map((v) => ({
        vid: v.vid,
        name: v.name,
        role: v.role ?? '',
        cidrs: snap.subnets.filter((n) => n.vlanId === v.id).map((n) => n.cidr),
      })),
      policies: snap.policies.map((p) => ({
        from: vname(p.srcVlanId),
        to: vname(p.dstVlanId),
        action: p.action,
        ports: p.ports,
      })),
      devices: snap.devices
        .filter((d) => d.status !== 'retired')
        .map((d) => {
          const b = this.deviceBrief(snap, d);
          const up = this.peers(snap, d.id)[0];
          return {
            id: d.id,
            name: d.name,
            type: d.type,
            status: d.status,
            room: b.room,
            vlans: b.vlans,
            ips: b.ips,
            internet: b.internet == null ? null : b.internet !== 'deny',
            uplink: up ? `${up.peer} ${up.peerPort}` : null,
          };
        }),
      services: snap.services.map((x) => ({
        id: x.id,
        name: x.name,
        host: x.hostDeviceId ? (snap.device.get(x.hostDeviceId)?.name ?? null) : null,
        exposure: x.exposure,
        requires: deps
          .filter((d) => d.serviceId === x.id)
          .map((d) => svcName.get(d.dependsOnServiceId) ?? '?'),
      })),
      issues: this.app.lint
        .report(siteId)
        .findings.filter((f) => f.severity !== 'info')
        .map((f) => ({ severity: f.severity, message: f.message })),
    };
  }
}
