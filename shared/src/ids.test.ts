import { describe, expect, it } from 'vitest';
import { uuidv7 } from './ids.js';
import { hasRole } from './enums.js';

describe('uuidv7', () => {
  it('produces RFC 9562 v7 UUIDs', () => {
    expect(uuidv7()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it('is strictly increasing even within the same millisecond', () => {
    const t = Date.now() + 1000;
    const ids = Array.from({ length: 5000 }, () => uuidv7(t));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('never goes backwards when the clock does', () => {
    const a = uuidv7(Date.now() + 5000);
    const b = uuidv7(Date.now());
    expect(b > a).toBe(true);
  });
});

describe('hasRole', () => {
  it('orders viewer < editor < owner', () => {
    expect(hasRole('owner', 'editor')).toBe(true);
    expect(hasRole('editor', 'editor')).toBe(true);
    expect(hasRole('viewer', 'editor')).toBe(false);
    expect(hasRole(null, 'viewer')).toBe(false);
  });
});
