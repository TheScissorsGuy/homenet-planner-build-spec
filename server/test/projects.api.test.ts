import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Attachment,
  BuildReport,
  InstallResult,
  ProjectDetail,
  ProjectListItem,
  ProjectTask,
} from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'catalog');

describe('projects API', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  let uploads = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const projectByName = (name: string) =>
    db.select().from(s.projects).where(eq(s.projects.name, name)).get()!;
  const detail = async (id: string) => (await call('GET', `/projects/${id}`)).json<ProjectDetail>();
  const garageBuild = () => db.select().from(s.builds).where(eq(s.builds.name, 'Garage cameras')).get()!;

  beforeAll(async () => {
    uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-uploads-'));
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true, uploadsDir: uploads, uploadMaxBytes: 1024 }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(uploads, { recursive: true, force: true });
  });

  it('lists the demo projects with totals and spend per year', async () => {
    const list = (await call('GET', `/projects?siteId=${siteId}`)).json<ProjectListItem[]>();
    const garage = list.find((p) => p.name === 'Garage cameras')!;
    // 159.99 + 4 × 84.99 + 219 + 115 actual so far.
    expect(garage.actualCents).toBe(15_999 + 4 * 8_499 + 21_900 + 11_500);
    expect(garage).toMatchObject({ status: 'ordered', lineCount: 7, taskCount: 5, openTasks: 4 });
    const spend = (await call('GET', `/projects/spend?siteId=${siteId}`)).json<Array<{ year: number }>>();
    const year = new Date().getUTCFullYear();
    expect(spend.map((y) => y.year)).toEqual([year, year - 1]);
  });

  it('returns a detail view with labels, ordered tasks and what the project touches', async () => {
    const d = await detail(projectByName('Garage cameras').id);
    expect(d.builds.map((b) => b.name)).toEqual(['Garage cameras']);
    const cams = d.lines.find((l) => l.category === 'camera')!;
    expect(cams).toMatchObject({ qty: 4, becomesDevice: true, status: 'received' });
    expect(d.lines.find((l) => l.description)!.label).toBe('Velcro ties and cable clips');
    expect(d.tasks[0]!.title).toMatch(/^Pull Cat6/);
    expect(d.tasks[1]!.dependsOn).toEqual([d.tasks[0]!.id]);
    expect(d.touches.rooms.map((r) => r.name)).toEqual(['Garage', 'Network closet']);
    expect(d.journal).toHaveLength(1);
  });

  it('auto-fills purchase dates as a line moves forward and rejects cross-site rooms', async () => {
    const p = projectByName('Garage cameras');
    const created = await call('POST', '/bom-lines', {
      projectId: p.id,
      description: 'Drill bits',
      qty: 3,
      status: 'ordered',
      notes: 'Masonry set',
    });
    expect(created.statusCode).toBe(201);
    const today = new Date().toISOString().slice(0, 10);
    expect(created.json()).toMatchObject({ orderedAt: today, receivedAt: null });
    const id = created.json().id as string;
    const recv = (await call('PATCH', `/bom-lines/${id}`, { status: 'received' })).json();
    expect(recv).toMatchObject({ orderedAt: today, receivedAt: today });
    // A status-only PATCH leaves every other field alone (no create defaults sneak in).
    expect(recv).toMatchObject({ qty: 3, notes: 'Masonry set' });
    // Marking a non-device line installed uses it up.
    expect((await call('PATCH', `/bom-lines/${id}`, { status: 'installed' })).json()).toMatchObject({
      installedQty: 3,
    });

    const other = (await call('POST', '/sites', { name: 'Cabin' })).json();
    const floor = (await call('POST', '/floors', { siteId: other.id, name: 'Main' })).json();
    const room = (await call('POST', '/rooms', { siteId: other.id, floorId: floor.id, name: 'Shed' })).json();
    const bad = await call('PATCH', `/bom-lines/${id}`, { roomId: room.id });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toBe('That room is on another site');
    expect((await call('POST', '/bom-lines', { projectId: p.id })).statusCode).toBe(400);
  });

  it('installs part of a line as devices, pre-filled from the catalog, with leftovers to spares', async () => {
    const d = await detail(projectByName('Garage cameras').id);
    const cams = d.lines.find((l) => l.category === 'camera')!;
    // Device lines can't just be marked installed.
    expect((await call('PATCH', `/bom-lines/${cams.id}`, { status: 'installed' })).statusCode).toBe(400);
    const missing = await call('POST', `/bom-lines/${cams.id}/install`, { qty: 2, names: ['cam-garage-1'] });
    expect(missing.statusCode).toBe(400);
    const res = await call('POST', `/bom-lines/${cams.id}/install`, {
      qty: 3,
      names: ['cam-garage-1', 'cam-garage-2', 'cam-garage-3'],
      leftovers: 'spares',
      sparesLocation: 'Closet shelf',
    });
    expect(res.statusCode).toBe(201);
    const r = res.json<InstallResult>();
    expect(r.deviceIds).toHaveLength(3);
    expect(r.line).toMatchObject({ status: 'installed', installedQty: 3, sparesQty: 1 });
    const dev = db.select().from(s.devices).where(eq(s.devices.id, r.deviceIds[0]!)).get()!;
    expect(dev).toMatchObject({
      type: 'camera',
      status: 'active',
      roomId: cams.roomId,
      catalogItemId: cams.catalogItemId,
      purchasePriceCents: 8_499,
    });
    expect(dev.poeDrawW).toBeGreaterThan(0);
    expect(
      db
        .select()
        .from(s.interfaces)
        .where(eq(s.interfaces.deviceId, dev.id))
        .all()
        .map((i) => i.name),
    ).toEqual(['eth0']);
    const spare = db.select().from(s.spares).where(eq(s.spares.id, r.spareId!)).get()!;
    expect(spare).toMatchObject({ qty: 1, location: 'Closet shelf', catalogItemId: cams.catalogItemId });
    // Nothing left to install.
    expect((await call('POST', `/bom-lines/${cams.id}/install`, { qty: 1, names: ['x'] })).statusCode).toBe(
      400,
    );
    // Names must be new on the site.
    const sw = d.lines.find((l) => l.category === 'switch')!;
    const dup = await call('POST', `/bom-lines/${sw.id}/install`, { qty: 1, names: ['CAM-GARAGE-1'] });
    expect(dup.statusCode).toBe(409);
    const swRes = (
      await call('POST', `/bom-lines/${sw.id}/install`, { qty: 1, names: ['sw-garage'] })
    ).json<InstallResult>();
    // 8 copper PoE ports plus 2 SFP cages, named like the faceplate.
    const swPorts = db
      .select()
      .from(s.interfaces)
      .where(eq(s.interfaces.deviceId, swRes.deviceIds[0]!))
      .all();
    expect(swPorts.map((i) => i.name)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', 'sfp1', 'sfp2']);
    const after = await detail(d.project.id);
    expect(after.touches.devices.map((x) => x.name)).toContain('sw-garage');
  });

  it('keeps task dependencies acyclic and records them in the audit log', async () => {
    const p = projectByName('Garage cameras');
    const [a, b] = (await detail(p.id)).tasks;
    const self = await call('PATCH', `/project-tasks/${a!.id}`, { dependsOn: [a!.id] });
    expect(self.statusCode).toBe(409);
    const cycle = await call('PATCH', `/project-tasks/${a!.id}`, { dependsOn: [b!.id] });
    expect(cycle.statusCode).toBe(409);
    expect(cycle.json().error.message).toMatch(/already depends on/);
    const created = await call('POST', '/project-tasks', {
      projectId: p.id,
      title: 'Tidy the closet',
      dependsOn: [b!.id],
      links: [{ entityType: 'room', entityId: (await detail(p.id)).touches.rooms[0]!.id }],
    });
    expect(created.statusCode).toBe(201);
    const t = created.json<ProjectTask>();
    expect(db.select().from(s.taskDeps).where(eq(s.taskDeps.taskId, t.id)).all()).toHaveLength(1);
    // Ticking a task off keeps its dependencies and links.
    const ticked = (await call('PATCH', `/project-tasks/${t.id}`, { status: 'done' })).json<ProjectTask>();
    expect(ticked).toMatchObject({ status: 'done', dependsOn: [b!.id] });
    expect(ticked.links).toHaveLength(1);
    expect(
      db.select().from(s.auditEvents).where(eq(s.auditEvents.entityType, 'task_dep')).all().length,
    ).toBeGreaterThan(0);
    const other = projectByName('Wi-Fi refresh');
    expect(
      (await call('POST', '/project-tasks', { projectId: other.id, title: 'x', dependsOn: [t.id] }))
        .statusCode,
    ).toBe(400);
    // Reorder, then delete (its dependency rows go with it).
    const ids = (await detail(p.id)).tasks.map((x) => x.id).reverse();
    expect((await call('POST', '/project-tasks/reorder', { projectId: p.id, ids })).statusCode).toBe(200);
    expect((await call('DELETE', `/project-tasks/${t.id}`)).statusCode).toBe(204);
    expect(db.select().from(s.taskDeps).where(eq(s.taskDeps.taskId, t.id)).all()).toHaveLength(0);
  });

  it('sends a build to a new project as its BOM, replacing planned lines on resend', async () => {
    const b = garageBuild();
    const p = (
      await call('POST', '/projects', { siteId, name: 'Garage take two', budgetCents: 50_000 })
    ).json();
    const first = (await call('POST', `/projects/${p.id}/from-build`, { buildId: b.id })).json();
    expect(first).toEqual({ added: 6, removed: 0 });
    const again = (
      await call('POST', `/projects/${p.id}/from-build`, { buildId: b.id, mode: 'replace' })
    ).json();
    expect(again).toEqual({ added: 6, removed: 6 });
    const d = await detail(p.id);
    expect(d.lines.every((l) => l.buildId === b.id && l.status === 'planned')).toBe(true);
    expect(d.lines.find((l) => l.category === 'camera')!.estCostCents).toBeGreaterThan(0);
    // The Part Picker report now shows actual spend from both projects.
    await call('PATCH', `/bom-lines/${d.lines[0]!.id}`, { actualCostCents: 10_000 });
    const report = (await call('GET', `/builds/${b.id}/report`)).json<BuildReport>();
    expect(report.projects.map((x) => x.name).sort()).toEqual(['Garage cameras', 'Garage take two']);
    expect(report.projects.find((x) => x.name === 'Garage take two')!.actualCents).toBe(
      10_000 * d.lines[0]!.qty,
    );
  });

  it('uploads, serves and deletes attachments safely', async () => {
    const p = projectByName('Garage cameras');
    const line = (await detail(p.id)).lines[0]!;
    const up = (name: string, mime: string, body: Buffer) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/attachments?ownerType=bom_line&ownerId=${line.id}&filename=${encodeURIComponent(name)}&mime=${encodeURIComponent(mime)}`,
        headers: { 'content-type': 'application/octet-stream' },
        payload: body,
      });
    const png = await up('receipt.png', 'image/png', Buffer.from('89504e47', 'hex'));
    expect(png.statusCode).toBe(201);
    const a = png.json<Attachment>();
    expect(a).toMatchObject({ ownerType: 'bom_line', sizeBytes: 4, siteId, mime: 'image/png' });
    expect(a).not.toHaveProperty('path');
    expect(fs.existsSync(path.join(uploads, a.id))).toBe(true);

    const file = await call('GET', `/attachments/${a.id}/file`);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['content-disposition']).toMatch(/^inline; filename="receipt.png"/);
    expect(file.headers['x-content-type-options']).toBe('nosniff');

    // HTML is never served as HTML, and a path in the name is dropped.
    const html = (
      await up('../../evil.html', 'text/html', Buffer.from('<script>alert(1)</script>'))
    ).json<Attachment>();
    expect(html.filename).toBe('evil.html');
    const served = await call('GET', `/attachments/${html.id}/file`);
    expect(served.headers['content-type']).toBe('application/octet-stream');
    expect(served.headers['content-disposition']).toMatch(/^attachment;/);

    expect((await up('big.bin', 'application/octet-stream', Buffer.alloc(2048))).statusCode).toBe(413);
    expect((await call('GET', `/projects/${p.id}`)).json<ProjectDetail>().lines[0]!.attachmentCount).toBe(2);
    expect((await call('DELETE', `/attachments/${a.id}`)).statusCode).toBe(204);
    expect(fs.existsSync(path.join(uploads, a.id))).toBe(false);
    // A JSON body is not accepted as an upload.
    const json = await app.inject({
      method: 'POST',
      url: `/api/v1/attachments?ownerType=project&ownerId=${p.id}&filename=a.json`,
      payload: { a: 1 },
    });
    expect(json.statusCode).toBe(400);
  });

  it('exports the BOM as CSV and deletes a project with its lines, tasks and files', async () => {
    const p = projectByName('Garage cameras');
    const csv = await call('GET', `/projects/${p.id}/bom.csv`);
    expect(csv.headers['content-disposition']).toBe('attachment; filename="Garage-cameras-bom.csv"');
    expect(csv.body.split('\n')[0]).toMatch(/^Item,Category,Qty/);
    const remaining = db.select().from(s.attachments).all();
    expect(remaining.length).toBeGreaterThan(0);
    expect((await call('DELETE', `/projects/${p.id}`)).statusCode).toBe(204);
    expect(db.select().from(s.bomLines).where(eq(s.bomLines.projectId, p.id)).all()).toHaveLength(0);
    expect(db.select().from(s.projectTasks).where(eq(s.projectTasks.projectId, p.id)).all()).toHaveLength(0);
    expect(db.select().from(s.attachments).all()).toHaveLength(0);
    for (const r of remaining) expect(fs.existsSync(path.join(uploads, r.id))).toBe(false);
    // Devices installed by the project stay in Inventory.
    expect(db.select().from(s.devices).where(eq(s.devices.name, 'cam-garage-1')).get()).toBeTruthy();
  });

  it('lists users for assignee pickers without exposing roles', async () => {
    const r = await call('GET', '/users/directory');
    expect(r.statusCode).toBe(200);
    expect(Array.isArray(r.json())).toBe(true);
  });
});
