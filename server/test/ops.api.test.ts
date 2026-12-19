import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';
import { FakeAgent, baseReport } from './fake-agent.js';

const OPS_TABLES = [
  s.metrics,
  s.metricRollups,
  s.wanSamples,
  s.agentJobs,
  s.agents,
  s.discoveredHosts,
  s.configTargets,
  s.backupPlans,
  s.incidents,
  s.maintenanceWindows,
  s.playbookRuns,
];

describe('Operations API', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const device = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  let pve: FakeAgent;
  let nas: FakeAgent;

  const pair = async (hostname: string, controls: Record<string, unknown> | null, extra = {}) => {
    const code = (await call('POST', '/agents/pairings', { siteId })).json().code as string;
    const a = new FakeAgent(app);
    expect((await a.pair(code, hostname)).statusCode).toBe(200);
    const r = await a.report(
      baseReport({
        system: { ...baseReport().system!, hostname },
        interfaces: [],
        arp: [],
        containers: [],
        controls,
        ...extra,
      }),
    );
    expect(r.statusCode).toBe(200);
    return a;
  };
  const poll = async (a: FakeAgent) =>
    (await a.send('/api/v1/agent/poll', {})).json().jobs as Array<{
      id: string;
      params: Record<string, unknown>;
    }>;
  const answer = (a: FakeAgent, jobId: string, result: Record<string, unknown>) =>
    a.send(`/api/v1/agent/jobs/${jobId}/result`, result);

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    for (const t of OPS_TABLES) db.delete(t).run();
    // The demo's unplanned config change raised an alert; these tests count their own.
    db.delete(s.alerts).where(eq(s.alerts.source, 'config-change')).run();
    ({ app } = await testApp({ authDisabled: true }, db));
    await app.ready();
    siteId = db.select().from(s.sites).get()!.id;
    pve = await pair(
      'pve-01',
      {
        reboot: true,
        shutdown: true,
        wol: true,
        services: ['nginx'],
        discovery: true,
        credentials: ['sw-core'],
      },
      { ups: { name: 'ups-01', status: 'OL', chargePct: 100, runtimeSec: 3000 } },
    );
    nas = await pair('nas-01', { shutdown: true });
  });
  afterAll(async () => app.close());

  describe('control actions', () => {
    it('refuses until control is on, then queues only allowlisted actions, audited', async () => {
      const off = await call('POST', `/agents/${pve.id}/actions`, { action: 'reboot' });
      expect(off.statusCode).toBe(400);
      expect(off.json().error.message).toMatch(/Control is off/);

      const view = (await call('PATCH', `/agents/${pve.id}`, { controlEnabled: true })).json();
      expect(view).toMatchObject({ controlEnabled: true, controls: { reboot: true, services: ['nginx'] } });

      expect(
        (await call('POST', `/agents/${pve.id}/actions`, { action: 'restart-service', target: 'sshd' }))
          .statusCode,
      ).toBe(400);
      const ok = await call('POST', `/agents/${pve.id}/actions`, {
        action: 'restart-service',
        target: 'nginx',
      });
      expect(ok.statusCode).toBe(202);
      const jobs = await poll(pve);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.params).toMatchObject({ kind: 'action', action: 'restart-service', target: 'nginx' });
      expect((await answer(pve, jobs[0]!.id, { ok: true, output: 'restarted' })).statusCode).toBe(200);

      const audit = db.select().from(s.auditEvents).where(eq(s.auditEvents.entityType, 'agent_action')).all();
      expect(audit.map((a) => a.summary)).toContain(
        'Created agent action "Restart service: nginx on pve-01"',
      );
    });

    it('refuses an agent whose actions.json is missing', async () => {
      await call('PATCH', `/agents/${nas.id}`, { controlEnabled: true });
      await nas.report(baseReport({ controls: null, interfaces: [], arp: [] }));
      const res = await call('POST', `/agents/${nas.id}/actions`, { action: 'shutdown' });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.message).toMatch(/isn’t set up/);
      await nas.report(baseReport({ controls: { shutdown: true }, interfaces: [], arp: [] }));
      await call('PATCH', `/agents/${nas.id}`, { controlEnabled: false });
    });
  });

  describe('discovery', () => {
    it('sweeps private subnets only and queues unknown hosts for approval', async () => {
      expect(
        (await call('POST', '/agents/discovery', { agentId: pve.id, cidrs: ['10.0.0.0/16'] })).statusCode,
      ).toBe(400);
      expect(
        (await call('POST', '/agents/discovery', { agentId: nas.id, cidrs: ['10.0.30.0/24'] })).statusCode,
      ).toBe(400);
      const res = await call('POST', '/agents/discovery', { agentId: pve.id, cidrs: ['10.0.30.0/24'] });
      expect(res.statusCode).toBe(202);
      const [job] = await poll(pve);
      expect(job!.params).toMatchObject({ kind: 'discovery', cidrs: ['10.0.30.0/24'] });
      const known = db
        .select()
        .from(s.ipAssignments)
        .where(eq(s.ipAssignments.deviceId, device('pihole').id))
        .get()!;
      await answer(pve, job!.id, {
        ok: true,
        hosts: [
          { ip: known.address, mac: null, hostname: 'pihole.local' },
          { ip: '10.0.30.150', mac: 'AA:BB:CC:15:00:01', hostname: 'brother.local', services: ['_ipp._tcp'] },
          { ip: '10.0.30.151', mac: 'aa:bb:cc:15:00:02', services: [] },
        ],
      });
      const queue = (await call('GET', `/ops/discovery?siteId=${siteId}&status=new`)).json();
      expect(queue).toHaveLength(2);
      const printer = queue.find((h: { ip: string }) => h.ip === '10.0.30.150');
      expect(printer).toMatchObject({
        mac: 'aa:bb:cc:15:00:01',
        typeHint: 'printer',
        proposedName: 'brother',
      });
      // The sweep's MACs feed the MAC sightings too.
      expect(
        db.select().from(s.macSightings).where(eq(s.macSightings.mac, 'aa:bb:cc:15:00:01')).get(),
      ).toBeTruthy();

      const other = queue.find((h: { ip: string }) => h.ip === '10.0.30.151');
      expect((await call('POST', `/ops/discovery/${other.id}/ignore`)).json().status).toBe('ignored');

      const approved = await call('POST', `/ops/discovery/${printer.id}/approve`, {
        name: 'brother',
        type: 'printer',
      });
      expect(approved.statusCode).toBe(200);
      const dev = device('brother');
      expect(dev).toMatchObject({ type: 'printer', macs: ['aa:bb:cc:15:00:01'] });
      expect(
        db.select().from(s.ipAssignments).where(eq(s.ipAssignments.deviceId, dev.id)).get()!.address,
      ).toBe('10.0.30.150');
      expect((await call('GET', `/ops/discovery?siteId=${siteId}&status=new`)).json()).toHaveLength(0);
      expect(
        (await call('POST', `/ops/discovery/${printer.id}/approve`, { name: 'x', type: 'printer' }))
          .statusCode,
      ).toBe(409);
    });
  });

  describe('config backups', () => {
    let targetId = '';
    const pullWith = async (config: string | null, extra: Record<string, unknown> = {}) => {
      expect((await call('POST', `/ops/config-targets/${targetId}/pull`)).statusCode).toBe(202);
      const jobs = await poll(pve);
      const job = jobs.find((j) => j.params.kind === 'config-pull')!;
      await answer(
        pve,
        job.id,
        config == null ? { ok: false, error: 'auth failed', ...extra } : { ok: true, config, ...extra },
      );
      return job;
    };
    const configAlerts = () =>
      db
        .select()
        .from(s.alerts)
        .where(and(eq(s.alerts.siteId, siteId), eq(s.alerts.source, 'config-change')))
        .all();

    it('creates a target that names a credential, never holds one', async () => {
      const base = {
        siteId,
        deviceId: device('sw-core').id,
        agentId: pve.id,
        name: 'sw-core',
        preset: 'mikrotik',
        method: 'ssh',
        host: '10.0.10.2',
        port: 22,
        command: '/export terse show-sensitive=no',
      };
      expect(
        (await call('POST', '/ops/config-targets', { ...base, credentialRef: 'hunter2 secret!' })).statusCode,
      ).toBe(400);
      const res = await call('POST', '/ops/config-targets', { ...base, credentialRef: 'sw-core' });
      expect(res.statusCode).toBe(201);
      targetId = res.json().id;
    });

    it('pulls, masks, pins the host key, versions changes and diffs them', async () => {
      const v1 =
        '# 2026-01-01 10:00:00 by RouterOS 7.16\n/system identity set name=sw-core\n/user add name=backup password=topsecret';
      const job = await pullWith(v1, { fingerprint: 'SHA256:abc' });
      expect(job.params).toMatchObject({ credentialRef: 'sw-core', fingerprint: '', method: 'ssh' });
      let [t] = (await call('GET', `/ops/config-targets?siteId=${siteId}`)).json();
      expect(t).toMatchObject({
        fingerprint: 'SHA256:abc',
        versions: 1,
        state: { lastStatus: 'ok' },
        agentName: 'pve-01',
      });
      const first = (await call('GET', `/ops/config-versions/${t.latestVersionId}`)).json();
      expect(first.content).toContain('password=<masked>');
      expect(first.content).not.toContain('topsecret');

      // Same config, new timestamp line: unchanged. The pinned key goes out with the next pull.
      const job2 = await pullWith(v1.replace('2026-01-01 10:00:00', '2026-01-02 10:00:00'));
      expect(job2.params.fingerprint).toBe('SHA256:abc');
      [t] = (await call('GET', `/ops/config-targets?siteId=${siteId}`)).json();
      expect(t).toMatchObject({ versions: 1, state: { lastStatus: 'unchanged' } });
      expect(configAlerts()).toHaveLength(0);

      // A real change, outside any maintenance window: a new version and an alert.
      await pullWith(v1.replace('name=sw-core', 'name=sw-core-01') + '\n/ip dns set servers=10.0.30.5');
      [t] = (await call('GET', `/ops/config-targets?siteId=${siteId}`)).json();
      expect(t.versions).toBe(2);
      expect(configAlerts()).toHaveLength(1);
      expect(configAlerts()[0]!.message).toMatch(/sw-core changed outside a maintenance window \(\+2 −1\)/);
      const versions = (await call('GET', `/ops/config-targets/${targetId}/versions`)).json();
      expect(versions[0]).toMatchObject({ added: 2, removed: 1, expected: false });
      const diff = (await call('GET', `/ops/config-versions/${versions[0].id}/diff`)).json();
      expect(diff).toMatchObject({ added: 2, removed: 1, from: { id: versions[1].id } });
      expect(
        diff.hunks[0].lines.some(
          (l: { op: string; text: string }) => l.op === 'add' && l.text.includes('servers'),
        ),
      ).toBe(true);
      const unified = await call('GET', `/ops/config-versions/${versions[0].id}/diff?format=unified`);
      expect(unified.body).toMatch(/^--- a\//);
      expect(unified.body).toContain('+/ip dns set servers=10.0.30.5');
      const raw = await call('GET', `/ops/config-versions/${versions[0].id}/raw`);
      expect(raw.headers['content-disposition']).toMatch(/attachment; filename="sw-core-/);
    });

    it('treats a change inside a maintenance window as expected', async () => {
      const now = Date.now();
      const w = await call('POST', '/ops/maintenance', {
        siteId,
        title: 'Switch firmware',
        startsAt: new Date(now - 60_000).toISOString(),
        endsAt: new Date(now + 3_600_000).toISOString(),
        muteAlerts: false,
        deviceIds: [device('sw-core').id],
      });
      expect(w.statusCode).toBe(201);
      await pullWith('/system identity set name=sw-core-02');
      const versions = (await call('GET', `/ops/config-targets/${targetId}/versions`)).json();
      expect(versions[0]).toMatchObject({ expected: true, windowId: w.json().id });
      expect(configAlerts()).toHaveLength(1);
      await call('DELETE', `/ops/maintenance/${w.json().id}`);
    });

    it('records failures and re-pins after the endpoint moves', async () => {
      await pullWith(null);
      let [t] = (await call('GET', `/ops/config-targets?siteId=${siteId}`)).json();
      expect(t.state).toMatchObject({ lastStatus: 'failed', lastError: 'auth failed' });
      const moved = await call('PATCH', `/ops/config-targets/${targetId}`, { host: '10.0.10.3' });
      expect(moved.statusCode).toBe(200);
      expect(moved.json().fingerprint).toBeNull();
      expect((await call('PATCH', `/ops/config-targets/${targetId}`, { command: '' })).statusCode).toBe(400);
      [t] = (
        await call('GET', `/ops/config-targets?siteId=${siteId}&deviceId=${device('sw-core').id}`)
      ).json();
      expect(t.host).toBe('10.0.10.3');
    });
  });

  describe('incidents and maintenance windows', () => {
    it('logs incidents (audited) and validates times', async () => {
      const bad = await call('POST', '/ops/incidents', {
        siteId,
        title: 'x',
        startedAt: '2026-03-01T10:00:00Z',
        endedAt: '2026-03-01T09:00:00Z',
      });
      expect(bad.statusCode).toBe(400);
      const res = await call('POST', '/ops/incidents', {
        siteId,
        title: 'ISP outage',
        startedAt: '2026-03-01T10:00:00Z',
        endedAt: '2026-03-01T11:30:00Z',
        cause: 'Fibre cut upstream',
        fix: 'Waited for the ISP',
        deviceIds: [device('ISP modem').id],
      });
      expect(res.statusCode).toBe(201);
      expect((await call('GET', `/ops/incidents?siteId=${siteId}`)).json()).toHaveLength(1);
      const patched = await call('PATCH', `/ops/incidents/${res.json().id}`, {
        fix: 'ISP spliced the fibre',
      });
      expect(patched.json().fix).toBe('ISP spliced the fibre');
      expect(
        db.select().from(s.auditEvents).where(eq(s.auditEvents.entityType, 'incident')).all().length,
      ).toBe(2);
    });

    it('mutes live alerts during a window and raises them once it ends', async () => {
      // nas-01 stops reporting.
      db.update(s.agents)
        .set({ lastSeen: new Date(Date.now() - 3_600_000).toISOString() })
        .where(eq(s.agents.id, nas.id))
        .run();
      const now = Date.now();
      const w = (
        await call('POST', '/ops/maintenance', {
          siteId,
          title: 'NAS disk swap',
          startsAt: new Date(now - 60_000).toISOString(),
          endsAt: new Date(now + 3_600_000).toISOString(),
          deviceIds: [device('nas-01').id],
        })
      ).json();
      const muted = app.monitor.evaluate();
      expect(muted.muted).toBeGreaterThanOrEqual(1);
      const offline = () =>
        db
          .select()
          .from(s.alerts)
          .where(and(eq(s.alerts.source, 'agent'), eq(s.alerts.status, 'open')))
          .all()
          .filter((a) => a.message.includes('nas-01'));
      expect(offline()).toHaveLength(0);
      expect(
        (await call('PATCH', `/ops/maintenance/${w.id}`, { endsAt: new Date(now - 120_000).toISOString() }))
          .statusCode,
      ).toBe(400);
      await call('DELETE', `/ops/maintenance/${w.id}`);
      app.monitor.evaluate();
      expect(offline().length).toBeGreaterThanOrEqual(1);
      await nas.report(baseReport({ controls: { shutdown: true }, interfaces: [], arp: [] }));
    });
  });

  describe('backup coverage', () => {
    it('scores 3-2-1 from plans, agent watches and config backups', async () => {
      const nasId = device('nas-01').id;
      expect(
        (
          await call('POST', '/ops/backup-plans', {
            siteId,
            name: 'bad',
            subjectType: 'service',
            subjectId: nasId,
            copies: [{ location: 'x', media: 'usb' }],
          })
        ).statusCode,
      ).toBe(404);
      const now = new Date().toISOString();
      const plan = await call('POST', '/ops/backup-plans', {
        siteId,
        name: 'NAS → USB + B2',
        subjectType: 'device',
        subjectId: nasId,
        copies: [
          { location: 'USB in the closet', media: 'usb' },
          { location: 'B2 bucket', media: 'cloud', offsite: true },
        ],
        lastRunAt: now,
        restoreTestedAt: now,
      });
      expect(plan.statusCode).toBe(201);
      const cov = (await call('GET', `/ops/backups/coverage?siteId=${siteId}`)).json();
      const by = Object.fromEntries(cov.rows.map((r: { subject: { name: string } }) => [r.subject.name, r]));
      expect(by['nas-01']).toMatchObject({ status: 'ok', copies: 3, offsite: true });
      // sw-core has config backups only: one extra copy on the planner's server.
      expect(by['sw-core']).toMatchObject({ status: 'partial', copies: 2 });
      expect(by['sw-core'].gaps).toContain('No off-site copy');
      expect(by['pve-01'].status).toBe('none');
      expect(cov.summary.subjects).toBeGreaterThan(3);
    });
  });

  describe('power-loss playbook', () => {
    it('plans boot and shutdown order from roles and agents', async () => {
      const pb = (await call('GET', `/ops/playbook?siteId=${siteId}`)).json();
      expect(pb.plan.boot[0].steps.map((x: { name: string }) => x.name)).toEqual(['ISP modem']);
      const flat = pb.plan.boot.flatMap((st: { tier: number; steps: unknown[] }) =>
        st.steps.map((x) => ({ ...(x as object), tier: st.tier })),
      ) as Array<{ name: string; tier: number; shutdown: string; boot: string; wolAgentId: string | null }>;
      const step = (n: string) => flat.find((x) => x.name === n)!;
      expect(step('fw-01').tier).toBe(1);
      expect(step('pihole').tier).toBe(3);
      expect(step('pve-01')).toMatchObject({ tier: 5, shutdown: 'agent' });
      // nas-01's agent has control off: shut it down by hand.
      expect(step('nas-01').shutdown).toBe('manual');
      expect(flat.some((x) => x.boot === 'wol' && x.wolAgentId === pve.id)).toBe(true);
      expect(pb.wolAgents).toEqual([pve.id]);
      expect(pb.ups[0]).toMatchObject({ name: 'ups-01', shouldShutdown: false });
    });

    it('runs a shutdown through agent actions, stage by stage', async () => {
      await call('PUT', `/ops/playbook/settings?siteId=${siteId}`, {
        shutdownWaitSec: 10,
        stageTimeoutSec: 30,
      });
      const res = await call('POST', '/ops/playbook/runs', { siteId, kind: 'shutdown', mode: 'auto' });
      expect(res.statusCode).toBe(201);
      const runId = res.json().id;
      expect((await call('POST', '/ops/playbook/runs', { siteId, kind: 'boot' })).statusCode).toBe(409);
      let t = Date.now();
      for (let i = 0; i < 30; i++) {
        for (const j of await poll(pve))
          if (j.params.kind === 'action') await answer(pve, j.id, { ok: true });
        t += 25_000;
        app.ops.tick(t);
        if (db.select().from(s.playbookRuns).where(eq(s.playbookRuns.id, runId)).get()!.status !== 'running')
          break;
      }
      const run = db.select().from(s.playbookRuns).where(eq(s.playbookRuns.id, runId)).get()!;
      expect(run.status).toBe('done');
      const pveStep = run.state.stages.flatMap((st) => st.steps).find((x) => x.name === 'pve-01')!;
      expect(pveStep).toMatchObject({ action: 'agent-shutdown', status: 'done' });
      expect(
        db
          .select()
          .from(s.auditEvents)
          .where(
            and(eq(s.auditEvents.entityType, 'agent_action'), eq(s.auditEvents.actorName, 'Power playbook')),
          )
          .all(),
      ).toHaveLength(1);
    });

    it('starts the shutdown by itself when the UPS runs low (opt-in), once per outage', async () => {
      await pve.report(
        baseReport({
          system: { ...baseReport().system!, hostname: 'pve-01' },
          interfaces: [],
          arp: [],
          controls: { shutdown: true, wol: true },
          ups: { name: 'ups-01', status: 'OB DISCHRG', chargePct: 20, runtimeSec: 240 },
        }),
      );
      const before = db.select().from(s.playbookRuns).all().length;
      app.ops.tick();
      expect(db.select().from(s.playbookRuns).all().length).toBe(before);
      await call('PUT', `/ops/playbook/settings?siteId=${siteId}`, { autoShutdown: true });
      app.ops.tick();
      const runs = (await call('GET', `/ops/playbook?siteId=${siteId}`)).json().runs;
      expect(runs[0]).toMatchObject({ kind: 'shutdown', trigger: 'ups', status: 'running' });
      expect((await call('POST', `/ops/playbook/runs/${runs[0].id}/cancel`)).json().status).toBe('cancelled');
      app.ops.tick();
      expect(db.select().from(s.playbookRuns).all().length).toBe(before + 1);
    });

    it('ticks checklist steps off by hand', async () => {
      const run = (
        await call('POST', '/ops/playbook/runs', { siteId, kind: 'boot', mode: 'checklist' })
      ).json();
      expect(
        run.state.stages
          .flatMap((st: { steps: Array<{ action: string }> }) => st.steps)
          .every((x: { action: string }) => x.action !== 'wol'),
      ).toBe(true);
      const first = run.state.stages[0].steps[0];
      const after = (
        await call('POST', `/ops/playbook/runs/${run.id}/steps`, { deviceId: first.deviceId, status: 'done' })
      ).json();
      expect(after.state.stageIndex).toBeGreaterThanOrEqual(1);
      await call('POST', `/ops/playbook/runs/${run.id}/cancel`);
    });
  });
});
