/**
 * Demo data for Phase 9: internet exposures, certificates, firmware versions, some hardening
 * answers and MAC sightings with allowlist mode on.
 *
 * Planted findings: the 443 forward to Traefik is past its review date, UPnP is on with no owner or
 * reason, the Vaultwarden certificate expires in 12 days, and sw-poe has a firmware update waiting.
 * One MAC seen on the IoT VLAN isn't in the inventory, which raises an alert.
 */
import { and, eq } from 'drizzle-orm';
import { addDays, todayIso, uuidv7 } from '@homenet/shared';
import * as s from '../schema/index.js';
import type { Db } from '../client.js';
import type { Mutator } from '../../core/mutate.js';
import { putSetting } from '../../modules/misc.js';

export function seedDemoSecurity(m: Mutator, ctx: { siteId: string }): void {
  const { siteId } = ctx;
  const today = todayIso();
  const device = (name: string) => {
    const d = m.tx
      .select({ id: s.devices.id })
      .from(s.devices)
      .where(and(eq(s.devices.siteId, siteId), eq(s.devices.name, name)))
      .get();
    if (!d) throw new Error(`seed: no device ${name}`);
    return d.id;
  };
  const service = (name: string) => {
    const x = m.tx
      .select({ id: s.services.id })
      .from(s.services)
      .where(and(eq(s.services.siteId, siteId), eq(s.services.name, name)))
      .get();
    if (!x) throw new Error(`seed: no service ${name}`);
    return x.id;
  };
  const fw = device('fw-01');
  const pve = device('pve-01');
  const nas = device('nas-01');

  // ---- exposure ----
  m.create('exposure', {
    siteId,
    kind: 'port_forward',
    protocol: 'tcp',
    externalPort: '443',
    targetDeviceId: pve,
    targetPort: '443',
    serviceId: service('Traefik'),
    owner: 'Sam',
    reason: 'Reverse proxy for Vaultwarden and Jellyfin away from home.',
    reviewDate: addDays(today, -30),
  });
  m.create('exposure', {
    siteId,
    kind: 'port_forward',
    protocol: 'udp',
    externalPort: '51820',
    targetDeviceId: fw,
    serviceId: service('WireGuard'),
    owner: 'Sam',
    reason: 'VPN for phones and laptops.',
    reviewDate: addDays(today, 120),
  });
  m.create('exposure', { siteId, kind: 'upnp', protocol: 'both', targetDeviceId: fw });

  // ---- certificates ----
  m.create('certificate', {
    siteId,
    commonName: 'vault.home.arpa',
    sans: ['vault.home.arpa'],
    issuer: 'Home Lab Root CA',
    notBefore: addDays(today, -353),
    notAfter: addDays(today, 12),
    deviceId: pve,
    serviceId: service('Vaultwarden'),
  });
  m.create('certificate', {
    siteId,
    commonName: 'nas-01.home.arpa',
    sans: ['nas-01.home.arpa', '10.0.30.20'],
    issuer: 'Home Lab Root CA',
    notBefore: addDays(today, -65),
    notAfter: addDays(today, 300),
    deviceId: nas,
  });
  m.create('certificate', {
    siteId,
    commonName: 'home.example.net',
    sans: ['home.example.net', '*.home.example.net'],
    issuer: "Let's Encrypt R11",
    notBefore: addDays(today, -20),
    notAfter: addDays(today, 70),
    deviceId: pve,
    serviceId: service('Traefik'),
  });

  // ---- firmware: installed on the device, newest on the record ----
  const firmware: Array<[string, string, string]> = [
    ['fw-01', '25.7', '25.7'],
    ['sw-core', '7.16.1', '7.16.1'],
    ['sw-poe', '7.15.3', '7.16.1'],
    ['nas-01', '7.2.2-72806', '7.2.2-72806'],
    ['ap-living', '7.0.66', '7.0.66'],
  ];
  for (const [name, current, latest] of firmware) {
    const id = device(name);
    m.update('device', id, { firmware: current });
    m.create('firmware_record', { deviceId: id, latest, checkedAt: addDays(today, -3), source: 'manual' });
  }
  m.update('device', nas, { credentialRef: 'Vaultwarden: nas-01 admin' });

  // ---- hardening answers (the rest are auto-checked from the plan or still to do) ----
  const answers: Array<[string, string, string, string?]> = [
    ['fw-01', 'default_password', 'pass'],
    ['fw-01', 'remote_admin_off', 'pass'],
    ['fw-01', 'ssh_keys_only', 'pass'],
    ['fw-01', 'mfa', 'pass'],
    ['fw-01', 'auto_updates', 'pass', 'Checks nightly; installs by hand on Sunday mornings.'],
    ['sw-core', 'default_password', 'pass'],
    ['nas-01', 'default_password', 'pass'],
    ['nas-01', 'auto_updates', 'pass'],
    ['nas-01', 'mfa', 'fail', 'The admin account still signs in with a password only.'],
    ['cam-driveway', 'default_password', 'pass'],
    ['ap-living', 'wps_off', 'pass'],
    ['ap-upstairs', 'wps_off', 'pass'],
  ];
  for (const [name, checkKey, status, notes] of answers)
    m.create('hardening_check', {
      deviceId: device(name),
      checkKey,
      status,
      notes: notes ?? null,
      checkedAt: today,
    });

  // ---- MAC allowlist ----
  const macs: Array<[string, string]> = [
    ['nas-01', '00:11:32:aa:20:01'],
    ['living-tv', 'a8:23:fe:40:10:22'],
    ['pihole', 'dc:a6:32:30:53:01'],
  ];
  for (const [name, mac] of macs) m.update('device', device(name), { macs: [mac] });
  const now = new Date().toISOString();
  const sightings: Array<[string, string, string | null, boolean, string | null]> = [
    ['00:11:32:aa:20:01', '10.0.30.20', 'nas-01', false, null],
    ['a8:23:fe:40:10:22', '10.0.40.31', 'LGwebOSTV', false, null],
    ['dc:a6:32:30:53:01', '10.0.30.53', 'pihole', false, null],
    ['3c:22:fb:91:0e:5d', '10.0.60.104', 'Alexs-iPhone', true, "Alex's phone (guest, visits often)"],
    ['24:0a:c4:5e:77:10', '10.0.40.77', 'espressif', false, null],
  ];
  for (const [mac, ip, hostname, approved, note] of sightings)
    m.tx
      .insert(s.macSightings)
      .values({
        id: uuidv7(),
        siteId,
        mac,
        ip,
        hostname,
        source: 'dhcp-leases',
        firstSeen: now,
        lastSeen: now,
        approved,
        note,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  putSetting(m.tx as unknown as Db, 'global', 'security', {
    macAllowlist: true,
    reviewIntervalDays: 180,
    certWarnDays: 30,
  });
}
