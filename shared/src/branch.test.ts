import { describe, expect, it } from 'vitest';
import {
  changedFields,
  entityTypeLabel,
  mergeOrder,
  mergePatch,
  migrationMarkdown,
  planMigration,
  sameValue,
  threeWay,
  type BranchChange,
} from './branch.js';

describe('sameValue / changedFields', () => {
  it('compares JSON values deeply', () => {
    expect(sameValue([1, { a: 2 }], [1, { a: 2 }])).toBe(true);
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    expect(sameValue(null, undefined)).toBe(true);
    expect(sameValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });
  it('ignores timestamps', () => {
    expect(changedFields({ a: 1, updatedAt: 'x' }, { a: 1, updatedAt: 'y' })).toEqual([]);
    expect(changedFields({ a: 1, b: [1] }, { a: 2, b: [1] })).toEqual(['a']);
  });
});

describe('threeWay', () => {
  const base = { id: 'd', name: 'nas', roomId: 'r1', notes: null };
  it('sees a branch-only edit with no conflict', () => {
    const t = threeWay(base, { ...base, roomId: 'r2' }, base);
    expect(t.branch).toEqual({ op: 'update', keys: ['roomId'] });
    expect(t.main).toBeNull();
    expect(t.conflict).toBeNull();
  });
  it('lets both sides edit different fields', () => {
    const t = threeWay(base, { ...base, roomId: 'r2' }, { ...base, notes: 'x' });
    expect(t.conflict).toBeNull();
  });
  it('flags the same field set to different values', () => {
    const t = threeWay(base, { ...base, roomId: 'r2' }, { ...base, roomId: 'r3' });
    expect(t.conflict).toEqual({ kind: 'both-edited', keys: ['roomId'] });
  });
  it('agrees when both set the same value', () => {
    expect(threeWay(base, { ...base, roomId: 'r2' }, { ...base, roomId: 'r2' }).conflict).toBeNull();
  });
  it('flags edit vs delete both ways', () => {
    expect(threeWay(base, { ...base, name: 'x' }, null).conflict?.kind).toBe('edited-here-deleted-on-main');
    expect(threeWay(base, null, { ...base, name: 'x' }).conflict?.kind).toBe('deleted-here-edited-on-main');
    expect(threeWay(base, null, null).conflict).toBeNull();
  });
  it('sees creates and deletes', () => {
    expect(threeWay(null, base, null).branch?.op).toBe('create');
    expect(threeWay(base, null, base).branch).toEqual({ op: 'delete', keys: [] });
    expect(threeWay(null, null, base).branch).toBeNull();
  });
});

describe('mergePatch', () => {
  const base = { a: 1, b: 1, c: 1 };
  it('takes branch-only fields and skips contested ones unless resolved to the branch', () => {
    const branch = { a: 2, b: 2, c: 1 };
    const main = { a: 1, b: 3, c: 5 };
    expect(mergePatch(base, branch, main)).toEqual({ a: 2 });
    expect(mergePatch(base, branch, main, 'branch')).toEqual({ a: 2, b: 2 });
  });
});

describe('mergeOrder', () => {
  it('puts parents first and tolerates self references and cycles', () => {
    const order = mergeOrder([
      { name: 'links', dependsOn: ['interfaces'] },
      { name: 'interfaces', dependsOn: ['devices'] },
      { name: 'devices', dependsOn: ['sites', 'rooms'] },
      { name: 'rooms', dependsOn: ['sites', 'floors'] },
      { name: 'floors', dependsOn: ['sites'] },
      { name: 'sites', dependsOn: [] },
      { name: 'services', dependsOn: ['services', 'devices'] },
      { name: 'x', dependsOn: ['y'] },
      { name: 'y', dependsOn: ['x'] },
    ]);
    const at = (n: string) => order.indexOf(n);
    expect(order).toHaveLength(9);
    expect(at('sites')).toBeLessThan(at('floors'));
    expect(at('floors')).toBeLessThan(at('rooms'));
    expect(at('rooms')).toBeLessThan(at('devices'));
    expect(at('devices')).toBeLessThan(at('interfaces'));
    expect(at('interfaces')).toBeLessThan(at('links'));
    expect(at('devices')).toBeLessThan(at('services'));
  });
});

describe('planMigration', () => {
  const ch = (
    c: Partial<BranchChange> & Pick<BranchChange, 'entityType' | 'op' | 'key' | 'label'>,
  ): BranchChange => ({
    ref: `${c.entityType}:${c.key}`,
    table: c.entityType,
    typeLabel: entityTypeLabel(c.entityType),
    siteId: 's',
    keys: [],
    base: null,
    branch: null,
    main: null,
    conflict: null,
    ...c,
  });
  const changes: BranchChange[] = [
    ch({
      entityType: 'ip_assignment',
      op: 'create',
      key: 'ip1',
      label: '10.0.50.10',
      branch: { id: 'ip1', subnetId: 'sub', deviceId: 'cam' },
    }),
    ch({ entityType: 'device', op: 'create', key: 'cam', label: 'cam-garage', branch: { id: 'cam' } }),
    ch({
      entityType: 'subnet',
      op: 'create',
      key: 'sub',
      label: '10.0.50.0/24',
      branch: { id: 'sub', vlanId: 'v50' },
    }),
    ch({ entityType: 'vlan', op: 'create', key: 'v50', label: '50 Cameras', branch: { id: 'v50' } }),
    ch({
      entityType: 'interface',
      op: 'update',
      key: 'p1',
      label: 'sw-poe port 3',
      keys: ['taggedVlanIds'],
      base: { taggedVlanIds: [] },
      branch: { taggedVlanIds: ['v50'] },
    }),
    ch({
      entityType: 'device',
      op: 'update',
      key: 'nas',
      label: 'nas-01',
      keys: ['rackId'],
      base: { rackId: null },
      branch: { rackId: 'r1' },
    }),
    ch({ entityType: 'device', op: 'delete', key: 'old', label: 'old-cam', base: { id: 'old' } }),
    ch({
      entityType: 'interface',
      op: 'delete',
      key: 'oldp',
      label: 'old-cam eth0',
      base: { id: 'oldp', deviceId: 'old' },
    }),
  ];
  const steps = planMigration(changes);
  const idx = (title: string) => steps.findIndex((s) => s.title === title);

  it('orders VLAN → subnet → device → port → address, removals last', () => {
    expect(steps.map((s) => s.title)).toEqual([
      'Create VLAN 50 Cameras',
      'Create subnet 10.0.50.0/24',
      'Create device cam-garage',
      'Move device nas-01',
      'Retag interface sw-poe port 3',
      'Create IP assignment 10.0.50.10',
      'Remove interface old-cam eth0',
      'Remove device old-cam',
    ]);
  });
  it('records dependencies on created rows', () => {
    const ip = steps[idx('Create IP assignment 10.0.50.10')]!;
    expect(ip.after.sort()).toEqual(
      [steps[idx('Create subnet 10.0.50.0/24')]!.id, steps[idx('Create device cam-garage')]!.id].sort(),
    );
    expect(steps[idx('Retag interface sw-poe port 3')]!.after).toEqual([steps[0]!.id]);
    expect(steps[idx('Remove device old-cam')]!.after).toEqual([
      steps[idx('Remove interface old-cam eth0')]!.id,
    ]);
  });
  it('writes rollback steps', () => {
    expect(steps[0]!.rollback).toBe('Remove VLAN 50 Cameras');
    expect(steps[idx('Move device nas-01')]!.rollback).toBe('Set back rackId to empty');
    expect(steps[idx('Move device nas-01')]!.detail).toBe('rackId: empty → r1');
    expect(steps.at(-1)!.rollback).toBe('Recreate device old-cam as it was');
  });
  it('renders a Markdown checklist', () => {
    const md = migrationMarkdown('Cameras VLAN', steps);
    expect(md).toContain('# Migration plan: Cameras VLAN');
    expect(md).toContain('## VLANs');
    expect(md).toContain('- [ ] **6. Create IP assignment 10.0.50.10** _(after #2, #3)_');
    expect(md).toContain('  - Rollback: Remove VLAN 50 Cameras');
  });
});

describe('entityTypeLabel', () => {
  it('spells out acronyms and keeps the rest lower case', () => {
    expect(entityTypeLabel('dhcp_range')).toBe('DHCP range');
    expect(entityTypeLabel('ip_assignment')).toBe('IP assignment');
    expect(entityTypeLabel('rack_item')).toBe('rack item');
    expect(entityTypeLabel('vlan')).toBe('VLAN');
  });
});
