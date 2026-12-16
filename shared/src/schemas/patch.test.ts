import { describe, expect, it } from 'vitest';
import * as schemas from '../index.js';
import { z } from 'zod';

describe('PATCH schemas', () => {
  const updates = Object.entries(schemas).filter(
    ([name, s]) => /^z\w+Update$/.test(name) && s instanceof z.ZodType,
  ) as Array<[string, z.ZodType]>;

  it('finds the update schemas', () => {
    expect(updates.length).toBeGreaterThan(15);
  });

  // Regression: Zod 4's .partial() keeps defaults, so an omitted key overwrote stored values.
  it.each(updates)('%s leaves omitted keys out', (_, schema) => {
    expect(schema.parse({})).toEqual({});
  });

  it('still validates the keys that are sent', () => {
    expect(schemas.zBomLineUpdate.parse({ status: 'received' })).toEqual({ status: 'received' });
    expect(() => schemas.zBomLineUpdate.parse({ qty: 0 })).toThrow();
  });
});
