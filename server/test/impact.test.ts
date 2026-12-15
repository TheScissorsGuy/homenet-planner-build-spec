import { describe, expect, it } from 'vitest';
import {
  computeDecommissionImpact,
  computeMoveImpact,
  rangesOverlap,
  uRange,
  type ImpactInput,
} from '../src/modules/devices/impact.js';

const base = (): ImpactInput => ({
  device: { id: 'd1', name: 'nas', roomId: 'closet', rackId: 'r1', rackU: 4, rackUnits: 2 },
  roomNames: { closet: 'Closet', office: 'Office' },
  connections: [
    {
      linkId: 'l1',
      label: 'P-1',
      localPort: 'eth0',
      remoteDeviceId: 'sw',
      remoteDeviceName: 'sw-core',
      remotePort: 'ether3',
      remoteRoomId: 'closet',
    },
  ],
  ips: [{ id: 'ip1', address: '10.0.30.20', kind: 'static' }],
  services: [{ id: 's1', name: 'DSM', kind: 'os' }],
  dependents: [{ id: 's9', name: 'Jellyfin', dependsOnName: 'DSM' }],
  outlets: [{ id: 'o1', label: 'UPS-5', roomId: 'closet' }],
  iotChildren: [],
  rackName: 'Closet rack',
});

describe('rack math', () => {
  it('computes inclusive U ranges', () => {
    expect(uRange(4, 2)).toEqual([4, 5]);
    expect(uRange(4, 0)).toEqual([4, 4]);
  });
  it('detects overlap', () => {
    expect(rangesOverlap([4, 5], [5, 6])).toBe(true);
    expect(rangesOverlap([4, 5], [6, 7])).toBe(false);
  });
});

describe('computeMoveImpact', () => {
  const rack = { name: 'Closet rack', uHeight: 12, roomId: 'closet' };

  it('blocks a move that overlaps another device', () => {
    const r = computeMoveImpact(base(), {
      roomId: null,
      rackId: 'r1',
      rackU: 9,
      rack,
      rackOccupants: [{ id: 'fw', name: 'fw-01', rackU: 10, rackUnits: 1 }],
    });
    expect(r.blocking).toBe(true);
    expect(r.items[0]).toMatchObject({ kind: 'rack', severity: 'error', entityId: 'fw' });
    expect(r.items[0]!.message).toContain('U9–U10 overlaps fw-01 at U10');
  });

  it('blocks a move that runs off the top of the rack', () => {
    const r = computeMoveImpact(base(), { roomId: null, rackId: 'r1', rackU: 12, rack, rackOccupants: [] });
    expect(r.blocking).toBe(true);
    expect(r.items[0]!.message).toMatch(/doesn't fit/);
  });

  it('ignores the device itself when checking occupancy', () => {
    const r = computeMoveImpact(base(), {
      roomId: null,
      rackId: 'r1',
      rackU: 5,
      rack,
      rackOccupants: [{ id: 'd1', name: 'nas', rackU: 4, rackUnits: 2 }],
    });
    expect(r.blocking).toBe(false);
  });

  it('warns about cables and outlets when changing rooms', () => {
    const r = computeMoveImpact(base(), { roomId: 'office', rackId: null, rackU: null });
    const kinds = r.items.map((i) => i.kind);
    expect(kinds).toContain('link');
    expect(kinds).toContain('outlet');
    expect(r.items.find((i) => i.kind === 'rack')?.message).toMatch(/Comes out of Closet rack/);
    expect(r.blocking).toBe(false);
  });

  it('reports no change when the location is the same', () => {
    const r = computeMoveImpact(base(), {
      roomId: 'closet',
      rackId: 'r1',
      rackU: 4,
      rack,
      rackOccupants: [],
    });
    expect(r.items.map((i) => i.message)).toContain('The location is unchanged.');
  });
});

describe('computeDecommissionImpact', () => {
  it('lists everything affected, most severe first, and never blocks', () => {
    const r = computeDecommissionImpact(base());
    expect(r.blocking).toBe(false);
    expect(r.items[0]).toMatchObject({ severity: 'error', kind: 'dependent_service' });
    const kinds = new Set(r.items.map((i) => i.kind));
    for (const k of ['link', 'ip', 'service', 'outlet', 'rack']) expect(kinds).toContain(k);
    expect(r.items.find((i) => i.kind === 'rack')!.message).toBe('Frees U4–U5 in Closet rack.');
  });

  it('says so when nothing depends on the device', () => {
    const r = computeDecommissionImpact({
      ...base(),
      device: { id: 'x', name: 'x', roomId: null, rackId: null, rackU: null, rackUnits: null },
      connections: [],
      ips: [],
      services: [],
      dependents: [],
      outlets: [],
    });
    expect(r.items).toEqual([
      { kind: 'info', severity: 'info', message: 'Nothing else depends on this device.' },
    ]);
  });
});
