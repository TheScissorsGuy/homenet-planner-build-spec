/**
 * Demo data for Phase 11: runbooks, journal entries, contacts and house standards.
 *
 * Planted findings: the internet plan renews in 20 days (a renewal warning and alert), and
 * "ISP modem" breaks the naming standard (lowercase-with-dashes).
 */
import { and, eq } from 'drizzle-orm';
import {
  addDays,
  applyWikiTemplate,
  DEFAULT_LEGEND,
  slugify,
  todayIso,
  WIKI_TEMPLATES,
  zStandards,
} from '@homenet/shared';
import * as s from '../schema/index.js';
import type { Db } from '../client.js';
import type { Mutator } from '../../core/mutate.js';
import { putSetting } from '../../modules/misc.js';

export function seedDemoDocs(m: Mutator, ctx: { siteId: string }): void {
  const { siteId } = ctx;
  const today = todayIso();
  const find = <T extends { id: string }>(rows: T[], what: string) => {
    const r = rows[0];
    if (!r) throw new Error(`seed: no ${what}`);
    return r.id;
  };
  const device = (name: string) =>
    find(
      m.tx
        .select({ id: s.devices.id })
        .from(s.devices)
        .where(and(eq(s.devices.siteId, siteId), eq(s.devices.name, name)))
        .all(),
      `device ${name}`,
    );
  const ssid = (name: string) =>
    find(
      m.tx
        .select({ id: s.ssids.id })
        .from(s.ssids)
        .where(and(eq(s.ssids.siteId, siteId), eq(s.ssids.name, name)))
        .all(),
      `ssid ${name}`,
    );
  const nas = device('nas-01');
  const fw = device('fw-01');

  // ---- contacts
  const contact = (o: Record<string, unknown>) => m.create('contact', { siteId, ...o });
  contact({
    kind: 'isp',
    name: 'FiberNet',
    phone: '+1 555 0100',
    url: 'https://status.fibernet.example',
    accountRef: 'FN-4471-2209',
    plan: 'Fibre 1 Gbps, static IP',
    downMbps: 1000,
    upMbps: 1000,
    renewalDate: addDays(today, 20),
    remindDays: 30,
    callOrder: 10,
    notes: 'Outage line is open 24/7. They will ask for the account number and the service address.',
  });
  contact({
    kind: 'support',
    name: 'Alex (tech-savvy neighbour)',
    phone: '+1 555 0142',
    callOrder: 20,
    notes: 'Knows the setup. Call before the ISP if only some things are broken.',
  });
  contact({
    kind: 'vendor',
    name: 'Synology support',
    url: 'https://www.synology.com/support',
    accountRef: 'Serial on the NAS label',
    renewalDate: addDays(today, 400),
    callOrder: 40,
    notes: 'Warranty covers nas-01 until the date shown.',
  });
  contact({
    kind: 'utility',
    name: 'City Power',
    phone: '+1 555 0199',
    accountRef: 'CP-88123',
    callOrder: 50,
  });

  // ---- wiki
  const page = (
    title: string,
    body: string,
    links: Array<{ entityType: string; entityId: string }>,
    tags: string[] = [],
  ) => m.create('wiki_page', { siteId, title, slug: slugify(title), body, links, tags });
  const tpl = (key: string) => WIKI_TEMPLATES.find((t) => t.key === key)!;
  const down = applyWikiTemplate(tpl('internet-down'), {});
  page(
    down.title,
    `${down.body}\nThe firewall is [[device:fw-01]]; its admin page is only reachable from the Management VLAN.\n`,
    [{ entityType: 'device', entityId: fw }],
    ['emergency'],
  );
  const restore = applyWikiTemplate(tpl('restore-nas'), { device: 'nas-01' });
  page(
    restore.title,
    restore.body.replace(
      '- Local:\n- Off-site:',
      '- Local: USB disk, nightly Hyper Backup\n- Off-site: encrypted cloud bucket, weekly',
    ),
    [{ entityType: 'device', entityId: nas }],
    ['backup', 'storage'],
  );
  const power = applyWikiTemplate(tpl('power-outage'), {});
  page(
    power.title,
    `${power.body}\nIf the internet doesn't come back, follow [[Internet is down]].\n`,
    [],
    ['emergency'],
  );
  page(
    'Changing the guest Wi-Fi password',
    `1. Change it on the controller (the [[ssid:Guest]] network).\n2. Print new cards from Docs → Labels & Cards → Guest Wi-Fi card.\n3. Throw away the old cards.\n\nThe password itself is never stored in HomeNet Planner.\n`,
    [{ entityType: 'ssid', entityId: ssid('Guest') }],
    ['wifi'],
  );

  // ---- journal
  m.create('journal_entry', {
    siteId,
    deviceId: null,
    projectId: null,
    date: addDays(today, -21),
    body: 'Power cut for about 20 minutes during the storm. UPS held the rack; everything came back in order.',
  });
  m.create('journal_entry', {
    siteId,
    deviceId: nas,
    projectId: null,
    date: addDays(today, -9),
    body: 'Disk 2 reported bad sectors. Replaced it with the spare 8 TB drive; repair finished overnight.',
  });

  // ---- standards
  putSetting(
    m.tx as unknown as Db,
    'global',
    'standards',
    zStandards.parse({
      naming: {
        enabled: true,
        case: 'kebab',
        prefixes: { firewall: 'fw-', switch: 'sw-', access_point: 'ap-', camera: 'cam-' },
      },
      legend: DEFAULT_LEGEND,
      cableColors: {
        uplink: 'blue',
        'PoE (cameras, APs)': 'yellow',
        'servers / NAS': 'green',
        management: 'grey',
      },
      conventions:
        '- Dashed lines are **planned**; solid lines are installed.\n- Every cable gets a label at both ends (Docs → Labels & Cards).\n- Hostname = device name.',
    }),
  );
}
