import { describe, expect, it } from 'vitest';
import {
  aggregateStatus,
  certState,
  checksFor,
  compareVersions,
  complianceCsv,
  complianceMarkdown,
  deviceScore,
  exposurePortSpecs,
  exposureState,
  exposureSummary,
  firmwareState,
  gradeOf,
  HARDENING_CHECKS,
  HOME_BASELINE,
  normalizeMac,
  parsePortSpec,
  parseSightingsText,
  portSpecMatches,
  reachesPort,
  siteScore,
  vlanScore,
  type ComplianceReport,
} from './security.js';
import { DEVICE_TYPES } from './enums.js';

describe('compareVersions', () => {
  it.each([
    ['1.2.3', '1.2.3', 0],
    ['1.2', '1.2.0', 0],
    ['v2.0', '2.0.0', 0],
    ['1.2.3', '1.2.10', -1],
    ['10.0', '9.9.9', 1],
    ['2.1-rc1', '2.1', -1],
    ['2.1', '2.1-rc1', 1],
    ['2.1-rc1', '2.1-rc2', -1],
    ['2.1.0', '2.1.rc', 1],
    ['7.0.1-1', '7.0.1', 1],
    ['25.7', '25.7.1', -1],
    ['DSM 7.2.1-69057', 'DSM 7.2.2-72806', -1],
  ] as const)('%s vs %s → %d', (a, b, want) => {
    expect(compareVersions(a, b)).toBe(want);
    expect(compareVersions(b, a)).toBe(-want || 0);
  });

  it('is null without both versions', () => {
    expect(compareVersions('', '1.0')).toBeNull();
    expect(compareVersions('1.0', null)).toBeNull();
  });

  it('gives the firmware state', () => {
    expect(firmwareState('1.0', '1.1')).toBe('outdated');
    expect(firmwareState('1.1', '1.1')).toBe('current');
    expect(firmwareState('1.2-beta', '1.1')).toBe('current');
    expect(firmwareState(null, '1.1')).toBe('unknown');
  });
});

describe('ports', () => {
  it('parses the policy matrix format', () => {
    expect(parsePortSpec('443/tcp')).toEqual({ kind: 'range', from: 443, to: 443, protocol: 'tcp' });
    expect(parsePortSpec('8100-8000/UDP')).toEqual({ kind: 'range', from: 8000, to: 8100, protocol: 'udp' });
    expect(parsePortSpec('any')?.kind).toBe('any');
    expect(parsePortSpec('nonsense')).toBeNull();
  });

  it('matches a port and protocol', () => {
    expect(portSpecMatches('53/udp', 53, 'udp')).toBe(true);
    expect(portSpecMatches('53/udp', 53, 'tcp')).toBe(false);
    expect(portSpecMatches('8000-8100/tcp', 8096, 'tcp')).toBe(true);
    expect(portSpecMatches('icmp', 0, 'tcp')).toBe(false);
    expect(portSpecMatches('any', 22, 'tcp')).toBe(true);
  });

  it('decides whether a decision reaches a port', () => {
    expect(reachesPort('allow', [], { port: 22, protocol: 'tcp' })).toBe('yes');
    expect(reachesPort('deny', ['any'], null)).toBe('no');
    expect(reachesPort('limited', ['53/udp'], null)).toBe('some');
    expect(reachesPort('limited', ['53/udp'], { port: 53, protocol: 'udp' })).toBe('yes');
    expect(reachesPort('limited', ['53/udp'], { port: 443, protocol: 'tcp' })).toBe('no');
    expect(reachesPort('limited', [], null)).toBe('no');
  });

  it('turns an exposure into port specs', () => {
    expect(exposurePortSpecs('443', 'tcp')).toEqual(['443/tcp']);
    expect(exposurePortSpecs('51820', 'both')).toEqual(['51820/tcp', '51820/udp']);
    expect(exposurePortSpecs(null, 'tcp')).toEqual(['any']);
  });
});

describe('MACs', () => {
  it('normalizes common spellings', () => {
    expect(normalizeMac('AA-BB-CC-DD-EE-FF')).toBe('aa:bb:cc:dd:ee:ff');
    expect(normalizeMac('aabb.ccdd.eeff')).toBe('aa:bb:cc:dd:ee:ff');
    expect(normalizeMac('aabbccddeeff')).toBe('aa:bb:cc:dd:ee:ff');
    expect(normalizeMac('aa:bb:cc:dd:ee')).toBeNull();
    expect(normalizeMac('zz:bb:cc:dd:ee:ff')).toBeNull();
  });

  it('reads pasted lease and ARP tables', () => {
    const text = [
      '1734400000 aa:bb:cc:00:00:01 10.0.20.50 pixel-8 01:aa:bb:cc:00:00:01', // dnsmasq leases
      '? (10.0.40.77) at AA:BB:CC:00:00:02 [ether] on eth0', // arp -a
      '10.0.40.78 dev br0 lladdr aa:bb:cc:00:00:03 REACHABLE', // ip neigh
      'unknown-thing\taabb.cc00.0004', // Cisco style, name first
      'no mac on this line 10.0.0.1',
      '1734400099 aa:bb:cc:00:00:01 10.0.20.51 pixel-8 *', // later line wins
    ].join('\n');
    expect(parseSightingsText(text)).toEqual([
      { mac: 'aa:bb:cc:00:00:01', ip: '10.0.20.51', hostname: 'pixel-8' },
      { mac: 'aa:bb:cc:00:00:02', ip: '10.0.40.77', hostname: null },
      { mac: 'aa:bb:cc:00:00:03', ip: '10.0.40.78', hostname: null },
      { mac: 'aa:bb:cc:00:00:04', ip: null, hostname: 'unknown-thing' },
    ]);
  });
});

describe('states', () => {
  it('classifies certificates by days left', () => {
    expect(certState('2026-01-10', '2026-01-01', 30)).toBe('expiring');
    expect(certState('2025-12-31', '2026-01-01', 30)).toBe('expired');
    expect(certState('2026-06-01', '2026-01-01', 30)).toBe('valid');
    expect(certState(null, '2026-01-01', 30)).toBe('unknown');
  });

  it('classifies exposures', () => {
    const full = { enabled: true, owner: 'Sam', reason: 'VPN', reviewDate: '2026-06-01' };
    expect(exposureState(full, '2026-01-01')).toEqual({ state: 'ok', missing: [] });
    expect(exposureState({ ...full, reviewDate: '2026-01-20' }, '2026-01-01').state).toBe('due');
    expect(exposureState({ ...full, reviewDate: '2025-12-01' }, '2026-01-01').state).toBe('overdue');
    expect(exposureState({ ...full, owner: ' ' }, '2026-01-01')).toEqual({
      state: 'incomplete',
      missing: ['owner'],
    });
    expect(exposureState({ ...full, enabled: false, reason: null }, '2026-01-01').state).toBe('disabled');
  });

  it('describes exposures', () => {
    const base = { protocol: 'tcp' as const, target: 'pve-01' };
    expect(exposureSummary({ ...base, kind: 'port_forward', externalPort: '443' })).toBe('443/tcp → pve-01');
    expect(exposureSummary({ ...base, kind: 'port_forward', externalPort: '8443', targetPort: '443' })).toBe(
      '8443/tcp → pve-01:443',
    );
    expect(exposureSummary({ ...base, kind: 'upnp' })).toBe('UPnP on pve-01');
    expect(exposureSummary({ ...base, kind: 'port_forward', protocol: 'both', externalPort: '53' })).toBe(
      '53/tcp+udp → pve-01',
    );
  });
});

describe('hardening checks', () => {
  it('has unique keys that apply to real device types', () => {
    const keys = HARDENING_CHECKS.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const c of HARDENING_CHECKS)
      for (const t of c.appliesTo) expect(DEVICE_TYPES as readonly string[]).toContain(t);
  });

  it('picks checks by type', () => {
    expect(checksFor('firewall').map((c) => c.key)).toContain('upnp_off');
    expect(checksFor('camera').map((c) => c.key)).toEqual(
      expect.arrayContaining(['default_password', 'segmented', 'no_internet']),
    );
    expect(checksFor('patch_panel')).toEqual([]);
  });
});

describe('scores', () => {
  it('starts at 100 and takes off points with reasons', () => {
    const s = deviceScore({
      checks: [
        { title: 'Default admin password changed', weight: 3, status: 'fail' },
        { title: 'WPS off', weight: 1, status: 'todo' },
        { title: 'SSH keys only', weight: 2, status: 'pass' },
        { title: 'Irrelevant', weight: 3, status: 'na' },
      ],
      exposures: [{ label: '443/tcp → nas', state: 'overdue' }],
      certificates: [{ commonName: 'nas.home.arpa', state: 'expiring' }],
    })!;
    // 24 (fail) + 3 (todo) + 5 (exposed) + 10 (overdue) + 5 (cert) = 47
    expect(s.score).toBe(53);
    expect(s.grade).toBe('F');
    expect(s.reasons[0]).toEqual({ text: 'Not done: Default admin password changed', points: 24 });
    expect(s.reasons.map((r) => r.points).reduce((a, b) => a + b)).toBe(47);
  });

  it('is null when nothing applies, and never below zero', () => {
    expect(
      deviceScore({ checks: [{ title: 'x', weight: 1, status: 'na' }], exposures: [], certificates: [] }),
    ).toBeNull();
    const awful = deviceScore({
      checks: Array.from({ length: 10 }, (_, i) => ({ title: `c${i}`, weight: 3, status: 'fail' as const })),
      exposures: [],
      certificates: [],
    })!;
    expect(awful.score).toBe(0);
  });

  it('rolls devices up into VLANs and the site', () => {
    const v = vlanScore({
      deviceScores: [100, 80],
      issues: [{ text: 'IoT → Trusted allowed', points: 15 }],
    })!;
    expect(v.score).toBe(75);
    expect(v.reasons.map((r) => r.text)).toEqual(['IoT → Trusted allowed', 'Average of its devices']);
    expect(vlanScore({ deviceScores: [], issues: [] })).toBeNull();
    expect(siteScore([90, 90], [])!.score).toBe(90);
  });

  it('grades', () => {
    expect([95, 85, 75, 65, 10].map(gradeOf)).toEqual(['A', 'B', 'C', 'D', 'F']);
  });
});

describe('compliance', () => {
  it('aggregates item statuses', () => {
    expect(aggregateStatus(['pass', 'pass', 'na'])).toBe('pass');
    expect(aggregateStatus(['pass', 'fail'])).toBe('partial');
    expect(aggregateStatus(['pass', 'todo'])).toBe('partial');
    expect(aggregateStatus(['fail', 'todo'])).toBe('fail');
    expect(aggregateStatus(['todo'])).toBe('todo');
    expect(aggregateStatus(['na'])).toBe('na');
    expect(aggregateStatus([])).toBe('na');
  });

  it('has unique baseline keys', () => {
    const keys = HOME_BASELINE.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('exports Markdown and CSV', () => {
    const r: ComplianceReport = {
      siteName: 'Home',
      generatedAt: '2026-12-17T10:00:00.000Z',
      frameworks: ['Home baseline'],
      controls: [
        {
          framework: 'Home baseline',
          key: 'HB-1',
          title: 'Know | what',
          description: null,
          status: 'pass',
          auto: true,
          evidence: '20 of 20, "all"',
          href: null,
          notes: null,
          custom: false,
          id: null,
        },
        {
          framework: 'Home baseline',
          key: 'HB-2',
          title: 'Flagged',
          description: null,
          status: 'na',
          auto: true,
          evidence: null,
          href: null,
          notes: 'line\nbreak',
          custom: false,
          id: null,
        },
      ],
    };
    const md = complianceMarkdown(r);
    expect(md).toContain('# Compliance report: Home');
    expect(md).toContain('1 of 1 controls met.');
    expect(md).toContain('| HB-1 | Know \\| what | Met |');
    expect(md).toContain('| HB-2 | Flagged | N/A |  | line break |');
    const csv = complianceCsv(r).split('\r\n');
    expect(csv[0]).toBe('framework,control,title,status,automatic,evidence,notes');
    expect(csv[1]).toBe('Home baseline,HB-1,Know | what,Met,yes,"20 of 20, ""all""",');
    expect(csv[2]).toBe('Home baseline,HB-2,Flagged,N/A,yes,,"line\nbreak"');
  });
});
