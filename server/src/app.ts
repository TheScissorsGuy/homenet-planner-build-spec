/**
 * Fastify application factory. Kept separate from index.ts so tests can build an app against
 * an in-memory database and drive it with app.inject().
 */
import fs from 'node:fs';
import path from 'node:path';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import websocket from '@fastify/websocket';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import {
  hasRole,
  MAIN_BRANCH,
  shareAllows,
  type Role,
  type ShareScope,
  type ShareView,
} from '@homenet/shared';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { SESSION_COOKIE, userForToken } from './core/auth.js';
import { haIdentity, haUser, ingressPath } from './core/ingress.js';
import { authForApiToken, shareForToken } from './core/access-tokens.js';
import { AppError, badRequest, forbidden, unauthorized } from './core/errors.js';
import { SYSTEM_ACTOR, type Actor } from './core/mutate.js';
import { registerCoreSearch } from './core/search.js';
import { serverRegistries } from './core/registry.js';
import { wsRoutes } from './core/ws.js';
import { authRoutes } from './modules/auth.js';
import { deviceRoutes } from './modules/devices/routes.js';
import { onboardingRoutes } from './modules/devices/onboarding.js';
import { wifiSurveyRoutes } from './modules/wifi-survey.js';
import { interfaceRoutes } from './modules/interfaces.js';
import { APP_VERSION, miscRoutes } from './modules/misc.js';
import { placeRoutes } from './modules/place.js';
import { serviceRoutes } from './modules/services.js';
import { ipamRoutes } from './modules/network/ipam.js';
import { policyRoutes } from './modules/network/policy.js';
import { vpnRoutes } from './modules/network/vpn.js';
import { portRoutes } from './modules/network/ports.js';
import { vlanRoutes } from './modules/network/vlans.js';
import { lintRoutes } from './modules/lint.js';
import { mapRoutes } from './modules/network/map.js';
import { sheetRoutes } from './modules/network/sheet.js';
import { catalogRoutes } from './modules/catalog.js';
import { buildRoutes } from './modules/builds.js';
import { firstPlanRoutes } from './modules/firstplan.js';
import { cameraRoutes } from './modules/cameras.js';
import { bandwidthRoutes } from './modules/bandwidth.js';
import { backupNetRoutes } from './modules/backupnet.js';
import { subscriptionRoutes } from './modules/subscriptions.js';
import { dealRoutes } from './modules/deals.js';
import { insuranceRoutes } from './modules/insurance.js';
import { familyReportRoutes } from './modules/familyreports.js';
import { advisoryRoutes } from './modules/advisories.js';
import { AdvisoryService } from './core/advisories.js';
import { PriceWatchService } from './core/pricewatch.js';
import { projectRoutes } from './modules/projects.js';
import { attachmentRoutes } from './modules/attachments.js';
import { floorPlanRoutes } from './modules/floorplan.js';
import { rackRoutes } from './modules/racks.js';
import { powerRoutes } from './modules/power.js';
import { wifiRoutes } from './modules/wifi.js';
import { LintEngine } from './core/lint.js';
import { syncAlerts } from './core/alerts.js';
import { securityRoutes } from './modules/security.js';
import { registerBuiltinLintRules } from './lint/rules.js';
import { BranchStore } from './core/branches.js';
import { routingDb, runWithDb } from './core/dbctx.js';
import { branchRoutes } from './modules/branches.js';
import { docsRoutes } from './modules/docs.js';
import { ioRoutes } from './modules/io.js';
import { templateRoutes } from './modules/templates.js';
import { extensionRoutes, extensionStaticRoutes } from './modules/extensions.js';
import { ExtensionManager } from './extensions/manager.js';
import { bus } from './core/bus.js';
import { AgentService } from './agents/service.js';
import { MonitorEngine } from './agents/monitor.js';
import { OpsService } from './agents/ops.js';
import { IntegrationService } from './agents/integrations.js';
import { agentPublicRoutes, agentRoutes, agentWireRoutes } from './modules/agents.js';
import { opsRoutes } from './modules/ops.js';
import { integrationRoutes } from './modules/integrations.js';
import { connectRoutes } from './modules/connect.js';
import { WebhookService } from './core/webhooks.js';
import { AppBackupService } from './core/appbackup.js';
import { PlanTools, grantFor } from './core/plantools.js';
import { AssistantService } from './core/assistant.js';
import { assistantRoutes, mcpRoutes } from './modules/ai.js';

/** Routes that always work on main: accounts, the branch and timeline lists, global settings. */
const MAIN_ONLY = [
  '/api/v1/auth',
  '/api/v1/users',
  '/api/v1/branches',
  '/api/v1/timeline',
  '/api/v1/health',
  '/api/v1/settings',
  '/api/v1/alerts',
  '/api/v1/agent', // agents and /agents: the real network, not a plan
  '/api/v1/monitor',
  '/api/v1/ops', // Phase 15: incidents, maintenance, config backups, playbook, backup plans
  '/api/v1/integrations', // Phase 16: syncs read the real network; proposals apply to main
  // Phase 17: credentials, hooks, share links, status pages, backups and the assistant.
  '/api/v1/tokens',
  '/api/v1/webhooks',
  '/api/v1/share-links',
  '/api/v1/share',
  '/api/v1/kiosk',
  '/api/v1/public',
  '/api/v1/app-backups',
  '/api/v1/assistant',
  '/api/v1/deals', // prices and offers are the real world, not a plan
  '/api/v1/security/advisories', // advisories, dismissals and their alerts: the real devices
];

const header = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

/** Resolve the minimum role for a request: explicit route config, else by HTTP method. */
export function requiredRole(method: string, configured: Role | 'public' | undefined): Role | 'public' {
  if (configured) return configured;
  return method === 'GET' || method === 'HEAD' ? 'viewer' : 'editor';
}

export async function buildApp(config: Config, db: Db): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.logLevel === 'silent' ? false : { level: config.logLevel },
    // Off unless TRUST_PROXY names the reverse proxy: otherwise any client could pick its own IP
    // (login throttling and the family page key on it) by sending X-Forwarded-For.
    trustProxy: config.trustProxy,
    bodyLimit: 10 * 1024 * 1024,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  // `db` is main. Routes use app.db, which follows the request's branch or timeline moment.
  app.decorate('mainDb', db);
  app.decorate('db', routingDb(db));
  app.decorate('config', config);
  const branches = new BranchStore(db, config);
  app.decorate('branches', branches);
  registerBuiltinLintRules();
  const lint = new LintEngine(db, 250, (b) => branches.openBranch(b));
  app.decorate('lint', lint);
  lint.onReport((r) => syncAlerts(db, r)); // main only
  // Alerts that came due while the app was down (a certificate expiring overnight).
  app.addHook('onReady', async () => lint.refreshAll());
  // Extensions: their backends write through this app's own routes (in-process requests).
  const extensions = new ExtensionManager({
    mainDb: db,
    db: app.db,
    config,
    lint,
    inject: async (req) => {
      const res = await app.inject({ ...req, payload: JSON.stringify(req.payload ?? {}) });
      return { statusCode: res.statusCode, body: res.body };
    },
    log: (msg) => app.log.warn(msg),
  });
  app.decorate('extensions', extensions);
  app.addHook('onReady', async () => extensions.start());
  // Event hooks (extensions' and any built-in's) hear about every committed change.
  const offHooks = bus.onEntities((events) => {
    for (const hook of serverRegistries.eventHooks.list()) {
      try {
        void Promise.resolve(hook.handle(events, { db })).catch((e: Error) =>
          app.log.warn(`[event hook ${hook.id}] ${e.message}`),
        );
      } catch (e) {
        app.log.warn(`[event hook ${hook.id}] ${(e as Error).message}`);
      }
    }
  });
  // Agents and the monitor loop (live alerts, retention, notifications). Always on main.
  const agents = new AgentService(db, config.dataDir, (m) => app.log.warn(m));
  app.decorate('agents', agents);
  const monitor = new MonitorEngine(db, agents, (m) => app.log.warn(m));
  app.decorate('monitor', monitor);
  // Phase 15: actions, discovery, config backups, the power playbook, backup coverage.
  const ops = new OpsService(db, agents, (m) => app.log.warn(m));
  app.decorate('ops', ops);
  monitor.attachOps(ops);
  // Phase 16: integrations (agent fetches or pastes → proposals, drift, live data).
  const integrations = new IntegrationService(db, agents, extensions, (m) => app.log.warn(m));
  app.decorate('integrations', integrations);
  ops.attachIntegrations(integrations);
  // Phase 17: outbound webhooks on committed changes, lint results and backups.
  const webhooks = new WebhookService(db, config.dataDir, (m) => app.log.warn(m));
  app.decorate('webhooks', webhooks);
  const offLintHooks = lint.onReport((r) => webhooks.onLint(r));
  app.addHook('onReady', async () => webhooks.start());
  // Phase 17: app backups (DB + uploads) on a schedule, with a restore test.
  const appBackups = new AppBackupService(db, config, (m) => app.log.warn(m));
  app.decorate('appBackups', appBackups);
  appBackups.onFinished((b) =>
    webhooks.emit('backup.finished', null, {
      id: b.id,
      status: b.status,
      trigger: b.trigger,
      bytes: b.bytes,
      error: b.error,
    }),
  );
  app.addHook('onReady', async () => appBackups.start());
  // Deals: price checks on watched shop pages, only once the owner turns them on.
  const priceWatch = new PriceWatchService(db, (m) => app.log.warn(m));
  app.decorate('priceWatch', priceWatch);
  app.addHook('onReady', async () => priceWatch.start());
  // Security advisories matched to devices; the KEV download only once the owner turns it on.
  const advisories = new AdvisoryService(db, (m) => app.log.warn(m));
  app.decorate('advisories', advisories);
  app.addHook('onReady', async () => advisories.start());
  // Phase 17: the plan as tools, for the MCP server and the local AI assistant.
  const planTools = new PlanTools(app);
  app.decorate('planTools', planTools);
  app.decorate('assistant', new AssistantService(db, planTools));
  app.addHook('onReady', async () => monitor.start(config.monitorIntervalMs));
  app.addHook('onClose', async () => {
    monitor.close();
    webhooks.close();
    appBackups.close();
    priceWatch.close();
    advisories.close();
    offLintHooks();
    offHooks();
    await extensions.close();
    lint.close();
    branches.close();
  });
  app.decorateRequest('user', null);
  app.decorateRequest('actor', null as unknown as Actor);
  app.decorateRequest('token', null);
  app.decorateRequest('share', null);

  await app.register(cookie);
  await app.register(websocket);

  if (!serverRegistries.searchProviders.get('core.fts')) registerCoreSearch();

  // ---- authentication & role guard ----
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/') && !req.url.startsWith('/ws') && !req.url.startsWith('/mcp')) return;
    const need = requiredRole(req.method, req.routeOptions.config?.role);

    // ---- plan-tool proposals (Phase 17): replayed REST calls on the proposal's own branch only ----
    const internal = header(req.headers['x-homenet-internal']);
    if (internal) {
      const g = grantFor(internal);
      const url = req.url.split('?')[0]!;
      if (
        !g ||
        header(req.headers['x-homenet-branch']) !== g.branch ||
        !url.startsWith('/api/v1/') ||
        MAIN_ONLY.some((p) => url.startsWith(p))
      )
        throw forbidden('Internal grant refused');
      req.user = g.user;
      req.actor = g.actor;
      if (need !== 'public' && !hasRole(g.user.role, need)) throw forbidden(`This needs the ${need} role`);
      return;
    }

    // ---- API tokens (Phase 17): `Authorization: Bearer hnp_…`, scoped, never above the user's role ----
    const bearer = /^Bearer\s+(\S+)$/i.exec(header(req.headers.authorization) ?? '')?.[1];
    if (bearer && !config.authDisabled) {
      const t = authForApiToken(db, bearer);
      if (!t) throw unauthorized('Invalid or expired API token');
      const isMcp = req.url.startsWith('/mcp');
      if (isMcp && !t.scopes.includes('mcp')) throw forbidden('This token has no "mcp" scope');
      // MCP decides per tool; it reads with the token's user, writes only to branches.
      const role: Role | null = isMcp ? (t.role ?? 'viewer') : t.role;
      if (!role) throw forbidden('This token can only be used with /mcp');
      req.user = { ...t.user, role };
      req.token = { id: t.tokenId, scopes: t.scopes };
      req.actor = { id: t.user.id, name: `${t.user.displayName ?? t.user.username} (API token)`, role };
      if (need !== 'public' && !hasRole(role, need)) throw forbidden(`This needs the ${need} role`);
      return;
    }

    // ---- read-only share links (Phase 17): the app sends the link's token in a header ----
    const shareToken = header(req.headers['x-homenet-share']);
    if (shareToken) {
      const link = shareForToken(db, shareToken);
      if (!link) throw unauthorized('This share link has expired or was revoked');
      if (req.headers['x-homenet-branch'] || req.headers['x-homenet-asof'])
        throw forbidden('Share links show main only');
      const [rawPath, qs] = req.url.split('?') as [string, string | undefined];
      const apiPath = rawPath.replace(/^\/api\/v1/, '');
      const scoped = { scope: link.scope as ShareScope, view: (link.view as ShareView | null) ?? null };
      if (!rawPath.startsWith('/api/v1/') || !shareAllows(scoped, req.method, apiPath))
        throw forbidden('A share link can only read this shared view');
      const site = new URLSearchParams(qs ?? '').get('siteId');
      const pathSite = /^\/sites\/([^/]+)/.exec(apiPath)?.[1];
      if ((site && site !== link.siteId) || (pathSite && pathSite !== link.siteId))
        throw forbidden('A share link covers one site');
      req.share = { id: link.id, siteId: link.siteId, scope: link.scope, view: link.view };
      req.user = {
        id: `share:${link.id}`,
        username: `share:${link.prefix}`,
        displayName: `Share link "${link.name}"`,
        role: 'viewer',
        disabled: false,
        createdAt: '',
      };
      req.actor = { id: null, name: `Share link ${link.name}`, role: 'viewer' };
      if (need !== 'public' && !hasRole('viewer', need)) throw forbidden();
      return;
    }

    const extToken = header(req.headers['x-homenet-extension']);
    if (extToken) {
      // An extension's backend writing through the API (an in-process request; the token is
      // random per run and never leaves the server). It acts as an editor, named in the audit log.
      const ext = extensions.extensionForToken(extToken);
      if (!ext) throw unauthorized('Unknown extension');
      req.user = {
        id: `ext:${ext.id}`,
        username: `ext:${ext.id}`,
        displayName: `Extension ${ext.name}`,
        role: 'editor',
        disabled: false,
        createdAt: '',
      };
      req.actor = { id: null, name: `Extension ${ext.name}`, role: 'editor' };
      if (need !== 'public' && !hasRole('editor', need)) throw forbidden();
      return;
    }
    // In Home Assistant's sidebar, Home Assistant has already signed the user in.
    const ingress = ingressPath(req, config.ingressProxy);
    if (config.authDisabled) {
      req.user = {
        id: 'local',
        username: 'local',
        displayName: 'Local owner',
        role: 'owner',
        disabled: false,
        createdAt: '',
      };
    } else {
      const ha = ingress ? haIdentity(req) : null;
      req.user = ha
        ? await haUser(db, ha, config.haUsersRole)
        : userForToken(db, req.cookies[SESSION_COOKIE]);
    }
    const u = req.user;
    req.actor = u
      ? { id: config.authDisabled ? null : u.id, name: u.displayName ?? u.username, role: u.role }
      : SYSTEM_ACTOR;

    if (need === 'public') return;
    if (!u) throw unauthorized();
    if (!hasRole(u.role, need)) throw forbidden(`This needs the ${need} role`);
    // CSRF defence in depth (cookies are SameSite=Lax): state-changing requests must be JSON
    // and, if the browser sends an Origin, it must match the Host.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (ingress) {
        // Through ingress the Origin is Home Assistant's, not this server's. The app sends this
        // header on every request; another site can't without a CORS preflight, which fails.
        if (header(req.headers['x-homenet-client']) !== '1') throw forbidden('Cross-origin request refused');
      } else if (req.headers.origin) {
        // req.host honours X-Forwarded-Host only from a trusted proxy (TRUST_PROXY).
        if (new URL(req.headers.origin).host !== req.host) throw forbidden('Cross-origin request refused');
      }
    }
  });

  // ---- which database: main, a plan branch, or the plan as it was (timeline) ----
  // Callback style at preValidation (after the body is read) so the AsyncLocalStorage context
  // covers validation, the handler and everything after.
  app.addHook('preValidation', (req, _reply, done) => {
    const branch = header(req.headers['x-homenet-branch']);
    const asOf = header(req.headers['x-homenet-asof']);
    const url = req.url.split('?')[0]!;
    if ((!branch && !asOf) || !url.startsWith('/api/v1/') || MAIN_ONLY.some((p) => url.startsWith(p)))
      return done();
    try {
      if (asOf) {
        if (Number.isNaN(Date.parse(asOf))) throw badRequest('x-homenet-asof must be a date and time');
        const at = new Date(asOf).toISOString();
        return runWithDb({ db: branches.asOf(at), branch: `@${at}`, readOnly: true }, () => done());
      }
      if (branch === MAIN_BRANCH) return done();
      const bdb = branches.openBranch(branch!);
      if (!bdb) throw new AppError(409, 'branch_closed', 'That plan branch is merged, abandoned or gone');
      return runWithDb({ db: bdb, branch: branch!, readOnly: false }, () => done());
    } catch (e) {
      return done(e as Error);
    }
  });

  // ---- consistent error shape ----
  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({
        error: {
          code: 'validation',
          message: 'Some fields are invalid',
          details: err.validation.map((v) => ({ path: v.instancePath, message: v.message })),
        },
      });
    }
    if (err instanceof AppError) {
      return reply
        .code(err.statusCode)
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({
      error: { code: err.code ?? 'internal', message: status >= 500 ? 'Internal server error' : err.message },
    });
  });

  // ---- OpenAPI ----
  await app.register(swagger, {
    openapi: {
      info: { title: 'HomeNet Planner API', version: APP_VERSION },
      servers: [],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, {
    routePrefix: '/api/docs',
    uiConfig: { validatorUrl: null, docExpansion: 'list' }, // validatorUrl: null — no call to the public validator
  });

  await app.register(
    async (api) => {
      await api.register(miscRoutes);
      await api.register(authRoutes);
      await api.register(placeRoutes);
      await api.register(deviceRoutes);
      await api.register(onboardingRoutes);
      await api.register(interfaceRoutes);
      await api.register(serviceRoutes);
      await api.register(vlanRoutes);
      await api.register(ipamRoutes);
      await api.register(policyRoutes);
      await api.register(vpnRoutes);
      await api.register(portRoutes);
      await api.register(lintRoutes);
      await api.register(mapRoutes);
      await api.register(sheetRoutes);
      await api.register(catalogRoutes);
      await api.register(buildRoutes);
      await api.register(firstPlanRoutes);
      await api.register(cameraRoutes);
      await api.register(bandwidthRoutes);
      await api.register(backupNetRoutes);
      await api.register(subscriptionRoutes);
      await api.register(dealRoutes);
      await api.register(insuranceRoutes);
      await api.register(familyReportRoutes);
      await api.register(advisoryRoutes);
      await api.register(projectRoutes);
      await api.register(attachmentRoutes);
      await api.register(floorPlanRoutes);
      await api.register(rackRoutes);
      await api.register(powerRoutes);
      await api.register(wifiRoutes);
      await api.register(wifiSurveyRoutes);
      await api.register(securityRoutes);
      await api.register(branchRoutes);
      await api.register(templateRoutes);
      await api.register(docsRoutes);
      await api.register(ioRoutes);
      await api.register(extensionRoutes);
      await api.register(agentRoutes);
      await api.register(opsRoutes);
      await api.register(integrationRoutes);
      await api.register(connectRoutes);
      await api.register(assistantRoutes);
      await api.register(agentWireRoutes);
    },
    { prefix: '/api/v1' },
  );
  await app.register(wsRoutes);
  await app.register(mcpRoutes);
  await app.register(extensionStaticRoutes);
  await app.register(agentPublicRoutes);

  // ---- SPA static files (production) ----
  if (config.staticDir && fs.existsSync(path.join(config.staticDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: config.staticDir, wildcard: false, index: false });
    // The page's <base> tells the app where it lives: `/`, or Home Assistant's ingress path.
    const indexHtml = fs.readFileSync(path.join(config.staticDir, 'index.html'), 'utf8');
    const page = (req: FastifyRequest, reply: FastifyReply) =>
      reply
        .type('text/html')
        .header('cache-control', 'no-cache')
        .send(
          indexHtml.replace(
            /<base href="\/"\s*\/?>/,
            `<base href="${ingressPath(req, config.ingressProxy) ?? ''}/" />`,
          ),
        );
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws')) {
        return reply.code(404).send({ error: { code: 'not_found', message: 'Route not found' } });
      }
      return page(req, reply);
    });
    app.get('/', page);
  } else {
    app.setNotFoundHandler((_req, reply) =>
      reply.code(404).send({ error: { code: 'not_found', message: 'Route not found' } }),
    );
  }

  return app;
}
