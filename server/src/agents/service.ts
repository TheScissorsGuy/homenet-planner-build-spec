/**
 * Agents on the server side: pairing, request authentication, report ingestion, jobs, auto-fill
 * and the live views built from reports (device status, link utilization, metrics, WAN).
 *
 * Everything here works on main: agents watch the real network, not a plan branch. Reports are
 * observations and aren't audited; pairing, renaming, config changes, revoking and auto-fill
 * approvals go through mutate() and are.
 */
import crypto from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import {
  AGENT_CLOCK_SKEW_MS,
  AGENT_HEADERS,
  PAIRING_ALPHABET,
  PAIRING_TTL_MIN,
  agentSigningString,
  computeAutofill,
  isAgentOnline,
  linkUtilization,
  matchHops,
  normalizeIp,
  normalizePairingCode,
  nowIso,
  relevantInterfaces,
  reportMetrics,
  serverSigningString,
  uuidv7,
  wanSampleFromProbes,
  wanSummary,
  zAgentConfig,
  zMonitoringSettings,
  type AgentConfig,
  type AgentPairRequest,
  type AgentJobView,
  type AgentReport,
  type AgentView,
  type AutofillItem,
  type MetricSeriesResponse,
  type MonitorLive,
  type WanView,
  type JobParams,
  type JobResult,
  type MonitoringSettings,
  type WanSample,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { AppError, badRequest, conflict, notFound, unauthorized } from '../core/errors.js';
import { mutate, type Actor, type Mutator } from '../core/mutate.js';
import { recordSightings } from '../modules/security.js';
import { syncMacAlerts } from '../core/alerts.js';
import { getSetting } from '../modules/misc.js';
import { bus } from '../core/bus.js';
import { ServerKey, sha256Hex, verifyEd25519 } from './keys.js';

export type AgentRow = typeof s.agents.$inferSelect;
export type JobRow = typeof s.agentJobs.$inferSelect;

/** How long a handed-out job may run before it's marked expired. */
const JOB_TIMEOUT_MS = 3 * 60_000;
/** Queued jobs nobody picked up within this time expire (agent offline). */
const QUEUE_TIMEOUT_MS = 10 * 60_000;
/** MAC sightings from an agent's ARP cache are posted at most this often (unless the table changed). */
const ARP_EVERY_MS = 15 * 60_000;

const hashCode = (code: string) => sha256Hex(`homenet-pairing:${normalizePairingCode(code)}`);

export function monitoringSettings(db: Db): MonitoringSettings {
  return zMonitoringSettings.parse(getSetting(db, 'global', 'monitoring') ?? {});
}

export const agentConfigOf = (a: Pick<AgentRow, 'config'>): AgentConfig => zAgentConfig.parse(a.config ?? {});

export class AgentService {
  readonly key: ServerKey;
  /** Signatures seen in the skew window: a replayed request is refused. */
  private readonly seenSigs = new Map<string, number>();
  private readonly lastArp = new Map<string, { at: number; sig: string }>();
  /** Called after a job's result is stored (Phase 15 ops: actions, discovery, config pulls). */
  private readonly resultListeners: Array<(job: JobRow, result: JobResult) => void> = [];

  constructor(
    private readonly db: Db,
    dataDir: string,
    private readonly log: (m: string) => void = () => {},
  ) {
    this.key = ServerKey.load(dataDir, log);
  }

  // ------------------------------------------------------------------ pairing

  createPairing(input: { siteId: string; deviceId?: string | null; name?: string | null }, actor: Actor) {
    if (!this.db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, input.siteId)).get())
      throw notFound('site', input.siteId);
    if (input.deviceId) {
      const d = this.db.select().from(s.devices).where(eq(s.devices.id, input.deviceId)).get();
      if (!d || d.siteId !== input.siteId) throw notFound('device', input.deviceId);
    }
    let code = '';
    for (let i = 0; i < 8; i++) code += PAIRING_ALPHABET[crypto.randomInt(PAIRING_ALPHABET.length)];
    const now = Date.now();
    const row = {
      id: uuidv7(),
      siteId: input.siteId,
      deviceId: input.deviceId ?? null,
      name: input.name?.trim() || null,
      codeHash: hashCode(code),
      expiresAt: new Date(now + PAIRING_TTL_MIN * 60_000).toISOString(),
      createdBy: actor.name,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.db.insert(s.agentPairings).values(row).run();
    return { id: row.id, code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt: row.expiresAt };
  }

  listPairings(siteId: string) {
    return this.db
      .select({
        id: s.agentPairings.id,
        name: s.agentPairings.name,
        deviceId: s.agentPairings.deviceId,
        expiresAt: s.agentPairings.expiresAt,
        createdBy: s.agentPairings.createdBy,
        createdAt: s.agentPairings.createdAt,
      })
      .from(s.agentPairings)
      .where(
        and(
          eq(s.agentPairings.siteId, siteId),
          isNull(s.agentPairings.usedAt),
          gte(s.agentPairings.expiresAt, nowIso()),
        ),
      )
      .orderBy(desc(s.agentPairings.createdAt))
      .all();
  }

  cancelPairing(id: string) {
    this.db.delete(s.agentPairings).where(eq(s.agentPairings.id, id)).run();
  }

  /** An agent presents a one-time code and its public key; it gets an id, the server key and its config. */
  pair(req: AgentPairRequest) {
    const p = this.db
      .select()
      .from(s.agentPairings)
      .where(eq(s.agentPairings.codeHash, hashCode(req.code)))
      .get();
    if (!p || p.usedAt || p.expiresAt < nowIso())
      throw new AppError(
        401,
        'pairing_invalid',
        'That pairing code is wrong, used or expired. Make a new one in Connect → Agents.',
      );
    if (this.db.select({ id: s.agents.id }).from(s.agents).where(eq(s.agents.publicKey, req.publicKey)).get())
      throw conflict('This agent key is already paired');
    const deviceId = p.deviceId ?? this.matchDevice(p.siteId, req.hostname, []);
    const actor: Actor = { id: null, name: `Agent pairing (${p.createdBy ?? 'unknown'})`, role: 'editor' };
    const config = zAgentConfig.parse({});
    const agent = mutate(this.db, { actor }, (m) => {
      const a = m.create<AgentRow>('agent', {
        siteId: p.siteId,
        deviceId,
        name: p.name || req.hostname.split('.')[0]!.slice(0, 80),
        status: 'active',
        version: req.version,
        hostname: req.hostname,
        platform: req.platform,
        arch: req.arch,
        publicKey: req.publicKey,
        config,
      });
      m.tx
        .update(s.agentPairings)
        .set({ usedAt: nowIso(), agentId: a.id, updatedAt: nowIso() })
        .where(eq(s.agentPairings.id, p.id))
        .run();
      return a;
    });
    return {
      agentId: agent.id,
      siteId: agent.siteId,
      name: agent.name,
      serverPublicKey: this.key.publicKey,
      config,
    };
  }

  /** Find the device an agent runs on: by MAC first, then hostname, then name. */
  private matchDevice(siteId: string, hostname: string, macs: string[]): string | null {
    const devs = this.db
      .select({ id: s.devices.id, name: s.devices.name, hostname: s.devices.hostname, macs: s.devices.macs })
      .from(s.devices)
      .where(and(eq(s.devices.siteId, siteId), ne(s.devices.status, 'retired')))
      .all();
    const taken = new Set(
      this.db
        .select({ d: s.agents.deviceId })
        .from(s.agents)
        .where(and(eq(s.agents.siteId, siteId), eq(s.agents.revoked, false)))
        .all()
        .map((x) => x.d),
    );
    const free = devs.filter((d) => !taken.has(d.id));
    const lower = new Set(macs.map((m) => m.toLowerCase()));
    if (lower.size) {
      const byDev = free.find((d) => d.macs.some((m) => lower.has(m.toLowerCase())));
      if (byDev) return byDev.id;
      const ids = free.map((d) => d.id);
      if (ids.length) {
        const iface = this.db
          .select({ deviceId: s.interfaces.deviceId, mac: s.interfaces.mac })
          .from(s.interfaces)
          .where(inArray(s.interfaces.deviceId, ids))
          .all()
          .find((i) => i.mac && lower.has(i.mac.toLowerCase()));
        if (iface) return iface.deviceId;
      }
    }
    const h = hostname.split('.')[0]!.toLowerCase();
    return (
      free.find((d) => d.hostname?.toLowerCase() === h)?.id ??
      free.find((d) => d.name.toLowerCase() === h)?.id ??
      null
    );
  }

  // ------------------------------------------------------------------ request auth

  /** Check an agent request's signature. Throws 401 on anything off; returns the agent row. */
  authenticate(
    headers: Record<string, string | string[] | undefined>,
    method: string,
    url: string,
    rawBody: string,
  ): AgentRow {
    const h = (k: string) => {
      const v = headers[k];
      return (Array.isArray(v) ? v[0] : v) ?? '';
    };
    const id = h(AGENT_HEADERS.id);
    const ts = h(AGENT_HEADERS.ts);
    const sig = h(AGENT_HEADERS.sig);
    if (!id || !ts || !sig) throw unauthorized('Agent signature missing');
    const t = Number(ts);
    if (!Number.isFinite(t) || Math.abs(Date.now() - t) > AGENT_CLOCK_SKEW_MS)
      throw new AppError(401, 'clock_skew', "The agent's clock is more than 5 minutes off the server's");
    const a = this.db.select().from(s.agents).where(eq(s.agents.id, id)).get();
    if (!a || !a.publicKey) throw unauthorized('Unknown agent');
    if (a.revoked) throw new AppError(401, 'agent_revoked', 'This agent was revoked');
    if (!verifyEd25519(a.publicKey, agentSigningString(method, url, ts, sha256Hex(rawBody)), sig))
      throw unauthorized('Bad agent signature');
    this.pruneSigs();
    if (this.seenSigs.has(sig)) throw unauthorized('Replayed request');
    this.seenSigs.set(sig, t);
    return a;
  }

  private pruneSigs() {
    if (this.seenSigs.size < 5000) return;
    const cutoff = Date.now() - 2 * AGENT_CLOCK_SKEW_MS;
    for (const [k, t] of this.seenSigs) if (t < cutoff) this.seenSigs.delete(k);
  }

  /** Sign a reply so the agent can check it came from this server. */
  signReply(agentId: string, body: string): { ts: string; sig: string } {
    const ts = String(Date.now());
    return { ts, sig: this.key.sign(serverSigningString(agentId, ts, sha256Hex(body))) };
  }

  // ------------------------------------------------------------------ reports

  ingest(agent: AgentRow, report: AgentReport) {
    const now = nowIso();
    const cfg = agentConfigOf(agent);
    let deviceId = agent.deviceId;
    if (!deviceId) {
      deviceId = this.matchDevice(
        agent.siteId,
        report.system.hostname,
        relevantInterfaces(report.interfaces).map((i) => i.mac),
      );
      if (deviceId)
        mutate(this.db, { actor: { id: null, name: `Agent ${agent.name}`, role: 'editor' } }, (m) =>
          m.update('agent', agent.id, { deviceId }),
        );
    }
    this.db.transaction((tx) => {
      tx.insert(s.agentState)
        .values({ agentId: agent.id, report, reportAt: now })
        .onConflictDoUpdate({ target: s.agentState.agentId, set: { report, reportAt: now } })
        .run();
      tx.update(s.agents)
        .set({
          lastSeen: now,
          version: report.system.agentVersion || agent.version,
          hostname: report.system.hostname,
          platform: report.system.platform,
          arch: report.system.arch,
        })
        .where(eq(s.agents.id, agent.id))
        .run();
      const rows = reportMetrics(report).map((x) => ({
        agentId: agent.id,
        deviceId,
        metric: x.metric,
        ts: now,
        value: x.value,
      }));
      if (rows.length) tx.insert(s.metrics).values(rows).run();
      if (cfg.wanProbe) {
        const w = wanSampleFromProbes(now, report.wan);
        if (w)
          tx.insert(s.wanSamples)
            .values({ siteId: agent.siteId, agentId: agent.id, ts: now, loss: w.loss, rttMs: w.rttMs })
            .run();
      }
    });
    if (cfg.arp) this.recordArp(agent, report);
    bus.publish([
      { type: 'entity', entityType: 'agent_report', entityId: agent.id, op: 'update', siteId: agent.siteId },
    ]);
    return this.pollResponse({ ...agent, deviceId });
  }

  private recordArp(agent: AgentRow, report: AgentReport) {
    const sightings = report.arp
      .map((x) => ({ mac: x.mac.toLowerCase(), ip: normalizeIp(x.ip) ?? null }))
      .filter(
        (x) =>
          /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(x.mac) &&
          x.mac !== '00:00:00:00:00:00' &&
          x.mac !== 'ff:ff:ff:ff:ff:ff',
      );
    if (!sightings.length) return;
    const sig = sha256Hex(JSON.stringify(sightings.map((x) => `${x.mac}@${x.ip}`).sort()));
    const prev = this.lastArp.get(agent.id);
    if (prev && prev.sig === sig && Date.now() - prev.at < ARP_EVERY_MS) return;
    this.lastArp.set(agent.id, { at: Date.now(), sig });
    mutate(this.db, { actor: { id: null, name: `Agent ${agent.name}`, role: 'editor' } }, (m) => {
      recordSightings(m, agent.siteId, `agent:${agent.name}`.slice(0, 60), sightings);
      syncMacAlerts(m, agent.siteId);
    });
  }

  /** Config, devices to ping, and jobs due for this agent (marked as sent). */
  pollResponse(agent: Pick<AgentRow, 'id' | 'siteId' | 'config' | 'deviceId'>) {
    const config = agentConfigOf(agent);
    const now = nowIso();
    const jobs = this.db
      .select()
      .from(s.agentJobs)
      .where(
        and(
          eq(s.agentJobs.agentId, agent.id),
          eq(s.agentJobs.status, 'queued'),
          or(isNull(s.agentJobs.notBefore), lte(s.agentJobs.notBefore, now)),
        ),
      )
      .orderBy(asc(s.agentJobs.createdAt))
      .all()
      .filter((j) => this.jobReady(j));
    if (jobs.length)
      this.db
        .update(s.agentJobs)
        .set({ status: 'sent', sentAt: now, updatedAt: now })
        .where(
          inArray(
            s.agentJobs.id,
            jobs.map((j) => j.id),
          ),
        )
        .run();
    return {
      config,
      reachTargets: config.reachability ? this.reachTargets(agent.siteId) : [],
      jobs: jobs.map((j) => ({ id: j.id, params: j.params })),
    };
  }

  /** An iperf3 client waits until its server says it's listening. */
  private jobReady(j: JobRow): boolean {
    if (j.kind !== 'iperf3' || !j.groupId) return true;
    const server = this.db
      .select()
      .from(s.agentJobs)
      .where(and(eq(s.agentJobs.groupId, j.groupId), eq(s.agentJobs.kind, 'iperf3-server')))
      .get();
    return !server || server.status === 'done';
  }

  /** IPs of the site's active devices that have no online agent of their own. */
  private reachTargets(siteId: string): string[] {
    const withAgent = new Set(
      this.db
        .select({ d: s.agents.deviceId })
        .from(s.agents)
        .where(and(eq(s.agents.siteId, siteId), eq(s.agents.revoked, false)))
        .all()
        .map((x) => x.d),
    );
    const rows = this.db
      .select({ address: s.ipAssignments.address, deviceId: s.ipAssignments.deviceId })
      .from(s.ipAssignments)
      .innerJoin(s.devices, eq(s.devices.id, s.ipAssignments.deviceId))
      .where(and(eq(s.ipAssignments.siteId, siteId), eq(s.devices.status, 'active')))
      .all();
    return [
      ...new Set(
        rows.filter((r) => !withAgent.has(r.deviceId) && !r.address.includes(':')).map((r) => r.address),
      ),
    ].slice(0, 1024);
  }

  // ------------------------------------------------------------------ jobs

  private queue(agent: AgentRow, params: JobParams, by: string, extra: Partial<JobRow> = {}): JobRow {
    const now = nowIso();
    const row = {
      id: uuidv7(),
      siteId: agent.siteId,
      agentId: agent.id,
      kind: params.kind,
      params,
      status: 'queued',
      requestedBy: by,
      createdAt: now,
      updatedAt: now,
      ...extra,
    };
    this.db.insert(s.agentJobs).values(row).run();
    bus.publish([
      { type: 'entity', entityType: 'agent_job', entityId: row.id, op: 'create', siteId: agent.siteId },
    ]);
    return this.db.select().from(s.agentJobs).where(eq(s.agentJobs.id, row.id)).get()!;
  }

  onJobResult(fn: (job: JobRow, result: JobResult) => void) {
    this.resultListeners.push(fn);
  }

  /** Queue a job for any agent that isn't revoked; one that's offline lets it expire. */
  enqueue(agentId: string, params: JobParams, by: string, extra: Partial<JobRow> = {}): JobRow {
    const a = this.get(agentId);
    if (a.revoked) throw badRequest(`${a.name} is revoked`);
    return this.queue(a, params, by, extra);
  }

  /** The agent, if it's paired, not revoked and reporting. */
  liveAgent(id: string): AgentRow {
    const a = this.db.select().from(s.agents).where(eq(s.agents.id, id)).get();
    if (!a) throw notFound('agent', id);
    if (a.revoked) throw badRequest(`${a.name} is revoked`);
    if (!isAgentOnline(a.lastSeen, agentConfigOf(a).reportSec, Date.now()))
      throw badRequest(`${a.name} is offline`);
    return a;
  }

  /** The address another agent should use to reach this one: an IPv4 on one of its real interfaces. */
  private agentAddress(a: AgentRow, prefer?: AgentRow): string | null {
    const report = this.state(a.id)?.report;
    const addrs = relevantInterfaces(report?.interfaces ?? [])
      .flatMap((i) => i.addrs)
      .filter((x) => !x.includes(':'));
    if (!addrs.length) return null;
    const peer = prefer
      ? relevantInterfaces(this.state(prefer.id)?.report?.interfaces ?? []).flatMap((i) => i.addrs)
      : [];
    const sameNet = addrs.find((x) =>
      peer.some((p) => p.split('.').slice(0, 3).join('.') === x.split('.').slice(0, 3).join('.')),
    );
    return (sameNet ?? addrs[0]!).split('/')[0]!;
  }

  requestThroughput(
    input: { fromAgentId: string; toAgentId: string; seconds: number; reverse: boolean },
    by: string,
  ) {
    if (input.fromAgentId === input.toAgentId) throw badRequest('Pick two different agents');
    const from = this.liveAgent(input.fromAgentId);
    const to = this.liveAgent(input.toAgentId);
    if (from.siteId !== to.siteId) throw badRequest('Both agents must be on the same site');
    if (!agentConfigOf(to).iperfServer)
      throw badRequest(
        `${to.name} doesn't accept iperf3 tests. Turn on "iperf3 server" in its settings first.`,
      );
    const host = this.agentAddress(to, from);
    if (!host) throw badRequest(`${to.name} hasn't reported an IPv4 address yet`);
    const groupId = uuidv7();
    const port = 5201;
    this.queue(to, { kind: 'iperf3-server', port }, by, { groupId, peerAgentId: from.id });
    return this.queue(
      from,
      { kind: 'iperf3', host, port, seconds: input.seconds, reverse: input.reverse },
      by,
      {
        groupId,
        peerAgentId: to.id,
      },
    );
  }

  requestTraceroute(input: { agentId: string; target: string }, by: string) {
    const a = this.liveAgent(input.agentId);
    let target = input.target.trim();
    const dev = this.db.select().from(s.devices).where(eq(s.devices.id, target)).get();
    if (dev) {
      const ip = this.db
        .select({ address: s.ipAssignments.address })
        .from(s.ipAssignments)
        .where(eq(s.ipAssignments.deviceId, dev.id))
        .all()
        .map((x) => x.address)
        .find((x) => !x.includes(':'));
      if (!ip) throw badRequest(`${dev.name} has no IPv4 address in the plan`);
      target = ip;
    }
    if (!/^[a-zA-Z0-9.:-]{1,253}$/.test(target)) throw badRequest('Target: an IP address or host name');
    return this.queue(a, { kind: 'traceroute', target, maxHops: 20 }, by, { peerAgentId: dev?.id ?? null });
  }

  requestSpeedtest(agentId: string, by: string) {
    const a = this.liveAgent(agentId);
    const cfg = agentConfigOf(a);
    if (!cfg.speedTestUrl) throw badRequest(`Set a speed test URL in ${a.name}'s settings first`);
    return this.queue(a, { kind: 'speedtest', url: cfg.speedTestUrl }, by);
  }

  jobResult(agent: AgentRow, jobId: string, result: JobResult) {
    const j = this.db.select().from(s.agentJobs).where(eq(s.agentJobs.id, jobId)).get();
    if (!j || j.agentId !== agent.id) throw notFound('job', jobId);
    if (j.status !== 'sent' && j.status !== 'queued') return { ok: true };
    const now = nowIso();
    this.db
      .update(s.agentJobs)
      // An integration bundle can be megabytes of device data: it's parsed, not kept with the job.
      .set({
        status: result.ok ? 'done' : 'failed',
        result: { ...result, bundle: undefined },
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(s.agentJobs.id, j.id))
      .run();
    // The iperf3 server couldn't start: its client fails with the same reason.
    if (j.kind === 'iperf3-server' && !result.ok && j.groupId)
      this.db
        .update(s.agentJobs)
        .set({
          status: 'failed',
          result: { ok: false, error: `iperf3 server: ${result.error ?? 'failed'}` },
          finishedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(s.agentJobs.groupId, j.groupId),
            eq(s.agentJobs.kind, 'iperf3'),
            inArray(s.agentJobs.status, ['queued', 'sent']),
          ),
        )
        .run();
    bus.publish([
      { type: 'entity', entityType: 'agent_job', entityId: j.id, op: 'update', siteId: j.siteId },
    ]);
    for (const fn of this.resultListeners) {
      try {
        fn(j, result);
      } catch (e) {
        this.log(`[jobs] ${j.kind} result: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { ok: true };
  }

  /** Expire stale jobs and queue scheduled speed tests. Called by the monitor's tick. */
  housekeeping(now = Date.now()) {
    const iso = new Date(now).toISOString();
    const stale = this.db
      .select()
      .from(s.agentJobs)
      .where(
        or(
          and(
            eq(s.agentJobs.status, 'queued'),
            lte(s.agentJobs.createdAt, new Date(now - QUEUE_TIMEOUT_MS).toISOString()),
          ),
          and(
            eq(s.agentJobs.status, 'sent'),
            lte(s.agentJobs.sentAt, new Date(now - JOB_TIMEOUT_MS).toISOString()),
          ),
        ),
      )
      .all();
    if (stale.length) {
      this.db
        .update(s.agentJobs)
        .set({
          status: 'expired',
          result: { ok: false, error: 'No answer from the agent in time' },
          finishedAt: iso,
          updatedAt: iso,
        })
        .where(
          inArray(
            s.agentJobs.id,
            stale.map((j) => j.id),
          ),
        )
        .run();
      bus.publish(
        stale.map((j) => ({
          type: 'entity' as const,
          entityType: 'agent_job',
          entityId: j.id,
          op: 'update' as const,
          siteId: j.siteId,
        })),
      );
    }
    for (const a of this.db.select().from(s.agents).where(eq(s.agents.revoked, false)).all()) {
      const cfg = agentConfigOf(a);
      if (!cfg.speedTestUrl || !cfg.speedTestEveryMin || !isAgentOnline(a.lastSeen, cfg.reportSec, now))
        continue;
      const last = this.db
        .select({ createdAt: s.agentJobs.createdAt })
        .from(s.agentJobs)
        .where(and(eq(s.agentJobs.agentId, a.id), eq(s.agentJobs.kind, 'speedtest')))
        .orderBy(desc(s.agentJobs.createdAt))
        .get();
      if (!last || now - Date.parse(last.createdAt) >= cfg.speedTestEveryMin * 60_000)
        this.queue(a, { kind: 'speedtest', url: cfg.speedTestUrl }, 'schedule');
    }
  }

  listJobs(siteId: string, kind?: string, limit = 50): AgentJobView[] {
    const rows = this.db
      .select()
      .from(s.agentJobs)
      .where(
        and(
          eq(s.agentJobs.siteId, siteId),
          kind ? eq(s.agentJobs.kind, kind) : ne(s.agentJobs.kind, 'iperf3-server'),
        ),
      )
      .orderBy(desc(s.agentJobs.createdAt))
      .limit(limit)
      .all();
    const agents = new Map(
      this.db
        .select()
        .from(s.agents)
        .where(eq(s.agents.siteId, siteId))
        .all()
        .map((a) => [a.id, a]),
    );
    const ipIndex = this.ipIndex(siteId);
    return rows.map((j) => {
      const a = agents.get(j.agentId);
      const peer = j.peerAgentId ? agents.get(j.peerAgentId) : undefined;
      return {
        id: j.id,
        kind: j.kind as AgentJobView['kind'],
        status: j.status as AgentJobView['status'],
        params: j.params,
        result: j.result,
        agentId: j.agentId,
        agentName: a?.name ?? null,
        deviceId: a?.deviceId ?? null,
        peerAgentId: peer?.id ?? null,
        peerName: peer?.name ?? null,
        // traceroute: the target device (when picked from the plan); iperf3: the other agent's device
        peerDeviceId: j.kind === 'traceroute' ? j.peerAgentId : (peer?.deviceId ?? null),
        hops: j.result?.hops ? matchHops(j.result.hops, ipIndex) : null,
        requestedBy: j.requestedBy,
        createdAt: j.createdAt,
        finishedAt: j.finishedAt,
      };
    });
  }

  private ipIndex(siteId: string) {
    const out = new Map<string, { deviceId: string; name: string }>();
    for (const r of this.db
      .select({ address: s.ipAssignments.address, deviceId: s.devices.id, name: s.devices.name })
      .from(s.ipAssignments)
      .innerJoin(s.devices, eq(s.devices.id, s.ipAssignments.deviceId))
      .where(eq(s.ipAssignments.siteId, siteId))
      .all())
      out.set(normalizeIp(r.address) ?? r.address, { deviceId: r.deviceId, name: r.name });
    return out;
  }

  // ------------------------------------------------------------------ views

  state(agentId: string) {
    return this.db.select().from(s.agentState).where(eq(s.agentState.agentId, agentId)).get();
  }

  list(siteId: string): AgentView[] {
    const rows = this.db
      .select()
      .from(s.agents)
      .where(eq(s.agents.siteId, siteId))
      .orderBy(asc(s.agents.name))
      .all();
    return rows.map((a) => this.view(a));
  }

  get(id: string): AgentRow {
    const a = this.db.select().from(s.agents).where(eq(s.agents.id, id)).get();
    if (!a) throw notFound('agent', id);
    return a;
  }

  view(a: AgentRow): AgentView {
    const cfg = agentConfigOf(a);
    const st = this.state(a.id);
    const r = st?.report ?? null;
    const dev = a.deviceId
      ? this.db.select({ name: s.devices.name }).from(s.devices).where(eq(s.devices.id, a.deviceId)).get()
      : undefined;
    const disks = r?.metrics.disks.filter((d) => d.totalBytes > 0) ?? [];
    return {
      id: a.id,
      siteId: a.siteId,
      deviceId: a.deviceId,
      deviceName: dev?.name ?? null,
      name: a.name,
      hostname: a.hostname,
      platform: a.platform,
      arch: a.arch,
      version: a.version,
      status: a.revoked
        ? 'revoked'
        : !a.lastSeen
          ? 'pending'
          : isAgentOnline(a.lastSeen, cfg.reportSec, Date.now())
            ? 'online'
            : 'offline',
      lastSeen: a.lastSeen,
      config: cfg,
      controlEnabled: a.controlEnabled,
      controls: r?.controls ?? null,
      createdAt: a.createdAt,
      summary: r
        ? {
            cpuPct: r.metrics.cpuPct ?? null,
            memPct: r.metrics.memUsedPct ?? null,
            diskPct: disks.length ? Math.max(...disks.map((d) => (d.usedBytes / d.totalBytes) * 100)) : null,
            tempC: r.metrics.tempC ?? null,
            uptimeSince: r.system.bootTime || null,
            os: r.system.os ? `${r.system.os} ${r.system.osVersion}`.trim() : null,
          }
        : null,
      autofillCount: a.deviceId && r ? this.autofill(a).length : 0,
    };
  }

  detail(id: string) {
    const a = this.get(id);
    const st = this.state(a.id);
    return {
      ...this.view(a),
      report: st?.report ?? null,
      reportAt: st?.reportAt ?? null,
      autofill: this.autofill(a),
    };
  }

  // ------------------------------------------------------------------ auto-fill

  autofill(a: AgentRow): AutofillItem[] {
    const report = this.state(a.id)?.report;
    if (!report || !a.deviceId) return [];
    const d = this.db.select().from(s.devices).where(eq(s.devices.id, a.deviceId)).get();
    if (!d) return [];
    const items = computeAutofill(report, {
      device: d,
      interfaces: this.db
        .select({
          id: s.interfaces.id,
          name: s.interfaces.name,
          mac: s.interfaces.mac,
          speedMbps: s.interfaces.speedMbps,
        })
        .from(s.interfaces)
        .where(eq(s.interfaces.deviceId, d.id))
        .all(),
      siteIps: this.db
        .select({ address: s.ipAssignments.address, deviceId: s.ipAssignments.deviceId })
        .from(s.ipAssignments)
        .where(eq(s.ipAssignments.siteId, d.siteId))
        .all(),
      subnets: this.db
        .select({ id: s.subnets.id, cidr: s.subnets.cidr })
        .from(s.subnets)
        .where(eq(s.subnets.siteId, d.siteId))
        .all(),
      services: this.db
        .select({ name: s.services.name })
        .from(s.services)
        .where(eq(s.services.hostDeviceId, d.id))
        .all(),
      certFingerprints: this.db
        .select({ fp: s.certificates.fingerprint })
        .from(s.certificates)
        .where(eq(s.certificates.siteId, d.siteId))
        .all()
        .map((x) => x.fp ?? '')
        .filter(Boolean),
    });
    const ignored = new Set(a.autofillIgnored);
    return items.filter((i) => !ignored.has(i.key));
  }

  /** Apply the chosen items to the device (one audited transaction) and remember the ignored ones. */
  applyAutofill(id: string, apply: string[], ignore: string[], actor: Actor) {
    const a = this.get(id);
    const items = this.autofill(a);
    const byKey = new Map(items.map((i) => [i.key, i]));
    const missing = apply.filter((k) => !byKey.has(k));
    if (missing.length) throw conflict('Some changes are out of date; reload and try again', { missing });
    const deviceId = a.deviceId!;
    let applied = 0;
    mutate(this.db, { actor }, (m) => {
      const ifaceByName = new Map<string, string>();
      const loadIfaces = () => {
        ifaceByName.clear();
        for (const i of m.tx.select().from(s.interfaces).where(eq(s.interfaces.deviceId, deviceId)).all())
          ifaceByName.set(i.name.toLowerCase(), i.id);
      };
      // Interfaces first, so IPs can attach to a port created in the same batch.
      const order: Record<string, number> = {
        field: 0,
        mac: 1,
        interface: 2,
        ip: 3,
        service: 4,
        certificate: 5,
      };
      for (const item of apply.map((k) => byKey.get(k)!).sort((x, y) => order[x.kind]! - order[y.kind]!)) {
        this.applyItem(m, a, deviceId, item, () => {
          loadIfaces();
          return ifaceByName;
        });
        applied++;
      }
      if (ignore.length)
        m.update('agent', a.id, {
          autofillIgnored: [...new Set([...a.autofillIgnored, ...ignore])].slice(-500),
        });
    });
    return { applied, ignored: ignore.length };
  }

  private applyItem(
    m: Mutator,
    a: AgentRow,
    deviceId: string,
    item: AutofillItem,
    ifaces: () => Map<string, string>,
  ) {
    const d = item.data;
    switch (item.kind) {
      case 'field':
        m.update('device', deviceId, { [d.field as string]: d.value });
        return;
      case 'mac': {
        const dev = m.require<{ macs: string[] }>('device', deviceId);
        if (!dev.macs.includes(d.mac as string))
          m.update('device', deviceId, { macs: [...dev.macs, d.mac].slice(0, 32) });
        return;
      }
      case 'interface':
        if (d.interfaceId) m.update('interface', d.interfaceId as string, { mac: d.mac });
        else m.create('interface', { deviceId, name: d.name, mac: d.mac, speedMbps: d.speedMbps ?? null });
        return;
      case 'ip':
        m.create('ip_assignment', {
          siteId: a.siteId,
          address: d.address,
          subnetId: d.subnetId,
          deviceId,
          interfaceId: ifaces().get(String(d.interfaceName).toLowerCase()) ?? null,
          kind: 'static',
        });
        return;
      case 'service':
        m.create('service', {
          siteId: a.siteId,
          name: d.name,
          kind: d.kind,
          hostDeviceId: deviceId,
          version: d.version ?? null,
          ports: d.ports ?? [],
          exposure: 'lan',
          notes: `Found by agent ${a.name}`,
        });
        return;
      case 'certificate':
        m.create('certificate', {
          siteId: a.siteId,
          commonName: (d.commonName as string) || ((d.sans as string[])[0] ?? 'unnamed'),
          sans: d.sans,
          issuer: d.issuer || null,
          notBefore: String(d.notBefore).slice(0, 10),
          notAfter: String(d.notAfter).slice(0, 10),
          fingerprint: d.fingerprint,
          deviceId,
          source: 'agent',
        });
        return;
    }
  }

  // ------------------------------------------------------------------ management

  update(
    id: string,
    patch: {
      name?: string;
      deviceId?: string | null;
      config?: Partial<AgentConfig>;
      controlEnabled?: boolean;
    },
    actor: Actor,
  ) {
    const a = this.get(id);
    if (patch.deviceId) {
      const d = this.db.select().from(s.devices).where(eq(s.devices.id, patch.deviceId)).get();
      if (!d || d.siteId !== a.siteId) throw notFound('device', patch.deviceId);
    }
    const config = patch.config ? zAgentConfig.parse({ ...agentConfigOf(a), ...patch.config }) : undefined;
    mutate(this.db, { actor }, (m) =>
      m.update('agent', id, {
        name: patch.name,
        deviceId: patch.deviceId,
        config,
        controlEnabled: patch.controlEnabled,
        // A different device means different auto-fill items.
        ...(patch.deviceId !== undefined && patch.deviceId !== a.deviceId ? { autofillIgnored: [] } : {}),
      }),
    );
    return this.view(this.get(id));
  }

  revoke(id: string, actor: Actor) {
    mutate(this.db, { actor }, (m) => m.update('agent', id, { revoked: true, status: 'revoked' }));
    this.db
      .update(s.agentJobs)
      .set({ status: 'expired', updatedAt: nowIso() })
      .where(and(eq(s.agentJobs.agentId, id), inArray(s.agentJobs.status, ['queued', 'sent'])))
      .run();
    return this.view(this.get(id));
  }

  remove(id: string, actor: Actor) {
    this.get(id);
    this.db.delete(s.metrics).where(eq(s.metrics.agentId, id)).run();
    this.db.delete(s.metricRollups).where(eq(s.metricRollups.agentId, id)).run();
    this.db.delete(s.wanSamples).where(eq(s.wanSamples.agentId, id)).run();
    mutate(this.db, { actor }, (m) => m.delete('agent', id));
  }

  // ------------------------------------------------------------------ live state for the map / monitor

  live(siteId: string): MonitorLive {
    const now = Date.now();
    const agents = this.db
      .select()
      .from(s.agents)
      .where(and(eq(s.agents.siteId, siteId), eq(s.agents.revoked, false)))
      .all();
    const devices: Record<
      string,
      { state: 'up' | 'down'; source: 'agent' | 'probe'; rttMs: number | null; by: string }
    > = {};
    const reports = new Map<string, { a: AgentRow; r: AgentReport; at: string }>();
    for (const a of agents) {
      const st = this.state(a.id);
      const online = isAgentOnline(a.lastSeen, agentConfigOf(a).reportSec, now);
      if (a.deviceId && a.lastSeen)
        devices[a.deviceId] = { state: online ? 'up' : 'down', source: 'agent', rttMs: null, by: a.name };
      if (st?.report && online) reports.set(a.id, { a, r: st.report, at: st.reportAt! });
    }
    // Probes from agents: up if any agent reached any of the device's addresses.
    const ipIdx = this.ipIndex(siteId);
    const probe = new Map<string, { ok: boolean; rtt: number | null; by: string }>();
    for (const { a, r } of reports.values())
      for (const p of r.reach) {
        const dev = ipIdx.get(normalizeIp(p.target) ?? p.target);
        if (!dev) continue;
        const cur = probe.get(dev.deviceId);
        if (!cur || (!cur.ok && p.ok))
          probe.set(dev.deviceId, { ok: p.ok, rtt: p.rttMs ?? null, by: a.name });
      }
    for (const [id, p] of probe)
      if (!devices[id])
        devices[id] = { state: p.ok ? 'up' : 'down', source: 'probe', rttMs: p.rtt, by: p.by };

    // Link utilization: a link whose end is a port on a device with an agent, matched by port name.
    const links: Record<
      string,
      { pct: number | null; rxBps: number; txBps: number; speedMbps: number | null; via: string }
    > = {};
    const byDevice = new Map(
      [...reports.values()].filter((x) => x.a.deviceId).map((x) => [x.a.deviceId!, x]),
    );
    if (byDevice.size) {
      const ifaces = this.db
        .select({
          id: s.interfaces.id,
          deviceId: s.interfaces.deviceId,
          name: s.interfaces.name,
          speedMbps: s.interfaces.speedMbps,
        })
        .from(s.interfaces)
        .where(inArray(s.interfaces.deviceId, [...byDevice.keys()]))
        .all();
      const ifById = new Map(ifaces.map((i) => [i.id, i]));
      const allSpeeds = new Map(
        this.db
          .select({ id: s.interfaces.id, speedMbps: s.interfaces.speedMbps })
          .from(s.interfaces)
          .innerJoin(s.devices, eq(s.devices.id, s.interfaces.deviceId))
          .where(eq(s.devices.siteId, siteId))
          .all()
          .map((i) => [i.id, i.speedMbps]),
      );
      for (const l of this.db.select().from(s.links).where(eq(s.links.siteId, siteId)).all()) {
        for (const [mine, other] of [
          [l.aInterfaceId, l.bInterfaceId],
          [l.bInterfaceId, l.aInterfaceId],
        ] as const) {
          const i = ifById.get(mine);
          if (!i) continue;
          const rep = byDevice.get(i.deviceId)!;
          const n = rep.r.metrics.nets.find((x) => x.name.toLowerCase() === i.name.toLowerCase());
          if (!n) continue;
          const nic = rep.r.interfaces.find((x) => x.name.toLowerCase() === i.name.toLowerCase());
          const speeds = [nic?.speedMbps, i.speedMbps, allSpeeds.get(other)].filter(
            (x): x is number => !!x && x > 0,
          );
          const speed = speeds.length ? Math.min(...speeds) : null;
          links[l.id] = {
            pct: linkUtilization(n.rxBps, n.txBps, speed),
            rxBps: n.rxBps,
            txBps: n.txBps,
            speedMbps: speed,
            via: rep.a.name,
          };
          break;
        }
      }
    }
    return { devices, links, agents: agents.length, online: reports.size, at: new Date(now).toISOString() };
  }

  /** Metric series for charts: raw samples for short ranges, hourly rollups for long ones. */
  series(q: {
    agentId?: string;
    deviceId?: string;
    metrics: string[];
    from: string;
    to: string;
    maxPoints: number;
  }): MetricSeriesResponse {
    const span = Date.parse(q.to) - Date.parse(q.from);
    const useRollups = span > 2 * 86_400_000;
    const metricCond = (col: typeof s.metrics.metric | typeof s.metricRollups.metric) =>
      or(...q.metrics.map((m) => (m.endsWith(':*') ? sql`${col} LIKE ${`${m.slice(0, -1)}%`}` : eq(col, m))));
    const points = new Map<string, Array<[string, number]>>();
    if (useRollups) {
      const t = s.metricRollups;
      for (const r of this.db
        .select({ metric: t.metric, ts: t.hour, value: t.avg })
        .from(t)
        .where(
          and(
            q.agentId ? eq(t.agentId, q.agentId) : eq(t.deviceId, q.deviceId!),
            metricCond(t.metric),
            gte(t.hour, q.from),
            lte(t.hour, q.to),
          ),
        )
        .orderBy(asc(t.hour))
        .all())
        (points.get(r.metric) ?? points.set(r.metric, []).get(r.metric)!).push([r.ts, r.value]);
    } else {
      const t = s.metrics;
      for (const r of this.db
        .select({ metric: t.metric, ts: t.ts, value: t.value })
        .from(t)
        .where(
          and(
            q.agentId ? eq(t.agentId, q.agentId) : eq(t.deviceId, q.deviceId!),
            metricCond(t.metric),
            gte(t.ts, q.from),
            lte(t.ts, q.to),
          ),
        )
        .orderBy(asc(t.ts))
        .all())
        (points.get(r.metric) ?? points.set(r.metric, []).get(r.metric)!).push([r.ts, r.value]);
    }
    return {
      resolution: useRollups ? 'hour' : 'raw',
      series: [...points].map(([metric, pts]) => ({ metric, points: downsample(pts, q.maxPoints) })),
    };
  }

  wan(siteId: string, hours: number): WanView {
    const now = Date.now();
    const from = new Date(now - hours * 3_600_000).toISOString();
    const rows = this.db
      .select({
        ts: s.wanSamples.ts,
        loss: s.wanSamples.loss,
        rttMs: s.wanSamples.rttMs,
        agentId: s.wanSamples.agentId,
      })
      .from(s.wanSamples)
      .where(and(eq(s.wanSamples.siteId, siteId), gte(s.wanSamples.ts, from)))
      .orderBy(asc(s.wanSamples.ts))
      .all();
    // Several probing agents: one site-level sample per minute (the internet's down only if all agree).
    const byMinute = new Map<string, WanSample[]>();
    for (const r of rows) {
      const k = `${r.ts.slice(0, 16)}:00.000Z`;
      (byMinute.get(k) ?? byMinute.set(k, []).get(k)!).push(r);
    }
    const samples: WanSample[] = [...byMinute].map(([ts, xs]) => {
      const rtts = xs.map((x) => x.rttMs).filter((x): x is number => x != null);
      return {
        ts,
        loss: Math.min(...xs.map((x) => x.loss)),
        rttMs: rtts.length ? rtts.reduce((a, b) => a + b, 0) / rtts.length : null,
      };
    });
    const summary = wanSummary(samples, now);
    const bucketMs = Math.max(60_000, Math.ceil((hours * 3_600_000) / 300 / 60_000) * 60_000);
    const buckets = new Map<number, WanSample[]>();
    for (const x of samples) {
      const b = Math.floor(Date.parse(x.ts) / bucketMs) * bucketMs;
      (buckets.get(b) ?? buckets.set(b, []).get(b)!).push(x);
    }
    const chart = [...buckets].map(([b, xs]) => {
      const rtts = xs.map((x) => x.rttMs).filter((x): x is number => x != null);
      return {
        ts: new Date(b).toISOString(),
        lossPct: (xs.reduce((a, x) => a + x.loss, 0) / xs.length) * 100,
        rttMs: rtts.length ? rtts.reduce((a, c) => a + c, 0) / rtts.length : null,
      };
    });
    const probing = this.db
      .select()
      .from(s.agents)
      .where(and(eq(s.agents.siteId, siteId), eq(s.agents.revoked, false)))
      .all()
      .filter((a) => agentConfigOf(a).wanProbe)
      .map((a) => ({ id: a.id, name: a.name, targets: agentConfigOf(a).wanTargets }));
    const speedtests = this.listJobs(siteId, 'speedtest', 200).filter((j) => j.createdAt >= from);
    return { hours, summary, chart, probing, speedtests };
  }

  /** Latest values for Prometheus. */
  promRows() {
    const out: Array<{ metric: string; value: number; labels: Record<string, string> }> = [];
    const sites = new Map(
      this.db
        .select({ id: s.sites.id, name: s.sites.name })
        .from(s.sites)
        .all()
        .map((x) => [x.id, x.name]),
    );
    const now = Date.now();
    for (const a of this.db.select().from(s.agents).where(eq(s.agents.revoked, false)).all()) {
      const dev = a.deviceId
        ? this.db.select({ name: s.devices.name }).from(s.devices).where(eq(s.devices.id, a.deviceId)).get()
        : undefined;
      const labels = { site: sites.get(a.siteId) ?? a.siteId, agent: a.name, device: dev?.name ?? '' };
      const online = isAgentOnline(a.lastSeen, agentConfigOf(a).reportSec, now);
      out.push({ metric: 'agent_up', value: online ? 1 : 0, labels });
      const r = this.state(a.id)?.report;
      if (r && online) for (const m of reportMetrics(r)) out.push({ ...m, labels });
    }
    for (const [siteId, name] of sites) {
      const last = this.db
        .select()
        .from(s.wanSamples)
        .where(
          and(
            eq(s.wanSamples.siteId, siteId),
            gte(s.wanSamples.ts, new Date(now - 10 * 60_000).toISOString()),
          ),
        )
        .orderBy(desc(s.wanSamples.ts))
        .get();
      if (!last) continue;
      out.push({ metric: 'wan_up', value: last.loss < 1 ? 1 : 0, labels: { site: name } });
      out.push({ metric: 'wan_loss_ratio', value: last.loss, labels: { site: name } });
      if (last.rttMs != null) out.push({ metric: 'wan_rtt_ms', value: last.rttMs, labels: { site: name } });
    }
    return out;
  }
}

/** Average consecutive points into at most `max` buckets (keeps the shape of long raw series). */
export function downsample(points: Array<[string, number]>, max: number): Array<[string, number]> {
  if (points.length <= max) return points;
  const size = Math.ceil(points.length / max);
  const out: Array<[string, number]> = [];
  for (let i = 0; i < points.length; i += size) {
    const chunk = points.slice(i, i + size);
    out.push([chunk[Math.floor(chunk.length / 2)]![0], chunk.reduce((a, p) => a + p[1], 0) / chunk.length]);
  }
  return out;
}
