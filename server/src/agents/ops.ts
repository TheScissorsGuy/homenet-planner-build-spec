/**
 * Operations on the server side (Phase 15): control actions, discovery sweeps and their approval
 * queue, config backups (pull, mask, version, diff, change alerts), the power-loss playbook and
 * its runs, backup coverage, and alert muting by maintenance windows.
 *
 * Everything works on main (the real network). Requests for actions, sweeps and pulls are audited;
 * pull results, sweep results and run progress are observations and aren't (like agent reports).
 * The server never holds a device credential: a config target names a key in the agent host's
 * local credentials file, and the agent masks secrets before anything leaves the host (the server
 * masks again on arrival).
 */
import { and, asc, desc, eq, gt, inArray, lte, ne } from 'drizzle-orm';
import {
  BACKUP_EXPECTED_TYPES,
  DEFAULT_PLAYBOOK_SETTINGS,
  actionParams,
  advanceRun,
  backupCoverage,
  checkAction,
  configPreset,
  coverageSummary,
  describeAction,
  diffHunks,
  diffLines,
  diffStats,
  discoveryCidrErrors,
  isAgentOnline,
  markStep,
  maskSecrets,
  mdnsTypeHint,
  mergeSweep,
  mutingWindow,
  normalizeConfig,
  nowIso,
  planDiscovery,
  planPlaybook,
  shouldShutdown,
  startRun,
  sweepToDiscovered,
  uniqueName,
  upsOnLine,
  uuidv7,
  windowCovers,
  zDeviceCreate,
  zPlaybookSettings,
  type ActionRequest,
  type AgentControls,
  type CoverageConfig,
  type CoveragePlan,
  type CoverageSubject,
  type DiffHunk,
  type JobResult,
  type PlaybookDevice,
  type PlaybookPlan,
  type PlaybookRunKind,
  type PlaybookRunMode,
  type PlaybookRunState,
  type PlaybookSettings,
  type RunObservation,
  type WindowLike,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { mutate, type Actor, type Mutator } from '../core/mutate.js';
import { bus } from '../core/bus.js';
import { syncMacAlerts } from '../core/alerts.js';
import { loadSnapshot } from '../core/snapshot.js';
import { getSetting, putSetting } from '../modules/misc.js';
import { recordSightings } from '../modules/security.js';
import { createDevice } from '../modules/devices/service.js';
import { addIp, planIndex } from '../modules/io.js';
import { backupNetPlan } from '../modules/backupnet.js';
import { sha256Hex } from './keys.js';
import { agentConfigOf, type AgentRow, type AgentService, type JobRow } from './service.js';
import type { IntegrationService } from './integrations.js';

export const CONFIG_ALERT_SOURCE = 'config-change';
/** Distinct versions kept per config target; older ones are pruned. */
export const CONFIG_VERSIONS_KEPT = 200;
const PLAYBOOK_ACTOR: Actor = { id: null, name: 'Power playbook', role: 'owner' };
const SCHEDULE_ACTOR = 'schedule';

type TargetRow = typeof s.configTargets.$inferSelect;
type RunRow = typeof s.playbookRuns.$inferSelect;

export interface ConfigTargetView extends TargetRow {
  deviceName: string | null;
  agentName: string | null;
  agentOnline: boolean;
  state: typeof s.configTargetState.$inferSelect | null;
  versions: number;
  latestVersionId: string | null;
}

export interface ConfigVersionMeta {
  id: string;
  targetId: string;
  pulledAt: string;
  hash: string;
  bytes: number;
  lines: number;
  added: number;
  removed: number;
  expected: boolean;
  windowId: string | null;
}

export interface UpsReadingView {
  agentId: string;
  agentName: string;
  deviceId: string | null;
  name: string;
  status: string;
  chargePct: number | null;
  runtimeSec: number | null;
  shouldShutdown: boolean;
  /** Set when the reading came from a NUT integration rather than an agent's own UPS. */
  integrationId?: string;
}

export class OpsService {
  /** Sites whose UPS readings have all been on line since this time (for the auto boot delay). */
  private readonly onLineSince = new Map<string, number>();
  /** Phase 16: NUT readings for the playbook, and scheduled integration syncs. */
  private integrations: IntegrationService | null = null;

  constructor(
    private readonly db: Db,
    private readonly agents: AgentService,
    private readonly log: (m: string) => void = () => {},
  ) {
    agents.onJobResult((job, result) => {
      if (job.kind === 'discovery') this.onDiscovery(job, result);
      else if (job.kind === 'config-pull') this.onConfigPull(job, result);
    });
  }

  attachIntegrations(svc: IntegrationService) {
    this.integrations = svc;
  }

  // =========================================================================== control actions

  /** Queue an allowlisted action on an agent. Audited as an `agent_action`. */
  requestAction(agentId: string, req: ActionRequest, actor: Actor) {
    const a = this.agents.liveAgent(agentId);
    if (!a.controlEnabled)
      throw badRequest(`Control is off for ${a.name}; turn it on in the agent’s settings`);
    const why = checkAction(this.controlsOf(a), req);
    if (why) throw badRequest(why);
    return this.queueAction(a, req, actor);
  }

  private queueAction(a: AgentRow, req: ActionRequest, actor: Actor): JobRow {
    const params = actionParams(req);
    const job = this.agents.enqueue(a.id, params, actor.name);
    mutate(this.db, { actor }, (m) =>
      m.recordRaw({
        entityType: 'agent_action',
        entityId: job.id,
        op: 'create',
        siteId: a.siteId,
        before: null,
        after: { agentId: a.id, agent: a.name, action: params.action, target: params.target, jobId: job.id },
        label: `${describeAction(params)} on ${a.name}`,
      }),
    );
    return job;
  }

  private controlsOf(a: AgentRow): AgentControls | null {
    return this.agents.state(a.id)?.report?.controls ?? null;
  }

  // =========================================================================== discovery

  requestDiscovery(req: { agentId: string; cidrs: string[]; ping: boolean; mdns: boolean }, actor: Actor) {
    const a = this.agents.liveAgent(req.agentId);
    const errors = discoveryCidrErrors(req.cidrs);
    if (errors.length) throw badRequest(errors.join('; '));
    if (!this.controlsOf(a)?.discovery)
      throw badRequest(`Discovery isn’t allowed on ${a.name}: set "discovery": true in its actions.json`);
    const job = this.agents.enqueue(
      a.id,
      { kind: 'discovery', cidrs: req.cidrs.map((c) => c.trim()), ping: req.ping, mdns: req.mdns },
      actor.name,
    );
    mutate(this.db, { actor }, (m) =>
      m.recordRaw({
        entityType: 'agent_action',
        entityId: job.id,
        op: 'create',
        siteId: a.siteId,
        before: null,
        after: {
          agentId: a.id,
          agent: a.name,
          action: 'discovery',
          target: req.cidrs.join(', '),
          jobId: job.id,
        },
        label: `Discovery sweep of ${req.cidrs.join(', ')} from ${a.name}`,
      }),
    );
    return job;
  }

  private onDiscovery(job: JobRow, result: JobResult) {
    if (!result.ok || !result.hosts?.length) return;
    const hosts = mergeSweep(result.hosts);
    const agent = this.db.select().from(s.agents).where(eq(s.agents.id, job.agentId)).get();
    const now = nowIso();
    mutate(this.db, { actor: { id: null, name: `Agent ${agent?.name ?? '?'}`, role: 'editor' } }, (m) => {
      const seen = hosts
        .filter((h) => h.mac)
        .map((h) => ({ mac: h.mac!, ip: h.ip, hostname: h.hostname ?? null }));
      if (seen.length) recordSightings(m, job.siteId, `sweep:${agent?.name ?? 'agent'}`.slice(0, 60), seen);
      syncMacAlerts(m, job.siteId);
    });
    const snap = loadSnapshot(this.db, job.siteId);
    const discovered = hosts.map((h) => ({ h, d: sweepToDiscovered(h) })).filter((x) => x.d);
    const rows = planDiscovery(
      discovered.map((x) => x.d!),
      planIndex(snap),
    );
    const byKey = new Map(rows.map((r) => [r.key, r]));
    for (const { h, d } of discovered) {
      const row = byKey.get(d!.key);
      if (!row || row.match) continue;
      const key = d!.mac ?? `ip:${h.ip}`;
      const hint = mdnsTypeHint(h.services) ?? row.proposed?.type ?? 'other';
      const prev = this.db
        .select()
        .from(s.discoveredHosts)
        .where(and(eq(s.discoveredHosts.siteId, job.siteId), eq(s.discoveredHosts.key, key)))
        .get();
      if (prev)
        this.db
          .update(s.discoveredHosts)
          .set({
            ip: h.ip,
            hostname: h.hostname || prev.hostname,
            services: [...new Set([...prev.services, ...h.services])],
            typeHint: hint,
            agentId: job.agentId,
            lastSeen: now,
            seenCount: prev.seenCount + 1,
            updatedAt: now,
          })
          .where(eq(s.discoveredHosts.id, prev.id))
          .run();
      else
        this.db
          .insert(s.discoveredHosts)
          .values({
            id: uuidv7(),
            siteId: job.siteId,
            key,
            mac: d!.mac,
            ip: h.ip,
            hostname: h.hostname ?? null,
            services: h.services,
            typeHint: hint,
            agentId: job.agentId,
            firstSeen: now,
            lastSeen: now,
            createdAt: now,
            updatedAt: now,
          })
          .run();
    }
    bus.publish([
      { type: 'entity', entityType: 'discovered_host', entityId: job.id, op: 'update', siteId: job.siteId },
    ]);
  }

  discoveryQueue(siteId: string, status?: string) {
    return this.db
      .select()
      .from(s.discoveredHosts)
      .where(
        and(eq(s.discoveredHosts.siteId, siteId), status ? eq(s.discoveredHosts.status, status) : undefined),
      )
      .orderBy(desc(s.discoveredHosts.lastSeen))
      .all()
      .map((h) => ({
        ...h,
        proposedName: (h.hostname ?? '').replace(/\.local\.?$/i, '').split('.')[0] || h.ip,
      }));
  }

  private host(id: string) {
    const h = this.db.select().from(s.discoveredHosts).where(eq(s.discoveredHosts.id, id)).get();
    if (!h) throw notFound('discovered host', id);
    return h;
  }

  /** Create a device (with its MAC and IP) from a found host. */
  approveHost(id: string, body: { name: string; type: string; roomId?: string | null }, actor: Actor) {
    const h = this.host(id);
    if (h.status === 'approved' && h.deviceId) throw conflict('Already approved');
    const device = mutate(this.db, { actor }, (m: Mutator) => {
      const snap = loadSnapshot(m.tx, h.siteId);
      const taken = new Set(snap.devices.map((d) => d.name.toLowerCase()));
      const dev = createDevice(
        m,
        zDeviceCreate.parse({
          siteId: h.siteId,
          name: uniqueName(body.name.slice(0, 80), taken),
          type: body.type,
          status: 'active',
          roomId: body.roomId ?? null,
          macs: h.mac ? [h.mac] : [],
          hostname: h.hostname ? h.hostname.replace(/\.local\.?$/i, '').split('.')[0] : null,
          notes: h.services.length ? `mDNS services seen by discovery: ${h.services.join(', ')}` : null,
        }),
        { onboarding: { source: 'discovery', label: 'Discovery', since: nowIso(), done: [] } },
      );
      if (h.ip) addIp(m, snap, h.siteId, dev.id, h.ip, 'dynamic');
      syncMacAlerts(m, h.siteId);
      return dev;
    });
    this.db
      .update(s.discoveredHosts)
      .set({ status: 'approved', deviceId: device.id, updatedAt: nowIso() })
      .where(eq(s.discoveredHosts.id, id))
      .run();
    bus.publish([
      { type: 'entity', entityType: 'discovered_host', entityId: id, op: 'update', siteId: h.siteId },
    ]);
    return { device };
  }

  setHostStatus(id: string, status: 'ignored' | 'new') {
    const h = this.host(id);
    this.db
      .update(s.discoveredHosts)
      .set({ status, updatedAt: nowIso() })
      .where(eq(s.discoveredHosts.id, id))
      .run();
    bus.publish([
      { type: 'entity', entityType: 'discovered_host', entityId: id, op: 'update', siteId: h.siteId },
    ]);
    return { ...h, status };
  }

  // =========================================================================== config backups

  target(id: string): TargetRow {
    const t = this.db.select().from(s.configTargets).where(eq(s.configTargets.id, id)).get();
    if (!t) throw notFound('config target', id);
    return t;
  }

  /** Check a target's device and agent belong to its site. */
  checkTargetRefs(t: { siteId: string; deviceId: string; agentId?: string | null }) {
    const d = this.db.select().from(s.devices).where(eq(s.devices.id, t.deviceId)).get();
    if (!d || d.siteId !== t.siteId) throw notFound('device', t.deviceId);
    if (t.agentId) {
      const a = this.db.select().from(s.agents).where(eq(s.agents.id, t.agentId)).get();
      if (!a || a.siteId !== t.siteId) throw notFound('agent', t.agentId);
    }
  }

  targets(siteId: string, deviceId?: string): ConfigTargetView[] {
    const rows = this.db
      .select()
      .from(s.configTargets)
      .where(
        and(
          eq(s.configTargets.siteId, siteId),
          deviceId ? eq(s.configTargets.deviceId, deviceId) : undefined,
        ),
      )
      .orderBy(asc(s.configTargets.name))
      .all();
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const states = new Map(
      this.db
        .select()
        .from(s.configTargetState)
        .where(inArray(s.configTargetState.targetId, ids))
        .all()
        .map((x) => [x.targetId, x]),
    );
    const versions = this.db
      .select({
        id: s.configVersions.id,
        targetId: s.configVersions.targetId,
        pulledAt: s.configVersions.pulledAt,
      })
      .from(s.configVersions)
      .where(inArray(s.configVersions.targetId, ids))
      .all();
    const devices = new Map(
      this.db
        .select({ id: s.devices.id, name: s.devices.name })
        .from(s.devices)
        .where(eq(s.devices.siteId, siteId))
        .all()
        .map((d) => [d.id, d.name]),
    );
    const agents = new Map(
      this.db
        .select()
        .from(s.agents)
        .where(eq(s.agents.siteId, siteId))
        .all()
        .map((a) => [a.id, a]),
    );
    return rows.map((t) => {
      const mine = versions
        .filter((v) => v.targetId === t.id)
        .sort((a, b) => a.pulledAt.localeCompare(b.pulledAt));
      const a = t.agentId ? agents.get(t.agentId) : undefined;
      return {
        ...t,
        deviceName: devices.get(t.deviceId) ?? null,
        agentName: a?.name ?? null,
        agentOnline: !!a && !a.revoked && isAgentOnline(a.lastSeen, agentConfigOf(a).reportSec, Date.now()),
        state: states.get(t.id) ?? null,
        versions: mine.length,
        latestVersionId: mine.at(-1)?.id ?? null,
      };
    });
  }

  /** Queue a pull now. */
  pull(targetId: string, by: string) {
    const t = this.target(targetId);
    if (!t.agentId) throw badRequest(`${t.name} has no agent to pull it`);
    const pending = this.pendingPull(t.id);
    if (pending) return pending;
    const job = this.agents.enqueue(
      t.agentId,
      {
        kind: 'config-pull',
        method: t.method as 'ssh' | 'https' | 'file',
        host: t.host,
        port: t.port,
        command: t.command,
        path: t.path,
        credentialRef: t.credentialRef,
        fingerprint: t.fingerprint ?? '',
        mask: t.mask,
      },
      by,
      { groupId: t.id },
    );
    const now = nowIso();
    this.db
      .insert(s.configTargetState)
      .values({
        targetId: t.id,
        lastAttemptAt: now,
        lastJobId: job.id,
        lastStatus: 'pending',
        lastError: null,
      })
      .onConflictDoUpdate({
        target: s.configTargetState.targetId,
        set: { lastAttemptAt: now, lastJobId: job.id, lastStatus: 'pending', lastError: null },
      })
      .run();
    bus.publish([
      { type: 'entity', entityType: 'config_target', entityId: t.id, op: 'update', siteId: t.siteId },
    ]);
    return job;
  }

  private pendingPull(targetId: string): JobRow | undefined {
    return this.db
      .select()
      .from(s.agentJobs)
      .where(
        and(
          eq(s.agentJobs.groupId, targetId),
          eq(s.agentJobs.kind, 'config-pull'),
          inArray(s.agentJobs.status, ['queued', 'sent']),
        ),
      )
      .get();
  }

  private setTargetState(t: TargetRow, set: Partial<typeof s.configTargetState.$inferInsert>) {
    this.db
      .insert(s.configTargetState)
      .values({ targetId: t.id, ...set })
      .onConflictDoUpdate({ target: s.configTargetState.targetId, set })
      .run();
    bus.publish([
      { type: 'entity', entityType: 'config_target', entityId: t.id, op: 'update', siteId: t.siteId },
    ]);
  }

  private onConfigPull(job: JobRow, result: JobResult) {
    const t = job.groupId
      ? this.db.select().from(s.configTargets).where(eq(s.configTargets.id, job.groupId)).get()
      : undefined;
    if (!t) return;
    const now = nowIso();
    if (!result.ok || result.config == null) {
      this.setTargetState(t, {
        lastStatus: 'failed',
        lastError: (result.error ?? 'No config returned').slice(0, 1000),
        lastJobId: job.id,
      });
      return;
    }
    this.recordConfig(t, result.config, { jobId: job.id, fingerprint: result.fingerprint ?? null, at: now });
  }

  /**
   * Store a pulled config: masked again, compared (volatile lines ignored) with the latest
   * version, and kept as a new version when it changed. A change outside a maintenance window
   * that covers the device raises an alert. Public for the demo seed and tests.
   */
  recordConfig(
    t: TargetRow,
    raw: string,
    o: { jobId?: string | null; fingerprint?: string | null; at?: string } = {},
  ): { status: 'ok' | 'unchanged'; versionId: string | null } {
    const at = o.at ?? nowIso();
    const content = maskSecrets(raw, t.mask);
    const ignore = [...configPreset(t.preset).ignore, ...t.ignore];
    const normalized = normalizeConfig(content, ignore);
    const hash = sha256Hex(normalized);
    if (o.fingerprint && !t.fingerprint)
      mutate(this.db, { actor: { id: null, name: 'Config backups', role: 'editor' } }, (m) =>
        m.update('config_target', t.id, { fingerprint: o.fingerprint }),
      );
    const latest = this.db
      .select()
      .from(s.configVersions)
      .where(eq(s.configVersions.targetId, t.id))
      .orderBy(desc(s.configVersions.pulledAt))
      .get();
    if (latest && latest.hash === hash) {
      this.setTargetState(t, {
        lastStatus: 'unchanged',
        lastSuccessAt: at,
        lastError: null,
        lastJobId: o.jobId,
      });
      return { status: 'unchanged', versionId: latest.id };
    }
    const stats = latest
      ? diffStats(diffLines(normalizeConfig(latest.content, ignore), normalized))
      : { added: 0, removed: 0 };
    const window = this.windowFor(t.siteId, t.deviceId, Date.parse(at), false);
    const id = uuidv7();
    this.db
      .insert(s.configVersions)
      .values({
        id,
        siteId: t.siteId,
        targetId: t.id,
        deviceId: t.deviceId,
        pulledAt: at,
        hash,
        content,
        bytes: Buffer.byteLength(content),
        lines: content ? content.split('\n').length : 0,
        added: stats.added,
        removed: stats.removed,
        expected: !!window,
        windowId: window?.id ?? null,
        jobId: o.jobId ?? null,
      })
      .run();
    this.setTargetState(t, {
      lastStatus: 'ok',
      lastSuccessAt: at,
      lastChangeAt: latest ? at : null,
      lastError: null,
      lastJobId: o.jobId,
    });
    if (latest && !window) {
      const device = this.db
        .select({ name: s.devices.name })
        .from(s.devices)
        .where(eq(s.devices.id, t.deviceId))
        .get();
      mutate(this.db, { actor: { id: null, name: 'Config backups', role: 'editor' } }, (m) =>
        m.create('alert', {
          siteId: t.siteId,
          severity: 'warning',
          source: CONFIG_ALERT_SOURCE,
          entityType: 'config_version',
          entityId: id,
          message: `Config of ${device?.name ?? t.name} changed outside a maintenance window (+${stats.added} −${stats.removed})`,
          status: 'open',
        }),
      );
    }
    // Keep the newest versions only.
    const old = this.db
      .select({ id: s.configVersions.id })
      .from(s.configVersions)
      .where(eq(s.configVersions.targetId, t.id))
      .orderBy(desc(s.configVersions.pulledAt))
      .offset(CONFIG_VERSIONS_KEPT)
      .limit(1000)
      .all();
    if (old.length)
      this.db
        .delete(s.configVersions)
        .where(
          inArray(
            s.configVersions.id,
            old.map((o2) => o2.id),
          ),
        )
        .run();
    return { status: 'ok', versionId: id };
  }

  versions(targetId: string): ConfigVersionMeta[] {
    this.target(targetId);
    return this.db
      .select({
        id: s.configVersions.id,
        targetId: s.configVersions.targetId,
        pulledAt: s.configVersions.pulledAt,
        hash: s.configVersions.hash,
        bytes: s.configVersions.bytes,
        lines: s.configVersions.lines,
        added: s.configVersions.added,
        removed: s.configVersions.removed,
        expected: s.configVersions.expected,
        windowId: s.configVersions.windowId,
      })
      .from(s.configVersions)
      .where(eq(s.configVersions.targetId, targetId))
      .orderBy(desc(s.configVersions.pulledAt))
      .all();
  }

  version(id: string) {
    const v = this.db.select().from(s.configVersions).where(eq(s.configVersions.id, id)).get();
    if (!v) throw notFound('config version', id);
    return v;
  }

  /** A diff between two versions (`from` empty: against the one before `to`). */
  diff(
    toId: string,
    fromId?: string,
  ): {
    from: ConfigVersionMeta | null;
    to: ConfigVersionMeta;
    hunks: DiffHunk[];
    added: number;
    removed: number;
  } {
    const to = this.version(toId);
    const from = fromId
      ? this.version(fromId)
      : this.db
          .select()
          .from(s.configVersions)
          .where(
            and(
              eq(s.configVersions.targetId, to.targetId),
              lte(s.configVersions.pulledAt, to.pulledAt),
              ne(s.configVersions.id, to.id),
            ),
          )
          .orderBy(desc(s.configVersions.pulledAt))
          .get();
    if (from && from.targetId !== to.targetId) throw badRequest('Those versions belong to different targets');
    const lines = diffLines(from?.content ?? '', to.content);
    const meta = ({ content: _c, siteId: _s, deviceId: _d, jobId: _j, ...m }: typeof to): ConfigVersionMeta =>
      m;
    return { from: from ? meta(from) : null, to: meta(to), hunks: diffHunks(lines, 3), ...diffStats(lines) };
  }

  /** Queue pulls that are due. */
  private schedulePulls(now: number) {
    const due = this.db
      .select()
      .from(s.configTargets)
      .where(and(eq(s.configTargets.enabled, true), gt(s.configTargets.everyHours, 0)))
      .all();
    for (const t of due) {
      if (!t.agentId) continue;
      const st = this.db
        .select()
        .from(s.configTargetState)
        .where(eq(s.configTargetState.targetId, t.id))
        .get();
      if (st?.lastAttemptAt && now - Date.parse(st.lastAttemptAt) < t.everyHours * 3_600_000) continue;
      const a = this.db.select().from(s.agents).where(eq(s.agents.id, t.agentId)).get();
      if (!a || a.revoked || !isAgentOnline(a.lastSeen, agentConfigOf(a).reportSec, now)) continue;
      try {
        this.pull(t.id, SCHEDULE_ACTOR);
      } catch (e) {
        this.log(`[config] ${t.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  // =========================================================================== maintenance

  private windows(siteId?: string): Array<typeof s.maintenanceWindows.$inferSelect> {
    return this.db
      .select()
      .from(s.maintenanceWindows)
      .where(siteId ? eq(s.maintenanceWindows.siteId, siteId) : undefined)
      .all();
  }

  /** The maintenance window covering a device now (muting ones only, unless `mutingOnly` is false). */
  windowFor(siteId: string, deviceId: string | null, at: number, mutingOnly = true) {
    const list = this.windows(siteId);
    return mutingOnly
      ? mutingWindow(list as Array<(typeof list)[number] & WindowLike>, at, deviceId)
      : (list.find((w) => windowCovers(w, at, deviceId)) ?? null);
  }

  /** A checker for "is this alert muted right now?", loading the windows once. */
  muter(at = Date.now()): (siteId: string | null, deviceId: string | null) => boolean {
    const active = this.windows().filter(
      (w) => w.muteAlerts && at >= Date.parse(w.startsAt) && at < Date.parse(w.endsAt),
    );
    return (siteId, deviceId) =>
      !!siteId && active.some((w) => w.siteId === siteId && windowCovers(w, at, deviceId));
  }

  // =========================================================================== backup coverage

  coverage(siteId: string) {
    const devices = this.db
      .select({ id: s.devices.id, name: s.devices.name, type: s.devices.type, status: s.devices.status })
      .from(s.devices)
      .where(eq(s.devices.siteId, siteId))
      .all();
    const services = this.db
      .select({ id: s.services.id, name: s.services.name, kind: s.services.kind })
      .from(s.services)
      .where(eq(s.services.siteId, siteId))
      .all();
    const plans = this.db.select().from(s.backupPlans).where(eq(s.backupPlans.siteId, siteId)).all();
    const targets = this.targets(siteId);

    const subjects = new Map<string, CoverageSubject>();
    for (const d of devices)
      if (d.status === 'active' && (BACKUP_EXPECTED_TYPES as string[]).includes(d.type))
        subjects.set(`device:${d.id}`, { type: 'device', id: d.id, name: d.name, kind: d.type });
    for (const t of targets) {
      const d = devices.find((x) => x.id === t.deviceId);
      if (d) subjects.set(`device:${d.id}`, { type: 'device', id: d.id, name: d.name, kind: d.type });
    }
    for (const p of plans) {
      if (p.subjectType === 'device') {
        const d = devices.find((x) => x.id === p.subjectId);
        if (d) subjects.set(`device:${d.id}`, { type: 'device', id: d.id, name: d.name, kind: d.type });
      } else {
        const sv = services.find((x) => x.id === p.subjectId);
        if (sv)
          subjects.set(`service:${sv.id}`, { type: 'service', id: sv.id, name: sv.name, kind: sv.kind });
      }
    }

    const watches = this.watchEvidence(siteId);
    const covPlans: CoveragePlan[] = plans.map((p) => {
      const watched =
        p.watchAgentId && p.watchName ? (watches.get(`${p.watchAgentId}:${p.watchName}`) ?? null) : null;
      const lastAt =
        [p.lastRunAt, watched]
          .filter((x): x is string => !!x)
          .sort()
          .pop() ?? null;
      return {
        id: p.id,
        name: p.name,
        subjectType: p.subjectType as 'device' | 'service',
        subjectId: p.subjectId,
        copies: p.copies,
        maxAgeHours: p.maxAgeHours,
        lastAt,
        restoreTestedAt: p.restoreTestedAt,
      };
    });
    const configs: CoverageConfig[] = targets
      .filter((t) => t.enabled)
      .map((t) => ({
        deviceId: t.deviceId,
        lastAt: t.state?.lastSuccessAt ?? null,
        everyHours: t.everyHours || 24,
      }));
    const rows = backupCoverage(
      [...subjects.values()].sort((a, b) => a.name.localeCompare(b.name)),
      covPlans,
      configs,
      Date.now(),
    );
    return { rows, summary: coverageSummary(rows), plans: covPlans, watches: [...watches.keys()] };
  }

  /** The newest modification time each agent reports for each of its backup watches. */
  private watchEvidence(siteId: string): Map<string, string | null> {
    const out = new Map<string, string | null>();
    const agents = this.db
      .select()
      .from(s.agents)
      .where(and(eq(s.agents.siteId, siteId), eq(s.agents.revoked, false)))
      .all();
    for (const a of agents) {
      const report = this.agents.state(a.id)?.report;
      for (const w of agentConfigOf(a).backups) {
        const seen = report?.backups.find((b) => b.name === w.name);
        out.set(`${a.id}:${w.name}`, seen?.lastModified ?? null);
      }
    }
    return out;
  }

  // =========================================================================== power-loss playbook

  playbookSettings(siteId: string): PlaybookSettings {
    return zPlaybookSettings.parse(getSetting(this.db, siteId, 'playbook') ?? DEFAULT_PLAYBOOK_SETTINGS);
  }

  putPlaybookSettings(siteId: string, patch: Partial<PlaybookSettings>, actor: Actor): PlaybookSettings {
    const before = this.playbookSettings(siteId);
    const next = zPlaybookSettings.parse({ ...before, ...patch });
    putSetting(this.db, siteId, 'playbook', next);
    mutate(this.db, { actor }, (m) =>
      m.recordRaw({
        entityType: 'setting',
        entityId: `${siteId}:playbook`,
        op: 'update',
        siteId,
        before: before as unknown as Record<string, unknown>,
        after: next as unknown as Record<string, unknown>,
        label: 'Power-loss playbook settings',
      }),
    );
    return next;
  }

  /** The plan as the site stands now, plus UPS readings, WoL senders and recent runs. */
  playbook(siteId: string) {
    const settings = this.playbookSettings(siteId);
    const { input, ups } = this.playbookInput(siteId, settings);
    const plan = planPlaybook(input);
    const runs = this.db
      .select()
      .from(s.playbookRuns)
      .where(eq(s.playbookRuns.siteId, siteId))
      .orderBy(desc(s.playbookRuns.startedAt))
      .limit(20)
      .all();
    // What the household sees in a power cut: is the internet still up, and for how long.
    const power = backupNetPlan(this.db, siteId).scenarios.find((x) => x.key === 'power');
    const internet = power
      ? { status: power.status, summary: power.summary, lastsMin: power.lastsMin, limitedBy: power.limitedBy }
      : null;
    return { plan, settings, ups, wolAgents: input.wolAgents, runs, internet };
  }

  /** Live UPS readings (agents and NUT integrations), for the kiosk board. */
  upsReadings(siteId: string): UpsReadingView[] {
    return this.playbookInput(siteId, this.playbookSettings(siteId)).ups;
  }

  private playbookInput(siteId: string, settings: PlaybookSettings) {
    const now = Date.now();
    const devices = this.db
      .select()
      .from(s.devices)
      .where(and(eq(s.devices.siteId, siteId), eq(s.devices.status, 'active')))
      .all();
    const ifaces = this.db
      .select({ deviceId: s.interfaces.deviceId, mac: s.interfaces.mac })
      .from(s.interfaces)
      .innerJoin(s.devices, eq(s.devices.id, s.interfaces.deviceId))
      .where(eq(s.devices.siteId, siteId))
      .all();
    const services = this.db.select().from(s.services).where(eq(s.services.siteId, siteId)).all();
    const svcById = new Map(services.map((x) => [x.id, x]));
    const rootDevice = (id: string): string | null => {
      const seen = new Set<string>();
      let cur = svcById.get(id);
      while (cur && !cur.hostDeviceId && cur.parentServiceId && !seen.has(cur.id)) {
        seen.add(cur.id);
        cur = svcById.get(cur.parentServiceId);
      }
      return cur?.hostDeviceId ?? null;
    };
    const providers = new Set(
      services
        .filter((x) => x.provides.includes('dns') || x.provides.includes('dhcp'))
        .map((x) => rootDevice(x.id))
        .filter((x): x is string => !!x),
    );
    const deps = this.db
      .select()
      .from(s.serviceDeps)
      .all()
      .filter((d) => d.kind === 'requires' && svcById.has(d.serviceId) && svcById.has(d.dependsOnServiceId))
      .map((d) => ({ deviceId: rootDevice(d.serviceId), dependsOn: rootDevice(d.dependsOnServiceId) }))
      .filter((d): d is { deviceId: string; dependsOn: string } => !!d.deviceId && !!d.dependsOn);

    const agents = this.db
      .select()
      .from(s.agents)
      .where(and(eq(s.agents.siteId, siteId), eq(s.agents.revoked, false)))
      .all();
    const agentByDevice = new Map<string, AgentRow>();
    for (const a of agents) if (a.deviceId) agentByDevice.set(a.deviceId, a);
    const online = (a: AgentRow) => isAgentOnline(a.lastSeen, agentConfigOf(a).reportSec, now);
    const wolAgents = agents
      .filter((a) => a.controlEnabled && online(a) && this.controlsOf(a)?.wol)
      .map((a) => a.id);

    const list: PlaybookDevice[] = devices.map((d) => {
      const a = agentByDevice.get(d.id);
      return {
        id: d.id,
        name: d.name,
        type: d.type,
        providesDnsDhcp: providers.has(d.id),
        mac: d.macs[0] ?? ifaces.find((i) => i.deviceId === d.id && i.mac)?.mac ?? null,
        agentId: a?.id ?? null,
        controls: a?.controlEnabled ? this.controlsOf(a) : null,
      };
    });

    const ups: UpsReadingView[] = [];
    for (const a of agents) {
      const u = this.agents.state(a.id)?.report?.ups;
      if (!u || !online(a)) continue;
      ups.push({
        agentId: a.id,
        agentName: a.name,
        deviceId: a.deviceId,
        name: u.name,
        status: u.status,
        chargePct: u.chargePct ?? null,
        runtimeSec: u.runtimeSec ?? null,
        shouldShutdown: shouldShutdown(u, settings),
      });
    }
    // NUT integrations: the same UPS read by an agent counts once.
    for (const u of this.integrations?.upsReadings(siteId, settings, now) ?? [])
      if (!ups.some((x) => x.name === u.name && x.deviceId === u.deviceId)) ups.push(u);
    return { input: { devices: list, deps, wolAgents, settings }, ups };
  }

  run(id: string): RunRow {
    const r = this.db.select().from(s.playbookRuns).where(eq(s.playbookRuns.id, id)).get();
    if (!r) throw notFound('playbook run', id);
    return r;
  }

  startRun(
    siteId: string,
    kind: PlaybookRunKind,
    mode: PlaybookRunMode,
    actor: Actor,
    trigger: 'manual' | 'ups' = 'manual',
    plan?: PlaybookPlan,
  ): RunRow {
    const running = this.db
      .select()
      .from(s.playbookRuns)
      .where(and(eq(s.playbookRuns.siteId, siteId), eq(s.playbookRuns.status, 'running')))
      .get();
    if (running) throw conflict(`A ${running.kind} run is already in progress; cancel it first`);
    const p = plan ?? planPlaybook(this.playbookInput(siteId, this.playbookSettings(siteId)).input);
    const state = startRun(p, kind, mode);
    const now = nowIso();
    const row = mutate(this.db, { actor }, (m) =>
      m.create<RunRow>('playbook_run', {
        siteId,
        kind,
        mode,
        status: state.status,
        trigger,
        state,
        startedBy: actor.name,
        startedAt: now,
        finishedAt: state.status === 'done' ? now : null,
      }),
    );
    // Start the first stage straight away.
    return this.advance(row, Date.now());
  }

  cancelRun(id: string, actor: Actor): RunRow {
    const r = this.run(id);
    if (r.status !== 'running') return r;
    const state: PlaybookRunState = { ...r.state, status: 'cancelled' };
    return mutate(this.db, { actor }, (m) =>
      m.update<RunRow>('playbook_run', id, { status: 'cancelled', state, finishedAt: nowIso() }),
    );
  }

  /** Tick a step off by hand (checklist runs, or a stuck step). */
  markRunStep(id: string, deviceId: string, status: 'done' | 'skipped' | 'failed', actor: Actor): RunRow {
    const r = this.run(id);
    if (r.status !== 'running') throw badRequest('That run has finished');
    const state = markStep(r.state, deviceId, status);
    const row = mutate(this.db, { actor }, (m) => m.update<RunRow>('playbook_run', id, { state }));
    return this.advance(row, Date.now());
  }

  /** One step of a run: observe, advance, dispatch jobs, save. */
  private advance(r: RunRow, now: number): RunRow {
    if (r.status !== 'running') return r;
    const settings = this.playbookSettings(r.siteId);
    const jobIds = r.state.stages
      .flatMap((st) => st.steps.map((x) => x.jobId))
      .filter((x): x is string => !!x);
    const jobs: RunObservation['jobs'] = {};
    if (jobIds.length)
      for (const j of this.db
        .select({ id: s.agentJobs.id, status: s.agentJobs.status })
        .from(s.agentJobs)
        .where(inArray(s.agentJobs.id, jobIds))
        .all())
        jobs[j.id] = j.status as RunObservation['jobs'][string];
    const live = this.agents.live(r.siteId).devices;
    const up: RunObservation['up'] = {};
    for (const [id, st] of Object.entries(live)) up[id] = st.state === 'up';
    let { state, dispatch, changed } = advanceRun(r.state, { now, jobs, up, settings });
    // Dispatching can finish a step at once (refused): loop until a tick settles.
    for (let guard = 0; dispatch.length && guard < 20; guard++) {
      for (const d of dispatch) {
        const step = state.stages[d.stage]!.steps[d.step]!;
        try {
          const a = this.agents.get(step.agentId!);
          if (!a.controlEnabled) throw new Error(`control is off for ${a.name}`);
          const req: ActionRequest =
            step.action === 'wol'
              ? { action: 'wol', target: step.mac ?? '', broadcast: '', delaySec: 0 }
              : { action: 'shutdown', target: '', broadcast: '', delaySec: 5 };
          const why = checkAction(this.controlsOf(a), req);
          if (why) throw new Error(why);
          step.jobId = this.queueAction(a, req, PLAYBOOK_ACTOR).id;
          step.status = 'sent';
        } catch (e) {
          step.status = 'failed';
          step.note = e instanceof Error ? e.message : String(e);
        }
      }
      ({ state, dispatch } = advanceRun(state, { now, jobs, up, settings }));
      changed = true;
    }
    if (!changed) return r;
    const finished = state.status !== 'running';
    this.db
      .update(s.playbookRuns)
      .set({
        state,
        status: state.status,
        finishedAt: finished ? new Date(now).toISOString() : null,
        updatedAt: nowIso(),
      })
      .where(eq(s.playbookRuns.id, r.id))
      .run();
    bus.publish([
      { type: 'entity', entityType: 'playbook_run', entityId: r.id, op: 'update', siteId: r.siteId },
    ]);
    return this.run(r.id);
  }

  /** Start a shutdown when the UPS runs low, and a boot when mains has been back a while. */
  private autoTriggers(now: number) {
    const sites = this.db.select({ id: s.sites.id }).from(s.sites).all();
    for (const { id: siteId } of sites) {
      const settings = this.playbookSettings(siteId);
      if (!settings.autoShutdown && !settings.autoBoot) continue;
      const { input, ups } = this.playbookInput(siteId, settings);
      if (!ups.length) continue;
      const last = this.db
        .select()
        .from(s.playbookRuns)
        .where(eq(s.playbookRuns.siteId, siteId))
        .orderBy(desc(s.playbookRuns.startedAt))
        .get();
      if (last?.status === 'running') continue;
      if (settings.autoShutdown && ups.some((u) => u.shouldShutdown)) {
        // Once per outage: not again while the last automatic shutdown is the latest run.
        if (last?.kind === 'shutdown' && last.trigger === 'ups') continue;
        this.log(`[playbook] UPS low at site ${siteId}: starting the shutdown order`);
        this.startRun(siteId, 'shutdown', 'auto', PLAYBOOK_ACTOR, 'ups', planPlaybook(input));
        this.onLineSince.delete(siteId);
        continue;
      }
      const allOnLine = ups.every((u) => upsOnLine(u));
      if (!allOnLine) {
        this.onLineSince.delete(siteId);
        continue;
      }
      if (!this.onLineSince.has(siteId)) this.onLineSince.set(siteId, now);
      if (
        settings.autoBoot &&
        last?.kind === 'shutdown' &&
        last.trigger === 'ups' &&
        now - this.onLineSince.get(siteId)! >= settings.bootDelaySec * 1000
      ) {
        this.log(`[playbook] mains back at site ${siteId}: starting the boot order`);
        this.startRun(siteId, 'boot', 'auto', PLAYBOOK_ACTOR, 'ups', planPlaybook(input));
      }
    }
  }

  // =========================================================================== the tick

  /** Called by the monitor loop. */
  tick(now = Date.now()) {
    for (const [name, fn] of [
      ['config', () => this.schedulePulls(now)],
      ['integrations', () => this.integrations?.tick(now)],
      ['playbook', () => this.autoTriggers(now)],
      [
        'runs',
        () => {
          for (const r of this.db
            .select()
            .from(s.playbookRuns)
            .where(eq(s.playbookRuns.status, 'running'))
            .all())
            this.advance(r, now);
        },
      ],
    ] as const) {
      try {
        fn();
      } catch (e) {
        this.log(`[ops:${name}] ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
}
