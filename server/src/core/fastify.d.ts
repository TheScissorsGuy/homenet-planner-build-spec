import '@fastify/cookie';
import type { Role, User } from '@homenet/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { BranchStore } from './branches.js';
import type { LintEngine } from './lint.js';
import type { ExtensionManager } from '../extensions/manager.js';
import type { Actor } from './mutate.js';
import type { AgentService } from '../agents/service.js';
import type { MonitorEngine } from '../agents/monitor.js';
import type { OpsService } from '../agents/ops.js';
import type { IntegrationService } from '../agents/integrations.js';
import type { WebhookService } from './webhooks.js';
import type { AppBackupService } from './appbackup.js';
import type { PriceWatchService } from './pricewatch.js';
import type { AdvisoryService } from './advisories.js';
import type { PlanTools } from './plantools.js';
import type { AssistantService } from './assistant.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** The current request's database (main, a branch, or a timeline copy). */
    db: Db;
    /** Always main. */
    mainDb: Db;
    branches: BranchStore;
    config: Config;
    lint: LintEngine;
    extensions: ExtensionManager;
    agents: AgentService;
    monitor: MonitorEngine;
    ops: OpsService;
    integrations: IntegrationService;
    webhooks: WebhookService;
    priceWatch: PriceWatchService;
    advisories: AdvisoryService;
    appBackups: AppBackupService;
    planTools: PlanTools;
    assistant: AssistantService;
  }
  interface FastifyRequest {
    user: User | null;
    actor: Actor;
    /** Set when the request came with an API token (Phase 17). */
    token: { id: string; scopes: string[] } | null;
    /** Set when the request came with a read-only share link (Phase 17). */
    share: { id: string; siteId: string; scope: string; view: string | null } | null;
  }
  interface FastifyContextConfig {
    /** Minimum role for this route, or "public". Defaults: GET → viewer, other methods → editor. */
    role?: Role | 'public';
  }
}
