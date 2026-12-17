import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AccessPathsView,
  CertificateView,
  ComplianceReport,
  DeviceSecurity,
  ExposureReport,
  FirmwareRow,
  LintReport,
  MacSightingView,
  SecuritySummary,
} from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'catalog');

/** A throwaway self-signed certificate (public part only; its key was never kept). */
const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIB1TCCAXygAwIBAgIUduMxvdypjobgLf9awPZrf6LRz3owCgYIKoZIzj0EAwIw
MDEVMBMGA1UECgwMSG9tZU5ldCBUZXN0MRcwFQYDVQQDDA50ZXN0LmhvbWUuYXJw
YTAeFw0yNjEyMTcxMjA5NDRaFw0zNjEyMTQxMjA5NDRaMDAxFTATBgNVBAoMDEhv
bWVOZXQgVGVzdDEXMBUGA1UEAwwOdGVzdC5ob21lLmFycGEwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAARH5+svQd13CVuFgWqahIVnY7xLJb5DCvNjmvALYGMm/XcO
3SNV2QQp/TBM9zRGmXTBnMJMCR5Nicfgcrd/8kumo3QwcjAdBgNVHQ4EFgQUk1KT
PZNWamMPB8ci0GaVHJd50OIwHwYDVR0jBBgwFoAUk1KTPZNWamMPB8ci0GaVHJd5
0OIwDwYDVR0TAQH/BAUwAwEB/zAfBgNVHREEGDAWgg50ZXN0LmhvbWUuYXJwYYcE
CgAeYzAKBggqhkjOPQQDAgNHADBEAiB1amoY2hA+CX6J8BHIj6EcBlshNrQ8DiMB
fniAo4nfwwIgfF2ySnfSOS2Pkkya3uX+ooKA8fT7kRuAtXrELTtUdPU=
-----END CERTIFICATE-----`;

describe('Security API', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const device = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  const lintIds = async () =>
    (await call('GET', `/lint?siteId=${siteId}`)).json<LintReport>().findings.map((f) => f.ruleId);
  const security = async (name: string) =>
    (await call('GET', `/security/devices/${device(name).id}`)).json<DeviceSecurity>();
  const check = (d: DeviceSecurity, key: string) => d.checks.find((c) => c.key === key)!;
  const alerts = () => db.select().from(s.alerts).where(eq(s.alerts.siteId, siteId)).all();
  const settle = () => new Promise((r) => setTimeout(r, 400)); // lint's debounce, then its alert sync

  beforeAll(async () => {
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    await app.ready();
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('lists exposures with their review state and marks one reviewed', async () => {
    const r = (await call('GET', `/security/exposures?siteId=${siteId}`)).json<ExposureReport>();
    expect(r.exposures.map((e) => [e.label, e.state])).toEqual([
      ['443/tcp → pve-01 (Traefik)', 'overdue'],
      ['UPnP on fw-01', 'incomplete'],
      ['51820/udp → fw-01 (WireGuard)', 'ok'],
    ]);
    expect(r.unlisted).toEqual([]);
    expect(r.reviewIntervalDays).toBe(180);

    const overdue = r.exposures[0]!;
    const reviewed = await call('POST', `/exposures/${overdue.id}/review`);
    expect(reviewed.statusCode).toBe(200);
    expect(reviewed.json<{ reviewDate: string }>().reviewDate > new Date().toISOString().slice(0, 10)).toBe(
      true,
    );
    expect(await lintIds()).not.toContain('security.exposure-review');
  });

  it('validates exposures by kind and flags internet services with no entry', async () => {
    const bad = await call('POST', '/exposures', {
      siteId,
      kind: 'port_forward',
      targetDeviceId: device('nas-01').id,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json<{ error: { message: string } }>().error.message).toMatch(/outside port/);
    expect((await call('POST', '/exposures', { siteId, kind: 'upnp' })).statusCode).toBe(400);

    const jelly = db.select().from(s.services).where(eq(s.services.name, 'Jellyfin')).get()!;
    await call('PATCH', `/services/${jelly.id}`, { exposure: 'internet' });
    const r = (await call('GET', `/security/exposures?siteId=${siteId}`)).json<ExposureReport>();
    expect(r.unlisted.map((x) => [x.name, x.hostName, x.ports])).toEqual([
      ['Jellyfin', 'pve-01', ['8096/tcp']],
    ]);
    expect(await lintIds()).toContain('security.service-unlisted');

    const created = await call('POST', '/exposures', {
      siteId,
      kind: 'tunnel',
      serviceId: jelly.id,
      targetPort: '8096',
      owner: 'Sam',
      reason: 'Family streaming',
      reviewDate: '2099-01-01',
    });
    expect(created.statusCode).toBe(201);
    expect(await lintIds()).not.toContain('security.service-unlisted');
  });

  it('answers "who can reach X?" with rules, ports and internet paths', async () => {
    const nas = device('nas-01');
    const all = (await call('GET', `/security/access-paths?deviceId=${nas.id}`)).json<AccessPathsView>();
    expect(all.target.vlans.map((v) => v.vid)).toEqual([30]);
    const row = (vid: number) => all.sources.find((x) => x.label.startsWith(`VLAN ${vid} `))!;
    expect(row(20)).toMatchObject({ action: 'allow', reaches: 'yes', rule: { source: 'matrix' } });
    expect(row(40)).toMatchObject({ action: 'limited', reaches: 'some', ports: ['53/udp', '8123/tcp'] });
    expect(row(60)).toMatchObject({ action: 'deny', reaches: 'no', rule: { source: 'default' } });
    expect(row(40).hops).toEqual(['VLAN 40 IoT', 'fw-01 (gateway)', 'VLAN 30 Servers', 'nas-01']);
    expect(row(30)).toMatchObject({ rule: { source: 'same-vlan' } });
    expect(row(30).devices.map((d) => d.name)).toContain('pve-01');
    expect(all.summary.internet).toBe(false);

    const smb = (
      await call('GET', `/security/access-paths?deviceId=${nas.id}&port=445`)
    ).json<AccessPathsView>();
    expect(smb.sources.find((x) => x.label.startsWith('VLAN 40 '))!.reaches).toBe('no');
    expect(smb.sources.find((x) => x.label.startsWith('VLAN 20 '))!.reaches).toBe('yes');

    const pve = device('pve-01');
    const web = (
      await call('GET', `/security/access-paths?deviceId=${pve.id}&port=443`)
    ).json<AccessPathsView>();
    const net = web.sources.filter((x) => x.kind === 'internet');
    expect(net.map((x) => [x.rule.label, x.reaches])).toEqual(
      expect.arrayContaining([['443/tcp → pve-01 (Traefik)', 'yes']]),
    );
    expect(web.summary.internet).toBe(true);
    expect(web.notes.some((n) => n.startsWith('UPnP is on (fw-01)'))).toBe(true);
    const ssh = (
      await call('GET', `/security/access-paths?deviceId=${pve.id}&port=22`)
    ).json<AccessPathsView>();
    expect(ssh.sources.find((x) => x.rule.label === '443/tcp → pve-01 (Traefik)')!.reaches).toBe('no');
  });

  it('scores devices from hardening checks, with auto answers from the plan', async () => {
    const fw = await security('fw-01');
    expect(check(fw, 'upnp_off')).toMatchObject({ status: 'fail', auto: true });
    expect(check(fw, 'credential_ref')).toMatchObject({ status: 'pass', auto: true });
    expect(check(fw, 'firmware_current')).toMatchObject({
      status: 'pass',
      evidence: '25.7 installed (newest: 25.7).',
    });
    expect(check(fw, 'default_password')).toMatchObject({ status: 'pass', auto: false });
    expect(fw.score!.reasons[0]).toMatchObject({ text: 'Not done: UPnP off', points: 24 });

    // The camera sits on the Cameras VLAN, which the plan can tell.
    const cam = await security('cam-driveway');
    expect(check(cam, 'segmented')).toMatchObject({ status: 'pass', auto: true });

    // Answer a manual check; an unknown key is refused.
    const nas = device('nas-01');
    const put = await call('PUT', `/security/devices/${nas.id}/checks`, { checkKey: 'mfa', status: 'pass' });
    expect(check(put.json<DeviceSecurity>(), 'mfa').status).toBe('pass');
    expect(
      (await call('PUT', `/security/devices/${nas.id}/checks`, { checkKey: 'wps_off', status: 'pass' }))
        .statusCode,
    ).toBe(400);

    // Turning UPnP off (the exposure entry) hands the check back to the manual answer.
    const upnp = db.select().from(s.natRules).where(eq(s.natRules.kind, 'upnp')).get()!;
    await call('PATCH', `/exposures/${upnp.id}`, { enabled: false });
    const after = await security('fw-01');
    expect(check(after, 'upnp_off')).toMatchObject({ status: 'todo', auto: false });
    expect(after.score!.score).toBeGreaterThan(fw.score!.score);

    const sum = (await call('GET', `/security/summary?siteId=${siteId}`)).json<SecuritySummary>();
    expect(sum.site!.score).toBeGreaterThan(0);
    expect(sum.devices.some((d) => d.name === 'pp-01')).toBe(false); // passive gear isn't scored
    expect(sum.vlans.find((v) => v.vid === 30)!.deviceCount).toBeGreaterThan(0);
  });

  it('parses certificates and refuses private keys', async () => {
    const parsed = await call('POST', '/certificates/parse', { pem: `junk before\n${TEST_CERT}\n` });
    expect(parsed.json()).toMatchObject({
      commonName: 'test.home.arpa',
      sans: ['test.home.arpa', '10.0.30.99'],
      issuer: 'test.home.arpa',
      notBefore: '2026-12-17',
      notAfter: '2036-12-14',
    });
    const key = await call('POST', '/certificates/parse', {
      // Built from parts so secret scanners don't mistake the test for a leaked key.
      pem: `${TEST_CERT}\n-----BEGIN EC ${'PRIVATE'} KEY-----\nnot-a-real-key\n-----END EC ${'PRIVATE'} KEY-----`,
    });
    expect(key.statusCode).toBe(400);
    expect(key.json<{ error: { message: string } }>().error.message).toMatch(/private key/);

    const created = await call('POST', '/certificates', {
      siteId,
      ...parsed.json<Record<string, unknown>>(),
      deviceId: device('nas-01').id,
    });
    expect(created.statusCode).toBe(201);
    const list = (await call('GET', `/security/certificates?siteId=${siteId}`)).json<CertificateView[]>();
    expect(list[0]).toMatchObject({
      commonName: 'vault.home.arpa',
      state: 'expiring',
      daysLeft: 12,
      deviceName: 'pve-01',
    });
    expect(list.find((c) => c.commonName === 'test.home.arpa')!.state).toBe('valid');
    const backwards = await call('POST', '/certificates', {
      siteId,
      commonName: 'x',
      notBefore: '2026-02-01',
      notAfter: '2026-01-01',
    });
    expect(backwards.statusCode).toBe(400);
  });

  it('tracks firmware: installed on the device, newest typed in', async () => {
    const rows = (await call('GET', `/security/firmware?siteId=${siteId}`)).json<FirmwareRow[]>();
    expect(rows.find((r) => r.name === 'sw-poe')).toMatchObject({
      current: '7.15.3',
      latest: '7.16.1',
      state: 'outdated',
    });
    const poe = device('sw-poe');
    const put = await call('PUT', `/security/firmware/${poe.id}`, { current: '7.16.1' });
    expect(put.json<FirmwareRow>()).toMatchObject({ current: '7.16.1', state: 'current' });
    expect(device('sw-poe').firmware).toBe('7.16.1');
    expect(await lintIds()).not.toContain('security.firmware-outdated');
    const ups = device('ups-01');
    await call('PUT', `/security/firmware/${ups.id}`, { latest: '2.1', notes: 'From the vendor site' });
    const again = (await call('GET', `/security/firmware?siteId=${siteId}`)).json<FirmwareRow[]>();
    expect(again.find((r) => r.name === 'ups-01')).toMatchObject({
      latest: '2.1',
      state: 'unknown',
      notes: 'From the vendor site',
    });
  });

  it('evaluates the home baseline, takes custom controls and exports', async () => {
    const r = (await call('GET', `/security/compliance?siteId=${siteId}`)).json<ComplianceReport>();
    const c = (key: string) => r.controls.find((x) => x.key === key)!;
    expect(r.controls.filter((x) => x.framework === 'Home baseline')).toHaveLength(15);
    expect(c('HB-2')).toMatchObject({ status: 'partial', auto: true });
    expect(c('HB-2').evidence).toMatch(/1 unknown device waiting/);
    expect(c('HB-3').status).toBe('pass');
    expect(c('HB-10').status).toBe('pass');
    expect(c('HB-12').status).toBe('fail');
    expect(c('HB-14')).toMatchObject({ status: 'todo', auto: false });

    await call('PUT', '/security/compliance/baseline/HB-14', {
      siteId,
      status: 'pass',
      notes: 'Restored the NAS in March',
    });
    expect(
      (
        await call('POST', '/compliance/controls', {
          siteId,
          framework: 'Home baseline',
          controlKey: 'X',
          title: 'x',
        })
      ).statusCode,
    ).toBe(400);
    const own = await call('POST', '/compliance/controls', {
      siteId,
      framework: 'Family rules',
      controlKey: 'FR-1',
      title: 'Kids devices off at 21:00',
      status: 'partial',
    });
    expect(own.statusCode).toBe(201);
    const again = (await call('GET', `/security/compliance?siteId=${siteId}`)).json<ComplianceReport>();
    expect(again.frameworks).toEqual(['Home baseline', 'Family rules']);
    expect(again.controls.find((x) => x.key === 'HB-14')).toMatchObject({
      status: 'pass',
      notes: 'Restored the NAS in March',
    });
    expect(again.controls.find((x) => x.key === 'FR-1')).toMatchObject({ custom: true, status: 'partial' });

    const md = await call('GET', `/security/compliance/export?siteId=${siteId}&format=md`);
    expect(md.headers['content-disposition']).toBe('attachment; filename="compliance-home.md"');
    expect(md.body).toContain('## Family rules');
    const csv = await call('GET', `/security/compliance/export?siteId=${siteId}&format=csv`);
    expect(csv.body.split('\r\n')[0]).toBe('framework,control,title,status,automatic,evidence,notes');
  });

  it('raises alerts for unknown MACs and lint reminders, and resolves them', async () => {
    await settle();
    const open = alerts().filter((a) => a.status === 'open');
    expect(open.map((a) => a.source).sort()).toEqual(
      expect.arrayContaining(['lint:lifecycle.eol', 'lint:security.cert-expiry', 'mac-allowlist']),
    );
    const macAlert = open.find((a) => a.source === 'mac-allowlist')!;
    expect(macAlert.message).toBe(
      'Unknown device on the network: 24:0a:c4:5e:77:10 (10.0.40.77) "espressif"',
    );

    // A pasted lease table: one known, one new.
    const posted = await call('POST', '/security/macs', {
      siteId,
      source: 'dhcp-leases',
      sightings: [
        { mac: '00:11:32:AA:20:01', ip: '10.0.30.20' },
        { mac: 'de-ad-be-ef-00-01', ip: '10.0.60.50', hostname: 'unknown-laptop' },
      ],
    });
    expect(posted.json()).toEqual({ added: 1, updated: 1, unknown: 2, alertsRaised: 1 });
    const macs = (await call('GET', `/security/macs?siteId=${siteId}`)).json<MacSightingView[]>();
    expect(macs.find((x) => x.mac === '00:11:32:aa:20:01')).toMatchObject({
      known: { name: 'nas-01' },
      seenCount: 2,
    });

    // Approve one, add the other to the inventory: both alerts resolve.
    const esp = macs.find((x) => x.mac === '24:0a:c4:5e:77:10')!;
    await call('POST', `/security/macs/${esp.id}/approve`, { note: 'Smart plug in the garage' });
    const laptop = macs.find((x) => x.mac === 'de:ad:be:ef:00:01')!;
    const dev = await call('POST', `/security/macs/${laptop.id}/device`, {
      name: 'kids-laptop',
      type: 'laptop',
    });
    expect(dev.statusCode).toBe(201);
    expect(alerts().filter((a) => a.source === 'mac-allowlist' && a.status !== 'resolved')).toEqual([]);

    // Acknowledge a reminder; it stays listed as active until resolved.
    const reminder = alerts().find((a) => a.source === 'lint:security.cert-expiry')!;
    await call('PATCH', `/alerts/${reminder.id}`, { status: 'acknowledged' });
    const active = (await call('GET', `/alerts?siteId=${siteId}&status=active`)).json<
      Array<{ id: string; status: string }>
    >();
    expect(active.find((a) => a.id === reminder.id)!.status).toBe('acknowledged');

    // Renewing the certificate makes the finding go away, and the alert resolves itself.
    const vault = db
      .select()
      .from(s.certificates)
      .where(eq(s.certificates.commonName, 'vault.home.arpa'))
      .get()!;
    await call('PATCH', `/certificates/${vault.id}`, { notAfter: '2099-01-01' });
    await settle();
    expect(
      db
        .select()
        .from(s.alerts)
        .where(and(eq(s.alerts.id, reminder.id)))
        .get()!.status,
    ).toBe('resolved');
  });

  it('keeps settings for the owner and turns MAC alerts off with the mode', async () => {
    await call('POST', '/security/macs', { siteId, sightings: [{ mac: '02:00:00:00:00:99' }] });
    expect(alerts().some((a) => a.source === 'mac-allowlist' && a.status === 'open')).toBe(true);
    const put = await call('PUT', '/settings/security', { macAllowlist: false, certWarnDays: 60 });
    expect(put.json()).toMatchObject({ macAllowlist: false, certWarnDays: 60, reviewIntervalDays: 180 });
    await settle();
    expect(alerts().some((a) => a.source === 'mac-allowlist' && a.status === 'open')).toBe(false);
  });
});
