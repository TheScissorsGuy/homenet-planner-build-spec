/**
 * The local AI assistant (§13.6, Phase 17). Talks to an OpenAI-compatible endpoint on the LAN
 * (Ollama, llama.cpp, vLLM, LM Studio…), never a cloud service unless the owner allows its host.
 *
 * Tools mode: the model calls the plan tools (core/plantools.ts) through the chat-completions
 * `tools` API; answers cite the objects those tools returned, and the only write is
 * `propose_changes`, which lands on a new plan branch. Context mode (models without tool support,
 * chosen automatically in "auto"): the plan is packed into the prompt and the assistant can answer
 * but not propose changes.
 */
import {
  ASSISTANT_SYSTEM_PROMPT,
  PLAN_TOOL_NAMES,
  PLAN_TOOLS,
  isNoToolsError,
  packPlanContext,
  toolInputSchema,
  zAssistantSettings,
  type AssistantChat,
  type AssistantReply,
  type AssistantSettings,
  type Citation,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import { getSetting, putSetting } from '../modules/misc.js';
import { isAllowedHost } from './net-guard.js';
import { AppError, badRequest, conflict } from './errors.js';
import { ToolError, type PlanTools, type ToolCaller } from './plantools.js';

type Msg =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
interface Completion {
  choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
}

const TOOL_RESULT_MAX = 16_000;

class NoTools extends Error {}

export function assistantUrlProblem(raw: string): string | null {
  if (!raw) return 'Set the endpoint URL first';
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'Not a valid URL';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Use an http:// or https:// URL';
  if (u.username || u.password)
    return "Don't put a password in the URL; name an environment variable instead";
  if (!isAllowedHost(u.hostname))
    return `${u.hostname} isn't on the LAN. Add it to ALLOW_OUTBOUND_HOSTS to use a remote endpoint.`;
  return null;
}

export class AssistantService {
  constructor(
    private readonly db: Db,
    private readonly tools: PlanTools,
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {}

  settings(): AssistantSettings {
    return zAssistantSettings.parse(getSetting(this.db, 'global', 'assistant') ?? {});
  }

  /** Settings plus what the UI needs to know (never the key itself). */
  view() {
    const st = this.settings();
    return { ...st, apiKeySet: Boolean(st.apiKeyEnv && process.env[st.apiKeyEnv]) };
  }

  putSettings(patch: Partial<AssistantSettings>) {
    const next = zAssistantSettings.parse({ ...this.settings(), ...patch });
    if (next.baseUrl) {
      const p = assistantUrlProblem(next.baseUrl);
      if (p) throw badRequest(p);
    }
    putSetting(this.db, 'global', 'assistant', next);
    return this.view();
  }

  private endpoint(st: AssistantSettings, path: string): string {
    const p = assistantUrlProblem(st.baseUrl);
    if (p) throw badRequest(p);
    return `${st.baseUrl.replace(/\/+$/, '')}${path}`;
  }

  private headers(st: AssistantSettings): Record<string, string> {
    const key = st.apiKeyEnv ? process.env[st.apiKeyEnv] : undefined;
    return { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
  }

  /** Check the endpoint answers and list its models. */
  async test(): Promise<{ ok: boolean; models: string[]; error: string | null }> {
    const st = this.settings();
    try {
      const res = await this.fetchImpl(this.endpoint(st, '/models'), {
        headers: this.headers(st),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}: ${text.slice(0, 300)}` };
      const j = JSON.parse(text) as { data?: Array<{ id?: string }> };
      const models = (j.data ?? []).map((m) => m.id).filter((x): x is string => typeof x === 'string');
      const error =
        st.model && models.length && !models.includes(st.model) ? `No model "${st.model}" there` : null;
      return { ok: !error, models, error };
    } catch (e) {
      return { ok: false, models: [], error: (e as Error).message };
    }
  }

  private async complete(st: AssistantSettings, body: Record<string, unknown>): Promise<Completion> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.endpoint(st, '/chat/completions'), {
        method: 'POST',
        headers: this.headers(st),
        body: JSON.stringify({ model: st.model, temperature: st.temperature, stream: false, ...body }),
        signal: AbortSignal.timeout(st.timeoutSec * 1000),
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError(
        502,
        'assistant_unreachable',
        `The model endpoint didn't answer: ${(e as Error).message}`,
      );
    }
    const text = await res.text();
    if (!res.ok) {
      if (body.tools && isNoToolsError(res.status, text)) throw new NoTools(text.slice(0, 300));
      throw new AppError(
        502,
        'assistant_error',
        `The model endpoint said HTTP ${res.status}: ${text.slice(0, 500)}`,
      );
    }
    try {
      return JSON.parse(text) as Completion;
    } catch {
      throw new AppError(502, 'assistant_error', 'The model endpoint sent something that is not JSON');
    }
  }

  async chat(req: AssistantChat, caller: ToolCaller): Promise<AssistantReply> {
    const st = this.settings();
    if (!st.enabled)
      throw conflict('The assistant is off. An owner can turn it on in Connect › AI Assistant.');
    if (!st.model) throw badRequest('Choose a model in the assistant settings');
    const history: Msg[] = req.messages.map((m) => ({ role: m.role, content: m.content }));
    if (st.mode !== 'context') {
      try {
        return await this.withTools(st, req.siteId, history, caller);
      } catch (e) {
        if (!(e instanceof NoTools) || st.mode === 'tools') {
          if (e instanceof NoTools)
            throw new AppError(502, 'assistant_no_tools', `This model can't call tools: ${e.message}`);
          throw e;
        }
        return this.withContext(
          st,
          req.siteId,
          history,
          `The model has no tool support (${e.message.slice(0, 120)})`,
        );
      }
    }
    return this.withContext(st, req.siteId, history, null);
  }

  private async withTools(st: AssistantSettings, siteId: string, history: Msg[], caller: ToolCaller) {
    const tools = PLAN_TOOL_NAMES.map((name) => ({
      type: 'function' as const,
      function: { name, description: PLAN_TOOLS[name].description, parameters: toolInputSchema(name) },
    }));
    const messages: Msg[] = [
      { role: 'system', content: `${ASSISTANT_SYSTEM_PROMPT}\nThe current site id is ${siteId}.` },
      ...history,
    ];
    const used: Citation[] = [];
    const calls: AssistantReply['toolCalls'] = [];
    let branch: AssistantReply['branch'] = null;
    for (;;) {
      const done = calls.length >= st.maxToolCalls;
      if (done)
        messages.push({ role: 'system', content: 'Tool budget used up. Answer now with what you have.' });
      const out = await this.complete(st, done ? { messages } : { messages, tools, tool_choice: 'auto' });
      const msg = out.choices?.[0]?.message;
      const toolCalls = done ? [] : (msg?.tool_calls ?? []);
      if (!toolCalls.length) {
        const content = (msg?.content ?? '').trim() || '(The model returned an empty answer.)';
        return {
          content,
          mode: 'tools' as const,
          note: null,
          citations: pickCitations(content, used),
          toolCalls: calls,
          branch,
          model: st.model,
        };
      }
      messages.push({ role: 'assistant', content: msg?.content ?? null, tool_calls: toolCalls });
      for (const tc of toolCalls) {
        let result: string;
        try {
          if (calls.length >= st.maxToolCalls) throw new ToolError('Tool budget used up');
          let args: unknown = {};
          try {
            args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch {
            throw new ToolError('The arguments are not valid JSON');
          }
          // Each chat is pinned to the site the user is looking at.
          if (args && typeof args === 'object' && !('siteId' in args))
            (args as Record<string, unknown>).siteId = siteId;
          const r = await this.tools.call(tc.function.name, args, caller);
          used.push(...r.citations);
          if (r.branch) branch = r.branch;
          result = JSON.stringify(r.data);
          if (result.length > TOOL_RESULT_MAX)
            result = `${result.slice(0, TOOL_RESULT_MAX)}… (truncated; narrow the query for the rest)`;
          calls.push({ name: tc.function.name, ok: true });
        } catch (e) {
          if (!(e instanceof ToolError) && !(e instanceof AppError)) throw e;
          result = JSON.stringify({ error: e.message });
          calls.push({ name: tc.function.name, ok: false, error: e.message });
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: result });
      }
    }
  }

  private async withContext(st: AssistantSettings, siteId: string, history: Msg[], note: string | null) {
    const digest = this.tools.digest(siteId);
    const system =
      `${ASSISTANT_SYSTEM_PROMPT}\n\nThis model can't call tools, so you cannot change the plan: ` +
      `describe changes for the user to make instead.\n\n${packPlanContext(digest)}`;
    const out = await this.complete(st, { messages: [{ role: 'system', content: system }, ...history] });
    const content =
      (out.choices?.[0]?.message?.content ?? '').trim() || '(The model returned an empty answer.)';
    const pool: Citation[] = digest.devices.map((d) => ({
      type: 'device',
      id: d.id,
      name: d.name,
      url: `/inventory/devices/${d.id}`,
    }));
    pool.push(
      ...digest.services.map((x) => ({
        type: 'service',
        id: x.id,
        name: x.name,
        url: '/inventory/services',
      })),
    );
    const cites = pickCitations(content, pool, false);
    return {
      content,
      mode: 'context' as const,
      note,
      citations: cites,
      toolCalls: [],
      branch: null,
      model: st.model,
    };
  }
}

/**
 * The objects an answer cites: those it names. In tools mode, if the answer names none of what
 * the tools returned, all of it (capped), since that's what the answer was built from.
 */
export function pickCitations(content: string, pool: Citation[], fallbackAll = true): Citation[] {
  const seen = new Map<string, Citation>();
  for (const c of pool) if (!seen.has(`${c.type}:${c.id}`)) seen.set(`${c.type}:${c.id}`, c);
  const all = [...seen.values()];
  const text = content.toLowerCase();
  const named = all.filter((c) => c.name.length >= 3 && text.includes(c.name.toLowerCase()));
  if (named.length || !fallbackAll) return named.slice(0, 50);
  return all.slice(0, 50);
}
