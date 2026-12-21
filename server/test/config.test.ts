import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

describe('loadConfig', () => {
  it('resolves relative STATIC_DIR and DATA_DIR to absolute paths (@fastify/static requires it)', () => {
    const c = loadConfig({ STATIC_DIR: '../app/dist', DATA_DIR: '.data' });
    expect(path.isAbsolute(c.staticDir!)).toBe(true);
    expect(path.isAbsolute(c.dataDir)).toBe(true);
  });

  it('has safe defaults: auth on, demo seed on, nothing allowed outbound', () => {
    const c = loadConfig({});
    expect(c.authDisabled).toBe(false);
    expect(c.seedDemo).toBe(true);
    expect(c.staticDir).toBeNull();
    expect(c.allowOutboundHosts).toEqual([]);
    expect(c.trustProxy).toBe(false);
  });

  it('parses TRUST_PROXY as off, on or a list of proxies', () => {
    expect(loadConfig({ TRUST_PROXY: 'false' }).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: 'true' }).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: '10.0.30.5, 172.16.0.0/12' }).trustProxy).toEqual([
      '10.0.30.5',
      '172.16.0.0/12',
    ]);
  });
});
