import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

/** A fake OpenAI-compatible endpoint on 127.0.0.1: answers with queued replies, records requests. */
function fakeLlm() {
  const got: Array<{ url: string; body: Record<string, unknown>; auth: string | undefined }> = [];
  const queue: Array<(body: Record<string, unknown>) => { status?: number; json: unknown }> = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      got.push({ url: req.url ?? '', body, auth: req.headers.authorization });
      if (req.url?.endsWith('/models')) {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ data: [{ id: 'llama3.1' }, { id: 'tiny' }] }));
      }
      const next = queue.shift();
      const r = next ? next(body) : { json: { choices: [{ message: { content: 'ok' } }] } };
      res.statusCode = r.status ?? 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(r.json));
    });
  });
  return { server, got, queue };
}

const say = (content: string) => () => ({ json: { choices: [{ message: { role: 'assistant', content } }] } });
const callTool =
  (name: string, args: unknown, id = 'c1') =>
  () => ({
    json: {
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
          },
        },
      ],
    },
  });

describe('MCP server and AI assistant', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  let owner = '';
  let mcpToken = '';
  const llm = fakeLlm();
  let base = '';

  const call = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    o: { payload?: unknown; cookie?: string; bearer?: string; headers?: Record<string, string> } = {},
  ) =>
    app.inject({
      method,
      url: url.startsWith('/mcp') ? url : `/api/v1${url}`,
      headers: {
        ...(o.payload === undefined ? {} : { 'content-type': 'application/json' }),
        ...(o.cookie ? { cookie: o.cookie } : {}),
        ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}),
        ...o.headers,
      },
      payload: o.payload === undefined ? undefined : JSON.stringify(o.payload),
    });
  const rpc = (method: string, params?: unknown, id: number | undefined = 1) =>
    call('POST', '/mcp', { bearer: mcpToken, payload: { jsonrpc: '2.0', id, method, params } });

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({}, db));
    await app.ready();
    siteId = db.select().from(s.sites).get()!.id;
    const res = await call('POST', '/auth/setup', {
      payload: { username: 'owner', password: 'correct horse battery' },
    });
    owner = String(res.headers['set-cookie']).split(';')[0]!;
    mcpToken = (
      await call('POST', '/tokens', { cookie: owner, payload: { name: 'Claude', scopes: ['mcp'] } })
    ).json().token;
    await new Promise<void>((r) => llm.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(llm.server.address() as AddressInfo).port}/v1`;
  });
  afterAll(async () => {
    await app.close();
    llm.server.close();
  });
  beforeEach(() => {
    llm.got.length = 0;
    llm.queue.length = 0;
  });

  const branchCount = () => db.select().from(s.planBranches).all().length;

  // ------------------------------------------------------------------ MCP
  it('speaks MCP: initialize, tools/list, notifications, unknown methods', async () => {
    const init = (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} })).json();
    expect(init.result.protocolVersion).toBe('2025-06-18');
    expect(init.result.capabilities.tools).toBeDefined();
    expect((await rpc('notifications/initialized', undefined, undefined)).statusCode).toBe(202);
    const list = (await rpc('tools/list')).json().result.tools;
    expect(list.map((t: { name: string }) => t.name)).toContain('propose_changes');
    const propose = list.find((t: { name: string }) => t.name === 'propose_changes');
    expect(propose.annotations.readOnlyHint).toBe(false);
    expect(propose.inputSchema.type).toBe('object');
    expect((await rpc('nope')).json().error.code).toBe(-32601);
    expect((await call('GET', '/mcp', { bearer: mcpToken })).statusCode).toBe(405);
  });

  it('refuses MCP without auth, and the MCP token on the REST API', async () => {
    const anon = await call('POST', '/mcp', { payload: { jsonrpc: '2.0', id: 1, method: 'ping' } });
    expect(anon.statusCode).toBe(401);
    expect((await call('GET', '/devices', { bearer: mcpToken })).statusCode).toBe(403);
  });

  it('answers read tools with data and citations', async () => {
    const r = (await rpc('tools/call', { name: 'get_device', arguments: { device: 'NAS-01' } })).json()
      .result;
    expect(r.isError).toBe(false);
    expect(r.structuredContent.result.name).toBe('nas-01');
    expect(r.structuredContent.citations[0]).toMatchObject({ type: 'device', name: 'nas-01' });
    const blast = (await rpc('tools/call', { name: 'blast_radius', arguments: { device: 'sw-core' } })).json()
      .result;
    expect(blast.structuredContent.result.devices.length).toBeGreaterThan(0);
    const net = (await rpc('tools/call', { name: 'access_paths', arguments: { internet: true } })).json()
      .result;
    expect(Array.isArray(net.structuredContent.result)).toBe(true);
    const bad = (await rpc('tools/call', { name: 'get_device', arguments: { device: 'no-such-box' } })).json()
      .result;
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/No device/);
  });

  it('looks device names up in the given site when two sites share a name', async () => {
    const other = (await call('POST', '/sites', { cookie: owner, payload: { name: 'Cabin' } })).json();
    const twin = (
      await call('POST', '/devices', {
        cookie: owner,
        payload: { siteId: other.id, name: 'nas-01', type: 'nas' },
      })
    ).json();
    const ask = async (args: Record<string, unknown>) =>
      (await rpc('tools/call', { name: 'blast_radius', arguments: { device: 'nas-01', ...args } })).json()
        .result;
    expect((await ask({})).content[0].text).toMatch(/Several devices are named "nas-01"/);
    const here = await ask({ siteId });
    expect(here.isError).toBe(false);
    expect(here.structuredContent.citations[0].id).not.toBe(twin.id);
    expect((await ask({ siteId: other.id })).structuredContent.citations[0].id).toBe(twin.id);
    await call('DELETE', `/devices/${twin.id}`, { cookie: owner });
  });

  it('proposes changes on a new branch only, resolving refs; main is untouched', async () => {
    const before = db.select().from(s.devices).all().length;
    const r = (
      await rpc('tools/call', {
        name: 'propose_changes',
        arguments: {
          title: 'Camera VLAN',
          summary: 'Cameras on their own VLAN',
          changes: [
            {
              op: 'create',
              type: 'vlan',
              ref: 'cams',
              values: { vid: 160, name: 'Cameras', internet: 'deny' },
            },
            {
              op: 'create',
              type: 'device',
              values: { name: 'cam-garage-2', type: 'camera', status: 'planned' },
            },
            { op: 'create', type: 'subnet', values: { vlanId: '$ref:cams', cidr: '10.160.0.0/24' } },
          ],
        },
      })
    ).json().result;
    expect(r.isError).toBe(false);
    const branch = r.structuredContent.branch;
    expect(branch.changes).toBe(3);
    expect(db.select().from(s.devices).all().length).toBe(before);
    const bdb = app.branches.db(branch.id)!;
    expect(bdb.select().from(s.devices).where(eq(s.devices.name, 'cam-garage-2')).get()).toBeTruthy();
    const cams = bdb.select().from(s.vlans).where(eq(s.vlans.vid, 160)).get()!;
    const net = bdb.select().from(s.subnets).where(eq(s.subnets.cidr, '10.160.0.0/24')).get()!;
    expect(net.vlanId).toBe(cams.id);
    expect(db.select().from(s.vlans).where(eq(s.vlans.vid, 160)).get()).toBeUndefined();
    const row = app.branches.row(branch.id)!;
    expect(row.createdBy).toMatch(/API token/);
  });

  it('drops the whole proposal when one change is refused', async () => {
    const n = branchCount();
    const r = (
      await rpc('tools/call', {
        name: 'propose_changes',
        arguments: {
          title: 'Broken',
          summary: 'x',
          changes: [
            { op: 'create', type: 'vlan', values: { vid: 170, name: 'Ok' } },
            { op: 'create', type: 'vlan', values: { vid: 99999, name: 'Bad' } },
          ],
        },
      })
    ).json().result;
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Change 2 \(create vlan\) was refused/);
    expect(branchCount()).toBe(n);
  });

  it('refuses a forged internal grant', async () => {
    const res = await call('POST', '/vlans', {
      headers: { 'x-homenet-internal': 'guess', 'x-homenet-branch': 'main' },
      payload: { siteId, vid: 80, name: 'Sneaky' },
    });
    expect(res.statusCode).toBe(403);
  });

  // ------------------------------------------------------------------ assistant
  it('is off by default, keeps endpoints on the LAN and stores no key', async () => {
    const chat = { siteId, messages: [{ role: 'user', content: 'hi' }] };
    expect((await call('POST', '/assistant/chat', { cookie: owner, payload: chat })).statusCode).toBe(409);
    const bad = await call('PUT', '/assistant/settings', {
      cookie: owner,
      payload: { baseUrl: 'https://api.example.com/v1' },
    });
    expect(bad.statusCode).toBe(400);
    process.env.HN_TEST_LLM_KEY = 'sk-local-test';
    const ok = await call('PUT', '/assistant/settings', {
      cookie: owner,
      payload: { enabled: true, baseUrl: base, model: 'llama3.1', apiKeyEnv: 'HN_TEST_LLM_KEY' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().apiKeySet).toBe(true);
    expect(JSON.stringify(db.select().from(s.settings).all())).not.toContain('sk-local-test');
    const t = (await call('POST', '/assistant/test', { cookie: owner, payload: {} })).json();
    expect(t).toMatchObject({ ok: true, models: ['llama3.1', 'tiny'] });
    expect(llm.got[0]!.auth).toBe('Bearer sk-local-test');
  });

  it('runs the tool loop and cites what the tools returned', async () => {
    llm.queue.push(callTool('get_device', { device: 'nas-01' }), (body) => {
      const msgs = body.messages as Array<{ role: string; content: string }>;
      const tool = msgs.find((m) => m.role === 'tool')!;
      expect(JSON.parse(tool.content).name).toBe('nas-01');
      return say('If nas-01 dies, its shares go with it.')();
    });
    const res = await call('POST', '/assistant/chat', {
      cookie: owner,
      payload: { siteId, messages: [{ role: 'user', content: 'What breaks if the NAS dies?' }] },
    });
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r.mode).toBe('tools');
    expect(r.toolCalls).toEqual([{ name: 'get_device', ok: true }]);
    expect(r.citations.map((c: { name: string }) => c.name)).toEqual(['nas-01']);
    expect((llm.got[0]!.body.tools as unknown[]).length).toBe(9);
  });

  it('lands proposals from chat on a branch, and reports tool errors back to the model', async () => {
    llm.queue.push(
      callTool('get_device', { device: 'ghost' }, 'a'),
      callTool(
        'propose_changes',
        {
          title: 'IoT VLAN',
          summary: 'Move IoT off the LAN',
          changes: [{ op: 'create', type: 'vlan', values: { vid: 130, name: 'IoT-new' } }],
        },
        'b',
      ),
      say('I put an IoT VLAN on a branch for you to review.'),
    );
    const r = (
      await call('POST', '/assistant/chat', {
        cookie: owner,
        payload: { siteId, messages: [{ role: 'user', content: 'Plan an IoT VLAN' }] },
      })
    ).json();
    expect(r.toolCalls[0]).toMatchObject({ name: 'get_device', ok: false });
    expect(r.branch.changes).toBe(1);
    expect(app.branches.row(r.branch.id)!.status).toBe('open');
  });

  it('falls back to a packed plan summary for models without tools', async () => {
    llm.queue.push(
      () => ({
        status: 400,
        json: { error: { message: 'registry.ollama.ai/library/tiny does not support tools' } },
      }),
      (body) => {
        expect(body.tools).toBeUndefined();
        const sys = (body.messages as Array<{ content: string }>)[0]!.content;
        expect(sys).toContain('nas-01');
        return say('pihole and nas-01 can reach the internet.')();
      },
    );
    const r = (
      await call('POST', '/assistant/chat', {
        cookie: owner,
        payload: { siteId, messages: [{ role: 'user', content: 'Which devices reach the internet?' }] },
      })
    ).json();
    expect(r.mode).toBe('context');
    expect(r.note).toMatch(/no tool support/);
    expect(r.branch).toBeNull();
    expect(r.citations.map((c: { name: string }) => c.name).sort()).toEqual(['nas-01', 'pihole']);
  });
});
