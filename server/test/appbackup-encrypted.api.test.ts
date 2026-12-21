import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decryptBackup } from '../src/core/backup-crypto.js';
import { unzip } from '../src/core/zip.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { memDb, testApp } from './helpers.js';

const PASS = 'a long backup passphrase';

describe('encrypted app backups', () => {
  let app: FastifyInstance;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-bke-'));
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: payload === undefined ? {} : { 'content-type': 'application/json' },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });

  beforeAll(async () => {
    const db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true, backupPassphrase: PASS }, db));
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('says the passphrase is set without showing it', async () => {
    const res = await call('GET', '/app-backups/settings');
    expect(res.json()).toMatchObject({ passphraseSet: true, encrypt: false });
    expect(res.body).not.toContain(PASS);
  });

  it('writes an encrypted file that passes the restore test and downloads encrypted', async () => {
    expect((await call('PUT', '/app-backups/settings', { dir, encrypt: true })).statusCode).toBe(200);
    const b = (await call('POST', '/app-backups')).json();
    expect(b).toMatchObject({ status: 'ok', encrypted: true });
    expect(b.file.endsWith('.zip.enc')).toBe(true);
    const raw = fs.readFileSync(b.file);
    expect(raw.subarray(0, 8).toString()).toBe('HNBACKUP');
    expect(raw.includes(Buffer.from('SQLite format 3'))).toBe(false);
    const names = unzip(decryptBackup(raw, PASS)).map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining(['homenet.db', 'manifest.json']));

    const t = (await call('POST', `/app-backups/${b.id}/test`)).json();
    expect(t.test).toMatchObject({ ok: true, integrity: 'ok', migrationsOk: true });

    const dl = await call('GET', `/app-backups/${b.id}/download`);
    expect(dl.headers['content-type']).toBe('application/octet-stream');
    expect(dl.rawPayload.equals(raw)).toBe(true);
  });

  it('decrypts with the CLI for a real restore', async () => {
    const enc = fs.readdirSync(dir).find((f) => f.endsWith('.enc'))!;
    const out = path.join(dir, 'restore.zip');
    const cli = path.resolve(__dirname, '../src/decrypt-backup.ts');
    const run = (pass: string) =>
      execFileSync(process.execPath, ['--import', 'tsx', cli, path.join(dir, enc), out], {
        cwd: path.resolve(__dirname, '..'), // where tsx resolves from
        env: { ...process.env, BACKUP_PASSPHRASE: pass },
        stdio: 'pipe',
      });
    expect(() => run('nope')).toThrow(/Wrong passphrase/);
    expect(fs.existsSync(out)).toBe(false);
    run(PASS);
    expect(unzip(fs.readFileSync(out)).some((e) => e.name === 'homenet.db')).toBe(true);
    expect(() => run(PASS)).toThrow(/already exists/);
  });
});

describe('encryption without a passphrase', () => {
  it('refuses to turn on', async () => {
    const db = memDb();
    seedDemo(db);
    const { app } = await testApp({ authDisabled: true }, db);
    await app.ready();
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/app-backups/settings',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ encrypt: true }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().passphraseSet).toBeUndefined();
    await app.close();
  });
});
