import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('import / export, backup / restore and Core Services', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  let uploads = '';
  const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const dev = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get();
  const ipOf = (deviceId: string) =>
    db
      .select()
      .from(s.ipAssignments)
      .where(eq(s.ipAssignments.deviceId, deviceId))
      .all()
      .map((r) => r.address);

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-io-'));
    ({ app } = await testApp({ authDisabled: true, uploadsDir: uploads }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(uploads, { recursive: true, force: true });
  });

  it('lists exporters and previews generated configs', async () => {
    const list = (await call('GET', '/io/exporters')).json();
    const ids = list.map((e: { id: string }) => e.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'markdown',
        'devices-csv',
        'ansible',
        'netbox',
        'mermaid',
        'dnsmasq',
        'pihole',
        'hosts',
        'mikrotik',
        'openwrt',
        'opnsense',
      ]),
    );

    const dnsmasq = await call('POST', '/io/export/dnsmasq', { siteId });
    expect(dnsmasq.statusCode).toBe(200);
    const conf = dnsmasq.json().files[0].content as string;
    expect(conf).toContain('domain=home.arpa');
    expect(conf).toMatch(/dhcp-range=set:vlan\d+/);

    const hosts = (
      await call('POST', '/io/export/hosts', { siteId, options: { domain: 'example.lan' } })
    ).json();
    expect(hosts.files[0].content).toMatch(/nas-01\.example\.lan/);

    const md = (await call('POST', '/io/export/markdown', { siteId })).json();
    expect(md.files[0].content).toContain('# Home');
    expect(md.files[0].content).not.toMatch(/hunter2|passphrase:/i);
  });

  it('downloads one file as is and several as a zip', async () => {
    const one = await call('POST', '/io/export/hosts/download', { siteId });
    expect(one.headers['content-type']).toMatch(/^text\/plain/);
    expect(one.headers['content-disposition']).toMatch(/attachment; filename="hosts"/);

    const zip = await call('POST', '/io/export/netbox/download', { siteId });
    expect(zip.headers['content-type']).toBe('application/zip');
    expect(zip.rawPayload.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(zip.rawPayload.toString('latin1')).toContain('devices.csv');

    const picked = await call('POST', '/io/export/netbox/download', { siteId, file: 'devices.csv' });
    expect(picked.headers['content-type']).toMatch(/^text\/csv/);
    expect(picked.body.split('\n')[0]).toMatch(/^name,role/);

    expect((await call('POST', '/io/export/nope', { siteId })).statusCode).toBe(404);
  });

  it('backs up a site and restores it beside the original with new ids', async () => {
    // An uploaded file travels with the backup.
    const attId = '01900000-0000-7000-8000-00000000a7c1';
    fs.writeFileSync(path.join(uploads, attId), 'receipt bytes');
    db.insert(s.attachments)
      .values({
        id: attId,
        siteId,
        ownerType: 'device',
        ownerId: dev('nas-01')!.id,
        filename: 'r.txt',
        mime: 'text/plain',
        sizeBytes: 13,
        path: attId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run();

    const res = await call('GET', `/io/backup?siteId=${siteId}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(
      /attachment; filename="homenet-Home-\d{4}-\d\d-\d\d\.json"/,
    );
    const backup = res.json();
    expect(backup.format).toBe('homenet-planner-backup');
    expect(backup.sites).toHaveLength(1);
    expect(backup.sites[0].tables.devices.length).toBeGreaterThan(20);
    expect(backup.files[attId]).toBe(Buffer.from('receipt bytes').toString('base64'));
    expect(JSON.stringify(backup)).not.toMatch(/password_hash|passwordHash|sessions/);

    const summary = (await call('POST', '/io/backup/inspect', { backup })).json();
    expect(summary.sites[0]).toMatchObject({ name: 'Home', exists: true, restoreAs: 'Home (restored)' });
    expect(summary.files).toBe(1);

    const before = db.select().from(s.devices).all().length;
    const restored = await call('POST', '/io/backup/restore', { backup });
    expect(restored.statusCode).toBe(200);
    const out = restored.json();
    expect(out.sites[0]).toMatchObject({ name: 'Home (restored)', newIds: true });
    expect(out.catalogAdded).toBe(0); // every catalog item maps onto the existing one
    expect(out.filesWritten).toBe(1);

    const copyId = out.sites[0].id as string;
    expect(copyId).not.toBe(siteId);
    const copies = db.select().from(s.devices).where(eq(s.devices.siteId, copyId)).all();
    expect(copies.length).toBe(before);
    // References point inside the copy, never back at the original site.
    const copyIds = new Set(copies.map((d) => d.id));
    const links = db.select().from(s.links).where(eq(s.links.siteId, copyId)).all();
    expect(links.length).toBeGreaterThan(0);
    const att = db.select().from(s.attachments).where(eq(s.attachments.siteId, copyId)).get()!;
    expect(copyIds.has(att.ownerId)).toBe(true);
    expect(fs.readFileSync(path.join(uploads, att.path), 'utf8')).toBe('receipt bytes');

    // The copy is a working site: Core Services and lint run on it.
    expect((await call('GET', `/core-services?siteId=${copyId}`)).statusCode).toBe(200);
    expect((await call('GET', `/lint?siteId=${copyId}`)).json().findings.length).toBeGreaterThan(0);
  });

  it('rejects files that are not backups', async () => {
    const bad = await call('POST', '/io/backup/restore', {
      backup: { format: 'something-else', version: 1, exportedAt: '', sites: [] },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('previews and applies an nmap scan: updates, creates and sightings', async () => {
    const nas = dev('nas-01')!;
    const nasIp = ipOf(nas.id)[0]!;
    const xml = `<?xml version="1.0"?><nmaprun>
      <host><status state="up"/><address addr="${nasIp}" addrtype="ipv4"/>
        <hostnames><hostname name="nas-01.home.arpa"/></hostnames>
        <ports><port protocol="tcp" portid="5001"><state state="open"/><service name="https"/></port></ports></host>
      <host><status state="up"/><address addr="10.0.40.250" addrtype="ipv4"/>
        <address addr="AA:BB:CC:00:11:22" addrtype="mac" vendor="Hikvision"/>
        <ports><port protocol="tcp" portid="554"><state state="open"/><service name="rtsp"/></port></ports></host>
      <host><status state="down"/><address addr="10.0.40.251" addrtype="ipv4"/></host>
    </nmaprun>`;
    const prev = await call('POST', '/io/discover/preview', { siteId, text: xml });
    expect(prev.statusCode).toBe(200);
    const { format, rows } = prev.json();
    expect(format).toBe('nmap');
    expect(rows).toHaveLength(2);
    const [known, fresh] = rows;
    expect(known.match).toMatchObject({ deviceId: nas.id });
    expect(fresh.action).toBe('create');
    expect(fresh.proposed.type).toBe('camera');

    const apply = await call('POST', '/io/discover/apply', {
      siteId,
      text: xml,
      picks: [
        { key: known.key, action: 'skip' },
        { key: fresh.key, action: 'create', name: 'cam-side-gate' },
      ],
    });
    expect(apply.statusCode).toBe(200);
    expect(apply.json()).toMatchObject({ created: 1, skipped: 1 });
    expect(apply.json().sightings).toBeGreaterThanOrEqual(1);
    const cam = dev('cam-side-gate')!;
    expect(cam.type).toBe('camera');
    expect(cam.macs).toEqual(['aa:bb:cc:00:11:22']);
    expect(cam.notes).toMatch(/554\/tcp/);
    expect(ipOf(cam.id)).toEqual(['10.0.40.250']);
    expect(
      db
        .select()
        .from(s.macSightings)
        .all()
        .some((x) => x.mac === 'aa:bb:cc:00:11:22'),
    ).toBe(true);
  });

  it('reads dnsmasq leases and matches by MAC', async () => {
    const leases =
      '1767225600 aa:bb:cc:00:11:22 10.0.40.250 cam-side-gate *\n1767225600 de:ad:be:ef:00:01 10.0.20.99 phone-guest 01:de:ad\n';
    const { format, rows } = (await call('POST', '/io/discover/preview', { siteId, text: leases })).json();
    expect(format).toBe('dnsmasq');
    expect(rows[0].match).toMatchObject({ name: 'cam-side-gate', by: 'mac' });
    expect(rows[1].action).toBe('create');
  });

  it('imports devices from CSV with a mapping, updates and row errors', async () => {
    const csv = [
      'Device Name,Kind,Serial No,MAC,IP,Room,Price,Tags',
      'sw-garage,Switches,SN-GAR-1,02:00:00:00:00:aa,10.0.10.77,Garage,$49.99,"garage, poe"',
      `nas-01,,${dev('nas-01')!.serial ?? 'SN-NAS'},,,,,backup`,
      ',Server,SN-NONAME,,,,,',
      'printer-1,printer,,,,,not money,',
    ].join('\n');
    const prev = (await call('POST', '/io/csv/preview', { siteId, text: csv })).json();
    expect(prev.mapping).toMatchObject({
      'Device Name': 'name',
      Kind: 'type',
      'Serial No': 'serial',
      MAC: 'mac',
      IP: 'ip',
    });
    const byLine = Object.fromEntries(prev.rows.map((r: { line: number }) => [r.line, r]));
    expect(byLine[2]).toMatchObject({ action: 'create', type: 'switch', purchasePriceCents: 4999 });
    expect(byLine[3].action).toBe('update');
    expect(byLine[4].errors.join(' ')).toMatch(/name/);

    const res = (await call('POST', '/io/csv/apply', { siteId, text: csv })).json();
    expect(res.created).toBe(2);
    expect(res.updated).toBe(1);
    expect(res.errors.some((e: { line: number }) => e.line === 4)).toBe(true);
    const sw = dev('sw-garage')!;
    expect(sw).toMatchObject({ type: 'switch', serial: 'SN-GAR-1', purchasePriceCents: 4999 });
    expect(sw.tags.sort()).toEqual(['garage', 'poe']);
    expect(ipOf(sw.id)).toEqual(['10.0.10.77']);
    // An update merges tags and keeps fields the file leaves empty.
    const nas = dev('nas-01')!;
    expect(nas.tags).toContain('backup');
    expect(nas.status).toBe('active');
    expect(nas.type).toBe('nas');

    // A mapping that ignores a column; without updateExisting, matched rows are skipped.
    const again = (
      await call('POST', '/io/csv/apply', {
        siteId,
        text: csv,
        updateExisting: false,
        mapping: { 'Device Name': 'name', Kind: 'type', Tags: '' },
      })
    ).json();
    expect(again.created).toBe(0);
  });

  it('reports Core Services for the demo site', async () => {
    const r = (await call('GET', `/core-services?siteId=${siteId}`)).json();
    const byName = (n: string) => r.providers.find((p: { name: string }) => p.name === n);
    const pihole = byName('Pi-hole');
    expect(pihole.roles).toContain('dns');
    expect(pihole.onUps).toBe(false);
    expect(pihole.affectedDeviceIds.length).toBeGreaterThan(5);
    expect(byName('fw-01').roles).toContain('gateway');
    expect(byName('Kea DHCP').roles).toContain('dhcp');
    expect(byName('OPNsense').roles).toContain('ntp');
    expect(byName('Traefik').roles).toContain('reverse_proxy');
    const dmz = r.subnets.find((x: { cidr: string }) => x.cidr === '10.0.70.0/24');
    expect(dmz.warnings.map((w: { code: string }) => w.code)).toContain('dns-blocked');
    const guest = r.subnets.find((x: { cidr: string }) => x.cidr === '10.0.60.0/24');
    expect(guest.warnings).toEqual([]);
    expect(r.devices[pihole.deviceId].name).toBe('pihole');
  });

  it('suggests device names from the naming standard', async () => {
    const room = db.select().from(s.rooms).where(eq(s.rooms.siteId, siteId)).get()!;
    const r = (await call('GET', `/naming/suggest?siteId=${siteId}&type=camera&roomId=${room.id}`)).json();
    expect(r.name).toMatch(/^[a-z0-9-]+-\d+$/);
    expect(dev(r.name)).toBeUndefined();
  });

  it("keeps a subnet's DHCP server inside its site", async () => {
    const sub = db.select().from(s.subnets).where(eq(s.subnets.siteId, siteId)).get()!;
    const other = (await call('POST', '/sites', { name: 'Cabin' })).json();
    const stranger = (
      await call('POST', '/devices', { siteId: other.id, name: 'cabin-router', type: 'router' })
    ).json();
    const bad = await call('PATCH', `/subnets/${sub.id}`, { dhcpServerId: stranger.id });
    expect(bad.statusCode).toBe(400);
    const ok = await call('PATCH', `/subnets/${sub.id}`, {
      dhcpServerId: dev('fw-01')!.id,
      ntp: ['10.0.10.1'],
      domain: 'mgmt.home.arpa',
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ntp: ['10.0.10.1'], domain: 'mgmt.home.arpa' });
  });
});
