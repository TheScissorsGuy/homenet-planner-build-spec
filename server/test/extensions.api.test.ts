import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExtensionInfo, ExtensionStaged, LintReport } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { zip } from '../src/core/zip.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const ID = 'test.fixture';

const manifest = (version = '1.0.0', permissions = ['plan:read', 'plan:write', 'alerts', 'network']) => ({
  manifestVersion: 1,
  id: ID,
  name: 'Fixture',
  version,
  description: 'An extension the tests install',
  permissions,
  networkSetting: 'urls',
  settings: {
    type: 'object',
    properties: {
      urls: { type: 'array', items: { type: 'string' }, title: 'Price pages' },
      note: { type: 'string', title: 'A note', default: 'hello' },
    },
  },
  backend: 'backend.mjs',
  contributes: {
    pages: [{ id: 'main', workspace: 'overview', label: 'Fixture', entry: 'ui/index.html' }],
    lintRules: [{ id: 'no-notes', title: 'Devices without notes', category: 'inventory' }],
    exporters: [{ id: 'names', label: 'Device names', category: 'docs' }],
    commands: [
      { id: 'note', label: 'Write a journal note', handler: true },
      { id: 'go', label: 'Open the IP plan', navigate: '/network/ip-plan' },
    ],
    mapOverlays: [{ id: 'routers', label: 'Routers' }],
    eventHooks: true,
  },
});

const BACKEND = `
import fs from 'node:fs';
import net from 'node:net';
let events = 0;
export default {
  setup(host) { host.log.info('setup ran', host.settings().note); },
  onEvents(list) { events += list.length; },
  lintRules: {
    'no-notes': (snap) => snap.devices.filter((d) => d.name.startsWith('ext-')).map((d) => ({
      severity: 'warning', message: d.name + ' was made by an extension test',
      entity: { type: 'device', id: d.id, label: d.name },
    })),
  },
  exporters: { names: (snap) => [{ name: 'names.txt', mime: 'text/plain', content: snap.devices.map((d) => d.name).sort().join('\\n') }] },
  mapOverlays: { routers: ({ snapshot }) => ({ nodes: Object.fromEntries(snapshot.devices.filter((d) => d.type === 'router').map((d) => [d.id, 'info'])), dimOthers: true }) },
  commands: {
    note: async (ctx, host) => {
      await host.plan.create('journal_entry', { siteId: ctx.siteId, date: '2026-01-02', body: 'Written by the fixture' });
      return { message: 'Noted' };
    },
  },
  rpc: {
    echo: (p, ctx) => ({ p, siteId: ctx.siteId }),
    credential: async (p, ctx, host) => (await host.plan.snapshot(ctx.siteId)).devices.some((d) => 'credentialRef' in d),
    readOutside: () => fs.readFileSync('/etc/hostname', 'utf8'),
    writeOwn: () => { fs.writeFileSync(new URL('./x.txt', import.meta.url), 'x'); return 'wrote'; },
    globalFetch: async () => { await fetch('http://127.0.0.1:1/'); return 'fetched'; },
    socket: () => { net.connect(80, '127.0.0.1'); return 'connected'; },
    hostFetch: async (p, ctx, host) => (await host.fetch(p.url)).text,
    catalog: (p, ctx, host) => host.catalog.list(),
    raise: (p, ctx, host) => host.alerts.raise({ siteId: ctx.siteId, key: 'k1', message: 'Fixture says hi' }),
    store: async (p, ctx, host) => { await host.storage.set('count', { n: 2 }); return host.storage.get('count'); },
    makeDevice: (p, ctx, host) => host.plan.create('device', { siteId: ctx.siteId, name: p.name, type: 'other' }),
    badWrite: (p, ctx, host) => host.plan.create('vlan', { siteId: ctx.siteId, vid: 9 }),
    events: () => events,
    hang: () => new Promise(() => {}),
    crash: () => { setTimeout(() => process.exit(3), 10); return 'bye'; },
  },
};
`;

const UI =
  '<!doctype html><html><body><h1>Fixture</h1><script src="/ext-sdk/homenet-ui.js"></script></body></html>';

function zipOf(m: unknown, backend = BACKEND) {
  return zip([
    { name: 'fixture/manifest.json', data: JSON.stringify(m) },
    { name: 'fixture/backend.mjs', data: backend },
    { name: 'fixture/ui/index.html', data: UI },
  ]);
}

describe('extensions', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  let bundled = '';
  let dataDir = '';
  let priceServer: http.Server;
  let priceUrl = '';
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const ui = (method: string, params?: unknown) =>
    call('POST', `/extensions/${ID}/ui`, { method, params, siteId });
  const rpc = (m: string, params: unknown = {}) => ui('rpc', { method: m, params });
  const install = async (buf: Buffer) => {
    const staged = await app.inject({
      method: 'POST',
      url: '/api/v1/extensions/inspect',
      headers: { 'content-type': 'application/zip' },
      payload: buf,
    });
    expect(staged.statusCode, staged.body).toBe(200);
    const st = staged.json() as ExtensionStaged;
    const res = await call('POST', '/extensions/install', {
      token: st.token,
      approve: st.manifest.permissions,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as ExtensionInfo;
  };

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    bundled = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-ext-bundled-'));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-ext-data-'));
    // A bundled example, offered but not installed.
    const ex = path.join(bundled, 'hello');
    fs.mkdirSync(path.join(ex, 'ui'), { recursive: true });
    fs.writeFileSync(
      path.join(ex, 'manifest.json'),
      JSON.stringify({
        manifestVersion: 1,
        id: 'test.hello',
        name: 'Hello',
        version: '0.1.0',
        permissions: ['plan:read'],
        contributes: { widgets: [{ id: 'hi', title: 'Hi', entry: 'ui/hi.html' }] },
      }),
    );
    fs.writeFileSync(path.join(ex, 'ui', 'hi.html'), UI);
    priceServer = http.createServer((_req, res) => res.end('<meta itemprop="price" content="19.99">'));
    await new Promise<void>((r) => priceServer.listen(0, '127.0.0.1', r));
    priceUrl = `http://127.0.0.1:${(priceServer.address() as AddressInfo).port}/item`;
    ({ app } = await testApp(
      {
        authDisabled: true,
        bundledExtensionsDir: bundled,
        extensionsDir: path.join(dataDir, 'extensions'),
        dataDir,
      },
      db,
    ));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(async () => {
    await app.close();
    priceServer.close();
    for (const d of [bundled, dataDir]) fs.rmSync(d, { recursive: true, force: true });
  });

  it('offers bundled extensions and refuses an invalid manifest', async () => {
    const list = (await call('GET', '/extensions')).json() as ExtensionInfo[];
    expect(list.find((e) => e.id === 'test.hello')).toMatchObject({ installed: false, source: 'bundled' });
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/extensions/inspect',
      headers: { 'content-type': 'application/zip' },
      payload: zipOf({ ...manifest(), permissions: ['network'] }),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.details.map((d: { path: string }) => d.path)).toEqual(
      expect.arrayContaining(['/permissions']),
    );
  });

  it('installs from a zip with all permissions approved, then runs it', async () => {
    const staged = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/extensions/inspect',
        headers: { 'content-type': 'application/zip' },
        payload: zipOf(manifest()),
      })
    ).json() as ExtensionStaged;
    expect(staged.newPermissions).toEqual(['plan:read', 'plan:write', 'alerts', 'network']);
    expect(staged.files).toBe(3);
    // All or nothing.
    const partial = await call('POST', '/extensions/install', {
      token: staged.token,
      approve: ['plan:read'],
    });
    expect(partial.statusCode).toBe(400);
    const info = (
      await call('POST', '/extensions/install', { token: staged.token, approve: staged.newPermissions })
    ).json() as ExtensionInfo;
    expect(info).toMatchObject({ state: 'enabled', installed: true, source: 'installed', version: '1.0.0' });
    expect(info.settings).toEqual({ urls: [], note: 'hello' });
    expect(info.logs.some((l) => l.message.includes('setup ran hello'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'extensions', ID, 'backend.mjs'))).toBe(true);
    const echo = await rpc('echo', { a: 1 });
    expect(echo.json().value).toEqual({ p: { a: 1 }, siteId });
  });

  it('serves frames with a sandboxing CSP, only for enabled extensions', async () => {
    const res = await app.inject({ method: 'GET', url: `/ext/${ID}/ui/index.html` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-security-policy']).toContain('sandbox allow-scripts');
    expect(res.headers['content-security-policy']).toContain("connect-src 'none'");
    expect((await app.inject({ method: 'GET', url: `/ext/${ID}/../manifest.json` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/ext/${ID}/nope.html` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/ext/test.hello/ui/hi.html' })).statusCode).toBe(404);
  });

  it('sandboxes the backend: no files outside its folder, no writes, no network', async () => {
    for (const m of ['readOutside', 'writeOwn', 'globalFetch', 'socket']) {
      const res = await rpc(m);
      expect(res.statusCode, m).toBe(502);
    }
    expect(fs.existsSync(path.join(dataDir, 'extensions', ID, 'x.txt'))).toBe(false);
    const info = (await call('GET', `/extensions/${ID}`)).json() as ExtensionInfo;
    expect(info.state).toBe('enabled'); // errors in a call don't disable it
  });

  it('never hands out credential references and checks permissions', async () => {
    expect((await rpc('credential')).json().value).toBe(false);
    const cat = await rpc('catalog');
    expect(cat.statusCode).toBe(502);
    expect(cat.json().error.message).toContain('"catalog:read" permission');
    // The frame bridge checks too.
    expect((await ui('catalog.list')).statusCode).toBe(403);
    expect((await ui('plan.snapshot')).json().value.devices.length).toBeGreaterThan(5);
  });

  it('writes through the API as itself, with validation and audit', async () => {
    const res = await rpc('makeDevice', { name: 'ext-made' });
    expect(res.statusCode, res.body).toBe(200);
    const dev = db.select().from(s.devices).where(eq(s.devices.name, 'ext-made')).get()!;
    expect(dev).toBeTruthy();
    const audit = db.select().from(s.auditEvents).where(eq(s.auditEvents.entityId, dev.id)).get()!;
    expect(audit.actorName).toBe('Extension Fixture');
    expect((await rpc('badWrite')).statusCode).toBe(502);
  });

  it('contributes lint rules (computed in its process) and exporters', async () => {
    await call('GET', `/lint?siteId=${siteId}`); // triggers the run
    await app.extensions.idle();
    const report = (await call('GET', `/lint?siteId=${siteId}`)).json() as LintReport;
    const f = report.findings.filter((x) => x.ruleId === `${ID}:no-notes`);
    expect(f.map((x) => x.message)).toEqual(['ext-made was made by an extension test']);
    expect(report.rules.find((r) => r.id === `${ID}:no-notes`)?.source).toBe(ID);
    const exp = await call('POST', `/io/export/${ID}:names`, { siteId, options: {} });
    expect(exp.statusCode, exp.body).toBe(200);
    expect(exp.json().files[0].content).toContain('ext-made');
  });

  it('runs commands and map overlays, and hears change events', async () => {
    const cmd = await call('POST', `/extensions/${ID}/commands/note`, { siteId });
    expect(cmd.json()).toEqual({ message: 'Noted' });
    expect(
      db
        .select()
        .from(s.journalEntries)
        .all()
        .some((j) => j.body === 'Written by the fixture'),
    ).toBe(true);
    const ov = (
      await call('POST', `/extensions/${ID}/overlays/routers`, { siteId, view: 'physical' })
    ).json();
    expect(Object.values(ov.nodes)).toContain('info');
    expect(ov.dimOthers).toBe(true);
    await new Promise((r) => setTimeout(r, 1300));
    expect((await rpc('events')).json().value).toBeGreaterThan(0);
  });

  it('raises alerts and keeps its own storage', async () => {
    await rpc('raise');
    await rpc('raise'); // same key: one alert
    const alerts = db
      .select()
      .from(s.alerts)
      .where(eq(s.alerts.source, `ext:${ID}`))
      .all();
    expect(alerts).toHaveLength(1);
    expect((await rpc('store')).json().value).toEqual({ n: 2 });
  });

  it('refuses secrets in settings and fetches only the hosts in its settings', async () => {
    const secret = await call('PUT', `/extensions/${ID}/settings`, { note: 'password=hunter22' });
    expect(secret.statusCode).toBe(400);
    expect((await rpc('hostFetch', { url: priceUrl })).statusCode).toBe(502); // not in settings yet
    const ok = await call('PUT', `/extensions/${ID}/settings`, { urls: [`Switch | ${priceUrl}`] });
    expect(ok.json().allowedHosts).toEqual(['127.0.0.1']);
    expect((await rpc('hostFetch', { url: priceUrl })).json().value).toContain('19.99');
    expect((await rpc('hostFetch', { url: 'http://localhost:1/' })).statusCode).toBe(502);
  });

  it('restarts after a timeout and is disabled by a crash, without taking the app down', async () => {
    const hang = await rpc('hang');
    expect(hang.statusCode).toBe(504);
    expect((await rpc('echo', { b: 2 })).json().value.p).toEqual({ b: 2 }); // restarted
    await rpc('crash');
    await new Promise((r) => setTimeout(r, 300));
    const info = (await call('GET', `/extensions/${ID}`)).json() as ExtensionInfo;
    expect(info.state).toBe('crashed');
    expect(info.error).toContain('stopped unexpectedly');
    expect((await call('GET', '/health')).statusCode).toBe(200);
    expect((await rpc('echo')).statusCode).toBe(409);
    // Its contributions are gone until it's enabled again.
    expect(
      (await call('GET', '/io/exporters')).json().some((e: { id: string }) => e.id === `${ID}:names`),
    ).toBe(false);
    const re = (await call('POST', `/extensions/${ID}/enable`)).json() as ExtensionInfo;
    expect(re.state).toBe('enabled');
  }, 20_000);

  it('holds an update that asks for more permissions until approved', async () => {
    const info = await install(zipOf(manifest('1.1.0')));
    expect(info.version).toBe('1.1.0');
    expect(info.settings.urls).toEqual([`Switch | ${priceUrl}`]); // kept across the update
    // A new version on disk (as a dev or bundled copy would get) asking for more:
    const dir = path.join(dataDir, 'extensions', ID);
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify(manifest('1.2.0', ['plan:read', 'plan:write', 'alerts', 'network', 'catalog:read'])),
    );
    const staged = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/extensions/inspect',
        headers: { 'content-type': 'application/zip' },
        payload: zipOf(manifest('1.2.0', ['plan:read', 'plan:write', 'alerts', 'network', 'catalog:read'])),
      })
    ).json() as ExtensionStaged;
    expect(staged.installedVersion).toBe('1.1.0');
    expect(staged.newPermissions).toEqual(['catalog:read']);
  });

  it('uninstalls keeping or deleting its data', async () => {
    expect((await call('DELETE', `/extensions/${ID}?keepData=true`)).statusCode).toBe(204);
    expect(fs.existsSync(path.join(dataDir, 'extensions', ID))).toBe(false);
    expect(
      db
        .select()
        .from(s.settings)
        .where(eq(s.settings.scope, `ext:${ID}`))
        .all().length,
    ).toBeGreaterThan(0);
    const again = await install(zipOf(manifest('1.1.0')));
    expect(again.settings.urls).toEqual([`Switch | ${priceUrl}`]);
    expect((await rpc('store')).json().value).toEqual({ n: 2 });
    expect((await call('DELETE', `/extensions/${ID}?keepData=false`)).statusCode).toBe(204);
    expect(
      db
        .select()
        .from(s.settings)
        .where(eq(s.settings.scope, `ext:${ID}`))
        .all(),
    ).toHaveLength(0);
    expect(
      db
        .select()
        .from(s.alerts)
        .where(eq(s.alerts.source, `ext:${ID}`))
        .all()
        .every((a) => a.status === 'resolved'),
    ).toBe(true);
    const list = (await call('GET', '/extensions')).json() as ExtensionInfo[];
    expect(list.some((e) => e.id === ID)).toBe(false);
  });

  it('installs a bundled extension in place', async () => {
    const st = (await call('POST', '/extensions/test.hello/inspect')).json() as ExtensionStaged;
    const info = (
      await call('POST', '/extensions/install', { token: st.token, approve: ['plan:read'] })
    ).json() as ExtensionInfo;
    expect(info).toMatchObject({ state: 'enabled', source: 'bundled', installed: true });
    expect((await app.inject({ method: 'GET', url: '/ext/test.hello/ui/hi.html' })).statusCode).toBe(200);
  });
});
