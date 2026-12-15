import { describe, expect, it, vi } from 'vitest';
import { Registry, type RegistryEntry } from './registry.js';

interface E extends RegistryEntry {
  label: string;
}

describe('Registry', () => {
  it('lists entries by order, then registration order', () => {
    const r = new Registry<E>('t');
    r.register({ id: 'b', label: 'B' });
    r.register({ id: 'a', label: 'A', order: 10 });
    r.register({ id: 'c', label: 'C' });
    r.register({ id: 'z', label: 'Z', order: 1 });
    expect(r.list().map((e) => e.id)).toEqual(['z', 'a', 'b', 'c']);
  });

  it('rejects duplicate ids', () => {
    const r = new Registry<E>('t');
    r.register({ id: 'x', label: 'X' });
    expect(() => r.register({ id: 'x', label: 'X2' })).toThrow(/duplicate/);
  });

  it('defaults source to core and can unregister by source', () => {
    const r = new Registry<E>('t');
    r.register({ id: 'core1', label: '1' });
    r.register({ id: 'ext1', label: '2', source: 'ext.demo' });
    r.register({ id: 'ext2', label: '3', source: 'ext.demo' });
    expect(r.get('core1')?.source).toBe('core');
    r.unregisterSource('ext.demo');
    expect(r.list().map((e) => e.id)).toEqual(['core1']);
  });

  it('notifies subscribers and bumps version on change', () => {
    const r = new Registry<E>('t');
    const fn = vi.fn();
    r.subscribe(fn);
    const v0 = r.getVersion();
    const off = r.register({ id: 'a', label: 'A' });
    off();
    expect(fn).toHaveBeenCalledTimes(2);
    expect(r.getVersion()).toBe(v0 + 2);
    expect(r.list()).toEqual([]);
  });
});
