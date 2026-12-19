/**
 * Phase 17: the MCP server and the AI assistant's routes.
 *
 *  - POST /mcp                         Model Context Protocol (Streamable HTTP, stateless JSON)
 *  - GET/PUT /api/v1/assistant/settings
 *  - POST /api/v1/assistant/test       can the endpoint be reached, which models it has
 *  - POST /api/v1/assistant/chat       one turn: tools (or packed context), citations, branch
 *
 * The MCP endpoint answers JSON-RPC 2.0 with `initialize`, `ping`, `tools/list` and `tools/call`.
 * It needs a session (or `Authorization: Bearer` with an API token that has the "mcp" scope).
 * Every tool reads main; `propose_changes` writes only to a new plan branch.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  PLAN_TOOL_NAMES,
  PLAN_TOOLS,
  toPatch,
  toolInputSchema,
  zAssistantChat,
  zAssistantSettings,
  type Role,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { APP_VERSION } from './misc.js';
import { AppError, forbidden } from '../core/errors.js';
import { ToolError, type ToolCaller } from '../core/plantools.js';

const MCP_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const MCP_INSTRUCTIONS =
  'HomeNet Planner: a home network plan (devices, cabling, VLANs, firewall policy, services, Wi-Fi, ' +
  'power, projects). Use search_plan or list_devices to find ids, then the other tools. ' +
  'propose_changes never edits the live plan: it creates a plan branch for a person to review and merge.';

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const rpcError = (id: RpcRequest['id'], code: number, message: string) => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message },
});

function caller(req: FastifyRequest): ToolCaller {
  if (!req.user) throw forbidden('Sign in or use an API token');
  return { user: req.user, actor: req.actor };
}

/**
 * MCP callers propose as their account: an MCP-scoped token has no REST role of its own, and its
 * writes only ever reach a new branch, so the account's role (Editor or Owner) decides.
 */
function mcpCaller(app: FastifyInstance, req: FastifyRequest): ToolCaller {
  const c = caller(req);
  if (!req.token) return c;
  const row = app.mainDb.select({ role: s.users.role }).from(s.users).where(eq(s.users.id, c.user.id)).get();
  return row ? { user: { ...c.user, role: row.role as Role }, actor: c.actor } : c;
}

export async function mcpRoutes(app: FastifyInstance): Promise<void> {
  const tools = app.planTools;

  async function handle(msg: RpcRequest, req: FastifyRequest): Promise<object | null> {
    const isNotification = msg.id === undefined;
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
      return isNotification ? null : rpcError(msg.id, -32600, 'Invalid request');
    const ok = (result: unknown) => (isNotification ? null : { jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize': {
        const asked = String(msg.params?.protocolVersion ?? '');
        return ok({
          protocolVersion: MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'homenet-planner', title: 'HomeNet Planner', version: APP_VERSION },
          instructions: MCP_INSTRUCTIONS,
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({
          tools: PLAN_TOOL_NAMES.map((name) => ({
            name,
            description: PLAN_TOOLS[name].description,
            inputSchema: toolInputSchema(name),
            annotations: PLAN_TOOLS[name].write
              ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
              : { readOnlyHint: true },
          })),
        });
      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        try {
          const r = await tools.call(name, msg.params?.arguments ?? {}, mcpCaller(app, req));
          const structured = { result: r.data, citations: r.citations, branch: r.branch ?? null };
          return ok({
            content: [{ type: 'text', text: JSON.stringify(structured) }],
            structuredContent: structured,
            isError: false,
          });
        } catch (e) {
          // Tool problems go back to the model as a result it can read and fix, per the spec.
          if (e instanceof ToolError || e instanceof AppError)
            return ok({ content: [{ type: 'text', text: e.message }], isError: true });
          throw e;
        }
      }
      default:
        if (msg.method.startsWith('notifications/')) return null;
        return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  }

  const reply405 = (_req: FastifyRequest, reply: FastifyReply) =>
    reply.code(405).header('allow', 'POST').send({ error: 'Use POST for MCP requests (no SSE stream).' });

  app.post('/mcp', { config: { role: 'viewer' } }, async (req, reply) => {
    const body = req.body as RpcRequest | RpcRequest[] | undefined;
    if (!body || typeof body !== 'object') return reply.code(400).send(rpcError(null, -32700, 'Parse error'));
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handle(m, req)))).filter(Boolean);
      return out.length ? reply.send(out) : reply.code(202).send();
    }
    const out = await handle(body, req);
    return out ? reply.send(out) : reply.code(202).send();
  });
  app.get('/mcp', { config: { role: 'viewer' } }, reply405);
  app.delete('/mcp', { config: { role: 'viewer' } }, reply405);
}

export async function assistantRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const svc = app.assistant;
  const tags = ['Assistant'];

  r.get('/assistant/settings', { schema: { tags } }, async () => svc.view());
  r.put(
    '/assistant/settings',
    { config: { role: 'owner' }, schema: { tags, body: toPatch(zAssistantSettings) } },
    async (req) => svc.putSettings(req.body),
  );
  r.post(
    '/assistant/test',
    { config: { role: 'owner' }, schema: { tags, body: z.object({}).optional() } },
    async () => svc.test(),
  );
  // Asking is a read (Viewers may); propose_changes checks for Editor itself.
  r.post(
    '/assistant/chat',
    { config: { role: 'viewer' }, schema: { tags, body: zAssistantChat } },
    async (req) => svc.chat(req.body, caller(req)),
  );
}
