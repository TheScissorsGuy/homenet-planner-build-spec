import { sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import * as s from '../src/db/schema/index.js';
import { mutate, type Actor } from '../src/core/mutate.js';
import { bus } from '../src/core/bus.js';
import { memDb } from './helpers.js';

const actor: Actor = { id: 'u1', name: 'Tester', role: 'owner' };

function setup() {
  const db = memDb();
  const site = mutate(db, { actor }, (m) => m.create<{ id: string }>('site', { name: 'Home' }));
  return { db, siteId: site.id };
}

const audit = (db: ReturnType<typeof memDb>) => db.select().from(s.auditEvents).all();
const searchRows = (db: ReturnType<typeof memDb>, q: string) =>
  db.all<{ entity_id: string }>(sql`SELECT entity_id FROM search_index WHERE search_index MATCH ${q}`);

describe('mutate()', () => {
  it('records create/update/delete with before/after and changed keys', () => {
    const { db, siteId } = setup();
    const dev = mutate(db, { actor }, (m) =>
      m.create<{ id: string }>('device', { siteId, name: 'sw-core', type: 'switch' }),
    );
    mutate(db, { actor }, (m) => m.update('device', dev.id, { name: 'sw-core-01', vendor: 'MikroTik' }));
    mutate(db, { actor }, (m) => m.delete('device', dev.id));

    const events = audit(db).filter((e) => e.entityType === 'device');
    expect(events.map((e) => e.op)).toEqual(['create', 'update', 'delete']);
    const upd = events[1]!;
    expect(upd.changedKeys).toEqual(['name', 'vendor']);
    expect(upd.before?.name).toBe('sw-core');
    expect(upd.after?.name).toBe('sw-core-01');
    expect(upd.actorName).toBe('Tester');
    expect(upd.siteId).toBe(siteId);
    expect(events[2]!.after).toBeNull();
  });

  it('does not audit no-op updates', () => {
    const { db, siteId } = setup();
    const dev = mutate(db, { actor }, (m) =>
      m.create<{ id: string }>('device', { siteId, name: 'a', type: 'other' }),
    );
    const n = audit(db).length;
    mutate(db, { actor }, (m) => m.update('device', dev.id, { name: 'a' }));
    expect(audit(db).length).toBe(n);
  });

  it('rolls back rows and audit together when the callback throws', () => {
    const { db, siteId } = setup();
    const before = audit(db).length;
    expect(() =>
      mutate(db, { actor }, (m) => {
        m.create('device', { siteId, name: 'ghost', type: 'other' });
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(audit(db).length).toBe(before);
    expect(db.select().from(s.devices).all()).toHaveLength(0);
  });

  it('keeps the search index in sync', () => {
    const { db, siteId } = setup();
    const dev = mutate(db, { actor }, (m) =>
      m.create<{ id: string }>('device', { siteId, name: 'pihole', type: 'sbc', vendor: 'Raspberry' }),
    );
    expect(searchRows(db, '"raspberry"*')).toHaveLength(1);
    mutate(db, { actor }, (m) => m.update('device', dev.id, { vendor: 'Orange' }));
    expect(searchRows(db, '"raspberry"*')).toHaveLength(0);
    expect(searchRows(db, '"orange"*')).toHaveLength(1);
    mutate(db, { actor }, (m) => m.delete('device', dev.id));
    expect(searchRows(db, '"pihole"*')).toHaveLength(0);
  });

  it('publishes live events only after commit, and none on rollback', () => {
    const { db, siteId } = setup();
    const fn = vi.fn();
    const off = bus.onEntities(fn);
    try {
      expect(() =>
        mutate(db, { actor }, (m) => {
          m.create('device', { siteId, name: 'x', type: 'other' });
          throw new Error('nope');
        }),
      ).toThrow();
      expect(fn).not.toHaveBeenCalled();
      mutate(db, { actor }, (m) => m.create('device', { siteId, name: 'y', type: 'other' }));
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn.mock.calls[0]![0]).toMatchObject([{ entityType: 'device', op: 'create', siteId }]);
    } finally {
      off();
    }
  });

  it('groups one action under a single txId', () => {
    const { db, siteId } = setup();
    mutate(db, { actor }, (m) => {
      m.create('device', { siteId, name: 'a', type: 'other' });
      m.create('device', { siteId, name: 'b', type: 'other' });
    });
    const tx = audit(db)
      .filter((e) => e.entityType === 'device')
      .map((e) => e.txId);
    expect(new Set(tx).size).toBe(1);
  });

  it('audits what a delete cascades to or clears', () => {
    const { db, siteId } = setup();
    const ids = mutate(db, { actor }, (m) => {
      const room = m.create<{ id: string }>('room', {
        siteId,
        floorId: m.create<{ id: string }>('floor', { siteId, name: 'Ground' }).id,
        name: 'Office',
      });
      const dev = m.create<{ id: string }>('device', {
        siteId,
        name: 'pc',
        type: 'desktop',
        roomId: room.id,
      });
      const eth = m.create<{ id: string }>('interface', { deviceId: dev.id, name: 'eth0' });
      return { room: room.id, dev: dev.id, eth: eth.id };
    });
    mutate(db, { actor }, (m) => m.delete('room', ids.room));
    const roomDelete = audit(db).filter((e) => e.op !== 'create');
    expect(roomDelete.map((e) => `${e.op} ${e.entityType}`)).toEqual(['update device', 'delete room']);
    expect(roomDelete[0]!.after).toMatchObject({ roomId: null });
    // All in one transaction id, so the history shows one action.
    expect(new Set(roomDelete.map((e) => e.txId)).size).toBe(1);

    mutate(db, { actor }, (m) => m.delete('device', ids.dev));
    const last = audit(db).slice(-2);
    expect(last.map((e) => `${e.op} ${e.entityType}`)).toEqual(['delete interface', 'delete device']);
  });

  it('refuses writes in a read-only (timeline) context', async () => {
    const { db } = setup();
    const { runWithDb } = await import('../src/core/dbctx.js');
    expect(() =>
      runWithDb({ db, branch: '@2026-01-01', readOnly: true }, () => mutate(db, { actor }, () => 1)),
    ).toThrow(/as it was/);
  });
});
