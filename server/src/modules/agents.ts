/**
 * Agent and monitoring routes.
 *
 *  - /api/v1/agent/*   what agents call: pair (one-time code), report, poll, job results. Public
 *                      at the session layer; every call but pairing carries an Ed25519 signature.
 *  - /api/v1/agents/*  the UI: pairing codes, the agent list, settings, auto-fill, jobs.
 *  - /api/v1/monitor/* live status for the map, metric series, the WAN view.
 *  - /api/v1/settings/monitoring and /notifications (owner).
 *  - /dl/agent/*       agent binaries and install scripts (public: the install script fetches them).
 *  - /metrics          Prometheus, only when turned on in settings.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  formatPrometheus,
  toPatch,
  zAgentConfigPatch,
  zAgentPairRequest,
  zAgentReport,
  zId,
  zIdParams,
  zJobResult,
  zMonitoringSettings,
  zNotifySettings,
  zPairingCreate,
  zThroughputRequest,
  zTracerouteRequest,
} from '@homenet/shared';
import { badRequest, notFound } from '../core/errors.js';
import { putSetting } from './misc.js';
import { monitoringSettings } from '../agents/service.js';
import { deliver, enabledChannels, notifySettings } from '../agents/notify.js';

const tags = ['Agents'];
const owner = { role: 'owner' as const };

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

/** Routes the agents themselves call. Registered in their own scope for the raw-body JSON parser. */
export async function agentWireRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const svc = app.agents;
  // Keep the exact bytes: the signature covers them.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string', bodyLimit: 20 * 1024 * 1024 }, // integration bundles reach 16 MB
    (req, body, done) => {
      (req as FastifyRequest).rawBody = body as string;
      try {
        done(null, body ? JSON.parse(body as string) : {});
      } catch {
        done(badRequest('Body is not valid JSON'), undefined);
      }
    },
  );
  const auth = (req: FastifyRequest) => svc.authenticate(req.headers, req.method, req.url, req.rawBody ?? '');
  const signed = (agentId: string, payload: unknown, reply: FastifyReply) => {
    const body = JSON.stringify(payload);
    const { ts, sig } = svc.signReply(agentId, body);
    return reply.header('x-homenet-ts', ts).header('x-homenet-sig', sig).type('application/json').send(body);
  };

  r.post(
    '/agent/pair',
    { config: { role: 'public' }, schema: { tags, body: zAgentPairRequest } },
    async (req) => svc.pair(req.body),
  );

  r.post(
    '/agent/report',
    { config: { role: 'public' }, schema: { tags, body: zAgentReport } },
    async (req, reply) => {
      const a = auth(req);
      return signed(a.id, svc.ingest(a, req.body), reply);
    },
  );

  r.post('/agent/poll', { config: { role: 'public' }, schema: { tags } }, async (req, reply) => {
    const a = auth(req);
    return signed(a.id, svc.pollResponse(a), reply);
  });

  r.post(
    '/agent/jobs/:id/result',
    { config: { role: 'public' }, schema: { tags, params: zIdParams, body: zJobResult } },
    async (req) => svc.jobResult(auth(req), req.params.id, req.body),
  );
}

const siteQuery = z.object({ siteId: zId });

export async function agentRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const svc = app.agents;
  const by = (req: FastifyRequest) => req.actor.name;

  // ---- pairing ----
  r.post('/agents/pairings', { config: owner, schema: { tags, body: zPairingCreate } }, async (req, reply) =>
    reply.code(201).send(svc.createPairing(req.body, req.actor)),
  );
  r.get('/agents/pairings', { config: owner, schema: { tags, querystring: siteQuery } }, async (req) =>
    svc.listPairings(req.query.siteId),
  );
  r.delete(
    '/agents/pairings/:id',
    { config: owner, schema: { tags, params: zIdParams } },
    async (req, reply) => {
      svc.cancelPairing(req.params.id);
      return reply.code(204).send();
    },
  );

  // ---- downloads available in this build ----
  r.get('/agents/downloads', { schema: { tags } }, async () => listDownloads(app.config.agentDir));

  // ---- agents ----
  r.get('/agents', { schema: { tags, querystring: siteQuery } }, async (req) => svc.list(req.query.siteId));
  r.get('/agents/:id', { schema: { tags, params: zIdParams } }, async (req) => svc.detail(req.params.id));
  r.patch(
    '/agents/:id',
    {
      config: owner,
      schema: {
        tags,
        params: zIdParams,
        body: z.object({
          name: z.string().trim().min(1).max(80).optional(),
          deviceId: zId.nullish(),
          config: zAgentConfigPatch.optional(),
          controlEnabled: z.boolean().optional(),
        }),
      },
    },
    async (req) => svc.update(req.params.id, req.body, req.actor),
  );
  r.post('/agents/:id/revoke', { config: owner, schema: { tags, params: zIdParams } }, async (req) =>
    svc.revoke(req.params.id, req.actor),
  );
  r.delete('/agents/:id', { config: owner, schema: { tags, params: zIdParams } }, async (req, reply) => {
    svc.remove(req.params.id, req.actor);
    return reply.code(204).send();
  });

  // ---- auto-fill ----
  r.post(
    '/agents/:id/autofill',
    {
      schema: {
        tags,
        params: zIdParams,
        body: z.object({
          apply: z.array(z.string().max(300)).max(500).default([]),
          ignore: z.array(z.string().max(300)).max(500).default([]),
        }),
      },
    },
    async (req) => svc.applyAutofill(req.params.id, req.body.apply, req.body.ignore, req.actor),
  );

  // ---- jobs ----
  r.get(
    '/agents/jobs',
    {
      schema: {
        tags,
        querystring: siteQuery.extend({
          kind: z.string().max(40).optional(),
          limit: z.coerce.number().int().min(1).max(500).default(50),
        }),
      },
    },
    async (req) => svc.listJobs(req.query.siteId, req.query.kind, req.query.limit),
  );
  r.post('/agents/jobs/throughput', { schema: { tags, body: zThroughputRequest } }, async (req, reply) =>
    reply.code(202).send(svc.requestThroughput(req.body, by(req))),
  );
  r.post('/agents/jobs/traceroute', { schema: { tags, body: zTracerouteRequest } }, async (req, reply) =>
    reply.code(202).send(svc.requestTraceroute(req.body, by(req))),
  );
  r.post('/agents/:id/speedtest', { schema: { tags, params: zIdParams } }, async (req, reply) =>
    reply.code(202).send(svc.requestSpeedtest(req.params.id, by(req))),
  );

  // ---- monitor ----
  r.get('/monitor/live', { schema: { tags: ['Monitor'], querystring: siteQuery } }, async (req) =>
    svc.live(req.query.siteId),
  );
  r.get(
    '/monitor/series',
    {
      schema: {
        tags: ['Monitor'],
        querystring: z
          .object({
            agentId: zId.optional(),
            deviceId: zId.optional(),
            /** Comma-separated; "net_rx_bps:*" matches every NIC. */
            metrics: z.string().min(1).max(500),
            hours: z.coerce
              .number()
              .min(0.1)
              .max(24 * 366)
              .default(24),
            maxPoints: z.coerce.number().int().min(10).max(2000).default(400),
          })
          .refine((q) => q.agentId || q.deviceId, 'Give agentId or deviceId'),
      },
    },
    async (req) => {
      const to = new Date();
      const from = new Date(to.getTime() - req.query.hours * 3_600_000);
      return svc.series({
        agentId: req.query.agentId,
        deviceId: req.query.deviceId,
        metrics: req.query.metrics
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean)
          .slice(0, 20),
        from: from.toISOString(),
        to: to.toISOString(),
        maxPoints: req.query.maxPoints,
      });
    },
  );
  r.get(
    '/monitor/wan',
    {
      schema: {
        tags: ['Monitor'],
        querystring: siteQuery.extend({
          hours: z.coerce
            .number()
            .int()
            .min(1)
            .max(24 * 90)
            .default(24),
        }),
      },
    },
    async (req) => svc.wan(req.query.siteId, req.query.hours),
  );

  // ---- settings ----
  r.get('/settings/monitoring', { schema: { tags: ['Settings'] } }, async () =>
    monitoringSettings(app.mainDb),
  );
  r.put(
    '/settings/monitoring',
    { config: owner, schema: { tags: ['Settings'], body: toPatch(zMonitoringSettings) } },
    async (req) => {
      const cur = monitoringSettings(app.mainDb);
      const next = zMonitoringSettings.parse({
        ...cur,
        ...req.body,
        thresholds: { ...cur.thresholds, ...(req.body.thresholds ?? {}) },
      });
      putSetting(app.mainDb, 'global', 'monitoring', next);
      return next;
    },
  );
  r.get('/settings/notifications', { config: owner, schema: { tags: ['Settings'] } }, async () => ({
    ...notifySettings(app.mainDb),
    // Which named environment variables are actually set (never their values).
    envSet: envSet(notifySettings(app.mainDb)),
  }));
  r.put(
    '/settings/notifications',
    { config: owner, schema: { tags: ['Settings'], body: toPatch(zNotifySettings) } },
    async (req) => {
      const cur = notifySettings(app.mainDb);
      const body = req.body as Record<string, unknown>;
      const merged: Record<string, unknown> = { ...cur };
      for (const [k, v] of Object.entries(body))
        merged[k] =
          v && typeof v === 'object' && !Array.isArray(v)
            ? { ...(cur as unknown as Record<string, object>)[k], ...v }
            : v;
      const next = zNotifySettings.parse(merged);
      for (const ch of ['ntfy', 'gotify', 'webhook'] as const)
        if (next[ch].enabled && next[ch].url && !/^https?:\/\//i.test(next[ch].url))
          throw badRequest(`${ch}: use an http:// or https:// URL`);
      putSetting(app.mainDb, 'global', 'notifications', next);
      return { ...next, envSet: envSet(next) };
    },
  );
  r.post('/settings/notifications/test', { config: owner, schema: { tags: ['Settings'] } }, async () => {
    const cfg = notifySettings(app.mainDb);
    const channels = enabledChannels(cfg);
    if (!channels.length) throw badRequest('Turn on at least one channel first');
    const errors = await deliver(
      cfg,
      {
        title: 'HomeNet test notification',
        message: 'If you can read this, alerts will reach you here.',
        severity: 'info',
        state: 'raised',
        source: 'test',
        siteName: null,
        url: null,
        at: new Date().toISOString(),
      },
      process.env,
      { force: true },
    );
    return { channels, errors };
  });
}

function envSet(cfg: ReturnType<typeof notifySettings>): Record<string, boolean> {
  const names = [cfg.ntfy.tokenEnv, cfg.gotify.tokenEnv, cfg.webhook.tokenEnv, cfg.smtp.passwordEnv].filter(
    Boolean,
  );
  return Object.fromEntries(names.map((n) => [n, !!process.env[n]]));
}

// ---------------------------------------------------------------- downloads + /metrics

export const AGENT_BINARIES = [
  'homenet-agent-linux-amd64',
  'homenet-agent-linux-arm64',
  'homenet-agent-windows-amd64.exe',
  'homenet-agent-windows-arm64.exe',
] as const;
const AGENT_SCRIPTS = ['install.sh', 'install.ps1'] as const;

const shaCache = new Map<string, { mtime: number; sha: string }>();
function sha256File(file: string): string {
  const st = fs.statSync(file);
  const c = shaCache.get(file);
  if (c && c.mtime === st.mtimeMs) return c.sha;
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  shaCache.set(file, { mtime: st.mtimeMs, sha });
  return sha;
}

function listDownloads(agentDir: string) {
  const binaries = AGENT_BINARIES.map((name) => {
    const file = path.join(agentDir, 'dist', name);
    if (!fs.existsSync(file)) return { name, available: false as const };
    return {
      name,
      available: true as const,
      size: fs.statSync(file).size,
      sha256: sha256File(file),
      url: `/dl/agent/${name}`,
    };
  });
  const scripts = AGENT_SCRIPTS.map((name) => ({
    name,
    available: fs.existsSync(path.join(agentDir, 'scripts', name)),
    url: `/dl/agent/${name}`,
  }));
  return { binaries, scripts };
}

export async function agentPublicRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { file: string } }>(
    '/dl/agent/:file',
    { config: { role: 'public' } },
    async (req, reply) => {
      const name = req.params.file;
      const isBin = (AGENT_BINARIES as readonly string[]).includes(name);
      const isScript = (AGENT_SCRIPTS as readonly string[]).includes(name);
      if (!isBin && !isScript) throw notFound('file');
      const file = path.join(app.config.agentDir, isBin ? 'dist' : 'scripts', name);
      if (!fs.existsSync(file))
        throw notFound(
          isBin ? `${name} (this build has no agent binaries; see agent/README.md to build them)` : name,
        );
      reply.header('cache-control', 'no-cache').header('x-content-type-options', 'nosniff');
      if (isBin)
        return reply
          .type('application/octet-stream')
          .header('content-disposition', `attachment; filename="${name}"`)
          .header('x-checksum-sha256', sha256File(file))
          .send(fs.createReadStream(file));
      return reply.type('text/plain; charset=utf-8').send(fs.createReadStream(file));
    },
  );

  app.get('/metrics', { config: { role: 'public' } }, async (_req, reply) => {
    if (!monitoringSettings(app.mainDb).prometheus) throw notFound('route');
    return reply.type('text/plain; version=0.0.4').send(formatPrometheus(app.agents.promRows()));
  });
}
