import { describe, expect, it } from 'vitest';
import {
  ReportLimiter,
  familyAlertMessage,
  familyIncidentTitle,
  familyTriage,
  incidentToJoin,
  zFamilyReport,
  type FamilyReport,
} from './familyreports.js';

const status = (
  internet: 'ok' | 'problem' | 'unknown',
  wifi: 'ok' | 'problem' | 'unknown',
): FamilyReport['status'] => ({
  overall: 'ok',
  headline: '',
  lines: [
    {
      key: 'internet',
      state: internet,
      text:
        internet === 'problem'
          ? 'The internet is down. The provider (ISP) has a problem.'
          : 'The internet is working.',
    },
    {
      key: 'wifi',
      state: wifi,
      text: wifi === 'problem' ? '1 of 2 Wi-Fi access points is off.' : 'All 2 Wi-Fi access points are on.',
    },
  ],
});

describe('family reports', () => {
  it('takes a problem from the list and short, trimmed extras', () => {
    expect(zFamilyReport.parse({ problem: 'wifi', who: ' Sam ', where: '', note: undefined })).toEqual({
      problem: 'wifi',
      who: 'Sam',
      where: null,
      note: null,
    });
    expect(zFamilyReport.safeParse({ problem: 'hack' }).success).toBe(false);
    expect(zFamilyReport.safeParse({ problem: 'other', note: 'x'.repeat(301) }).success).toBe(false);
  });

  it('titles the incident and words the alert', () => {
    expect(familyIncidentTitle({ problem: 'no_internet', where: 'Kitchen' })).toBe(
      'Family report: no internet (Kitchen)',
    );
    expect(familyIncidentTitle({ problem: 'device', where: null })).toBe(
      'Family report: a device not working',
    );
    expect(familyAlertMessage({ problem: 'slow', who: 'Sam', where: 'Office' }, 'sam-laptop')).toBe(
      'Sam on sam-laptop reports slow internet in Office.',
    );
    expect(familyAlertMessage({ problem: 'wifi', who: null, where: null }, null)).toBe(
      'Someone reports Wi-Fi weak or dropping.',
    );
  });

  it('joins an open incident for the same problem from the last two hours', () => {
    const now = Date.parse('2026-06-01T20:00:00Z');
    const open = [
      { id: 'old', problem: 'wifi' as const, startedAt: '2026-06-01T17:00:00Z' },
      { id: 'a', problem: 'wifi' as const, startedAt: '2026-06-01T18:30:00Z' },
      { id: 'b', problem: 'wifi' as const, startedAt: '2026-06-01T19:30:00Z' },
      { id: 'c', problem: 'slow' as const, startedAt: '2026-06-01T19:50:00Z' },
    ];
    expect(incidentToJoin(open, 'wifi', now)?.id).toBe('b');
    expect(incidentToJoin(open, 'no_internet', now)).toBeNull();
    expect(incidentToJoin(open.slice(0, 1), 'wifi', now)).toBeNull();
  });

  it('gives a first look from what the status page showed', () => {
    expect(familyTriage('no_internet', status('problem', 'ok'))).toMatch(
      /^The monitor agrees: The internet is down/,
    );
    expect(familyTriage('no_internet', status('ok', 'problem'))).toBe(
      'The internet line is up, but 1 of 2 Wi-Fi access points is off.',
    );
    expect(familyTriage('no_internet', status('ok', 'ok'))).toMatch(
      /look at their device or its Wi-Fi first/,
    );
    expect(familyTriage('wifi', status('ok', 'ok'))).toMatch(/likely coverage where they are/);
    expect(familyTriage('device', status('ok', 'ok'))).toBeNull();
    expect(familyTriage('slow', null)).toBeNull();
  });

  it('limits reports per address and per hour', () => {
    const lim = new ReportLimiter({ perClient: 2, perClientWindowMs: 60_000, perHour: 3 });
    const t = 1_000_000;
    expect([lim.take('a', t), lim.take('a', t + 1), lim.take('a', t + 2)]).toEqual([true, true, false]);
    expect(lim.take('a', t + 61_000)).toBe(true); // the window moved on
    expect(lim.take('b', t + 61_001)).toBe(false); // 3 this hour already
    expect(lim.take('b', t + 3_600_001)).toBe(true);
  });
});
