import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Bible, BibleBlock } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('handover pack', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const call = (method: 'GET' | 'PUT' | 'PATCH', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const pack = async () => (await call('GET', `/docs/handover?siteId=${siteId}`)).json<Bible>();
  const sec = (b: Bible, title: string) => b.sections.find((x) => x.title === title)!;
  const table = (blocks: BibleBlock[]) =>
    blocks.find((x) => x.kind === 'table') as Extract<BibleBlock, { kind: 'table' }>;

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('puts the plan together for a house-sitter', async () => {
    const b = await pack();
    expect(b.title).toMatch(/^If I'm not around: /);
    expect(b.sections[0]!.blocks[0]).toMatchObject({
      kind: 'para',
      text: expect.stringContaining('Thanks for looking after'),
    });
    // Restart order from the playbook: the modem first, ready when its light is solid white.
    const restart = table(sec(b, 'Restart order').blocks);
    expect(restart.rows[0]).toEqual(['1', '1. ISP modem', 'Network closet', 'Online: solid white', '2 min']);
    expect(restart.rows[1]![1]).toBe('2. fw-01');
    // A floor-plan snippet per floor with boxes on it.
    const figs = sec(b, 'Where the equipment is').blocks.filter((x) => x.kind === 'figure');
    expect(figs.map((f) => f.kind === 'figure' && f.caption)).toEqual(['Ground floor', 'Upstairs']);
    // Lights, and where (not what) the passwords are.
    expect(table(sec(b, 'What the lights mean').blocks).rows).toContainEqual([
      '2. fw-01',
      'Power',
      'off',
      'No power: check the plug on the battery backup',
    ]);
    const pw = sec(b, 'Where the passwords are kept');
    expect(table(pw.blocks).rows).toContainEqual(['2. fw-01', 'Vaultwarden: fw-01 admin']);
    expect(sec(b, 'Wi-Fi').blocks).toContainEqual({
      kind: 'note',
      text: 'The Wi-Fi passwords are kept in: the Vaultwarden family vault (the emergency sheet is in the desk drawer).',
    });
  });

  it('prints a PDF', async () => {
    const res = await call('GET', `/docs/handover.pdf?siteId=${siteId}&paper=a4`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(res.rawPayload.length).toBeGreaterThan(5000);
  });

  it('saves notes, refuses anything that looks like a password, and follows device lights', async () => {
    const bad = await call('PUT', `/docs/handover/settings?siteId=${siteId}`, {
      wifiPasswordsKeptIn: 'password: hunter2',
    });
    expect(bad.statusCode).toBe(400);
    const ok = await call('PUT', `/docs/handover/settings?siteId=${siteId}`, {
      wifiPasswordsKeptIn: null,
      passwordsKeptIn: null,
    });
    expect(ok.json()).toMatchObject({ passwordsKeptIn: null, intro: expect.stringContaining('Thanks') });
    // No place given: lines to write the Wi-Fi passwords in by hand.
    expect(sec(await pack(), 'Wi-Fi').blocks.some((x) => x.kind === 'fill')).toBe(true);

    const fw = db
      .select()
      .from(s.devices)
      .all()
      .find((d) => d.name === 'fw-01')!;
    const res = await call('PATCH', `/devices/${fw.id}`, {
      lights: [{ light: 'Status', looks: 'green', means: 'Fine', ok: true }],
    });
    expect(res.statusCode).toBe(200);
    expect(table(sec(await pack(), 'Restart order').blocks).rows[1]![3]).toBe('Status: green');
  });
});
