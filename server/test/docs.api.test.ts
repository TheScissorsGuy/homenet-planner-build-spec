import { execFileSync } from 'node:child_process';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Bible } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const hasPdftotext = (() => {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const pdfText = (buf: Buffer) => execFileSync('pdftotext', ['-layout', '-', '-'], { input: buf }).toString();

describe('docs: wiki, journal, contacts, standards and PDFs', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const dev = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('creates wiki pages with slugs, entity links from [[refs]] and backlinks', async () => {
    const a = await call('POST', '/wiki', {
      siteId,
      title: 'NAS recovery drill',
      body: 'Log in to [[device:nas-01]] first. If the internet is out see [[Router reboot]].',
    });
    expect(a.statusCode).toBe(201);
    const page = a.json();
    expect(page.slug).toBe('nas-recovery-drill');
    expect(page.links).toEqual([{ entityType: 'device', entityId: dev('nas-01').id }]);

    const b = await call('POST', '/wiki', {
      siteId,
      title: 'Router reboot',
      body: 'Restart [[device:fw-01]].',
    });
    expect(b.statusCode, b.body).toBe(201);

    const dup = await call('POST', '/wiki', { siteId, title: 'router REBOOT' });
    expect(dup.statusCode).toBe(400);

    const detail = (await call('GET', `/wiki/${b.json().id}`)).json();
    expect(detail.backlinks.map((x: { title: string }) => x.title)).toEqual(['NAS recovery drill']);
    const full = (await call('GET', `/wiki/${page.id}`)).json();
    expect(full.refs.map((r: { url: string | null }) => r.url)).toEqual([
      `/inventory/devices/${dev('nas-01').id}`,
      '/docs/wiki?page=router-reboot',
    ]);
    expect(full.links[0].label).toBe('nas-01');

    // Device Wiki tab query, and text search.
    const forNas = (
      await call('GET', `/wiki?siteId=${siteId}&entityType=device&entityId=${dev('nas-01').id}`)
    ).json();
    expect(forNas.map((p: { title: string }) => p.title)).toEqual([
      'How to restore nas-01',
      'NAS recovery drill',
    ]);
    expect((await call('GET', `/wiki?siteId=${siteId}&q=reboot restart fw-01`)).json()).toHaveLength(1);

    // Dropping the ref from the body drops the implied link; renaming moves the slug.
    const upd = await call('PATCH', `/wiki/${page.id}`, {
      title: 'NAS drill',
      body: 'Nothing linked.',
    });
    expect(upd.json().links).toEqual([]);
    expect(upd.json().slug).toBe('nas-drill');

    const bad = await call('PATCH', `/wiki/${page.id}`, {
      links: [{ entityType: 'device', entityId: 'nope' }],
    });
    expect(bad.statusCode).toBe(400);
  });

  it('keeps a site-wide journal for site, device and project entries', async () => {
    const nas = dev('nas-01');
    const r1 = await call('POST', '/journal', { siteId, date: '2030-12-01', body: 'Power cut, 20 minutes.' });
    expect(r1.statusCode).toBe(201);
    const r2 = await call('POST', '/journal', {
      deviceId: nas.id,
      date: '2030-12-02',
      body: 'Replaced disk 2.',
    });
    expect(r2.json().siteId).toBe(siteId);
    expect((await call('POST', '/journal', { date: '2030-12-02', body: 'x' })).statusCode).toBe(400);

    const all = (await call('GET', `/journal?siteId=${siteId}&from=2030-12-01`)).json();
    expect(all.slice(0, 2).map((e: { body: string }) => e.body)).toEqual([
      'Replaced disk 2.',
      'Power cut, 20 minutes.',
    ]);
    expect(all[0].deviceName).toBe('nas-01');
    const onlyNas = (
      await call('GET', `/journal?siteId=${siteId}&deviceId=${nas.id}&from=2030-01-01`)
    ).json();
    expect(onlyNas).toHaveLength(1);
    expect((await call('GET', `/journal?siteId=${siteId}&q=20 minutes.`)).json()).toHaveLength(1);
  });

  it('stores contacts without secrets and raises renewal findings', async () => {
    const bad = await call('POST', '/contacts', { siteId, name: 'ISP', accountRef: 'password: hunter2' });
    expect(bad.statusCode).toBe(400);
    const soon = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
    const c = await call('POST', '/contacts', {
      siteId,
      kind: 'isp',
      name: 'FiberCo',
      phone: '555-0100',
      accountRef: 'ACCT-1234',
      downMbps: 1000,
      upMbps: 1000,
      renewalDate: soon,
      callOrder: 1,
    });
    expect(c.statusCode).toBe(201);
    const report = app.lint.refresh(siteId);
    const f = report.findings.find((x) => x.ruleId === 'docs.contact-renewal');
    expect(f?.message).toContain('FiberCo');
  });

  it('applies the naming standard', async () => {
    const put = await call('PUT', '/settings/standards', {
      naming: { enabled: true, case: 'kebab', prefixes: { access_point: 'ap-' }, ignoreTypes: [] },
    });
    expect(put.statusCode).toBe(200);
    const report = app.lint.refresh(siteId);
    const names = report.findings.filter((f) => f.ruleId === 'standards.naming');
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((f) => f.message.length > 0)).toBe(true);
    expect((await call('GET', '/settings/standards')).json().naming.prefixes).toEqual({
      access_point: 'ap-',
    });
  });

  it('builds the Network Bible from the plan, guest Wi-Fi only on request', async () => {
    const bible: Bible = (await call('GET', `/docs/bible?siteId=${siteId}`)).json();
    expect(bible.revision).toMatch(/^r\d+$/);
    const who = bible.sections.find((x) => x.title === 'Who to call')!;
    expect(JSON.stringify(who)).toContain('FiberCo');
    const wifi = async (g: boolean) => {
      const b: Bible = (await call('GET', `/docs/bible?siteId=${siteId}&guest=${g}`)).json();
      return JSON.stringify(b.sections.find((x) => x.title === 'Wi-Fi'));
    };
    expect(await wifi(false)).not.toContain('Guest');
    expect(await wifi(true)).toContain('Guest');

    const pdf = await call('GET', `/docs/bible.pdf?siteId=${siteId}&paper=a4`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    if (hasPdftotext) {
      const text = pdfText(pdf.rawPayload);
      expect(text).toContain('Restart order');
      expect(text).toContain('FiberCo');
    }
  });

  it('prints label sheets: asset QR, cables, patch and a guest Wi-Fi card', async () => {
    const asset = await call('POST', '/docs/labels/preview', {
      siteId,
      kind: 'asset',
      sheet: 'avery-5160',
      skip: 28,
    });
    expect(asset.statusCode).toBe(200);
    expect(asset.json().count).toBeGreaterThan(2);
    expect(asset.json().sheets).toBe(Math.ceil((28 + asset.json().count) / 30));

    const pdf = await call('POST', '/docs/labels', {
      siteId,
      kind: 'asset',
      sheet: 'avery-5160',
      ids: [dev('nas-01').id],
      baseUrl: 'http://homenet.lan:8080',
    });
    expect(pdf.statusCode).toBe(200);
    if (hasPdftotext) expect(pdfText(pdf.rawPayload)).toContain('nas-01');

    const cable = await call('POST', '/docs/labels/preview', { siteId, kind: 'cable', sheet: 'avery-5167' });
    expect(cable.json().count % 2).toBe(0); // one label per cable end

    const ssids = db.select().from(s.ssids).all();
    const guest = ssids.find((x) => /guest/i.test(x.name))!;
    const pv = await call('POST', '/docs/labels/preview', {
      siteId,
      kind: 'wifi',
      sheet: 'avery-5371',
      ssidId: guest.id,
    });
    expect(pv.statusCode).toBe(200);
    expect(JSON.stringify(pv.json())).not.toContain('Password');
    const noPass = await call('POST', '/docs/labels', {
      siteId,
      kind: 'wifi',
      sheet: 'avery-5371',
      ssidId: guest.id,
    });
    expect(noPass.statusCode).toBe(guest.security === 'open' ? 200 : 400);
    const card = await call('POST', '/docs/labels', {
      siteId,
      kind: 'wifi',
      sheet: 'avery-5371',
      ssidId: guest.id,
      passphrase: 'correct-horse',
    });
    expect(card.statusCode).toBe(200);
    // The passphrase is used once and never stored.
    const stored = JSON.stringify([
      db.select().from(s.settings).all(),
      db.select().from(s.auditEvents).all().slice(-5),
    ]);
    expect(stored).not.toContain('correct-horse');

    expect((await call('POST', '/docs/labels', { siteId, kind: 'asset', sheet: 'nope' })).statusCode).toBe(
      400,
    );
  });

  it('wraps browser SVG and report tables in a print preset', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect x="10" y="10" width="120" height="60" fill="#3b82f6"/><text x="20" y="50">fw-01 → sw-core</text></svg>';
    const r = await call('POST', '/print/svg', {
      siteId,
      svg,
      paper: 'tape',
      titleBlock: { title: 'Network map' },
    });
    expect(r.statusCode).toBe(200);
    if (hasPdftotext) {
      const t = pdfText(r.rawPayload);
      expect(t).toContain('Network map');
      expect(t).toMatch(/r\d+/);
    }
    const evil = await call('POST', '/print/svg', {
      siteId,
      svg: '<svg viewBox="0 0 1 1"><image href="https://example.com/x.png"/></svg>',
      titleBlock: { title: 'x' },
    });
    expect(evil.statusCode).toBe(400);

    const t = await call('POST', '/print/table', {
      siteId,
      paper: 'letter',
      titleBlock: { title: 'Build report', revision: 'B' },
      columns: [
        { label: 'Item', width: 3 },
        { label: 'Qty', align: 'right' },
      ],
      rows: Array.from({ length: 120 }, (_, i) => [`Part ${i}`, String(i)]),
      footer: [['Total', '7140']],
    });
    expect(t.statusCode).toBe(200);
    if (hasPdftotext) expect(pdfText(t.rawPayload)).toMatch(/1 of [2-9]/);
    const mismatch = await call('POST', '/print/table', {
      siteId,
      titleBlock: { title: 'x' },
      columns: [{ label: 'A' }],
      rows: [['a', 'b']],
    });
    expect(mismatch.statusCode).toBe(400);
  });
});
