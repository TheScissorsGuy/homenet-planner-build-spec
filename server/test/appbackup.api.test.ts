import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemo } from '../src/db/seed/demo.js';
import { memDb, testApp } from './helpers.js';

describe('app backups', () => {
  let app: FastifyInstance;
  let dataDir = '';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-bk-'));

  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: payload === undefined ? {} : { 'content-type': 'application/json' },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });

  beforeAll(async () => {
    const db = memDb();
    seedDemo(db);
    const t = await testApp({ authDisabled: true }, db);
    app = t.app;
    dataDir = t.config.dataDir;
    fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'uploads', 'photo.txt'), 'rack photo');
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a relative folder and defaults to DATA_DIR/backups', async () => {
    expect((await call('PUT', '/app-backups/settings', { dir: 'backups' })).statusCode).toBe(400);
    const res = await call('GET', '/app-backups/settings');
    expect(res.json().effectiveDir).toBe(path.join(dataDir, 'backups'));
    expect(res.json().enabled).toBe(false);
  });

  let id = '';
  it('backs up the database and uploads into one zip, then passes the restore test', async () => {
    expect((await call('PUT', '/app-backups/settings', { dir, keep: 2 })).statusCode).toBe(200);
    const res = await call('POST', '/app-backups');
    expect(res.statusCode).toBe(201);
    const b = res.json();
    expect(b.status).toBe('ok');
    expect(b.file.startsWith(dir)).toBe(true);
    expect(fs.existsSync(b.file)).toBe(true);
    id = b.id;

    const t = (await call('POST', `/app-backups/${id}/test`)).json();
    expect(t.test.ok).toBe(true);
    expect(t.test.integrity).toBe('ok');
    expect(t.test.migrationsOk).toBe(true);

    const dl = await call('GET', `/app-backups/${id}/download`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toBe('application/zip');
    expect(dl.rawPayload.subarray(0, 2).toString()).toBe('PK');
  });

  it('fails the restore test on a damaged archive', async () => {
    const b = (await call('GET', '/app-backups')).json().find((x: { id: string }) => x.id === id);
    const buf = fs.readFileSync(b.file);
    const at = Math.floor(buf.length / 2);
    buf[at] = buf[at]! ^ 0xff;
    fs.writeFileSync(b.file, buf);
    const t = (await call('POST', `/app-backups/${id}/test`)).json();
    expect(t.test.ok).toBe(false);
  });

  it('keeps only the newest backups and deletes on request', async () => {
    await call('POST', '/app-backups');
    await call('POST', '/app-backups');
    const list = (await call('GET', '/app-backups')).json();
    expect(list.filter((b: { present: boolean }) => b.present)).toHaveLength(2);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.zip'))).toHaveLength(2);
    const del = await call('DELETE', `/app-backups/${list[0].id}`);
    expect(del.statusCode).toBe(204);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.zip'))).toHaveLength(1);
  });
});
