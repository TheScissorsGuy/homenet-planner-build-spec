/**
 * "If I'm not around" handover pack: one printable guide for a partner or house-sitter, put
 * together from the plan so it never goes stale. It reuses the Network Bible's first aid and
 * contacts, and adds the restart order from the power-loss playbook, floor-plan snippets showing
 * where each box is, what the lights mean, and where the passwords are kept (never the passwords).
 */
import { z } from 'zod';
import { zNullableStr } from './schemas/common.js';
import { looksLikeSecret } from './schemas/docs.js';
import type { DeviceLight } from './schemas/device.js';
import type { DeviceType } from './enums.js';
import { DEVICE_TYPE_LABELS } from './enums.js';
import {
  DEVICE_DOES,
  INFRA_TYPES,
  internetDownSection,
  whoToCallSection,
  type Bible,
  type BibleBlock,
  type BibleContact,
  type BibleSection,
  type BibleSsid,
} from './docs.js';

// ---------------------------------------------------------------- no secrets

/**
 * Whether text looks like it holds a secret rather than says where one is kept: "password: x",
 * "PIN 1234", a WireGuard-style key, a long hex or base64 string. Errs on the side of refusing;
 * the person can rephrase ("in Bitwarden under Router").
 */
export function mayHoldSecret(text: string | null | undefined): boolean {
  if (!text) return false;
  if (looksLikeSecret(text)) return true;
  if (/\b(pass(word|wd|phrase|code)?|pwd|pin|psk|wpa key|secret)\b\s*(is\b|[:=])\s*\S+/i.test(text))
    return true;
  if (/\bpin\s+\d{4,}\b/i.test(text)) return true;
  if (/[A-Za-z0-9+/]{40,}={0,2}/.test(text)) return true;
  if (/\b[0-9a-f]{32,}\b/i.test(text)) return true;
  return false;
}

const zNoSecret = (max: number) =>
  zNullableStr(max).refine((v) => !mayHoldSecret(v), {
    message: 'This looks like a password or key. Say where it is kept instead (e.g. "Bitwarden › Router").',
  });

export const zHandoverSettings = z.object({
  /** A note from the owner at the top of the pack. */
  intro: zNoSecret(2000),
  /** Where passwords are kept, e.g. "Bitwarden family vault; emergency kit in the desk drawer". */
  passwordsKeptIn: zNoSecret(300),
  /** Where the Wi-Fi passwords are, if not the same place (blank lines are printed otherwise). */
  wifiPasswordsKeptIn: zNoSecret(300),
  /** Anything else: spare keys for the closet, the alarm company, the bins … */
  notes: zNoSecret(4000),
  includeGuest: z.boolean().default(true),
});
export type HandoverSettings = z.infer<typeof zHandoverSettings>;
export const DEFAULT_HANDOVER_SETTINGS: HandoverSettings = zHandoverSettings.parse({});

// ---------------------------------------------------------------- input

export interface HandoverDevice {
  id: string;
  name: string;
  type: DeviceType;
  room: string | null;
  floorId: string | null;
  rack: string | null;
  ip: string | null;
  onUps: boolean;
  credentialRef: string | null;
  lights: DeviceLight[];
  /** Position on its floor, mm (the device's own, its rack's, or its room's middle). */
  x: number | null;
  y: number | null;
}

export interface HandoverFloor {
  id: string;
  name: string;
  rooms: Array<{ name: string; polygon: Array<[number, number]> }>;
}

export interface HandoverInput {
  siteName: string;
  address: string | null;
  generatedOn: string;
  revision: string;
  settings: HandoverSettings;
  /** The playbook's boot order: stages of device ids, and whether the stage is network gear. */
  boot: Array<{ label: string; network: boolean; deviceIds: string[] }>;
  devices: HandoverDevice[];
  floors: HandoverFloor[];
  contacts: BibleContact[];
  ssids: BibleSsid[];
}

// ---------------------------------------------------------------- lights

/** What the lights usually mean, by type, for boxes nobody has described. */
export const TYPICAL_LIGHTS: Partial<Record<DeviceType, string>> = {
  modem:
    'Usually: power and internet/online lights steady = fine. Internet light off, red or blinking for minutes = provider problem: restart once, then call them.',
  ont: 'Usually: PON/fibre light steady = fine. LOS light red = the fibre signal is lost: call the provider (don’t unplug the green fibre cable).',
  firewall: 'Usually: power light on and port lights blinking with traffic = fine. No lights = no power.',
  router:
    'Usually: power and internet lights steady = fine. Internet light off or red = no connection from the modem.',
  switch:
    'Usually: each plugged-in port blinks green or orange with traffic. A port with no light = that cable or device is off.',
  access_point:
    'Usually: steady white, blue or green = working. Blinking for minutes, or orange/red = it lost its connection: check its cable.',
  ups: 'Usually: steady green = on mains. Beeping or a battery light = running on battery: power is out, save what you’re doing.',
};

const okLook = (d: HandoverDevice): string =>
  d.lights
    .filter((l) => l.ok)
    .map((l) => `${l.light}: ${l.looks}`)
    .join('; ');

// ---------------------------------------------------------------- floor-plan snippets

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function centroid(poly: Array<[number, number]>): [number, number] {
  const n = poly.length || 1;
  return [poly.reduce((a, p) => a + p[0], 0) / n, poly.reduce((a, p) => a + p[1], 0) / n];
}

/**
 * A plain floor-plan drawing: room outlines and names, and a numbered marker for each box.
 * Returns null when the floor has no room outlines to draw.
 */
export function floorSnippetSvg(
  floor: HandoverFloor,
  markers: Array<{ n: number; x: number; y: number }>,
  width = 500,
): { svg: string; w: number; h: number } | null {
  const pts = [
    ...floor.rooms.flatMap((r) => r.polygon),
    ...markers.map((m) => [m.x, m.y] as [number, number]),
  ];
  if (!floor.rooms.some((r) => r.polygon.length >= 3) || !pts.length) return null;
  const minX = Math.min(...pts.map((p) => p[0]));
  const minY = Math.min(...pts.map((p) => p[1]));
  const maxX = Math.max(...pts.map((p) => p[0]));
  const maxY = Math.max(...pts.map((p) => p[1]));
  const pad = 14;
  const k = (width - 2 * pad) / Math.max(1, maxX - minX);
  const h = Math.round((maxY - minY) * k + 2 * pad);
  const X = (v: number) => (pad + (v - minX) * k).toFixed(1);
  const Y = (v: number) => (pad + (v - minY) * k).toFixed(1);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}">`,
    `<rect width="${width}" height="${h}" fill="#ffffff"/>`,
  ];
  for (const r of floor.rooms) {
    if (r.polygon.length < 3) continue;
    parts.push(
      `<polygon points="${r.polygon.map((p) => `${X(p[0])},${Y(p[1])}`).join(' ')}" fill="#f3f4f6" stroke="#6b7280" stroke-width="1.2"/>`,
    );
    const [cx, cy] = centroid(r.polygon);
    parts.push(
      `<text x="${X(cx)}" y="${Y(cy)}" font-family="sans-serif" font-size="10" fill="#4b5563" text-anchor="middle">${esc(r.name)}</text>`,
    );
  }
  // Markers that share a spot (a rack full of boxes) fan out so each number stays readable.
  const seen = new Map<string, number>();
  for (const m of markers) {
    const key = `${Math.round(m.x / 300)}:${Math.round(m.y / 300)}`;
    const i = seen.get(key) ?? 0;
    seen.set(key, i + 1);
    const cx = Number(X(m.x)) + (i % 4) * 17;
    const cy = Number(Y(m.y)) + 14 + Math.floor(i / 4) * 17;
    parts.push(
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="8" fill="#1f2937"/>`,
      `<text x="${cx.toFixed(1)}" y="${(cy + 3.5).toFixed(1)}" font-family="sans-serif" font-size="9" font-weight="bold" fill="#ffffff" text-anchor="middle">${m.n}</text>`,
    );
  }
  parts.push('</svg>');
  return { svg: parts.join(''), w: width, h };
}

// ---------------------------------------------------------------- the pack

const where = (d: HandoverDevice) => [d.room, d.rack].filter(Boolean).join(' · ') || '—';

/** Put the handover pack together. Pure: the server gathers the input from the plan. */
export function buildHandover(input: HandoverInput): Bible {
  const { settings } = input;
  const byId = new Map(input.devices.map((d) => [d.id, d]));
  const sections: BibleSection[] = [];

  // Key boxes, numbered once for the whole pack: restart order first, then other infrastructure.
  const key: HandoverDevice[] = [];
  for (const st of input.boot) for (const id of st.deviceIds) if (byId.has(id)) key.push(byId.get(id)!);
  for (const d of input.devices) if (INFRA_TYPES.has(d.type) && !key.includes(d)) key.push(d);
  const num = new Map(key.map((d, i) => [d.id, i + 1]));
  const label = (d: HandoverDevice) => `${num.get(d.id)}. ${d.name}`;

  // 1. Read this first
  const first: BibleBlock[] = [];
  if (settings.intro) first.push({ kind: 'para', text: settings.intro });
  first.push({
    kind: 'steps',
    items: [
      'Most problems are fixed by restarting the equipment in the right order (see "Restart order").',
      'A restart means: unplug it, wait 30 seconds, plug it back in. Never press a "reset" pinhole.',
      settings.passwordsKeptIn
        ? `Passwords are kept in: ${settings.passwordsKeptIn}. They are never written in this pack.`
        : 'Passwords are never written in this pack. Ask the owner where they are kept.',
      'The numbers next to each box (like "3. sw-core") match the markers on the floor plans.',
    ],
  });
  sections.push({ title: 'Read this first', blocks: first });

  // 2. First aid
  sections.push(internetDownSection(input.contacts));

  // 3. Restart order, from the playbook (dependency-aware)
  const stages = input.boot
    .map((st) => ({
      ...st,
      devs: st.deviceIds.map((id) => byId.get(id)).filter((d): d is HandoverDevice => !!d),
    }))
    .filter((st) => st.devs.length);
  const netSteps = stages.filter((st) => st.network).length;
  sections.push({
    title: 'Restart order',
    blocks: stages.length
      ? [
          {
            kind: 'para',
            text: 'Turn things off in any order. Turn them back on top to bottom, waiting for each step to settle.',
          },
          {
            kind: 'table',
            head: ['Step', 'Box', 'Where', 'Ready when', 'Wait'],
            widths: [0.08, 0.27, 0.22, 0.3, 0.13],
            rows: stages.map((st, i) => [
              String(i + 1),
              st.devs.map(label).join('\n'),
              [...new Set(st.devs.map(where))].join('\n'),
              st.devs
                .map((d) => okLook(d))
                .filter(Boolean)
                .join('\n') || 'Lights steady',
              i === stages.length - 1 ? '—' : st.network ? '2 min' : '5 min',
            ]),
          },
          ...(netSteps && netSteps < stages.length
            ? [
                {
                  kind: 'note',
                  text: `The internet and Wi-Fi only need steps 1–${netSteps}. The rest are home servers (files, cameras, smart home); they can wait.`,
                } as BibleBlock,
              ]
            : []),
        ]
      : [{ kind: 'para', text: 'No equipment is recorded yet.' }],
  });

  // 4. Where the equipment is: a snippet per floor, then a table
  const where_: BibleBlock[] = [];
  for (const f of input.floors) {
    const marks = key
      .filter((d) => d.floorId === f.id && d.x != null && d.y != null)
      .map((d) => ({ n: num.get(d.id)!, x: d.x!, y: d.y! }));
    if (!marks.length) continue;
    const fig = floorSnippetSvg(f, marks);
    if (fig) where_.push({ kind: 'figure', ...fig, caption: f.name });
  }
  if (key.length)
    where_.push({
      kind: 'table',
      head: ['#', 'Box', 'What it does', 'Where'],
      widths: [0.06, 0.2, 0.47, 0.27],
      rows: key.map((d) => [
        String(num.get(d.id)),
        d.name,
        `${DEVICE_DOES[d.type] ?? DEVICE_TYPE_LABELS[d.type]}${d.onUps ? ' On battery backup.' : ''}`,
        where(d),
      ]),
    });
  sections.push({
    title: 'Where the equipment is',
    blocks: where_.length ? where_ : [{ kind: 'para', text: 'No equipment is recorded yet.' }],
  });

  // 5. What the lights mean
  const lightRows: string[][] = [];
  const typical: string[] = [];
  for (const d of key) {
    if (d.lights.length) for (const l of d.lights) lightRows.push([label(d), l.light, l.looks, l.means]);
    else if (TYPICAL_LIGHTS[d.type]) typical.push(`${label(d)}: ${TYPICAL_LIGHTS[d.type]}`);
  }
  sections.push({
    title: 'What the lights mean',
    blocks: [
      ...(lightRows.length
        ? [
            {
              kind: 'table',
              head: ['Box', 'Light', 'Looks like', 'Means'],
              widths: [0.22, 0.16, 0.2, 0.42],
              rows: lightRows,
            } as BibleBlock,
          ]
        : []),
      ...(typical.length ? [{ kind: 'steps', items: typical } as BibleBlock] : []),
      ...(!lightRows.length && !typical.length
        ? [{ kind: 'para', text: 'No lights described yet.' } as BibleBlock]
        : []),
    ],
  });

  // 6. Wi-Fi
  const ssids = input.ssids.filter((s) => settings.includeGuest || !s.guest);
  const wifiKept = settings.wifiPasswordsKeptIn ?? settings.passwordsKeptIn;
  sections.push({
    title: 'Wi-Fi',
    blocks: ssids.length
      ? [
          {
            kind: 'table',
            head: ['Network name', 'For'],
            widths: [0.5, 0.5],
            rows: ssids.map((s) => [
              `${s.name}${s.hidden ? ' (hidden)' : ''}`,
              s.guest ? 'Guests' : s.vlan ? s.vlan : 'Household',
            ]),
          },
          wifiKept
            ? { kind: 'note', text: `The Wi-Fi passwords are kept in: ${wifiKept}.` }
            : { kind: 'note', text: 'Passwords are not stored in HomeNet Planner. Write them below in pen.' },
          ...(wifiKept ? [] : ssids.map((s): BibleBlock => ({ kind: 'fill', label: `${s.name} password` }))),
        ]
      : [{ kind: 'para', text: 'No Wi-Fi networks recorded.' }],
  });

  // 7. Who to call
  sections.push(whoToCallSection(input.contacts));

  // 8. Where the passwords are kept
  const refs = key.filter((d) => d.credentialRef);
  sections.push({
    title: 'Where the passwords are kept',
    blocks: [
      {
        kind: 'para',
        text: settings.passwordsKeptIn
          ? `All passwords are kept in: ${settings.passwordsKeptIn}.`
          : 'Ask the owner where the passwords are kept.',
      },
      ...(refs.length
        ? [
            {
              kind: 'table',
              head: ['Box', 'Its login is kept in'],
              widths: [0.35, 0.65],
              rows: refs.map((d) => [label(d), d.credentialRef!]),
            } as BibleBlock,
          ]
        : []),
      { kind: 'note', text: 'This pack never contains passwords, only where to find them.' },
    ],
  });

  if (settings.notes)
    sections.push({ title: 'Other notes', blocks: [{ kind: 'para', text: settings.notes }] });

  return {
    title: `If I'm not around: ${input.siteName}`,
    subtitle: input.address ? `${input.address} · home network handover` : 'Home network handover',
    revision: input.revision,
    generatedOn: input.generatedOn,
    sections,
  };
}
