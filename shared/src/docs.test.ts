import { describe, expect, it } from 'vitest';
import {
  applyWikiTemplate,
  bootOrder,
  buildBible,
  checkName,
  fitInto,
  labelSheet,
  LABEL_SHEETS,
  pageLayout,
  PAPERS,
  parseWikiRefs,
  placeLabels,
  renderWikiRefs,
  renewalState,
  sheetsNeeded,
  slugify,
  svgSize,
  uniqueSlug,
  WIKI_TEMPLATES,
  type BibleDevice,
} from './docs.js';
import { looksLikeSecret, zContactCreate, zStandards } from './schemas/docs.js';

describe('print presets', () => {
  it('picks landscape for wide content and keeps margins', () => {
    const l = pageLayout('letter', 'auto', { contentAspect: 1.6 });
    expect(l.landscape).toBe(true);
    expect(l.pageW).toBeCloseTo(792);
    expect(l.content.x).toBeCloseTo(36);
    expect(l.titleBlock.y + l.titleBlock.h).toBeCloseTo(l.pageH - 36);
    expect(l.content.y + l.content.h).toBeLessThan(l.titleBlock.y);
    expect(l.legend.h).toBe(0);
  });
  it('makes room for a legend beside the title block', () => {
    const l = pageLayout('a3', 'portrait', { legendRows: 6 });
    expect(l.landscape).toBe(false);
    expect(l.legend.w).toBe(240);
    expect(l.titleBlock.w + l.legend.w).toBeCloseTo(PAPERS.a3.w - 2 * PAPERS.a3.margin);
  });
  it('fits and centres without enlarging too far', () => {
    const f = fitInto({ x: 0, y: 0, w: 200, h: 100 }, 100, 100);
    expect(f.scale).toBe(1);
    expect(f.x).toBe(50);
    expect(fitInto({ x: 0, y: 0, w: 1000, h: 1000 }, 10, 10, 2).scale).toBe(2);
  });
  it('reads SVG size from viewBox or attributes', () => {
    expect(svgSize('<svg viewBox="0 0 640 480">')).toEqual({ w: 640, h: 480 });
    expect(svgSize('<svg width="300" height="200">')).toEqual({ w: 300, h: 200 });
    expect(svgSize('<div>')).toBeNull();
  });
});

describe('label sheets', () => {
  it('fit on their paper', () => {
    for (const s of LABEL_SHEETS) {
      const p = PAPERS[s.paper];
      const right = s.left + (s.cols - 1) * s.pitchX + s.w;
      const bottom = s.top + (s.rows - 1) * s.pitchY + s.h;
      expect(right, s.key).toBeLessThanOrEqual(p.w + 0.5);
      expect(bottom, s.key).toBeLessThanOrEqual(p.h + 0.5);
    }
  });
  it('places labels row by row, skipping used ones and flowing onto new pages', () => {
    const s = labelSheet('avery-5163')!; // 2 × 5
    const placed = placeLabels(s, 4, 9);
    expect(placed[0]).toMatchObject({ page: 0, item: 0, x: s.left + s.pitchX, y: s.top + 4 * s.pitchY });
    expect(placed[1]).toMatchObject({ page: 1, x: s.left, y: s.top });
    expect(sheetsNeeded(s, 4, 9)).toBe(2);
    expect(sheetsNeeded(s, 0)).toBe(0);
    expect(sheetsNeeded(s, 10)).toBe(1);
  });
});

describe('wiki', () => {
  it('slugifies and de-duplicates', () => {
    expect(slugify('How to restore the NAS!')).toBe('how-to-restore-the-nas');
    expect(slugify('Café réseau')).toBe('cafe-reseau');
    expect(slugify('!!!')).toBe('page');
    expect(uniqueSlug('a', ['a', 'a-2'])).toBe('a-3');
  });
  it('parses page and entity refs once each', () => {
    const refs = parseWikiRefs(
      'See [[Internet is down]] and [[device:nas-01|the NAS]]. Again [[internet is down]].',
    );
    expect(refs).toEqual([
      { kind: 'page', target: 'Internet is down', text: 'Internet is down' },
      { kind: 'device', target: 'nas-01', text: 'the NAS' },
    ]);
    expect(parseWikiRefs('[[http://x:1]]')[0]!.kind).toBe('page');
  });
  it('renders refs to links and marks missing ones', () => {
    const out = renderWikiRefs('[[A]] and [[device:b]]', (r) =>
      r.kind === 'page' ? null : `/d/${r.target}`,
    );
    expect(out).toBe('A (missing page) and [b](/d/b)');
  });
  it('fills templates', () => {
    const t = WIKI_TEMPLATES.find((x) => x.key === 'restore-nas')!;
    const r = applyWikiTemplate(t, { device: 'nas-01' });
    expect(r.title).toBe('How to restore nas-01');
    expect(r.body).toContain('[[device:nas-01]]');
    expect(r.body).not.toContain('{{');
  });
});

describe('naming standard', () => {
  const naming = zStandards.parse({
    naming: { enabled: true, case: 'kebab', prefixes: { switch: 'sw-' } },
  }).naming;
  it('accepts conforming names and ignores client types', () => {
    expect(checkName('sw-core', 'switch', naming)).toEqual([]);
    expect(checkName("Dad's iPhone", 'phone', naming)).toEqual([]);
  });
  it('flags case and prefix with suggestions', () => {
    expect(checkName('Core Switch', 'switch', naming).map((i) => [i.problem, i.suggestion])).toEqual([
      ['case', 'core-switch'],
      ['prefix', 'sw-core-switch'],
    ]);
    expect(checkName('NAS_01', 'nas', naming)[0]!.suggestion).toBe('nas-01');
  });
  it('can be turned off', () => {
    expect(checkName('Core Switch', 'switch', { ...naming, enabled: false })).toEqual([]);
  });
});

describe('standards defaults', () => {
  it('start with naming checks off and client types ignored', () => {
    const d = zStandards.parse({});
    expect(d.naming.enabled).toBe(false);
    expect(d.naming.ignoreTypes).toContain('phone');
  });
});

describe('contacts', () => {
  it('refuses passwords in references', () => {
    expect(looksLikeSecret('password: hunter2')).toBe(true);
    expect(looksLikeSecret('PIN=1234')).toBe(true);
    expect(looksLikeSecret('Account 88-1234')).toBe(false);
    expect(zContactCreate.safeParse({ siteId: 's', name: 'ISP', accountRef: 'pw: x' }).success).toBe(false);
  });
  it('reports renewal state', () => {
    expect(renewalState('2026-01-20', '2026-01-01', 30)).toBe('soon');
    expect(renewalState('2025-12-31', '2026-01-01', 30)).toBe('past');
    expect(renewalState(null, '2026-01-01', 30)).toBe('none');
  });
});

describe('Network Bible', () => {
  const dev = (name: string, type: BibleDevice['type'], status = 'active'): BibleDevice => ({
    id: name,
    name,
    type,
    status,
    room: 'Closet',
  });
  const devices = [
    dev('sw-core', 'switch'),
    dev('fw-01', 'firewall'),
    dev('modem', 'modem'),
    dev('ap-new', 'access_point', 'planned'),
    dev('nas-01', 'nas'),
    dev('phone', 'phone'),
  ];

  it('orders the restart from power and internet outwards', () => {
    expect(bootOrder(devices).map((g) => g.map((d) => d.name))).toEqual([
      ['modem'],
      ['fw-01'],
      ['sw-core'],
      ['nas-01'],
    ]);
  });

  it('builds the sections and hides guest Wi-Fi unless asked', () => {
    const input = {
      siteName: 'Home',
      generatedOn: '2026-12-17',
      revision: 'r42',
      devices,
      contacts: [
        { name: 'Vendor Co', kind: 'vendor', callOrder: 50 },
        {
          name: 'FiberNet',
          kind: 'isp',
          phone: '555-0100',
          accountRef: 'A-1',
          downMbps: 1000,
          upMbps: 1000,
          callOrder: 10,
        },
      ],
      ssids: [
        { name: 'Home', security: 'wpa3', guest: false },
        { name: 'Guest', security: 'wpa2', guest: true },
      ],
      includeGuest: false,
      runbooks: ['Internet is down'],
    };
    const b = buildBible(input);
    expect(b.sections.map((s) => s.title)).toEqual([
      'If the internet stops working',
      'Restart order',
      'What each box does',
      'Wi-Fi',
      'Who to call',
      'Runbooks',
    ]);
    const first = b.sections[0]!.blocks[0]!;
    expect(first.kind === 'steps' && first.items[3]).toContain('FiberNet on 555-0100 and quote account A-1');
    const wifi = JSON.stringify(b.sections[3]);
    expect(wifi).not.toContain('Guest');
    expect(JSON.stringify(buildBible({ ...input, includeGuest: true }).sections[3])).toContain('Guest');
    const who = b.sections[4]!.blocks[0]!;
    expect(who.kind === 'table' && who.rows[0]![0]).toBe('FiberNet');
    const boxes = b.sections[2]!.blocks[0]!;
    expect(boxes.kind === 'table' && boxes.rows.map((r) => r[0])).toEqual([
      'modem',
      'fw-01',
      'sw-core',
      'nas-01',
    ]);
  });
});
