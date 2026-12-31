import { describe, expect, it } from 'vitest';
import {
  alertWorthy,
  deviceAdvisoryAlert,
  matchAdvisories,
  parseAdvisories,
  parseAdvisoryCsv,
  parseAffected,
  productMatch,
  vendorKey,
  versionAffected,
  type Advisory,
  type AdvisoryDevice,
} from './advisories.js';

const adv = (p: Partial<Advisory>): Advisory => ({
  id: p.id ?? 'a1',
  source: 'csv',
  ref: 'X-1',
  vendor: 'MikroTik',
  product: 'RouterOS',
  title: 't',
  summary: null,
  severity: 'high',
  affected: null,
  fixed: null,
  exploited: false,
  ransomware: false,
  published: null,
  dueDate: null,
  action: null,
  url: null,
  ...p,
});
const dev = (p: Partial<AdvisoryDevice>): AdvisoryDevice => ({
  id: p.id ?? 'd1',
  name: 'sw-core',
  status: 'active',
  vendor: 'MikroTik',
  model: 'CRS310-8G+2S+IN',
  os: 'RouterOS 7.16',
  firmware: '7.16.1',
  ...p,
});

describe('advisory names', () => {
  it('treats company suffixes, punctuation and aliases as the same vendor', () => {
    expect(vendorKey('TP-Link Technologies Co., Ltd.')).toBe('tplink');
    expect(vendorKey('tp-link')).toBe('tplink');
    expect(vendorKey('Ubiquiti Networks')).toBe('ubiquiti');
    expect(vendorKey('UBNT')).toBe('ubiquiti');
    expect(vendorKey('D-Link')).toBe('dlink');
    expect(vendorKey(null)).toBe('');
  });

  it('matches the product on the model, the OS or the whole vendor', () => {
    expect(productMatch({ product: 'RouterOS' }, dev({}))).toBe('os');
    expect(productMatch({ product: 'CRS310' }, dev({}))).toBe('model');
    expect(
      productMatch({ product: 'DiskStation Manager (DSM)' }, dev({ model: 'DS923+', os: 'DSM 7.2' })),
    ).toBe('os');
    expect(productMatch({ product: 'RLC-810A' }, dev({ model: 'RLC-810A', os: null }))).toBe('model');
    expect(productMatch({ product: 'Multiple Routers' }, dev({}))).toBe('vendor');
    expect(productMatch({ product: 'U6+' }, dev({ model: 'U6+', os: null }))).toBe('model');
    expect(productMatch({ product: 'U6+' }, dev({ model: 'U6-Lite', os: null }))).toBeNull();
    expect(productMatch({ product: 'DSM' }, dev({ model: 'DS923+', os: 'DSM 7.2' }))).toBe('os');
    expect(productMatch({ product: 'Archer AX21' }, dev({ model: 'TL-SG2218P', os: null }))).toBeNull();
    // A short model ("U6") isn't found inside every longer product name.
    expect(productMatch({ product: 'UniFi Network Application' }, dev({ model: 'U6', os: null }))).toBeNull();
  });
});

describe('affected versions', () => {
  it('reads comparators, ranges, wildcards and alternatives', () => {
    expect(parseAffected('< 7.16.2')).toEqual([[{ op: '<', v: '7.16.2' }]]);
    expect(parseAffected('>= 7.0 < 7.14.3')).toHaveLength(1);
    expect(parseAffected('6.48 - 6.49.10 || 7.14.x')).toHaveLength(2);
    expect(parseAffected('ask the vendor')).toBeNull();
    expect(parseAffected('')).toBeNull();
  });

  it('tells whether an installed version is affected', () => {
    expect(versionAffected('7.16.1', '< 7.16.2')).toBe(true);
    expect(versionAffected('7.16.2', '< 7.16.2')).toBe(false);
    expect(versionAffected('7.10', '>= 7.0 < 7.14.3')).toBe(true);
    expect(versionAffected('6.49.10', '6.48 - 6.49.10')).toBe(true);
    expect(versionAffected('7.14.2', '6.48 - 6.49.10, 7.14.x')).toBe(true);
    expect(versionAffected('7.140', '7.14.x')).toBe(false);
    expect(versionAffected('7.2.2-72806', '< 7.2.2-72806')).toBe(false);
    expect(versionAffected('7.2.1-69057', '< 7.2.2-72806')).toBe(true);
    expect(versionAffected(null, '< 7')).toBeNull();
    expect(versionAffected('7.1', null)).toBeNull();
  });
});

describe('matching', () => {
  it('lists affected and to-check devices and leaves out patched ones', () => {
    const advisories = [
      adv({ id: 'range', affected: '< 7.16.2', fixed: '7.16.2' }),
      adv({ id: 'fixonly', fixed: '7.17' }),
      adv({ id: 'old', affected: '< 7.10' }),
      adv({ id: 'kev', source: 'kev', exploited: true }),
      adv({ id: 'wide', product: 'Multiple Products' }),
      adv({ id: 'other', vendor: 'Netgear', product: 'R7000' }),
    ];
    const m = matchAdvisories([dev({})], advisories);
    const by = Object.fromEntries(m.map((x) => [x.advisoryId, x]));
    expect(Object.keys(by).sort()).toEqual(['fixonly', 'kev', 'range', 'wide']);
    expect(by.range).toMatchObject({ status: 'affected', on: 'os', version: '7.16.1' });
    expect(by.range!.why).toMatch(/in the affected range/);
    expect(by.fixonly).toMatchObject({ status: 'affected' });
    expect(by.fixonly!.why).toMatch(/older than the fix/);
    expect(by.kev).toMatchObject({ status: 'check' });
    expect(by.wide).toMatchObject({ status: 'check', on: 'vendor' });
  });

  it('asks for the version when none is recorded, and uses the version in the OS name', () => {
    const a = [adv({ affected: '< 25.7.2', vendor: 'Protectli', product: 'OPNsense' })];
    expect(
      matchAdvisories([dev({ vendor: 'Protectli', os: 'OPNsense 25.7', firmware: null })], a)[0],
    ).toMatchObject({
      status: 'affected',
      version: '25.7',
    });
    expect(
      matchAdvisories([dev({ vendor: 'Protectli', os: 'OPNsense', firmware: null })], a)[0]!.why,
    ).toMatch(/No installed version/);
  });

  it('skips retired devices and keeps dismissals', () => {
    const a = [adv({ affected: '< 8' })];
    expect(matchAdvisories([dev({ status: 'retired' })], a)).toEqual([]);
    const m = matchAdvisories([dev({})], a, [
      { id: 'x', advisoryId: 'a1', deviceId: 'd1', reason: 'accepted', note: 'Isolated VLAN' },
    ]);
    expect(m[0]).toMatchObject({ status: 'dismissed', dismissal: { reason: 'accepted' } });
  });

  it('alerts on what needs acting on, one message per device', () => {
    const d = dev({});
    const range = adv({ id: 'r', ref: 'CVE-2026-1', affected: '< 8' });
    const kev = adv({ id: 'k', ref: 'CVE-2025-9', source: 'kev', exploited: true });
    const wide = adv({ id: 'w', product: 'Multiple Products', exploited: true });
    const [mr, mk, mw] = matchAdvisories([d], [range, kev, wide]);
    expect([alertWorthy(mr!, range, d), alertWorthy(mk!, kev, d), alertWorthy(mw!, wide, d)]).toEqual([
      true,
      true,
      false,
    ]);
    expect(alertWorthy(mr!, range, { ...d, status: 'planned' })).toBe(false);
    expect(
      deviceAdvisoryAlert('sw-core', [
        { match: mk!, advisory: kev },
        { match: mr!, advisory: range },
      ]),
    ).toEqual({
      message:
        'sw-core is affected by 1 security advisory (1 more to check), exploited in the wild: CVE-2025-9 and others.',
      severity: 'warning',
    });
    expect(
      deviceAdvisoryAlert('sw-core', [{ match: mr!, advisory: { ...range, severity: 'critical' } }]),
    ).toEqual({
      message: 'sw-core is affected by a security advisory: CVE-2026-1.',
      severity: 'error',
    });
  });
});

describe('import', () => {
  it('reads the CISA KEV JSON', () => {
    const r = parseAdvisories(
      JSON.stringify({
        catalogVersion: '2026.12.30',
        vulnerabilities: [
          {
            cveID: 'CVE-2023-0001',
            vendorProject: 'Synology',
            product: 'DiskStation Manager (DSM)',
            vulnerabilityName: 'Synology DSM Example Vulnerability',
            dateAdded: '2026-01-02',
            shortDescription: 'An example.',
            requiredAction: 'Apply updates per vendor instructions.',
            dueDate: '2026-01-23',
            knownRansomwareCampaignUse: 'Known',
          },
          { vendorProject: 'broken' },
        ],
      }),
    );
    expect(r).toMatchObject({ format: 'kev', catalogVersion: '2026.12.30', errors: [{ line: 2 }] });
    expect(r.advisories[0]).toMatchObject({
      source: 'kev',
      ref: 'CVE-2023-0001',
      exploited: true,
      ransomware: true,
      published: '2026-01-02',
      dueDate: '2026-01-23',
      url: 'https://nvd.nist.gov/vuln/detail/CVE-2023-0001',
    });
    expect(() => parseAdvisories('{"nope": 1}')).toThrow(/KEV/);
    expect(() => parseAdvisories('{bad json')).toThrow(/JSON/);
  });

  it('reads a vendor CSV with flexible column names', () => {
    const r = parseAdvisoryCsv(
      'CVE,Manufacturer,Model,Affected Versions,Fixed In,CVSS Severity,Known Exploited,Name,Link\n' +
        'CVE-2026-1,Reolink,RLC-810A,< 3.1.0.2000,3.1.0.2000,9.8,yes,Camera RCE,https://example.com/a\n' +
        'CVE-2026-2,Reolink,,,,,,,\n' +
        'CVE-2026-3,Reolink,RLC-810A,whenever,,,,,javascript:alert(1)\n',
    );
    expect(r.advisories).toHaveLength(1);
    expect(r.advisories[0]).toMatchObject({
      ref: 'CVE-2026-1',
      severity: 'critical',
      exploited: true,
      fixed: '3.1.0.2000',
      url: 'https://example.com/a',
    });
    expect(r.errors.map((e) => e.line)).toEqual([3, 4]);
    expect(() => parseAdvisoryCsv('a,b\n1,2')).toThrow(/vendor/);
  });
});
