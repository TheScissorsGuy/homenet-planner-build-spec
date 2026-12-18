import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentSigningString, serverSigningString, type AgentReportInput } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { rawPublicKey, verifyEd25519 } from '../src/agents/keys.js';
import { memDb, testApp } from './helpers.js';

/** A fake agent: its own Ed25519 key, signing requests the way the Go agent does. */
class FakeAgent {
  readonly keys = crypto.generateKeyPairSync('ed25519');
  id = '';
  serverKey = '';
  constructor(private readonly app: FastifyInstance) {}
  get publicKey() {
    return rawPublicKey(this.keys.publicKey);
  }
  async pair(code: string, hostname: string) {
    const res = await this.app.inject({
      method: 'POST',
      url: '/api/v1/agent/pair',
      payload: {
        code,
        publicKey: this.publicKey,
        hostname,
        platform: 'linux',
        arch: 'amd64',
        version: '0.1.0',
      },
    });
    if (res.statusCode === 200) {
      this.id = res.json().agentId;
      this.serverKey = res.json().serverPublicKey;
    }
    return res;
  }
  async send(url: string, payload: unknown, opts: { ts?: number; tamper?: boolean; sig?: string } = {}) {
    const body = JSON.stringify(payload ?? {});
    const ts = String(opts.ts ?? Date.now());
    const hash = crypto.createHash('sha256').update(body).digest('hex');
    const sig =
      opts.sig ??
      crypto
        .sign(null, Buffer.from(agentSigningString('POST', url, ts, hash)), this.keys.privateKey)
        .toString('base64');
    return this.app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        'x-homenet-agent': this.id,
        'x-homenet-ts': ts,
        'x-homenet-sig': sig,
      },
      payload: opts.tamper ? body.replace('nas', 'NAS') : body,
    });
  }
  report(r: AgentReportInput, opts?: Parameters<FakeAgent['send']>[2]) {
    return this.send('/api/v1/agent/report', r, opts);
  }
}

const baseReport = (over: Partial<AgentReportInput> = {}): AgentReportInput => ({
  ts: new Date().toISOString(),
  system: {
    hostname: 'nas-01',
    os: 'Debian GNU/Linux',
    osVersion: '12',
    platform: 'linux',
    arch: 'amd64',
    model: 'DS-Box 4',
    serial: 'SN-0042',
    agentVersion: '0.1.0',
  },
  metrics: {
    cpuPct: 12,
    memUsedPct: 40,
    disks: [{ mount: '/', totalBytes: 1000, usedBytes: 500 }],
    nets: [{ name: 'LAN 1', rxBps: 400e6, txBps: 20e6 }],
  },
  interfaces: [
    { name: 'LAN 1', mac: 'aa:bb:cc:00:30:20', up: true, speedMbps: 1000, addrs: ['10.0.30.20/24'] },
    { name: 'eth9', mac: 'aa:bb:cc:00:30:99', up: true, speedMbps: 1000, addrs: ['10.0.30.99/24'] },
  ],
  containers: [
    {
      id: 'c1',
      name: 'jellyfin',
      image: 'jellyfin/jellyfin:10.9',
      state: 'running',
      ports: [{ port: 8096, proto: 'tcp' }],
    },
  ],
  arp: [{ ip: '10.0.30.77', mac: 'de:ad:be:ef:00:77' }],
  ...over,
});

describe('Agents API', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const device = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  const code = async (body: Record<string, unknown> = {}) =>
    (await call('POST', '/agents/pairings', { siteId, ...body })).json().code as string;
  const monitorAlerts = () =>
    db
      .select()
      .from(s.alerts)
      .where(and(eq(s.alerts.siteId, siteId), eq(s.alerts.entityType, 'monitor')))
      .all();
  let nas: FakeAgent;
  let pve: FakeAgent;

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    // Start from no agents: these tests pair their own (the demo's are covered by the seed test).
    for (const t of [s.metrics, s.metricRollups, s.wanSamples, s.agentJobs, s.agents]) db.delete(t).run();
    ({ app } = await testApp({ authDisabled: true }, db));
    await app.ready();
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(async () => app.close());

  it('pairs with a one-time code and matches the device by hostname', async () => {
    const c = await code();
    expect(c).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await call('GET', `/agents/pairings?siteId=${siteId}`)).json()).toHaveLength(1);
    nas = new FakeAgent(app);
    const res = await nas.pair(c.toLowerCase(), 'nas-01.home.arpa');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ siteId, name: 'nas-01', config: { wanProbe: false, reportSec: 60 } });
    const row = db.select().from(s.agents).where(eq(s.agents.id, nas.id)).get()!;
    expect(row.deviceId).toBe(device('nas-01').id);
    expect(row.publicKey).toBe(nas.publicKey);
    // the code is single-use; only its hash was stored
    expect((await new FakeAgent(app).pair(c, 'x')).statusCode).toBe(401);
    expect(JSON.stringify(db.select().from(s.agentPairings).all())).not.toContain(c.replace('-', ''));
    // pairing is audited
    expect(
      db
        .select()
        .from(s.auditEvents)
        .where(eq(s.auditEvents.entityId, nas.id))
        .all()
        .map((e) => e.op),
    ).toEqual(['create']);
  });

  it('accepts a signed report, signs its reply, and refuses bad, replayed or stale requests', async () => {
    const res = await nas.report(baseReport());
    expect(res.statusCode).toBe(200);
    const ts = res.headers['x-homenet-ts'] as string;
    const hash = crypto.createHash('sha256').update(res.body).digest('hex');
    expect(
      verifyEd25519(
        nas.serverKey,
        serverSigningString(nas.id, ts, hash),
        res.headers['x-homenet-sig'] as string,
      ),
    ).toBe(true);
    expect(res.json()).toMatchObject({ jobs: [], reachTargets: [] });

    expect((await nas.report(baseReport(), { tamper: true })).statusCode).toBe(401);
    expect((await nas.report(baseReport(), { ts: Date.now() - 10 * 60_000 })).json().error.code).toBe(
      'clock_skew',
    );
    // exact replay of a good request
    const body = baseReport();
    const t = Date.now();
    expect((await nas.report(body, { ts: t })).statusCode).toBe(200);
    expect((await nas.report(body, { ts: t })).statusCode).toBe(401);
    // unsigned
    expect((await call('POST', '/agent/poll', {})).statusCode).toBe(401);

    const list = (await call('GET', `/agents?siteId=${siteId}`)).json();
    expect(list[0]).toMatchObject({
      name: 'nas-01',
      status: 'online',
      deviceName: 'nas-01',
      summary: { cpuPct: 12, diskPct: 50 },
    });
    expect(
      db
        .select()
        .from(s.metrics)
        .where(eq(s.metrics.agentId, nas.id))
        .all()
        .map((m) => m.metric),
    ).toContain('net_rx_bps:LAN 1');
    // ARP cache → MAC sightings (once per change)
    expect(
      db.select().from(s.macSightings).where(eq(s.macSightings.mac, 'de:ad:be:ef:00:77')).get()?.source,
    ).toBe('agent:nas-01');
  });

  it('proposes auto-fill changes and applies the chosen ones in one audited change', async () => {
    const d = (await call('GET', `/agents/${nas.id}`)).json();
    const keys = d.autofill.map((i: { key: string }) => i.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'field:os:debian gnu/linux 12',
        'field:model:ds-box 4',
        'field:serial:sn-0042',
        'interface-mac:' +
          db
            .select()
            .from(s.interfaces)
            .where(and(eq(s.interfaces.deviceId, device('nas-01').id), eq(s.interfaces.name, 'LAN 1')))
            .get()!.id +
          ':aa:bb:cc:00:30:20',
        'interface:eth9:aa:bb:cc:00:30:99',
        'ip:10.0.30.99',
        'service:container:jellyfin',
      ]),
    );
    const before = db.select().from(s.auditEvents).all().length;
    const res = await call('POST', `/agents/${nas.id}/autofill`, {
      apply: [
        'field:serial:sn-0042',
        'interface:eth9:aa:bb:cc:00:30:99',
        'ip:10.0.30.99',
        'service:container:jellyfin',
      ],
      ignore: ['field:model:ds-box 4'],
    });
    expect(res.json()).toEqual({ applied: 4, ignored: 1 });
    const nasDev = device('nas-01');
    expect(nasDev.serial).toBe('SN-0042');
    const eth9 = db
      .select()
      .from(s.interfaces)
      .where(and(eq(s.interfaces.deviceId, nasDev.id), eq(s.interfaces.name, 'eth9')))
      .get()!;
    const ip = db.select().from(s.ipAssignments).where(eq(s.ipAssignments.address, '10.0.30.99')).get()!;
    expect(ip).toMatchObject({ deviceId: nasDev.id, interfaceId: eth9.id });
    expect(db.select().from(s.services).where(eq(s.services.name, 'jellyfin')).get()).toMatchObject({
      kind: 'container',
      hostDeviceId: nasDev.id,
      version: '10.9',
    });
    const audit = db.select().from(s.auditEvents).all().slice(before);
    expect(new Set(audit.map((a) => a.txId)).size).toBe(1);
    const after = (await call('GET', `/agents/${nas.id}`)).json().autofill.map((i: { key: string }) => i.key);
    expect(after).not.toContain('field:model:ds-box 4'); // ignored
    expect(after).not.toContain('ip:10.0.30.99');
    expect(
      (await call('POST', `/agents/${nas.id}/autofill`, { apply: ['field:serial:sn-0042'] })).statusCode,
    ).toBe(409);
  });

  it('runs a throughput test: the server side starts first, then the client', async () => {
    pve = new FakeAgent(app);
    await pve.pair(await code({ deviceId: device('pve-01').id, name: 'Proxmox' }), 'pve');
    expect(db.select().from(s.agents).where(eq(s.agents.id, pve.id)).get()!.deviceId).toBe(
      device('pve-01').id,
    );
    await pve.report(
      baseReport({
        system: { ...baseReport().system, hostname: 'pve-01' },
        interfaces: [{ name: 'vmbr0', mac: 'aa:bb:cc:00:30:10', addrs: ['10.0.30.10/24'] }],
        arp: [],
      }),
    );

    const req = { fromAgentId: pve.id, toAgentId: nas.id, seconds: 5 };
    expect((await call('POST', '/agents/jobs/throughput', req)).json().error.message).toMatch(
      /iperf3 server/,
    );
    await call('PATCH', `/agents/${nas.id}`, { config: { iperfServer: true } });
    const client = (await call('POST', '/agents/jobs/throughput', req)).json();
    expect(client.params).toMatchObject({ kind: 'iperf3', host: '10.0.30.20', seconds: 5 });

    // pve's poll: nothing yet (its server isn't listening); nas gets the server job
    expect((await pve.send('/api/v1/agent/poll', {})).json().jobs).toEqual([]);
    const sjobs = (await nas.send('/api/v1/agent/poll', {})).json().jobs;
    expect(sjobs[0].params.kind).toBe('iperf3-server');
    await nas.send(`/api/v1/agent/jobs/${sjobs[0].id}/result`, { ok: true });
    const cjobs = (await pve.send('/api/v1/agent/poll', {})).json().jobs;
    expect(cjobs.map((j: { id: string }) => j.id)).toEqual([client.id]);
    // another agent can't post this job's result
    expect((await nas.send(`/api/v1/agent/jobs/${client.id}/result`, { ok: true })).statusCode).toBe(404);
    await pve.send(`/api/v1/agent/jobs/${client.id}/result`, {
      ok: true,
      receivedBps: 940e6,
      sentBps: 945e6,
      retransmits: 3,
    });
    const jobs = (await call('GET', `/agents/jobs?siteId=${siteId}&kind=iperf3`)).json();
    expect(jobs[0]).toMatchObject({
      status: 'done',
      agentName: 'Proxmox',
      peerName: 'nas-01',
      peerDeviceId: device('nas-01').id,
      result: { receivedBps: 940e6 },
    });
  });

  it('runs a traceroute to a planned device and names the hops', async () => {
    const job = (
      await call('POST', '/agents/jobs/traceroute', { agentId: pve.id, target: device('pihole').id })
    ).json();
    expect(job.params).toMatchObject({ kind: 'traceroute', target: '10.0.30.53' });
    const got = (await pve.send('/api/v1/agent/poll', {})).json().jobs;
    await pve.send(`/api/v1/agent/jobs/${got[0].id}/result`, {
      ok: true,
      hops: [
        { hop: 1, ip: '10.0.30.1', rttMs: 0.4 },
        { hop: 2, ip: '10.0.30.53', rttMs: 0.9 },
      ],
    });
    const t = (await call('GET', `/agents/jobs?siteId=${siteId}&kind=traceroute`)).json()[0];
    expect(t.hops.map((h: { name: string | null }) => h.name)).toEqual([null, 'pihole']);
    expect(t.peerDeviceId).toBe(device('pihole').id);
    expect(
      (await call('POST', '/agents/jobs/traceroute', { agentId: pve.id, target: 'a b' })).statusCode,
    ).toBe(400);
  });

  it('serves live status, utilization and metric series', async () => {
    await call('PATCH', `/agents/${pve.id}`, { config: { reachability: true } });
    const poll = (await pve.send('/api/v1/agent/poll', {})).json();
    expect(poll.reachTargets).toContain('10.0.30.53'); // pihole: no agent of its own
    expect(poll.reachTargets).not.toContain('10.0.30.20'); // nas has one
    await pve.report(
      baseReport({
        system: { ...baseReport().system, hostname: 'pve-01' },
        interfaces: [],
        arp: [],
        reach: [
          { target: '10.0.30.53', ok: true, rttMs: 1.2 },
          { target: '10.0.50.11', ok: false },
        ],
      }),
    );
    const live = (await call('GET', `/monitor/live?siteId=${siteId}`)).json();
    expect(live.devices[device('nas-01').id]).toMatchObject({ state: 'up', source: 'agent' });
    expect(live.devices[device('pihole').id]).toMatchObject({ state: 'up', source: 'probe', rttMs: 1.2 });
    expect(live.devices[device('cam-driveway').id]).toMatchObject({ state: 'down', source: 'probe' });
    // nas LAN 1 is cabled in the demo: 400 Mb/s on a 1 Gb/s port = 40 %
    const util = Object.values(live.links as Record<string, { pct: number; via: string }>).find(
      (l) => l.via === 'nas-01',
    );
    expect(util?.pct).toBeCloseTo(40, 0);

    const series = (
      await call('GET', `/monitor/series?agentId=${nas.id}&metrics=cpu_pct,net_rx_bps:*&hours=1`)
    ).json();
    expect(series.resolution).toBe('raw');
    expect(series.series.map((x: { metric: string }) => x.metric).sort()).toEqual([
      'cpu_pct',
      'net_rx_bps:LAN 1',
    ]);
  });

  it('raises and resolves live alerts, and keeps a hand-resolved one quiet', async () => {
    await nas.report(
      baseReport({ metrics: { cpuPct: 5, disks: [{ mount: '/data', totalBytes: 100, usedBytes: 97 }] } }),
    );
    await app.monitor.tick();
    let a = monitorAlerts().filter((x) => x.status === 'open');
    expect(a.map((x) => x.message)).toEqual(['nas-01: disk /data is 97% full']);
    // resolved by hand: stays quiet while the disk is still full
    db.update(s.alerts).set({ status: 'resolved' }).where(eq(s.alerts.id, a[0]!.id)).run();
    await app.monitor.tick();
    expect(monitorAlerts().filter((x) => x.status === 'open')).toEqual([]);
    // cleared, then full again → a new alert
    await nas.report(baseReport());
    await app.monitor.tick();
    await nas.report(
      baseReport({ metrics: { disks: [{ mount: '/data', totalBytes: 100, usedBytes: 97 }] } }),
    );
    await app.monitor.tick();
    a = monitorAlerts().filter((x) => x.status === 'open');
    expect(a).toHaveLength(1);
    // the agent goes quiet → offline (and the disk alert resolves: its data is stale)
    db.update(s.agents)
      .set({ lastSeen: new Date(Date.now() - 3600_000).toISOString() })
      .where(eq(s.agents.id, nas.id))
      .run();
    await app.monitor.tick();
    a = monitorAlerts().filter((x) => x.status === 'open');
    expect(a.map((x) => x.message)).toEqual([expect.stringMatching(/^nas-01: agent offline since/)]);
    await nas.report(baseReport());
    await app.monitor.tick();
    expect(monitorAlerts().filter((x) => x.status === 'open')).toEqual([]);
  });

  it('records WAN probes and raises an internet-down alert', async () => {
    await call('PATCH', `/agents/${pve.id}`, { config: { wanProbe: true, reachability: false } });
    const pr = (wan: Array<{ target: string; ok: boolean; rttMs?: number }>) =>
      pve.report(
        baseReport({ system: { ...baseReport().system, hostname: 'pve-01' }, interfaces: [], arp: [], wan }),
      );
    await pr([
      { target: '1.1.1.1:53', ok: true, rttMs: 12 },
      { target: '9.9.9.9:53', ok: true, rttMs: 18 },
    ]);
    let w = (await call('GET', `/monitor/wan?siteId=${siteId}&hours=1`)).json();
    expect(w.summary).toMatchObject({ up: true, uptimePct: 100, avgRttMs: 15 });
    expect(w.probing.map((p: { name: string }) => p.name)).toEqual(['Proxmox']);
    // a minute later, both targets fail
    db.update(s.wanSamples)
      .set({ ts: new Date(Date.now() - 60_000).toISOString() })
      .run();
    await pr([
      { target: '1.1.1.1:53', ok: false },
      { target: '9.9.9.9:53', ok: false },
    ]);
    await app.monitor.tick();
    expect(
      monitorAlerts()
        .filter((x) => x.status === 'open')
        .map((x) => x.message),
    ).toEqual([expect.stringMatching(/internet down/)]);
    w = (await call('GET', `/monitor/wan?siteId=${siteId}&hours=1`)).json();
    expect(w.summary.up).toBe(false);
    expect(w.summary.outages).toHaveLength(1);
    expect(w.summary.outages[0].end).toBeNull();
  });

  it('delivers alerts to an opt-in webhook and ntfy, with tokens read from the environment', async () => {
    const got: Array<{ url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        got.push({ url: req.url!, headers: req.headers, body });
        res.end('ok');
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as AddressInfo).port;
    try {
      process.env.HN_TEST_NTFY = 'tk_123';
      const put = await call('PUT', '/settings/notifications', {
        ntfy: { enabled: true, url: `http://127.0.0.1:${port}/homenet`, tokenEnv: 'HN_TEST_NTFY' },
        webhook: { enabled: true, url: `http://127.0.0.1:${port}/hook` },
      });
      expect(put.json().envSet).toEqual({ HN_TEST_NTFY: true });
      expect(JSON.stringify(put.json())).not.toContain('tk_123');
      const test = (await call('POST', '/settings/notifications/test')).json();
      expect(test).toEqual({ channels: ['ntfy', 'webhook'], errors: {} });
      expect(got.find((g) => g.url === '/homenet')!.headers.authorization).toBe('Bearer tk_123');
      got.length = 0;
      // the internet comes back → the WAN alert resolves → "Resolved" goes out
      await call('PATCH', `/agents/${pve.id}`, { config: { wanProbe: true } });
      await pve.report(
        baseReport({
          system: { ...baseReport().system, hostname: 'pve-01' },
          interfaces: [],
          arp: [],
          wan: [{ target: '1.1.1.1:53', ok: true, rttMs: 10 }],
        }),
      );
      await app.monitor.tick();
      await new Promise((r) => setTimeout(r, 200));
      const hook = got.find((g) => g.url === '/hook');
      expect(JSON.parse(hook!.body)).toMatchObject({ event: 'alert.resolved', source: 'wan' });
      expect(got.find((g) => g.url === '/homenet')!.headers.title).toMatch(/^Resolved: /);
      expect(
        (await call('PUT', '/settings/notifications', { gotify: { enabled: true, url: 'ftp://x' } }))
          .statusCode,
      ).toBe(400);
    } finally {
      srv.close();
      delete process.env.HN_TEST_NTFY;
      await call('PUT', '/settings/notifications', { ntfy: { enabled: false }, webhook: { enabled: false } });
    }
  });

  it('rolls up and prunes metrics by retention', async () => {
    const old = new Date(Date.now() - 20 * 86_400_000);
    old.setUTCMinutes(10);
    db.insert(s.metrics)
      .values(
        [10, 30].map((v, i) => ({
          agentId: nas.id,
          deviceId: device('nas-01').id,
          metric: 'cpu_pct',
          ts: new Date(old.getTime() + i * 60_000).toISOString(),
          value: v,
        })),
      )
      .run();
    app.monitor.retention();
    const hour = `${old.toISOString().slice(0, 13)}:00:00.000Z`;
    expect(
      db
        .select()
        .from(s.metricRollups)
        .where(and(eq(s.metricRollups.agentId, nas.id), eq(s.metricRollups.hour, hour)))
        .get(),
    ).toMatchObject({ avg: 20, min: 10, max: 30, count: 2 });
    expect(db.select().from(s.metrics).where(eq(s.metrics.ts, old.toISOString())).all()).toEqual([]); // past 14 days
    const long = (await call('GET', `/monitor/series?agentId=${nas.id}&metrics=cpu_pct&hours=720`)).json();
    expect(long.resolution).toBe('hour');
    expect(long.series[0].points.length).toBeGreaterThan(0);
  });

  it('serves Prometheus metrics only when turned on', async () => {
    expect((await app.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(404);
    await call('PUT', '/settings/monitoring', { prometheus: true });
    const text = (await app.inject({ method: 'GET', url: '/metrics' })).body;
    expect(text).toContain('# TYPE homenet_agent_up gauge');
    expect(text).toMatch(/homenet_cpu_pct\{site="[^"]+",agent="nas-01",device="nas-01"\} \d/);
    await call('PUT', '/settings/monitoring', { prometheus: false });
  });

  it('lists downloads and refuses unknown files', async () => {
    const d = (await call('GET', '/agents/downloads')).json();
    expect(d.binaries.map((b: { name: string }) => b.name)).toContain('homenet-agent-linux-arm64');
    expect((await app.inject({ method: 'GET', url: '/dl/agent/..%2Fpackage.json' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/dl/agent/evil.sh' })).statusCode).toBe(404);
  });

  it('revokes and removes agents', async () => {
    await call('POST', `/agents/${pve.id}/revoke`);
    expect((await pve.send('/api/v1/agent/poll', {})).json().error.code).toBe('agent_revoked');
    expect(
      (await call('GET', `/agents?siteId=${siteId}`)).json().find((a: { id: string }) => a.id === pve.id)
        .status,
    ).toBe('revoked');
    expect((await call('DELETE', `/agents/${pve.id}`)).statusCode).toBe(204);
    expect(db.select().from(s.metrics).where(eq(s.metrics.agentId, pve.id)).all()).toEqual([]);
    expect((await call('GET', `/agents/${pve.id}`)).statusCode).toBe(404);
  });
});

describe('Demo monitoring seed', () => {
  let app: FastifyInstance;
  let siteId: string;
  const get = async <T>(url: string): Promise<T> => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    expect(res.statusCode).toBe(200);
    return res.json() as T;
  };

  beforeAll(async () => {
    const db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    await app.ready();
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(async () => app.close());

  it('exercises agents, auto-fill, metrics, utilization, WAN and tests', async () => {
    const agents = await get<Array<{ id: string; name: string; status: string; autofillCount: number }>>(
      `/agents?siteId=${siteId}`,
    );
    expect(agents.map((a) => a.name).sort()).toEqual(['pihole', 'pve-01']);
    expect(agents.every((a) => a.status === 'online')).toBe(true);
    const pve = agents.find((a) => a.name === 'pve-01')!;
    expect(pve.autofillCount).toBeGreaterThan(0);

    const series = await get<{ series: Array<{ metric: string; points: unknown[] }> }>(
      `/monitor/series?agentId=${pve.id}&metrics=cpu_pct,net_rx_bps:*&hours=24`,
    );
    expect(series.series.find((x) => x.metric === 'cpu_pct')!.points.length).toBeGreaterThan(100);
    const week = await get<{ resolution: string; series: unknown[] }>(
      `/monitor/series?agentId=${pve.id}&metrics=cpu_pct&hours=168`,
    );
    expect(week.resolution).toBe('hour');
    expect(week.series).toHaveLength(1);

    const live = await get<{
      links: Record<string, { pct: number | null }>;
      devices: Record<string, unknown>;
    }>(`/monitor/live?siteId=${siteId}`);
    expect(Object.values(live.links).some((l) => (l.pct ?? 0) > 1)).toBe(true);
    expect(Object.keys(live.devices).length).toBeGreaterThanOrEqual(3);

    const wan = await get<{ summary: { outages: unknown[]; up: boolean }; speedtests: unknown[] }>(
      `/monitor/wan?siteId=${siteId}&hours=24`,
    );
    expect(wan.summary.up).toBe(true);
    expect(wan.summary.outages).toHaveLength(1);
    expect(wan.speedtests.length).toBeGreaterThanOrEqual(3);

    const jobs = await get<
      Array<{ kind: string; status: string; hops: Array<{ name: string | null }> | null }>
    >(`/agents/jobs?siteId=${siteId}`);
    expect(jobs.some((j) => j.kind === 'iperf3' && j.status === 'done')).toBe(true);
    const trace = jobs.find((j) => j.kind === 'traceroute')!;
    expect(trace.hops!.some((h) => h.name)).toBe(true);
  });
});
