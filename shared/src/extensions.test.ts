import { describe, expect, it } from 'vitest';
import {
  allowedHostsOf,
  roundCoord,
  compareSemver,
  settingsDefaults,
  validateSettings,
  zExtensionManifest,
  zUiMessage,
  type ExtensionManifestInput,
} from './extensions.js';

const base: ExtensionManifestInput = {
  manifestVersion: 1,
  id: 'acme.vlan-widget',
  name: 'VLAN widget',
  version: '1.0.0',
};
const issues = (m: unknown) => {
  const r = zExtensionManifest.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('extension manifest', () => {
  it('accepts a minimal manifest and fills defaults', () => {
    const m = zExtensionManifest.parse(base);
    expect(m.permissions).toEqual([]);
    expect(m.contributes.widgets).toEqual([]);
    expect(m.contributes.eventHooks).toBe(false);
    expect(m.minAppVersion).toBe('0.1.0');
  });

  it('rejects bad ids, versions and paths', () => {
    expect(issues({ ...base, id: 'NoDots' }).join()).toMatch(/^id:/);
    expect(issues({ ...base, version: '1.0' }).join()).toMatch(/version/);
    expect(issues({ ...base, backend: '../escape.js' }).join()).toMatch(/backend/);
    expect(issues({ ...base, backend: '/abs.js' }).join()).toMatch(/backend/);
    expect(
      issues({ ...base, contributes: { widgets: [{ id: 'w', title: 'W', entry: 'ui/w.js' }] } }).join(),
    ).toMatch(/html/);
  });

  it('requires a backend and plan:read where contributions need them', () => {
    const rule = { contributes: { lintRules: [{ id: 'r', title: 'Rule' }] } };
    expect(issues({ ...base, ...rule }).join(' ')).toMatch(/backend.*plan:read|need a backend/);
    expect(issues({ ...base, ...rule, backend: 'backend.js', permissions: ['plan:read'] })).toEqual([]);
  });

  it('ties the network permission to a list setting of URLs', () => {
    expect(issues({ ...base, permissions: ['network'] }).join()).toMatch(/networkSetting/);
    const ok = {
      ...base,
      permissions: ['network'],
      networkSetting: 'urls',
      settings: { properties: { urls: { type: 'array', title: 'URLs', items: { type: 'string' } } } },
    };
    expect(issues(ok)).toEqual([]);
    const m = zExtensionManifest.parse(ok);
    expect(
      allowedHostsOf(m, {
        urls: ['Router X | https://Shop.Example.com/p/1', 'http://10.0.0.5:8080/x', 'not a url'],
      }),
    ).toEqual(['10.0.0.5', 'shop.example.com']);
  });

  it('takes credentials only with network and a text setting naming the variable', () => {
    const net = {
      ...base,
      permissions: ['network'],
      networkSetting: 'urls',
      settings: {
        properties: {
          urls: { type: 'array', title: 'URLs', items: { type: 'string' } },
          keyEnv: { type: 'string', title: 'Key variable' },
        },
      },
      credentials: [{ id: 'api', label: 'API key', envSetting: 'keyEnv', header: 'X-Api-Key' }],
    };
    expect(issues(net)).toEqual([]);
    expect(zExtensionManifest.parse(net).credentials[0]?.prefix).toBe('');
    expect(issues({ ...net, credentials: [{ ...net.credentials[0], envSetting: 'urls' }] }).join()).toMatch(
      /environment variable/,
    );
    expect(issues({ ...net, credentials: [{ ...net.credentials[0], header: 'Cookie' }] }).length).toBe(1);
    expect(issues({ ...net, permissions: [], networkSetting: undefined }).join()).toMatch(/network/);
    // Its setting takes only a HOMENET_EXT_ variable's name, so a pasted key is refused.
    const schema = zExtensionManifest.parse(net).settings;
    expect(validateSettings(schema, { keyEnv: ' HOMENET_EXT_MY_KEY ' }, ['keyEnv']).values.keyEnv).toBe(
      'HOMENET_EXT_MY_KEY',
    );
    for (const bad of ['AIzaSyA1b2C3d4E5f6', 'SESSION_SECRET', 'homenet_ext_x'])
      expect(validateSettings(schema, { keyEnv: bad }, ['keyEnv']).errors[0]?.key).toBe('keyEnv');
    expect(validateSettings(schema, { keyEnv: '' }, ['keyEnv']).errors).toEqual([]);
  });

  it('rejects duplicate contribution ids and a command that does both', () => {
    expect(
      issues({
        ...base,
        contributes: {
          pages: [
            { id: 'p', workspace: 'network', label: 'A', entry: 'a.html' },
            { id: 'p', workspace: 'network', label: 'B', entry: 'b.html' },
          ],
        },
      }).join(),
    ).toMatch(/unique/);
    expect(
      issues({
        ...base,
        backend: 'b.js',
        contributes: { commands: [{ id: 'c', label: 'C', navigate: '/x', handler: true }] },
      }).join(),
    ).toMatch(/either/);
  });
});

describe('extension settings', () => {
  const schema = zExtensionManifest.parse({
    ...base,
    settings: {
      properties: {
        label: { type: 'string', title: 'Label', default: 'hi' },
        mode: { type: 'string', title: 'Mode', enum: ['a', 'b'] },
        every: { type: 'integer', title: 'Every', minimum: 5, default: 60 },
        on: { type: 'boolean', title: 'On' },
        urls: { type: 'array', title: 'URLs', items: { type: 'string' } },
      },
    },
  }).settings;

  it('fills defaults for every key', () => {
    expect(settingsDefaults(schema)).toEqual({ label: 'hi', mode: '', every: 60, on: false, urls: [] });
  });

  it('validates, coerces and drops unknown keys', () => {
    const r = validateSettings(schema, { every: '10', urls: 'a\n\n b ', extra: 1, mode: 'b' });
    expect(r.errors).toEqual([]);
    expect(r.values).toMatchObject({ every: 10, urls: ['a', 'b'], mode: 'b' });
    expect(r.values).not.toHaveProperty('extra');
    const bad = validateSettings(schema, { every: 2.5, mode: 'c', on: 'yes' });
    expect(bad.errors.map((e) => e.key).sort()).toEqual(['every', 'mode', 'on']);
  });

  it('refuses values that look like secrets', () => {
    const r = validateSettings(schema, {
      label: 'password: hunter2',
      urls: ['https://x.test', 'api key: 123'],
    });
    expect(r.errors.map((e) => e.key)).toEqual(['label', 'urls']);
    expect(r.values.label).toBe('hi');
  });
});

describe('compareSemver', () => {
  it('orders versions and pre-releases', () => {
    expect(compareSemver('1.2.0', '1.10.0')).toBe(-1);
    expect(compareSemver('2.0.0', '2.0.0')).toBe(0);
    expect(compareSemver('1.0.0-beta', '1.0.0')).toBe(-1);
    expect(compareSemver('1.0.1', '1.0.0-rc.1')).toBe(1);
  });
});

describe('UI bridge messages', () => {
  it('accepts known calls and rejects the rest', () => {
    expect(zUiMessage.safeParse({ homenet: 1, type: 'call', id: 9, method: 'location.get' }).success).toBe(
      true,
    );
    expect(roundCoord(39.123456)).toBe(39.123);
    expect(roundCoord(-104.98765)).toBe(-104.988);
    expect(zUiMessage.safeParse({ homenet: 1, type: 'call', id: 1, method: 'plan.snapshot' }).success).toBe(
      true,
    );
    expect(zUiMessage.safeParse({ homenet: 1, type: 'call', id: 1, method: 'fetch' }).success).toBe(false);
    expect(zUiMessage.safeParse({ type: 'ready' }).success).toBe(false);
  });
});
