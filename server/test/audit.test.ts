import { describe, expect, it } from 'vitest';
import { changedKeys, summarize } from '../src/core/audit.js';
import { toFtsQuery } from '../src/core/search.js';

describe('changedKeys', () => {
  it('lists changed fields, ignoring timestamps', () => {
    expect(changedKeys({ a: 1, b: 'x', updatedAt: '1' }, { a: 2, b: 'x', updatedAt: '2' })).toEqual(['a']);
  });
  it('compares JSON values structurally and treats null/undefined alike', () => {
    expect(changedKeys({ tags: ['a'], n: null }, { tags: ['a'], n: undefined })).toEqual([]);
    expect(changedKeys({ tags: ['a'] }, { tags: ['a', 'b'] })).toEqual(['tags']);
  });
  it('handles create and delete', () => {
    expect(changedKeys(null, { a: 1, b: 2 })).toEqual(['a', 'b']);
    expect(changedKeys({ a: 1 }, null)).toEqual(['a']);
  });
});

describe('summarize', () => {
  it('writes a readable summary', () => {
    expect(summarize('create', 'sw-core', 'device', [])).toBe('Created device "sw-core"');
    expect(summarize('update', 'x', 'ip_assignment', ['a', 'b', 'c', 'd', 'e', 'f'])).toBe(
      'Updated ip assignment "x": a, b, c, d +2 more',
    );
  });
});

describe('toFtsQuery', () => {
  it('quotes and prefix-matches each token so user input cannot inject FTS operators', () => {
    expect(toFtsQuery('sw core')).toBe('"sw"* "core"*');
    expect(toFtsQuery('a"b OR -c')).toBe('"ab"* "OR"* "-c"*');
    expect(toFtsQuery('   ')).toBeNull();
  });
});
