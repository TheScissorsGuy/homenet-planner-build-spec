import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BranchDiff, BranchView, MergeResult, MigrationStep, TemplateView } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { seedDemoBranch } from '../src/db/seed/history.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import type { Config } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'catalog');
type Detail = { device: { name: string } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('plan branches, timeline and templates', () => {
  let app: FastifyInstance;
  let db: Db;
  let config: Config;
  let siteId = '';
  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
    headers: Record<string, string> = {},
  ) => app.inject({ method, url: `/api/v1${url}`, payload: payload as object, headers });
  const on = (branch: string) => ({ 'x-homenet-branch': branch });
  const deviceNamed = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get();
  const portsOf = (id: string) => db.select().from(s.interfaces).where(eq(s.interfaces.deviceId, id)).all();

  beforeAll(async () => {
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app, config } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(config.dataDir, { recursive: true, force: true });
  });

  /** A switch from the demo with ports (the subject of edits and conflicts). */
  const aSwitch = () =>
    db
      .select()
      .from(s.devices)
      .where(and(eq(s.devices.siteId, siteId), eq(s.devices.type, 'switch')))
      .all()
      .find((d) => portsOf(d.id).length > 0)!;

  describe('branches', () => {
    let branch: BranchView;
    let sw: typeof s.devices.$inferSelect;
    let renamed = '';

    it('makes a branch as a copy of the plan, linked to a project', async () => {
      const project = db.select().from(s.projects).where(eq(s.projects.siteId, siteId)).get()!;
      const res = await call('POST', '/branches', { siteId, name: 'IoT VLAN', projectId: project.id });
      expect(res.statusCode).toBe(201);
      branch = res.json<BranchView>();
      expect(branch).toMatchObject({ status: 'open', projectId: project.id, changes: 0, conflicts: 0 });
      expect(fs.existsSync(path.join(config.dataDir, 'branches', `${branch.id}.db`))).toBe(true);
      expect(db.select().from(s.projects).where(eq(s.projects.id, project.id)).get()!.branchId).toBe(
        branch.id,
      );
    });

    it('keeps edits on the branch out of main', async () => {
      sw = aSwitch();
      const vlan = await call(
        'POST',
        '/vlans',
        { siteId, vid: 77, name: 'IoT-Lab', role: 'iot' },
        on(branch.id),
      );
      expect(vlan.statusCode, vlan.body).toBe(201);
      renamed = `${sw.name} (lab)`;
      expect((await call('PATCH', `/devices/${sw.id}`, { name: renamed }, on(branch.id))).statusCode).toBe(
        200,
      );

      // Main doesn't see either.
      expect(db.select().from(s.vlans).where(eq(s.vlans.vid, 77)).get()).toBeUndefined();
      expect(deviceNamed(sw.name)).toBeDefined();
      // Reading through the branch does.
      const onBranch = (await call('GET', `/devices/${sw.id}`, undefined, on(branch.id))).json<Detail>();
      expect(onBranch.device.name).toBe(renamed);
      // Branch-only routes are always main: the list works with or without the header.
      expect((await call('GET', `/branches?siteId=${siteId}`, undefined, on(branch.id))).statusCode).toBe(
        200,
      );
    });

    it('diffs the branch against main and finds conflicts', async () => {
      // Main renames the same switch in the meantime.
      expect((await call('PATCH', `/devices/${sw.id}`, { name: `${sw.name} (main)` })).statusCode).toBe(200);
      const d = (await call('GET', `/branches/${branch.id}/diff`)).json<BranchDiff>();
      const vlan = d.changes.find((c) => c.table === 'vlans')!;
      expect(vlan).toMatchObject({ op: 'create', conflict: null });
      const dev = d.changes.find((c) => c.key === sw.id)!;
      expect(dev).toMatchObject({ op: 'update', keys: ['name'], conflict: { kind: 'both-edited' } });
      expect(d.conflicts).toBe(1);
      expect(d.mainChanges).toBeGreaterThan(0);
    });

    it('plans the migration in dependency order and adds it to a project', async () => {
      const steps = (await call('GET', `/branches/${branch.id}/migration`)).json<MigrationStep[]>();
      expect(steps.map((x) => x.phase)).toEqual(['VLANs', 'Devices']);
      expect(steps[0]!.title).toMatch(/Create VLAN 77/);
      expect(steps[0]!.rollback).toBeTruthy();

      const md = await call('GET', `/branches/${branch.id}/migration.md`);
      expect(md.headers['content-type']).toMatch(/text\/markdown/);
      expect(md.body).toContain('IoT VLAN');

      const project = db.select().from(s.projects).where(eq(s.projects.siteId, siteId)).all().at(-1)!;
      const res = await call('POST', `/branches/${branch.id}/migration/project`, { projectId: project.id });
      expect(res.json()).toEqual({ tasks: 2 });
      const tasks = db.select().from(s.projectTasks).where(eq(s.projectTasks.projectId, project.id)).all();
      expect(tasks.filter((t) => /^\d+\. /.test(t.title)).map((t) => t.title)).toEqual([
        steps[0]!.title.replace(/^/, '1. '),
        steps[1]!.title.replace(/^/, '2. '),
      ]);
    });

    it('merges, resolving the conflict per row, and closes the branch', async () => {
      const ref = `devices:${sw.id}`;
      const res = await call('POST', `/branches/${branch.id}/merge`, { resolutions: { [ref]: 'branch' } });
      expect(res.statusCode).toBe(200);
      expect(res.json<MergeResult>().applied).toBe(2);
      expect(db.select().from(s.vlans).where(eq(s.vlans.vid, 77)).get()?.name).toBe('IoT-Lab');
      expect(deviceNamed(renamed)?.id).toBe(sw.id);

      const after = (await call('GET', `/branches/${branch.id}`)).json<BranchView>();
      expect(after).toMatchObject({ status: 'merged', changes: null });
      expect(fs.existsSync(path.join(config.dataDir, 'branches', `${branch.id}.db`))).toBe(false);
      // A closed branch can't be worked on.
      const closed = await call('GET', `/devices/${sw.id}`, undefined, on(branch.id));
      expect(closed.statusCode).toBe(409);
      expect((await call('GET', `/branches/${branch.id}/diff`)).statusCode).toBe(409);
    });

    it('replays deletes with what they cascade to, and keeps main on a default conflict', async () => {
      const b = (await call('POST', '/branches', { siteId, name: 'Retire switch' })).json<BranchView>();
      const target = aSwitch();
      expect(portsOf(target.id).length).toBeGreaterThan(0);
      expect((await call('DELETE', `/devices/${target.id}`, undefined, on(b.id))).statusCode).toBe(204);
      const d = (await call('GET', `/branches/${b.id}/diff`)).json<BranchDiff>();
      expect(d.changes.filter((c) => c.op === 'delete' && c.table === 'interfaces').length).toBe(
        portsOf(target.id).length,
      );
      // Main edits a port of the switch: a delete-vs-edit conflict, which keeps main by default.
      const port = portsOf(target.id)[0]!;
      await call('PATCH', `/interfaces/${port.id}`, { notes: 'still in use' });
      const d2 = (await call('GET', `/branches/${b.id}/diff`)).json<BranchDiff>();
      expect(d2.changes.find((c) => c.key === port.id)?.conflict?.kind).toBe('deleted-here-edited-on-main');

      // Keeping the port (the default) keeps its switch too, and the merge says why.
      const r1 = await call('POST', `/branches/${b.id}/merge`, { resolutions: {} });
      expect(r1.statusCode).toBe(200);
      const skipped = r1.json<MergeResult>().skipped;
      expect(skipped.map((x) => x.ref)).toEqual(
        expect.arrayContaining([`interfaces:${port.id}`, `devices:${target.id}`]),
      );
      expect(skipped.find((x) => x.ref === `devices:${target.id}`)?.reason).toMatch(/still uses it/);
      expect(deviceNamed(target.name)?.id).toBe(target.id);
      expect(portsOf(target.id).map((p) => p.id)).toEqual([port.id]);

      // Taking the branch's side for the port removes the lot.
      const b2 = (
        await call('POST', '/branches', { siteId, name: 'Retire switch, again' })
      ).json<BranchView>();
      await call('DELETE', `/devices/${target.id}`, undefined, on(b2.id));
      await call('PATCH', `/interfaces/${port.id}`, { notes: 'really still in use' });
      const r2 = await call('POST', `/branches/${b2.id}/merge`, {
        resolutions: { [`interfaces:${port.id}`]: 'branch' },
      });
      expect(r2.json<MergeResult>().skipped).toEqual([]);
      expect(db.select().from(s.devices).where(eq(s.devices.id, target.id)).get()).toBeUndefined();
    });

    it('abandons a branch and removes its files', async () => {
      const b = (await call('POST', '/branches', { siteId, name: 'Throwaway' })).json<BranchView>();
      const res = await call('PATCH', `/branches/${b.id}`, { status: 'abandoned' });
      expect(res.json<BranchView>().status).toBe('abandoned');
      expect(fs.existsSync(path.join(config.dataDir, 'branches', `${b.id}.db`))).toBe(false);
      expect((await call('DELETE', `/branches/${b.id}`)).statusCode).toBe(204);
      expect((await call('GET', `/branches/${b.id}`)).statusCode).toBe(404);
    });
  });

  describe('timeline', () => {
    it('shows the plan as it was, read-only', async () => {
      const dev = aSwitch();
      await sleep(5);
      const before = new Date().toISOString();
      await sleep(5);
      await call('PATCH', `/devices/${dev.id}`, { name: 'Renamed later' });
      const asOf = { 'x-homenet-asof': before };
      const past = (await call('GET', `/devices/${dev.id}`, undefined, asOf)).json<Detail>();
      expect(past.device.name).toBe(dev.name);
      expect(deviceNamed('Renamed later')?.id).toBe(dev.id);

      const write = await call('PATCH', `/devices/${dev.id}`, { name: 'x' }, asOf);
      expect(write.statusCode).toBe(409);
      expect(write.json<{ error: { code: string } }>().error.code).toBe('read_only');
      expect(
        (await call('GET', '/devices?siteId=x', undefined, { 'x-homenet-asof': 'soon' })).statusCode,
      ).toBe(400);

      const tl = (await call('GET', `/timeline?siteId=${siteId}`)).json<{ first: string; days: unknown[] }>();
      expect(tl.first).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(tl.days.length).toBeGreaterThan(0);
    });
  });

  describe('templates', () => {
    it('saves a device without its identity and makes a new one from it', async () => {
      const src = aSwitch();
      const res = await call('POST', '/templates', {
        kind: 'device',
        sourceId: src.id,
        name: 'Access switch',
      });
      expect(res.statusCode).toBe(201);
      const t = res.json<TemplateView>();
      expect(t.summary).toMatch(/switch, \d+ ports/);
      const stored = db.select().from(s.templates).where(eq(s.templates.id, t.id)).get()!;
      expect(JSON.stringify(stored.data)).not.toContain(src.name);

      expect((await call('POST', `/templates/${t.id}/apply`, { siteId })).statusCode).toBe(400);
      const made = await call('POST', `/templates/${t.id}/apply`, { siteId, name: 'Garage switch' });
      expect(made.statusCode).toBe(201);
      const dev = deviceNamed('Garage switch')!;
      expect(dev).toMatchObject({ status: 'planned', type: 'switch', model: src.model, roomId: null });
      expect(portsOf(dev.id).length).toBe(portsOf(src.id).length);
    });

    it('adds a VLAN set to another site, with its policy, and applies on a branch', async () => {
      const t = (
        await call('POST', '/templates', { kind: 'vlan_set', sourceId: siteId, name: 'Home VLANs' })
      ).json<TemplateView>();
      const site2 = (await call('POST', '/sites', { name: 'Cabin' })).json<{ id: string }>();
      const b = (
        await call('POST', '/branches', { siteId: site2.id, name: 'Cabin network' })
      ).json<BranchView>();
      const res = await call('POST', `/templates/${t.id}/apply`, { siteId: site2.id }, on(b.id));
      expect(res.statusCode).toBe(201);
      expect(db.select().from(s.vlans).where(eq(s.vlans.siteId, site2.id)).all()).toHaveLength(0);
      const d = (await call('GET', `/branches/${b.id}/diff`)).json<BranchDiff>();
      const srcVlans = db.select().from(s.vlans).where(eq(s.vlans.siteId, siteId)).all().length;
      expect(d.changes.filter((c) => c.table === 'vlans' && c.op === 'create')).toHaveLength(srcVlans);
      expect(d.changes.some((c) => c.table === 'firewall_policies')).toBe(true);
      // Applying again adds nothing new.
      const again = (await call('POST', `/templates/${t.id}/apply`, { siteId: site2.id }, on(b.id))).json<{
        created: number;
      }>();
      expect(again.created).toBe(0);
    });

    it('copies a project with its tasks, dependencies and BOM reset to planned', async () => {
      const p = db.select().from(s.projects).where(eq(s.projects.siteId, siteId)).get()!;
      const t = (
        await call('POST', '/templates', { kind: 'project', sourceId: p.id, name: 'Camera rollout' })
      ).json<TemplateView>();
      const res = await call('POST', `/templates/${t.id}/apply`, { siteId, name: 'Cameras, round 2' });
      const made = res.json<{ id: string }>();
      const tasks = db.select().from(s.projectTasks).where(eq(s.projectTasks.projectId, made.id)).all();
      expect(tasks.length).toBe(
        db.select().from(s.projectTasks).where(eq(s.projectTasks.projectId, p.id)).all().length,
      );
      const bom = db.select().from(s.bomLines).where(eq(s.bomLines.projectId, made.id)).all();
      expect(bom.every((l) => l.status === 'planned' && l.actualCostCents == null)).toBe(true);
      expect((await call('GET', '/templates')).json<TemplateView[]>().length).toBe(3);
      expect((await call('DELETE', `/templates/${t.id}`)).statusCode).toBe(204);
    });
  });

  describe('demo data', () => {
    it('has a month of history to scrub through', async () => {
      const ago = (n: number) => ({ 'x-homenet-asof': new Date(Date.now() - n * 86_400_000).toISOString() });
      const names = async (h: Record<string, string>) =>
        (await call('GET', `/devices?siteId=${siteId}`, undefined, h))
          .json<Array<{ name: string }>>()
          .map((d) => d.name);
      expect(await names({})).toContain('cam-backyard');
      expect(await names(ago(20))).not.toContain('cam-backyard');
      const nas = deviceNamed('nas-01')!;
      const fw = async (h: Record<string, string>) =>
        (await call('GET', `/devices/${nas.id}`, undefined, h)).json<{ device: { firmware: string } }>()
          .device.firmware;
      expect(await fw(ago(10))).toBe('7.2.1-69057');
      expect(await fw({})).toBe(nas.firmware);
      const tl = (await call('GET', `/timeline?siteId=${siteId}`)).json<{ days: unknown[] }>();
      expect(tl.days.length).toBeGreaterThanOrEqual(3);
    });

    it('seeds an open branch for the garage project, and templates', async () => {
      seedDemoBranch(app.mainDb, app.branches);
      const list = (await call('GET', `/branches?siteId=${siteId}`)).json<BranchView[]>();
      const b = list.find((x) => x.name === 'Garage cameras rollout')!;
      expect(b).toMatchObject({ status: 'open', projectName: 'Garage cameras', changes: 3, conflicts: 0 });
      const steps = (await call('GET', `/branches/${b.id}/migration`)).json<MigrationStep[]>();
      expect(steps.map((x) => x.title)).toEqual(
        expect.arrayContaining(['Create device cam-garage-side', 'Change device ap-garage']),
      );
      const names = (await call('GET', '/templates')).json<TemplateView[]>().map((x) => x.name);
      expect(names).toEqual(expect.arrayContaining(['Reolink RLC-810A camera', 'Home VLAN starter']));
    });
  });
});
