/**
 * Integrations (Phase 16): Home Assistant, OPNsense/pfSense, UniFi/Omada, Proxmox/Docker, SNMP,
 * Pi-hole/AdGuard, NUT and Uptime Kuma, plus kinds that extensions contribute.
 *
 * How data gets in: an agent on the LAN runs each kind's fixed, read-only requests with a
 * credential from its host's credentials file and sends back the responses, masked on the host
 * (an `integration-fetch` job); or someone pastes/uploads the same responses. The server masks
 * again, parses them into normalized data (shared/integration-parsers) and keeps only that. Raw
 * responses are never stored.
 *
 * What comes out: proposals to add or fill in plan rows (each one picked by a person, audited,
 * applied on main), drift between the source and the plan, MAC sightings, live facts on device
 * pages, UPS readings for the power playbook, and automations for the blast radius.
 *
 * The integration row is an audited entity (its settings); its state (last sync, the data) is an
 * observation and isn't, like config_target_state.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  BUNDLE_MAX_BYTES,
  INTEGRATION_DEFS,
  INTEGRATION_KINDS,
  IntegrationParseError,
  PROPOSAL_KINDS,
  deviceFacts,
  isAgentOnline,
  maskBundle,
  matchDevices,
  planMeshLinks,
  type PlanMeshLink,
  nowIso,
  parseCidr,
  parseIntegration,
  reconcileIntegration,
  shouldShutdown,
  uniqueName,
  withPortRates,
  zDeviceCreate,
  zDhcpRangeCreate,
  zIntegrationData,
  zIpCreate,
  zLinkCreate,
  zServiceCreate,
  zSsidCreate,
  zSubnetCreate,
  zVlanCreate,
  type DeviceIntegrationFacts,
  type DeviceMatch,
  type DeviceRef,
  type DriftItem,
  type IntegrationBundle,
  type IntegrationData,
  type IntegrationDef,
  type IntegrationKind,
  type IntegrationPlan,
  type IntegrationTransport,
  type JobResult,
  type PlaybookSettings,
  type Proposal,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { badRequest, notFound } from '../core/errors.js';
import { mutate, type Actor, type Mutator } from '../core/mutate.js';
import { bus } from '../core/bus.js';
import { syncMacAlerts } from '../core/alerts.js';
import { loadSnapshot, type SiteSnapshot } from '../core/snapshot.js';
import { recordSightings } from '../modules/security.js';
import { createDevice } from '../modules/devices/service.js';
import { addIp } from '../modules/io.js';
import { checkRange, checkSubnet, resolveIp } from '../modules/network/ipam.js';
import { assertVidFree } from '../modules/network/vlans.js';
import { checkSsid } from '../modules/wifi.js';
import { checkNewLink } from '../modules/interfaces.js';
import type { ExtensionManager } from '../extensions/manager.js';
import { agentConfigOf, type AgentService, type JobRow } from './service.js';
import type { UpsReadingView } from './ops.js';

export type IntegrationRow = typeof s.integrations.$inferSelect;
type StateRow = typeof s.integrationState.$inferSelect;

const SCHEDULE_ACTOR = 'schedule';
const HOSTNAME_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$/;

/** A kind someone can add: built in, or from an enabled extension (paste only). */
export interface IntegrationKindInfo {
  kind: string;
  label: string;
  description: string;
  requests: IntegrationDef['requests'];
  features: IntegrationDef['features'];
  transports: IntegrationTransport[];
  defaultTransport: IntegrationTransport | null;
  defaultPort: number;
  credential: IntegrationDef['credential'];
  credentialHint: string;
  everyMin: number;
  options: IntegrationDef['options'];
  /** The extension that provides it; null for built-in kinds. */
  extension: { id: string; name: string } | null;
  /** An agent can fetch it (built-in kinds); extension kinds are pasted. */
  fetchable: boolean;
}

export interface IntegrationSummary {
  devices: number;
  services: number;
  clients: number;
  networks: number;
  proposals: number;
  drift: number;
}

export interface IntegrationView extends IntegrationRow {
  label: string;
  /** The kind is known (built in, or its extension is running). */
  known: boolean;
  fetchable: boolean;
  deviceName: string | null;
  agentName: string | null;
  agentOnline: boolean;
  state: Omit<StateRow, 'data'> | null;
  summary: IntegrationSummary | null;
}

export interface IntegrationDetail {
  integration: IntegrationView;
  data: IntegrationData | null;
  matches: Record<string, DeviceMatch>;
  proposals: Array<Proposal & { ignored: boolean }>;
  drift: DriftItem[];
}

export interface ApplyResult {
  applied: Array<{ id: string; title: string; entityType: string; entityId: string }>;
  skipped: Array<{ id: string; title: string; reason: string }>;
}

/** The plan as reconcile sees it. */
export function integrationPlan(snap: SiteSnapshot): IntegrationPlan {
  return {
    devices: snap.devices.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      status: d.status,
      hostname: d.hostname,
      vendor: d.vendor,
      model: d.model,
      firmware: d.firmware,
      serial: d.serial,
      os: d.os,
      macs: d.macs,
      critical: d.critical,
    })),
    interfaces: snap.interfaces.map((i) => ({ id: i.id, deviceId: i.deviceId, name: i.name, mac: i.mac })),
    links: snap.links.map((l) => ({ aInterfaceId: l.aInterfaceId, bInterfaceId: l.bInterfaceId })),
    ips: snap.ips.map((x) => ({
      deviceId: x.deviceId,
      address: x.address,
      dnsName: x.dnsName,
      kind: x.kind,
    })),
    iot: snap.iot.map((x) => ({
      deviceId: x.deviceId,
      protocol: x.protocol,
      parentDeviceId: x.parentDeviceId,
      integration: x.integration,
    })),
    vlans: snap.vlans.map((v) => ({ id: v.id, vid: v.vid, name: v.name })),
    subnets: snap.subnets.map((x) => ({ id: x.id, vlanId: x.vlanId, cidr: x.cidr, gateway: x.gateway })),
    dhcpRanges: snap.ranges.map((r) => ({ subnetId: r.subnetId, start: r.start, end: r.end })),
    ssids: snap.ssids.map((x) => ({ name: x.name, vlanId: x.vlanId, security: x.security })),
    services: snap.services.map((x) => ({
      id: x.id,
      name: x.name,
      kind: x.kind,
      hostDeviceId: x.hostDeviceId,
      parentServiceId: x.parentServiceId,
      version: x.version,
      webUrl: x.webUrl,
    })),
    policies: snap.policies.map((p) => ({
      srcVlanId: p.srcVlanId,
      dstVlanId: p.dstVlanId,
      action: p.action,
      ports: p.ports,
    })),
  };
}

const isBuiltin = (kind: string): kind is IntegrationKind =>
  (INTEGRATION_KINDS as readonly string[]).includes(kind);

const bundleBytes = (b: IntegrationBundle) => Object.values(b).reduce((n, v) => n + Buffer.byteLength(v), 0);

export class IntegrationService {
  constructor(
    private readonly db: Db,
    private readonly agents: AgentService,
    private readonly extensions: ExtensionManager | null,
    private readonly log: (m: string) => void = () => {},
  ) {
    agents.onJobResult((job, result) => {
      if (job.kind === 'integration-fetch') this.onFetch(job, result);
    });
  }

  // =========================================================================== kinds & rows

  kinds(): IntegrationKindInfo[] {
    const builtin = Object.values(INTEGRATION_DEFS).map((d): IntegrationKindInfo => ({
      kind: d.kind,
      label: d.label,
      description: d.description,
      requests: d.requests,
      features: d.features,
      transports: d.transports,
      defaultTransport: d.defaultTransport,
      defaultPort: d.defaultPort,
      credential: d.credential,
      credentialHint: d.credentialHint,
      everyMin: d.everyMin,
      options: d.options,
      extension: null,
      fetchable: true,
    }));
    const ext = (this.extensions?.integrationKinds() ?? []).map((x): IntegrationKindInfo => ({
      kind: x.kind,
      label: x.label,
      description: x.description,
      requests: x.requests,
      features: [],
      transports: [],
      defaultTransport: null,
      defaultPort: 0,
      credential: 'none',
      credentialHint: '',
      everyMin: 0,
      options: [],
      extension: { id: x.extensionId, name: x.extensionName },
      fetchable: false,
    }));
    return [...builtin, ...ext];
  }

  kind(kind: string): IntegrationKindInfo | undefined {
    return this.kinds().find((k) => k.kind === kind);
  }

  row(id: string): IntegrationRow {
    const r = this.db.select().from(s.integrations).where(eq(s.integrations.id, id)).get();
    if (!r) throw notFound('integration', id);
    return r;
  }

  private stateOf(id: string): StateRow | undefined {
    return this.db.select().from(s.integrationState).where(eq(s.integrationState.integrationId, id)).get();
  }

  /** Data from the last good sync, validated (it was stored by this code, but schemas move on). */
  dataOf(id: string): { data: IntegrationData; at: string | null } | null {
    const st = this.stateOf(id);
    if (!st?.data) return null;
    const parsed = zIntegrationData.safeParse(st.data);
    return parsed.success ? { data: parsed.data, at: st.dataAt } : null;
  }

  /**
   * Fill defaults and check a new or edited integration: the kind exists, the transport suits
   * it, and the device and agent belong to its site.
   */
  normalize<
    T extends {
      siteId: string;
      kind: string;
      transport?: string | null;
      everyMin?: number | null;
      deviceId?: string | null;
      agentId?: string | null;
    },
  >(d: T, isNew: boolean): T & { transport: string; everyMin: number } {
    const k = this.kind(d.kind);
    if (!k && isNew) throw badRequest(`Unknown integration kind "${d.kind}"`);
    const transport = d.transport ?? k?.defaultTransport ?? 'https';
    if (k?.fetchable && !k.transports.includes(transport as IntegrationTransport))
      throw badRequest(`${k.label} is reached over ${k.transports.join(' or ')}, not ${transport}`);
    if (d.deviceId) {
      const dev = this.db.select().from(s.devices).where(eq(s.devices.id, d.deviceId)).get();
      if (!dev || dev.siteId !== d.siteId) throw notFound('device', d.deviceId);
    }
    if (d.agentId) {
      if (k && !k.fetchable) throw badRequest(`${k.label} comes from an extension: paste its responses`);
      const a = this.db.select().from(s.agents).where(eq(s.agents.id, d.agentId)).get();
      if (!a || a.siteId !== d.siteId) throw notFound('agent', d.agentId);
    }
    return { ...d, transport, everyMin: d.everyMin ?? k?.everyMin ?? 0 };
  }

  private reconcileOpts(r: IntegrationRow) {
    return { integrationKind: r.kind, label: r.name, selfDeviceId: r.deviceId };
  }

  list(siteId: string): IntegrationView[] {
    const rows = this.db
      .select()
      .from(s.integrations)
      .where(eq(s.integrations.siteId, siteId))
      .orderBy(asc(s.integrations.name))
      .all();
    if (!rows.length) return [];
    const plan = integrationPlan(loadSnapshot(this.db, siteId));
    return rows.map((r) => this.view(r, plan));
  }

  private view(r: IntegrationRow, plan: IntegrationPlan | null): IntegrationView {
    const k = this.kind(r.kind);
    const dev = r.deviceId
      ? this.db.select({ name: s.devices.name }).from(s.devices).where(eq(s.devices.id, r.deviceId)).get()
      : undefined;
    const a = r.agentId ? this.db.select().from(s.agents).where(eq(s.agents.id, r.agentId)).get() : undefined;
    const st = this.stateOf(r.id);
    let summary: IntegrationSummary | null = null;
    const data = this.dataOf(r.id)?.data;
    if (data && plan) {
      const rec = reconcileIntegration(data, plan, this.reconcileOpts(r));
      const ignored = new Set(r.ignored);
      summary = {
        devices: data.devices.length,
        services: data.services.length,
        clients: data.clients.length,
        networks: data.networks.length,
        proposals: rec.proposals.filter((p) => !ignored.has(p.id)).length,
        drift: rec.drift.length,
      };
    }
    const { data: _d, ...state } = st ?? ({} as StateRow);
    return {
      ...r,
      label: k?.label ?? r.kind,
      known: !!k,
      fetchable: !!k?.fetchable,
      deviceName: dev?.name ?? null,
      agentName: a?.name ?? null,
      agentOnline: !!a && !a.revoked && isAgentOnline(a.lastSeen, agentConfigOf(a).reportSec, Date.now()),
      state: st ? state : null,
      summary,
    };
  }

  detail(id: string): IntegrationDetail {
    const r = this.row(id);
    const plan = integrationPlan(loadSnapshot(this.db, r.siteId));
    const integration = this.view(r, plan);
    const data = this.dataOf(id)?.data ?? null;
    if (!data) return { integration, data: null, matches: {}, proposals: [], drift: [] };
    const rec = reconcileIntegration(data, plan, this.reconcileOpts(r));
    const ignored = new Set(r.ignored);
    return {
      integration,
      data,
      matches: rec.matches,
      proposals: rec.proposals.map((p) => ({ ...p, ignored: ignored.has(p.id) })),
      drift: rec.drift,
    };
  }

  // =========================================================================== syncing

  /** Queue a fetch on the integration's agent now. */
  sync(id: string, by: string): JobRow {
    const r = this.row(id);
    if (!isBuiltin(r.kind)) throw badRequest(`${r.name} comes from an extension: paste its responses`);
    if (!r.agentId) throw badRequest(`${r.name} has no agent to fetch it; paste the responses instead`);
    if (!r.host && r.transport !== 'socket') throw badRequest(`${r.name} has no host`);
    const pending = this.pendingFetch(r.id);
    if (pending) return pending;
    const def = INTEGRATION_DEFS[r.kind];
    const job = this.agents.enqueue(
      r.agentId,
      {
        kind: 'integration-fetch',
        integration: r.kind,
        transport: r.transport as IntegrationTransport,
        host: r.host,
        port: r.port || def.defaultPort,
        credentialRef: r.credentialRef,
        fingerprint: r.fingerprint ?? '',
        options: r.options,
      },
      by,
      { groupId: r.id },
    );
    this.setState(r, { lastAttemptAt: nowIso(), lastJobId: job.id, lastStatus: 'pending', lastError: null });
    return job;
  }

  private pendingFetch(id: string): JobRow | undefined {
    return this.db
      .select()
      .from(s.agentJobs)
      .where(
        and(
          eq(s.agentJobs.groupId, id),
          eq(s.agentJobs.kind, 'integration-fetch'),
          inArray(s.agentJobs.status, ['queued', 'sent']),
        ),
      )
      .get();
  }

  private setState(r: IntegrationRow, set: Partial<typeof s.integrationState.$inferInsert>) {
    this.db
      .insert(s.integrationState)
      .values({ integrationId: r.id, ...set })
      .onConflictDoUpdate({ target: s.integrationState.integrationId, set })
      .run();
    bus.publish([
      { type: 'entity', entityType: 'integration', entityId: r.id, op: 'update', siteId: r.siteId },
    ]);
  }

  private onFetch(job: JobRow, result: JobResult) {
    const r = job.groupId
      ? this.db.select().from(s.integrations).where(eq(s.integrations.id, job.groupId)).get()
      : undefined;
    if (!r) return;
    if (!result.ok || !result.bundle) {
      this.setState(r, {
        lastStatus: 'failed',
        lastError: (result.error ?? 'No responses returned').slice(0, 1000),
        lastJobId: job.id,
      });
      return;
    }
    // Built-in kinds parse synchronously, so this has finished when the call returns.
    this.ingest(r, result.bundle, {
      source: 'agent',
      jobId: job.id,
      fingerprint: result.fingerprint ?? null,
    }).catch((e: Error) => {
      this.setState(r, { lastStatus: 'failed', lastError: e.message.slice(0, 1000), lastJobId: job.id });
    });
  }

  /** Pasted or uploaded responses. */
  async paste(id: string, bundle: IntegrationBundle): Promise<IntegrationView> {
    const r = this.row(id);
    try {
      await this.ingest(r, bundle, { source: isBuiltin(r.kind) ? 'pasted' : 'extension' });
    } catch (e) {
      if (e instanceof IntegrationParseError) throw badRequest(e.message);
      throw e;
    }
    return this.view(this.row(id), integrationPlan(loadSnapshot(this.db, r.siteId)));
  }

  /**
   * Mask, parse and keep one sync's data. Public for the demo seed and tests. Clients become MAC
   * sightings (so unknown-device alerts see them); a fingerprint is pinned on the first fetch.
   */
  async ingest(
    r: IntegrationRow,
    bundle: IntegrationBundle,
    o: { source: 'agent' | 'pasted' | 'extension'; jobId?: string; fingerprint?: string | null; at?: string },
  ): Promise<IntegrationData> {
    if (bundleBytes(bundle) > BUNDLE_MAX_BYTES)
      throw badRequest(`The responses are over ${BUNDLE_MAX_BYTES / 1_000_000} MB`);
    const masked = maskBundle(bundle);
    let data: IntegrationData;
    if (isBuiltin(r.kind)) data = parseIntegration(r.kind, masked);
    else if (this.extensions) data = await this.extensions.parseIntegration(r.kind, masked);
    else throw badRequest(`Unknown integration kind "${r.kind}"`);

    const at = o.at ?? nowIso();
    const prev = this.dataOf(r.id);
    if (prev?.at && data.ports.length) {
      const dt = (Date.parse(at) - Date.parse(prev.at)) / 1000;
      data = { ...data, ports: withPortRates(data.ports, prev.data.ports, dt) };
    }
    const sightings = data.clients
      .filter((c) => c.mac)
      .map((c) => ({ mac: c.mac, ip: c.ip ?? null, hostname: c.hostname ?? null }));
    if (sightings.length || (o.fingerprint && !r.fingerprint)) {
      mutate(this.db, { actor: { id: null, name: `Integration ${r.name}`, role: 'editor' } }, (m) => {
        if (o.fingerprint && !r.fingerprint) m.update('integration', r.id, { fingerprint: o.fingerprint });
        if (sightings.length) {
          recordSightings(m, r.siteId, `integration:${r.name}`.slice(0, 60), sightings);
          syncMacAlerts(m, r.siteId);
        }
      });
    }
    this.setState(r, {
      lastStatus: 'ok',
      lastSuccessAt: at,
      lastError: null,
      ...(o.jobId ? { lastJobId: o.jobId } : {}),
      ...(o.source !== 'agent' ? { lastAttemptAt: at } : {}),
      data,
      dataAt: at,
      dataSource: o.source,
    });
    return data;
  }

  /** Fetch every due integration whose agent is online. Called by the ops tick. */
  tick(now = Date.now()) {
    const rows = this.db.select().from(s.integrations).where(eq(s.integrations.enabled, true)).all();
    for (const r of rows) {
      if (!r.agentId || r.everyMin <= 0 || !isBuiltin(r.kind)) continue;
      const st = this.stateOf(r.id);
      if (st?.lastAttemptAt && now - Date.parse(st.lastAttemptAt) < r.everyMin * 60_000) continue;
      const a = this.db.select().from(s.agents).where(eq(s.agents.id, r.agentId)).get();
      if (!a || a.revoked || !isAgentOnline(a.lastSeen, agentConfigOf(a).reportSec, now)) continue;
      try {
        this.sync(r.id, SCHEDULE_ACTOR);
      } catch (e) {
        this.log(`[integrations] ${r.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  // =========================================================================== proposals

  setIgnored(id: string, proposalIds: string[], ignore: boolean, actor: Actor) {
    const r = this.row(id);
    const set = new Set(r.ignored);
    for (const p of proposalIds) {
      if (ignore) set.add(p);
      else set.delete(p);
    }
    return mutate(this.db, { actor }, (m) =>
      m.update<IntegrationRow>('integration', r.id, { ignored: [...set].slice(-5000) }),
    );
  }

  /**
   * Apply the picked proposals to main, each in its own audited transaction, in dependency order.
   * One that fails, or needs one that wasn't picked or failed, is skipped with the reason.
   */
  apply(id: string, proposalIds: string[], actor: Actor): ApplyResult {
    const r = this.row(id);
    const data = this.dataOf(id)?.data;
    if (!data) throw badRequest(`${r.name} has no data yet: sync it or paste its responses`);
    const plan = integrationPlan(loadSnapshot(this.db, r.siteId));
    const rec = reconcileIntegration(data, plan, this.reconcileOpts(r));
    const byId = new Map(rec.proposals.map((p) => [p.id, p]));
    const out: ApplyResult = { applied: [], skipped: [] };
    const picked = new Set<string>();
    for (const pid of new Set(proposalIds)) {
      if (byId.has(pid)) picked.add(pid);
      else out.skipped.push({ id: pid, title: pid, reason: 'No longer proposed (the plan or data changed)' });
    }
    const order = (p: Proposal) => PROPOSAL_KINDS.indexOf(p.kind);
    let pending = [...picked].map((pid) => byId.get(pid)!).sort((a, b) => order(a) - order(b));
    const created = new Map<string, string>();
    const failed = new Set<string>();

    while (pending.length) {
      const ready = pending.filter((p) =>
        p.needs.every((n) => created.has(n) || failed.has(n) || !picked.has(n)),
      );
      // A cycle in `needs` would stall; reconcile doesn't make one, but don't hang on it.
      const batch = ready.length ? ready : [pending[0]!];
      for (const p of batch) {
        const missing = p.needs.find((n) => !created.has(n));
        if (missing) {
          const dep = byId.get(missing);
          failed.add(p.id);
          out.skipped.push({
            id: p.id,
            title: p.title,
            reason: picked.has(missing)
              ? `Needs “${dep?.title ?? missing}”, which wasn't applied`
              : `Needs “${dep?.title ?? missing}”: pick it too`,
          });
          continue;
        }
        try {
          const res = mutate(this.db, { actor }, (m) => this.applyOne(m, r, p, created));
          created.set(p.id, res.entityId);
          out.applied.push({ id: p.id, title: p.title, ...res });
        } catch (e) {
          failed.add(p.id);
          out.skipped.push({ id: p.id, title: p.title, reason: e instanceof Error ? e.message : String(e) });
        }
      }
      const done = new Set(batch.map((p) => p.id));
      pending = pending.filter((p) => !done.has(p.id));
    }
    return out;
  }

  private applyOne(
    m: Mutator,
    r: IntegrationRow,
    p: Proposal,
    created: Map<string, string>,
  ): { entityType: string; entityId: string } {
    const siteId = r.siteId;
    const device = (ref: DeviceRef): string => {
      const id = 'deviceId' in ref ? ref.deviceId : created.get(ref.proposalId);
      if (!id) throw badRequest('A device it needs is missing');
      const d = m.get<{ siteId: string }>('device', id);
      if (!d || d.siteId !== siteId) throw notFound('device', id);
      return id;
    };
    const ref = <K extends string>(x: Record<K, string> | { proposalId: string } | null, key: K) => {
      if (!x) return null;
      if ('proposalId' in x) {
        const id = created.get(x.proposalId);
        if (!id) throw badRequest('Something it needs is missing');
        return id;
      }
      return (x as Record<K, string>)[key];
    };
    const note = `From ${r.name}`;
    const pl = p.payload;
    switch (pl.kind) {
      case 'device.create': {
        const snap = loadSnapshot(m.tx, siteId);
        const taken = new Set(snap.devices.map((d) => d.name.toLowerCase()));
        const host = pl.hostname?.split('.')[0] ?? null;
        const dev = createDevice(
          m,
          zDeviceCreate.parse({
            siteId,
            name: uniqueName(pl.name.trim().slice(0, 76) || 'Device', taken),
            type: pl.type,
            status: 'active',
            vendor: pl.vendor?.slice(0, 80) ?? null,
            model: pl.model?.slice(0, 80) ?? null,
            firmware: pl.firmware?.slice(0, 80) ?? null,
            serial: pl.serial?.slice(0, 80) ?? null,
            hostname: host && HOSTNAME_RE.test(host) && host.length <= 63 ? host : null,
            macs: pl.macs.slice(0, 32),
            notes: note,
          }),
        );
        for (const ip of pl.ips) addIp(m, snap, siteId, dev.id, ip, 'dynamic');
        if (pl.macs.length) syncMacAlerts(m, siteId);
        return { entityType: 'device', entityId: dev.id };
      }
      case 'device.update': {
        const cur = m.require<{ siteId: string; macs: string[] }>('device', pl.deviceId);
        if (cur.siteId !== siteId) throw notFound('device', pl.deviceId);
        const set: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(pl.set)) {
          if (v == null) continue;
          if (k === 'hostname') {
            const h = v.split('.')[0]!;
            if (HOSTNAME_RE.test(h) && h.length <= 63) set.hostname = h;
          } else set[k] = v.slice(0, 80);
        }
        const macs = [...new Set([...cur.macs, ...pl.addMacs])].slice(0, 32);
        if (macs.length !== cur.macs.length) set.macs = macs;
        if (Object.keys(set).length) m.update('device', pl.deviceId, set);
        if (pl.addIps.length) {
          const snap = loadSnapshot(m.tx, siteId);
          for (const ip of pl.addIps) addIp(m, snap, siteId, pl.deviceId, ip, 'dynamic');
        }
        if (set.macs) syncMacAlerts(m, siteId);
        return { entityType: 'device', entityId: pl.deviceId };
      }
      case 'iot.update': {
        const id = device(pl.device);
        const parent = pl.parent ? device(pl.parent) : null;
        if (parent === id) throw badRequest("A device can't be its own hub");
        const set = { protocol: pl.protocol, parentDeviceId: parent, integration: pl.integration };
        if (m.get('iot_details', id)) m.update('iot_details', id, set);
        else m.create('iot_details', { deviceId: id, ...set });
        return { entityType: 'iot_details', entityId: id };
      }
      case 'vlan.create': {
        const d = zVlanCreate.parse({
          siteId,
          vid: pl.vid,
          name: pl.name.trim().slice(0, 40) || `VLAN ${pl.vid}`,
        });
        assertVidFree(m, siteId, d.vid);
        const v = m.create<{ id: string }>('vlan', { ...d, notes: note });
        return { entityType: 'vlan', entityId: v.id };
      }
      case 'subnet.create': {
        const d = zSubnetCreate.parse({
          siteId,
          vlanId: ref(pl.vlan, 'vlanId'),
          cidr: pl.cidr,
          gateway: pl.gateway,
        });
        checkSubnet(m, siteId, d);
        const x = m.create<{ id: string }>('subnet', { ...d, family: parseCidr(d.cidr)!.family });
        return { entityType: 'subnet', entityId: x.id };
      }
      case 'dhcp.create': {
        const d = zDhcpRangeCreate.parse({
          subnetId: ref(pl.subnet, 'subnetId'),
          start: pl.start,
          end: pl.end,
        });
        const sub = m.require<{ siteId: string }>('subnet', d.subnetId);
        if (sub.siteId !== siteId) throw notFound('subnet', d.subnetId);
        checkRange(m, d.subnetId, d.start, d.end);
        const x = m.create<{ id: string }>('dhcp_range', d);
        return { entityType: 'dhcp_range', entityId: x.id };
      }
      case 'ip.create': {
        const d = zIpCreate.parse({
          siteId,
          address: pl.address,
          deviceId: pl.device ? device(pl.device) : null,
          kind: pl.ipKind,
          dnsName: pl.dnsName?.slice(0, 253) ?? null,
        });
        const x = m.create<{ id: string }>('ip_assignment', { ...d, ...resolveIp(m, d) });
        return { entityType: 'ip_assignment', entityId: x.id };
      }
      case 'ssid.create': {
        const d = zSsidCreate.parse({
          siteId,
          name: pl.name,
          vlanId: ref(pl.vlan, 'vlanId'),
          security: pl.security,
          bands: pl.bands.length ? pl.bands : undefined,
          hidden: pl.hidden,
          clientIsolation: pl.isolation,
          notes: note,
        });
        checkSsid(m, siteId, d);
        const x = m.create<{ id: string }>('ssid', d);
        return { entityType: 'ssid', entityId: x.id };
      }
      case 'service.create': {
        const parentId = ref(pl.parent, 'serviceId');
        let host = pl.host ? device(pl.host) : null;
        if (parentId) {
          const parent = m.require<{ siteId: string; hostDeviceId: string | null }>('service', parentId);
          if (parent.siteId !== siteId) throw notFound('service', parentId);
          host = host ?? parent.hostDeviceId;
        }
        const d = zServiceCreate.parse({
          siteId,
          name: pl.name.trim().slice(0, 80) || 'Service',
          kind: pl.serviceKind,
          hostDeviceId: host,
          parentServiceId: parentId,
          version: pl.version?.slice(0, 40) ?? null,
          ports: pl.ports.slice(0, 64),
          notes: [note, pl.notes].filter(Boolean).join('\n'),
        });
        const x = m.create<{ id: string }>('service', d);
        return { entityType: 'service', entityId: x.id };
      }
      case 'service.update': {
        const cur = m.require<{ siteId: string }>('service', pl.serviceId);
        if (cur.siteId !== siteId) throw notFound('service', pl.serviceId);
        const set: Record<string, unknown> = {};
        if (pl.set.version) set.version = pl.set.version.slice(0, 40);
        if (pl.set.hostDeviceId) set.hostDeviceId = device({ deviceId: pl.set.hostDeviceId });
        if (Object.keys(set).length) m.update('service', pl.serviceId, set);
        return { entityType: 'service', entityId: pl.serviceId };
      }
      case 'link.create': {
        const a = device(pl.a);
        const b = device(pl.b);
        if (a === b) throw badRequest('A cable needs two different devices');
        const aIf = this.portFor(m, a, pl.aPort);
        const bIf = this.portFor(m, b, pl.bPort);
        const d = zLinkCreate.parse({
          siteId,
          aInterfaceId: aIf,
          bInterfaceId: bIf,
          status: 'installed',
          notes: `${note} (${pl.source})`,
        });
        checkNewLink(m, d);
        const x = m.create<{ id: string }>('link', d);
        return { entityType: 'link', entityId: x.id };
      }
    }
  }

  /** The device's port with that name (or the same trailing number), else a new one. */
  private portFor(m: Mutator, deviceId: string, port: string): string {
    const ifaces = m.tx
      .select({
        id: s.interfaces.id,
        name: s.interfaces.name,
        deviceId: s.interfaces.deviceId,
        mac: s.interfaces.mac,
      })
      .from(s.interfaces)
      .where(eq(s.interfaces.deviceId, deviceId))
      .all();
    const name = port.trim().slice(0, 40) || 'uplink';
    const exact = ifaces.find((i) => i.name.toLowerCase() === name.toLowerCase());
    if (exact) return exact.id;
    const num = /(\d+)\D*$/.exec(name)?.[1];
    if (num) {
      const same = ifaces.filter((i) => /(\d+)\D*$/.exec(i.name)?.[1] === num);
      if (same.length === 1) return same[0]!.id;
    }
    const sort = ifaces.length;
    const x = m.create<{ id: string }>('interface', {
      deviceId,
      name,
      media: 'rj45',
      mode: 'access',
      poeCapable: false,
      poeStandard: 'none',
      taggedVlanIds: [],
      sort,
    });
    return x.id;
  }

  // =========================================================================== live data

  /** Every integration's facts about one plan device. */
  deviceFacts(deviceId: string): DeviceIntegrationFacts[] {
    const dev = this.db.select().from(s.devices).where(eq(s.devices.id, deviceId)).get();
    if (!dev) throw notFound('device', deviceId);
    const rows = this.db.select().from(s.integrations).where(eq(s.integrations.siteId, dev.siteId)).all();
    if (!rows.length) return [];
    const snap = loadSnapshot(this.db, dev.siteId);
    const plan = integrationPlan(snap);
    const upsNames = snap.upses.filter((u) => u.deviceId === deviceId && u.nutName).map((u) => u.nutName!);
    const out: DeviceIntegrationFacts[] = [];
    for (const r of rows) {
      const got = this.dataOf(r.id);
      if (!got) continue;
      const matches = Object.fromEntries(matchDevices(got.data, plan, r.deviceId));
      const f = deviceFacts(deviceId, got.data, matches, plan, {
        integrationId: r.id,
        integrationName: r.name,
        kind: r.kind,
        at: got.at,
        upsNames,
      });
      if (f) out.push(f);
    }
    return out;
  }

  /** Radio links the meshes report (Zigbee, Z-Wave, Thread), as plan device pairs, for the IoT map. */
  meshLinks(siteId: string): PlanMeshLink[] {
    const rows = this.db.select().from(s.integrations).where(eq(s.integrations.siteId, siteId)).all();
    let plan: IntegrationPlan | null = null;
    const seen = new Set<string>();
    const out: PlanMeshLink[] = [];
    for (const r of rows) {
      const got = this.dataOf(r.id);
      if (!got?.data.links.some((l) => l.source === 'mesh')) continue;
      plan ??= integrationPlan(loadSnapshot(this.db, siteId));
      const matches = Object.fromEntries(matchDevices(got.data, plan, r.deviceId));
      out.push(...planMeshLinks(got.data, matches, seen));
    }
    return out;
  }

  /** Home Assistant automations with the plan devices they use, for the blast radius. */
  automations(siteId: string): Array<{ id: string; name: string; source: string; deviceIds: string[] }> {
    const rows = this.db.select().from(s.integrations).where(eq(s.integrations.siteId, siteId)).all();
    let plan: IntegrationPlan | null = null;
    const out = [];
    for (const r of rows) {
      const got = this.dataOf(r.id);
      if (!got?.data.automations.length) continue;
      plan ??= integrationPlan(loadSnapshot(this.db, siteId));
      const matches = matchDevices(got.data, plan, r.deviceId);
      for (const a of got.data.automations) {
        if (!a.enabled) continue;
        const deviceIds = [
          ...new Set(a.deviceKeys.map((k) => matches.get(k)?.deviceId).filter((x): x is string => !!x)),
        ];
        if (deviceIds.length) out.push({ id: `${r.id}:${a.id}`, name: a.name, source: r.name, deviceIds });
      }
    }
    return out;
  }

  /**
   * Fresh UPS readings from NUT integrations, for the power playbook. A reading counts while it's
   * newer than three sync intervals (at least three minutes): an old "on battery" must not shut
   * anything down, and an old "online" must not hide an outage.
   */
  upsReadings(siteId: string, settings: PlaybookSettings, now = Date.now()): UpsReadingView[] {
    const rows = this.db
      .select()
      .from(s.integrations)
      .where(
        and(
          eq(s.integrations.siteId, siteId),
          eq(s.integrations.kind, 'nut'),
          eq(s.integrations.enabled, true),
        ),
      )
      .all();
    if (!rows.length) return [];
    const upses = this.db.select().from(s.upses).where(eq(s.upses.siteId, siteId)).all();
    const out: UpsReadingView[] = [];
    for (const r of rows) {
      const got = this.dataOf(r.id);
      if (!got?.at) continue;
      const maxAge = Math.max(3, 3 * (r.everyMin || 1)) * 60_000;
      if (now - Date.parse(got.at) > maxAge) continue;
      for (const u of got.data.ups) {
        const row = upses.find((x) => x.nutName && x.nutName.toLowerCase() === u.name.toLowerCase());
        const reading = {
          name: u.name,
          status: u.status,
          chargePct: u.chargePct ?? null,
          runtimeSec: u.runtimeSec ?? null,
        };
        out.push({
          agentId: r.agentId ?? '',
          agentName: r.name,
          deviceId: row?.deviceId ?? (got.data.ups.length === 1 ? r.deviceId : null),
          ...reading,
          shouldShutdown: shouldShutdown(reading, settings),
          integrationId: r.id,
        });
      }
    }
    return out;
  }

  /** For routes that edit a row: refuse a kind change, reset the pin when the endpoint moves. */
  editPatch(cur: IntegrationRow, patch: Record<string, unknown>): Record<string, unknown> {
    const moved =
      (patch.host !== undefined && patch.host !== cur.host) ||
      (patch.port !== undefined && patch.port !== cur.port) ||
      (patch.transport !== undefined && patch.transport !== cur.transport);
    return moved ? { ...patch, fingerprint: null } : patch;
  }
}
