import { describe, expect, it } from 'vitest';
import {
  buildHandover,
  floorSnippetSvg,
  mayHoldSecret,
  zHandoverSettings,
  type HandoverDevice,
  type HandoverInput,
} from './handover.js';
import type { BibleBlock } from './docs.js';

const dev = (over: Partial<HandoverDevice>): HandoverDevice => ({
  id: 'x',
  name: 'x',
  type: 'switch',
  room: 'Closet',
  floorId: 'g',
  rack: 'Rack',
  ip: null,
  onUps: false,
  credentialRef: null,
  lights: [],
  x: 6000,
  y: 900,
  ...over,
});

const input = (over: Partial<HandoverInput> = {}): HandoverInput => ({
  siteName: 'Home',
  address: '1 Main St',
  generatedOn: '2026-12-21',
  revision: 'r1',
  settings: zHandoverSettings.parse({ passwordsKeptIn: 'Bitwarden family vault' }),
  boot: [
    { label: 'Internet edge', network: true, deviceIds: ['modem'] },
    { label: 'Firewall', network: true, deviceIds: ['fw'] },
    { label: 'Storage', network: false, deviceIds: ['nas'] },
  ],
  devices: [
    dev({
      id: 'modem',
      name: 'ISP modem',
      type: 'modem',
      lights: [
        { light: 'Online', looks: 'solid white', means: 'Connected to the provider', ok: true },
        { light: 'Online', looks: 'blinking', means: 'Still connecting; wait 5 minutes', ok: false },
      ],
    }),
    dev({ id: 'fw', name: 'fw-01', type: 'firewall', credentialRef: 'Bitwarden › fw-01' }),
    dev({ id: 'nas', name: 'nas-01', type: 'nas', floorId: 'u', x: 8000, y: 2000 }),
    dev({
      id: 'ap',
      name: 'ap-up',
      type: 'access_point',
      floorId: 'u',
      x: 9000,
      y: 3000,
      room: 'Hall',
      rack: null,
    }),
    dev({ id: 'tv', name: 'living-tv', type: 'tv' }),
  ],
  floors: [
    {
      id: 'g',
      name: 'Ground floor',
      rooms: [
        {
          name: 'Closet',
          polygon: [
            [5500, 0],
            [7000, 0],
            [7000, 1800],
            [5500, 1800],
          ],
        },
      ],
    },
    {
      id: 'u',
      name: 'Upstairs',
      rooms: [
        {
          name: 'Hall <&>',
          polygon: [
            [5500, 0],
            [11000, 0],
            [11000, 9000],
            [5500, 9000],
          ],
        },
      ],
    },
  ],
  contacts: [{ name: 'FibreCo', kind: 'isp', phone: '0800 123', accountRef: 'A-77' }],
  ssids: [
    { name: 'Home', security: 'wpa3', guest: false },
    { name: 'Guests', security: 'wpa2', guest: true },
  ],
  ...over,
});

const section = (b: ReturnType<typeof buildHandover>, title: string) =>
  b.sections.find((s) => s.title === title)!;
const table = (blocks: BibleBlock[]) =>
  blocks.find((x) => x.kind === 'table') as Extract<BibleBlock, { kind: 'table' }>;

describe('buildHandover', () => {
  it('has the sections a house-sitter needs, in order', () => {
    expect(buildHandover(input()).sections.map((s) => s.title)).toEqual([
      'Read this first',
      'If the internet stops working',
      'Restart order',
      'Where the equipment is',
      'What the lights mean',
      'Wi-Fi',
      'Who to call',
      'Where the passwords are kept',
    ]);
  });

  it('follows the playbook order, says when each step is ready, and which steps the internet needs', () => {
    const r = section(buildHandover(input()), 'Restart order');
    expect(table(r.blocks).rows).toEqual([
      ['1', '1. ISP modem', 'Closet · Rack', 'Online: solid white', '2 min'],
      ['2', '2. fw-01', 'Closet · Rack', 'Lights steady', '2 min'],
      ['3', '3. nas-01', 'Closet · Rack', 'Lights steady', '—'],
    ]);
    expect(r.blocks.some((b) => b.kind === 'note' && b.text.includes('only need steps 1–2'))).toBe(true);
  });

  it('numbers boxes once and draws them on each floor', () => {
    const w = section(buildHandover(input()), 'Where the equipment is');
    const figs = w.blocks.filter((b) => b.kind === 'figure');
    expect(figs.map((f) => f.kind === 'figure' && f.caption)).toEqual(['Ground floor', 'Upstairs']);
    // The TV is not infrastructure, so it gets no number.
    expect(table(w.blocks).rows.map((r) => r[1])).toEqual(['ISP modem', 'fw-01', 'nas-01', 'ap-up']);
  });

  it('uses described lights, and typical meanings for boxes nobody described', () => {
    const l = section(buildHandover(input()), 'What the lights mean');
    expect(table(l.blocks).rows).toHaveLength(2);
    const steps = l.blocks.find((b) => b.kind === 'steps');
    expect(steps?.kind === 'steps' && steps.items.map((x) => x.split(':')[0])).toEqual([
      '2. fw-01',
      '4. ap-up',
    ]);
  });

  it('says where passwords are kept, never what they are', () => {
    const b = buildHandover(input());
    const p = section(b, 'Where the passwords are kept');
    expect(p.blocks[0]).toEqual({ kind: 'para', text: 'All passwords are kept in: Bitwarden family vault.' });
    expect(table(p.blocks).rows).toEqual([['2. fw-01', 'Bitwarden › fw-01']]);
    const wifi = section(b, 'Wi-Fi');
    expect(wifi.blocks.some((x) => x.kind === 'fill')).toBe(false);
    expect(wifi.blocks).toContainEqual({
      kind: 'note',
      text: 'The Wi-Fi passwords are kept in: Bitwarden family vault.',
    });
  });

  it('leaves lines to write Wi-Fi passwords in when no place is given, and can leave guests out', () => {
    const settings = zHandoverSettings.parse({ includeGuest: false });
    const wifi = section(buildHandover(input({ settings })), 'Wi-Fi');
    expect(wifi.blocks.filter((x) => x.kind === 'fill')).toEqual([{ kind: 'fill', label: 'Home password' }]);
  });

  it("adds the owner's note and other notes", () => {
    const settings = zHandoverSettings.parse({
      intro: 'Thanks for looking after the cat.',
      notes: 'Bins go out Tuesday.',
    });
    const b = buildHandover(input({ settings }));
    expect(b.sections[0]!.blocks[0]).toEqual({ kind: 'para', text: 'Thanks for looking after the cat.' });
    expect(b.sections.at(-1)!.title).toBe('Other notes');
  });
});

describe('floorSnippetSvg', () => {
  it('scales the floor to the width and escapes room names', () => {
    const f = floorSnippetSvg(input().floors[1]!, [{ n: 3, x: 8000, y: 2000 }], 500)!;
    expect(f.w).toBe(500);
    expect(f.h).toBe(Math.round(9000 * ((500 - 28) / 5500) + 28));
    expect(f.svg).toContain('Hall &lt;&amp;&gt;');
    expect(f.svg).toContain('>3</text>');
  });
  it('draws nothing for a floor without room outlines', () => {
    expect(floorSnippetSvg({ id: 'x', name: 'x', rooms: [] }, [{ n: 1, x: 0, y: 0 }])).toBeNull();
  });
});

describe('no secrets in the pack', () => {
  it('refuses text that looks like a password or key', () => {
    for (const t of [
      'password: hunter2',
      'The Wi-Fi password is hunter2',
      'PIN 4821',
      'wg key aGVsbG8gd29ybGQgdGhpcyBpcyBhIGZha2Uga2V5IGZvciB0ZXN0cw==',
    ]) {
      expect(mayHoldSecret(t), t).toBe(true);
    }
    for (const t of [
      'Bitwarden family vault',
      'In the red notebook in the desk drawer',
      'Call Sam on 0412 555 018',
    ]) {
      expect(mayHoldSecret(t), t).toBe(false);
    }
    expect(zHandoverSettings.safeParse({ passwordsKeptIn: 'password = hunter2' }).success).toBe(false);
  });
});
