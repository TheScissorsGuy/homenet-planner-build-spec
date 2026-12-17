/**
 * Demo data for Phase 10: a month of history for the timeline scrubber, an open plan branch for
 * the Garage cameras project, and two templates. Everything goes through mutate(), like a user's
 * edits; only the audit timestamps are moved back so the timeline has days to show.
 */
import { and, eq, gte } from 'drizzle-orm';
import type { Db } from '../client.js';
import * as s from '../schema/index.js';
import { mutate, type Actor, type Mutator } from '../../core/mutate.js';
import type { BranchStore } from '../../core/branches.js';
import { capture } from '../../modules/templates.js';

const SEED_ACTOR: Actor = { id: null, name: 'Seed data', role: 'owner' };
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

/** Run a change and file its audit events under a past moment. */
function past(db: Db, at: string, fn: (m: Mutator) => void): void {
  const since = new Date(Date.now() - 1000).toISOString();
  mutate(db, { actor: SEED_ACTOR }, fn);
  db.update(s.auditEvents).set({ ts: at }).where(gte(s.auditEvents.ts, since)).run();
}

const deviceId = (db: Db, siteId: string, name: string) =>
  db
    .select({ id: s.devices.id })
    .from(s.devices)
    .where(and(eq(s.devices.siteId, siteId), eq(s.devices.name, name)))
    .get()?.id;

/** The demo house was set up a month ago; a camera went in two weeks ago, the NAS updated last week. */
export function seedDemoHistory(db: Db): void {
  const site = db.select().from(s.sites).get();
  if (!site) return;
  const nas = deviceId(db, site.id, 'nas-01');
  const nasFirmware = nas ? db.select().from(s.devices).where(eq(s.devices.id, nas)).get()?.firmware : null;
  // The NAS ran the previous release until last week.
  if (nas && nasFirmware) past(db, daysAgo(31), (m) => m.update('device', nas, { firmware: '7.2.1-69057' }));
  db.update(s.auditEvents)
    .set({ ts: daysAgo(31) })
    .run();

  const garage = db
    .select({ id: s.rooms.id })
    .from(s.rooms)
    .where(and(eq(s.rooms.siteId, site.id), eq(s.rooms.name, 'Garage')))
    .get();
  past(db, daysAgo(14), (m) => {
    const cam = m.create<{ id: string }>('device', {
      siteId: site.id,
      name: 'cam-backyard',
      type: 'camera',
      status: 'active',
      roomId: garage?.id ?? null,
      vendor: 'Reolink',
      model: 'RLC-810A',
      hostname: 'cam-backyard',
      powerMaxW: 6.5,
      poeClass: 3,
      poeDrawW: 6.5,
      tags: ['camera'],
      notes: 'Covers the back gate. Added two weeks after the rest.',
    });
    m.create('interface', {
      deviceId: cam.id,
      name: 'eth0',
      speedMbps: 100,
      poeCapable: true,
      poeStandard: 'af',
    });
  });
  if (nas && nasFirmware) past(db, daysAgo(5), (m) => m.update('device', nas, { firmware: nasFirmware }));
}

/**
 * An open branch for the Garage cameras project (bring the planned garage AP online and add a
 * side camera), and templates for a camera and the VLAN set. Needs the app's branch store, so it
 * runs after the app is built.
 */
export function seedDemoBranch(main: Db, store: BranchStore): void {
  const site = main.select().from(s.sites).get();
  if (!site) return;
  const project = main.select().from(s.projects).where(eq(s.projects.name, 'Garage cameras')).get();
  const camId = deviceId(main, site.id, 'cam-driveway');
  mutate(main, { actor: SEED_ACTOR }, (m) => {
    if (camId)
      m.create('template', {
        kind: 'device',
        name: 'Reolink RLC-810A camera',
        description: 'PoE camera on the Cameras VLAN',
        data: capture(m, 'device', camId),
      });
    m.create('template', {
      kind: 'vlan_set',
      name: 'Home VLAN starter',
      description: 'The demo VLAN layout with its policy matrix',
      data: capture(m, 'vlan_set', site.id),
    });
  });

  const branch = mutate(main, { actor: SEED_ACTOR }, (m) =>
    m.create<{ id: string }>('plan_branch', {
      siteId: site.id,
      name: 'Garage cameras rollout',
      description: 'Bring the garage AP online and add a side camera',
      createdBy: 'Seed data',
      status: 'open',
    }),
  );
  store.createFiles(branch.id);
  if (project)
    mutate(main, { actor: SEED_ACTOR }, (m) => m.update('project', project.id, { branchId: branch.id }));
  const bdb = store.openBranch(branch.id);
  if (!bdb) return;
  mutate(bdb, { actor: SEED_ACTOR, branchId: branch.id }, (m) => {
    const ap = deviceId(bdb, site.id, 'ap-garage');
    if (ap) m.update('device', ap, { status: 'active' });
    const garage = bdb
      .select({ id: s.rooms.id })
      .from(s.rooms)
      .where(and(eq(s.rooms.siteId, site.id), eq(s.rooms.name, 'Garage')))
      .get();
    const cam = m.create<{ id: string }>('device', {
      siteId: site.id,
      name: 'cam-garage-side',
      type: 'camera',
      status: 'planned',
      roomId: garage?.id ?? null,
      vendor: 'Reolink',
      model: 'RLC-810A',
      powerMaxW: 6.5,
      poeClass: 3,
      poeDrawW: 6.5,
      tags: ['camera'],
    });
    m.create('interface', {
      deviceId: cam.id,
      name: 'eth0',
      speedMbps: 100,
      poeCapable: true,
      poeStandard: 'af',
    });
  });
}
