import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { addonEnv, SUPERVISOR_IP } from '../src/addon.js';
import { ingressPathOf } from '../src/core/ingress.js';
import * as s from '../src/db/schema/index.js';
import { testApp } from './helpers.js';

const PROXY = '10.9.9.2';
const PATH = '/api/hassio_ingress/AbC123_-x';
const HA = {
  'x-ingress-path': PATH,
  'x-remote-user-id': 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  'x-remote-user-name': 'sam',
  'x-remote-user-display-name': 'Sam',
};

function staticDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-static-'));
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><head><base href="/" /></head><body></body></html>',
  );
  return dir;
}

describe('ingress path', () => {
  it('is only believed from the proxy, and only in the Supervisor’s format', () => {
    expect(ingressPathOf(PROXY, PATH, PROXY)).toBe(PATH);
    expect(ingressPathOf(`::ffff:${PROXY}`, PATH, PROXY)).toBe(PATH);
    expect(ingressPathOf('10.0.0.7', PATH, PROXY)).toBeNull();
    expect(ingressPathOf(PROXY, PATH, null)).toBeNull();
    expect(ingressPathOf(PROXY, '/elsewhere', PROXY)).toBeNull();
    expect(ingressPathOf(PROXY, '/api/hassio_ingress/x"><script>', PROXY)).toBeNull();
  });
});

describe('add-on options', () => {
  it('become the environment the server reads; empty ones keep the defaults', () => {
    expect(
      addonEnv({
        seed_demo: false,
        log_level: 'warn',
        ha_users_role: 'editor',
        public_url: ' http://ha.lan:8080 ',
        upload_max_mb: 50,
      }),
    ).toEqual({
      INGRESS_PROXY: SUPERVISOR_IP,
      SEED_DEMO: 'false',
      LOG_LEVEL: 'warn',
      HA_USERS_ROLE: 'editor',
      PUBLIC_URL: 'http://ha.lan:8080',
      UPLOAD_MAX_MB: '50',
    });
    expect(addonEnv({ public_url: '', backup_passphrase: '' })).toEqual({ INGRESS_PROXY: SUPERVISOR_IP });
  });
});

describe('Home Assistant sidebar (ingress)', () => {
  it('serves the page under the ingress path, and only for the proxy', async () => {
    const { app } = await testApp({ ingressProxy: PROXY, staticDir: staticDir() });
    const via = await app.inject({ url: '/inventory/devices', remoteAddress: PROXY, headers: HA });
    expect(via.body).toContain(`<base href="${PATH}/" />`);
    const direct = await app.inject({ url: '/inventory/devices', remoteAddress: '10.0.0.7', headers: HA });
    expect(direct.body).toContain('<base href="/" />');
  });

  it("signs the HA user in, creating a linked user once, and never from anyone else's headers", async () => {
    const { app } = await testApp({ ingressProxy: PROXY });
    const me = (await app.inject({ url: '/api/v1/auth/me', remoteAddress: PROXY, headers: HA })).json();
    expect(me.user).toMatchObject({
      username: `ha:${HA['x-remote-user-id']}`,
      displayName: 'Sam',
      role: 'owner',
    });
    expect(me.homeAssistant).toBe(true);
    expect(me.needsSetup).toBe(false);

    const again = (
      await app.inject({
        url: '/api/v1/auth/me',
        remoteAddress: PROXY,
        headers: { ...HA, 'x-remote-user-display-name': 'Sam Lee' },
      })
    ).json();
    expect(again.user.id).toBe(me.user.id);
    expect(again.user.displayName).toBe('Sam Lee');

    const spoofed = (
      await app.inject({ url: '/api/v1/auth/me', remoteAddress: '10.0.0.7', headers: HA })
    ).json();
    expect(spoofed.user).toBeNull();
    expect(spoofed.homeAssistant).toBe(false);
  });

  it('uses the configured role for new HA users and refuses a disabled one', async () => {
    const { app, db } = await testApp({ ingressProxy: PROXY, haUsersRole: 'viewer' });
    const me = (await app.inject({ url: '/api/v1/auth/me', remoteAddress: PROXY, headers: HA })).json();
    expect(me.user.role).toBe('viewer');
    const write = await app.inject({
      method: 'POST',
      url: '/api/v1/sites',
      remoteAddress: PROXY,
      headers: { ...HA, 'x-homenet-client': '1' },
      payload: { name: 'Cabin' },
    });
    expect(write.statusCode).toBe(403);

    // An owner disables Sam on the Users page: Home Assistant can't sign them in any more.
    db.update(s.users).set({ disabled: true }).where(eq(s.users.id, me.user.id)).run();
    const after = (await app.inject({ url: '/api/v1/auth/me', remoteAddress: PROXY, headers: HA })).json();
    expect(after.user).toBeNull();
  });

  it('needs the app’s own header for writes, since the Origin is Home Assistant’s', async () => {
    const { app } = await testApp({ ingressProxy: PROXY });
    const post = (extra: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/sites',
        remoteAddress: PROXY,
        headers: { ...HA, origin: 'https://ha.example', ...extra },
        payload: { name: 'Cabin' },
      });
    expect((await post({})).statusCode).toBe(403);
    expect((await post({ 'x-homenet-client': '1' })).statusCode).toBe(201);
  });

  it('keeps first-run setup for the sidebar when running as an add-on', async () => {
    const { app } = await testApp({ ingressProxy: PROXY });
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      remoteAddress: '10.0.0.7',
      headers: { 'x-homenet-client': '1' },
      payload: { username: 'mallory', password: 'correct horse battery' },
    });
    expect(setup.statusCode).toBe(409);
    expect(setup.json().error.message).toMatch(/sidebar/);
  });
});
