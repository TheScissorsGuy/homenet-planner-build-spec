import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const json = { 'content-type': 'application/json' };
const cookieFrom = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0]!;
};

/** A LAN webhook receiver: records requests, answers with the queued status codes (then 200). */
function receiver() {
  const got: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
  const codes: number[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      got.push({ headers: req.headers, body });
      res.statusCode = codes.shift() ?? 200;
      res.end('ok');
    });
  });
  return { server, got, codes };
}

describe('API tokens, share links, webhooks and status pages', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  let owner = '';
  const rx = receiver();
  let hookUrl = '';

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    o: { payload?: unknown; cookie?: string; bearer?: string; share?: string } = {},
  ) =>
    app.inject({
      method,
      url: url.startsWith('/mcp') ? url : `/api/v1${url}`,
      headers: {
        ...(o.payload === undefined ? {} : json),
        ...(o.cookie ? { cookie: o.cookie } : {}),
        ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}),
        ...(o.share ? { 'x-homenet-share': o.share } : {}),
      },
      payload: o.payload === undefined ? undefined : JSON.stringify(o.payload),
    });

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({}, db));
    await app.ready();
    siteId = db.select().from(s.sites).get()!.id;
    const res = await call('POST', '/auth/setup', {
      payload: { username: 'owner', password: 'correct horse battery' },
    });
    owner = cookieFrom(res);
    await new Promise<void>((r) => rx.server.listen(0, '127.0.0.1', r));
    hookUrl = `http://127.0.0.1:${(rx.server.address() as AddressInfo).port}/hook`;
  });
  afterAll(async () => {
    await app.close();
    rx.server.close();
  });

  // ------------------------------------------------------------------ tokens
  let readToken = '';
  let writeToken = '';

  it('issues a token once, stores only its hash, and caps it at its scopes', async () => {
    const res = await call('POST', '/tokens', {
      cookie: owner,
      payload: { name: 'Grafana', scopes: ['read'] },
    });
    expect(res.statusCode).toBe(201);
    readToken = res.json().token;
    expect(readToken).toMatch(/^hnp_/);
    const row = db.select().from(s.apiTokens).get()!;
    expect(row.tokenHash).not.toContain(readToken);
    expect(JSON.stringify(row)).not.toContain(readToken);

    expect((await call('GET', `/devices?siteId=${siteId}`, { bearer: readToken })).statusCode).toBe(200);
    const denied = await call('POST', '/devices', {
      bearer: readToken,
      payload: { siteId, name: 'x', type: 'other' },
    });
    expect(denied.statusCode).toBe(403);
    expect((await call('GET', '/devices', { bearer: 'hnp_nope' })).statusCode).toBe(401);

    writeToken = (
      await call('POST', '/tokens', { cookie: owner, payload: { name: 'Script', scopes: ['read', 'write'] } })
    ).json().token;
    const ok = await call('POST', '/devices', {
      bearer: writeToken,
      payload: { siteId, name: 'token-made', type: 'other' },
    });
    expect(ok.statusCode).toBe(201);
    // Audited under the token's user.
    const audit = db.select().from(s.auditEvents).where(eq(s.auditEvents.entityId, ok.json().id)).get()!;
    expect(audit.actorName).toContain('API token');
    // A write token is still not an owner.
    expect((await call('GET', '/users', { bearer: writeToken })).statusCode).toBe(403);
    // Tokens can't mint tokens.
    expect(
      (await call('POST', '/tokens', { bearer: writeToken, payload: { name: 'x', scopes: ['read'] } }))
        .statusCode,
    ).toBe(403);
  });

  it('refuses MCP without the mcp scope, and revokes', async () => {
    expect((await call('POST', '/mcp', { bearer: readToken, payload: {} })).statusCode).toBe(403);
    const list = (await call('GET', '/tokens', { cookie: owner })).json() as Array<{
      id: string;
      name: string;
    }>;
    expect(list.map((t) => t.name).sort()).toEqual(['Grafana', 'Script']);
    const id = list.find((t) => t.name === 'Grafana')!.id;
    expect((await call('DELETE', `/tokens/${id}`, { cookie: owner })).statusCode).toBe(204);
    expect((await call('GET', '/devices', { bearer: readToken })).statusCode).toBe(401);
  });

  // ------------------------------------------------------------------ share links
  it('gives a view link read-only access to its page only', async () => {
    const res = await call('POST', '/share-links', {
      cookie: owner,
      payload: { siteId, name: 'Electrician', scope: 'view', view: 'racks', expiresInDays: 3 },
    });
    expect(res.statusCode).toBe(201);
    const { token, url } = res.json();
    expect(url).toBe(`/build/racks?share=${token}`);
    expect(db.select().from(s.shareLinks).get()!.tokenHash).not.toBe(token);

    const me = await call('GET', '/share/me', { share: token });
    expect(me.json()).toMatchObject({ scope: 'view', view: 'racks', path: '/build/racks' });
    expect((await call('GET', `/racks?siteId=${siteId}`, { share: token })).statusCode).toBe(200);
    expect((await call('GET', `/subnets?siteId=${siteId}`, { share: token })).statusCode).toBe(403);
    expect((await call('GET', '/users', { share: token })).statusCode).toBe(403);
    expect(
      (await call('POST', '/racks', { share: token, payload: { siteId, name: 'x', uHeight: 4 } })).statusCode,
    ).toBe(403);
    // Its site only.
    const sites = (await call('GET', '/sites', { share: token })).json() as unknown[];
    expect(sites).toHaveLength(1);
    expect((await call('GET', '/racks?siteId=other', { share: token })).statusCode).toBe(403);
  });

  it('stops working once revoked', async () => {
    const res = await call('POST', '/share-links', {
      cookie: owner,
      payload: { siteId, name: 'Friend', scope: 'site' },
    });
    const { token, id } = res.json();
    expect((await call('GET', `/devices?siteId=${siteId}`, { share: token })).statusCode).toBe(200);
    // Site links still can't read admin areas.
    expect((await call('GET', '/io/backup', { share: token })).statusCode).toBe(403);
    await call('POST', `/share-links/${id}/revoke`, { cookie: owner });
    expect((await call('GET', `/devices?siteId=${siteId}`, { share: token })).statusCode).toBe(401);
  });

  // ------------------------------------------------------------------ webhooks
  it('refuses non-LAN webhook URLs', async () => {
    const res = await call('POST', '/webhooks', {
      cookie: owner,
      payload: { name: 'x', url: 'https://example.com/hook', events: ['*'] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('ALLOW_OUTBOUND_HOSTS');
  });

  it('delivers signed events and retries failures', async () => {
    const created = await call('POST', '/webhooks', {
      cookie: owner,
      payload: { name: 'Node-RED', url: hookUrl, events: ['device.created', 'alert.raised'] },
    });
    expect(created.statusCode).toBe(201);
    const hookId = created.json().id;
    const { secret } = (await call('GET', `/webhooks/${hookId}/secret`, { cookie: owner })).json();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(db.select().from(s.webhooks).all())).not.toContain(secret);

    // The first attempt fails; the retry succeeds.
    rx.codes.push(500);
    const before = rx.got.length;
    await call('POST', '/devices', {
      cookie: owner,
      payload: { siteId, name: 'hooked-device', type: 'other' },
    });
    await app.webhooks.process();
    expect(rx.got.length).toBe(before + 1);
    let d = app.webhooks.deliveries(hookId)[0]!;
    expect(d).toMatchObject({ event: 'device.created', status: 'pending', attempts: 1, responseCode: 500 });
    await app.webhooks.process(Date.now() + 15_000);
    d = app.webhooks.deliveries(hookId)[0]!;
    expect(d).toMatchObject({ status: 'ok', attempts: 2 });

    const last = rx.got.at(-1)!;
    const body = JSON.parse(last.body);
    expect(body).toMatchObject({
      event: 'device.created',
      siteId,
      entity: { type: 'device', name: 'hooked-device' },
    });
    const ts = String(last.headers['x-homenet-timestamp']);
    const want = `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${last.body}`).digest('hex')}`;
    expect(last.headers['x-homenet-signature']).toBe(want);

    // Events it didn't ask for aren't sent.
    const n = rx.got.length;
    await call('POST', '/vlans', { cookie: owner, payload: { siteId, vid: 99, name: 'Test', role: 'lab' } });
    await app.webhooks.process();
    expect(rx.got.length).toBe(n);

    // The test button sends a ping.
    const t = await call('POST', `/webhooks/${hookId}/test`, { cookie: owner });
    expect(t.json()).toMatchObject({ ok: true, code: 200 });
    expect(JSON.parse(rx.got.at(-1)!.body).event).toBe('ping');
  });

  it('gives up after the last retry', async () => {
    const nodeRed = () => db.select().from(s.webhooks).where(eq(s.webhooks.name, 'Node-RED')).get()!;
    const hookId = nodeRed().id;
    rx.codes.push(503, 503, 503, 503);
    await call('POST', '/devices', { cookie: owner, payload: { siteId, name: 'doomed', type: 'other' } });
    let t = Date.now();
    for (let i = 0; i < 4; i++) {
      await app.webhooks.process(t);
      t += 400_000;
    }
    const d = app.webhooks.deliveries(hookId)[0]!;
    expect(d).toMatchObject({ status: 'failed', attempts: 4, responseCode: 503 });
    expect(nodeRed().lastStatus).toBe('failed');
    expect((await call('POST', `/webhooks/${hookId}/retry`, { cookie: owner })).json().queued).toBe(1);
  });

  // ------------------------------------------------------------------ status pages
  it('serves the kiosk board to a kiosk link and nothing else', async () => {
    const { token } = (
      await call('POST', '/share-links', {
        cookie: owner,
        payload: { siteId, name: 'Hall panel', scope: 'kiosk' },
      })
    ).json();
    const k = await call('GET', `/kiosk/status?siteId=${siteId}`, { share: token });
    expect(k.statusCode).toBe(200);
    expect(k.json()).toMatchObject({ siteName: 'Home', family: { headline: expect.any(String) } });
    expect(k.json().devices.online + k.json().devices.offline + k.json().devices.unknown).toBeGreaterThan(10);
    expect((await call('GET', `/devices?siteId=${siteId}`, { share: token })).statusCode).toBe(403);
  });

  it('keeps the family page off until an owner turns it on', async () => {
    expect((await call('GET', '/public/status')).statusCode).toBe(404);
    const put = await call('PUT', '/settings/status-page', {
      cookie: owner,
      payload: { familyEnabled: true, contact: 'Ask Sam' },
    });
    expect(put.statusCode).toBe(200);
    const res = await call('GET', '/public/status');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      contact: 'Ask Sam',
      lines: expect.any(Array),
      headline: expect.any(String),
    });
  });
});
