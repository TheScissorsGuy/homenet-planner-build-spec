/**
 * Docs model (§12, §10.6): pure functions the server's PDF renderer and the app share.
 *
 * - Print presets: paper sizes, orientation choice and the page layout (content area, title
 *   block, legend strip) every printed diagram or report uses.
 * - Label sheets: common Avery-style layouts and the grid math to place N labels, skipping
 *   labels already used on a part-used sheet.
 * - Wiki: slugs, [[wiki links]], backlinks, and runbook templates.
 * - Standards: the device naming check.
 * - Network Bible: a plain-English emergency guide assembled from plan data.
 *
 * All lengths are PDF points (1/72 in), the unit pdfkit draws in.
 */
import { DEVICE_TYPE_LABELS, type DeviceType } from './enums.js';
import { dateState, type DateState } from './lifecycle.js';
import type { LegendEntry, NameCase, PaperKey, Standards } from './schemas/docs.js';

export const PT_PER_IN = 72;
export const PT_PER_MM = 72 / 25.4;
const mm = (v: number) => v * PT_PER_MM;
const inch = (v: number) => v * PT_PER_IN;

// ---------------------------------------------------------------- paper & presets

export interface Paper {
  key: PaperKey;
  label: string;
  /** Portrait width × height in points. */
  w: number;
  h: number;
  margin: number;
}

export const PAPERS: Record<PaperKey, Paper> = {
  letter: { key: 'letter', label: 'Letter (8.5 × 11 in)', w: inch(8.5), h: inch(11), margin: inch(0.5) },
  a4: { key: 'a4', label: 'A4 (210 × 297 mm)', w: mm(210), h: mm(297), margin: mm(12) },
  tabloid: { key: 'tabloid', label: 'Tabloid (11 × 17 in)', w: inch(11), h: inch(17), margin: inch(0.5) },
  a3: { key: 'a3', label: 'A3 (297 × 420 mm)', w: mm(297), h: mm(420), margin: mm(12) },
  poster: { key: 'poster', label: 'Poster (18 × 24 in)', w: inch(18), h: inch(24), margin: inch(0.75) },
  /** A half-letter card sized to tape inside a rack door or onto a closet wall. */
  tape: {
    key: 'tape',
    label: 'Tape-to-the-rack (5.5 × 8.5 in)',
    w: inch(5.5),
    h: inch(8.5),
    margin: inch(0.3),
  },
};

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageLayout {
  pageW: number;
  pageH: number;
  landscape: boolean;
  /** Where the diagram or report body goes. */
  content: Rect;
  titleBlock: Rect;
  /** Empty (h = 0) when there's no legend. */
  legend: Rect;
}

/**
 * Lay out one page: the title block runs along the bottom (a strip on the right for a legend),
 * and the content fills the rest. `auto` orientation matches the content's aspect ratio.
 */
export function pageLayout(
  paperKey: PaperKey,
  orientation: 'portrait' | 'landscape' | 'auto',
  opts: { contentAspect?: number; legendRows?: number } = {},
): PageLayout {
  const p = PAPERS[paperKey];
  const landscape = orientation === 'auto' ? (opts.contentAspect ?? 0) > 1 : orientation === 'landscape';
  const pageW = landscape ? p.h : p.w;
  const pageH = landscape ? p.w : p.h;
  const small = paperKey === 'tape';
  const blockH = small ? 44 : 58;
  const inner = { x: p.margin, y: p.margin, w: pageW - 2 * p.margin, h: pageH - 2 * p.margin };
  const rows = Math.max(0, opts.legendRows ?? 0);
  // Legend sits beside the title block: columns of up to 4 rows, each ~120pt wide.
  const legendCols = rows ? Math.ceil(rows / 4) : 0;
  const legendW = Math.min(legendCols * (small ? 90 : 120), inner.w * 0.6);
  const blockY = inner.y + inner.h - blockH;
  return {
    pageW,
    pageH,
    landscape,
    content: { x: inner.x, y: inner.y, w: inner.w, h: inner.h - blockH - 8 },
    titleBlock: { x: inner.x, y: blockY, w: inner.w - legendW, h: blockH },
    legend: { x: inner.x + inner.w - legendW, y: blockY, w: legendW, h: rows ? blockH : 0 },
  };
}

/** Scale and centre a w×h drawing inside a box, never enlarging past `maxScale`. */
export function fitInto(box: Rect, w: number, h: number, maxScale = 4): Rect & { scale: number } {
  const scale = Math.min(box.w / Math.max(w, 1), box.h / Math.max(h, 1), maxScale);
  const fw = w * scale;
  const fh = h * scale;
  return { x: box.x + (box.w - fw) / 2, y: box.y + (box.h - fh) / 2, w: fw, h: fh, scale };
}

/** Width/height of an SVG from its viewBox (or width/height attributes). */
export function svgSize(svg: string): { w: number; h: number } | null {
  const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(svg);
  if (vb) return { w: Number(vb[1]), h: Number(vb[2]) };
  const w = /<svg[^>]*\swidth\s*=\s*["']([\d.]+)/i.exec(svg);
  const h = /<svg[^>]*\sheight\s*=\s*["']([\d.]+)/i.exec(svg);
  return w && h ? { w: Number(w[1]), h: Number(h[1]) } : null;
}

// ---------------------------------------------------------------- label sheets

export interface LabelSheet {
  key: string;
  label: string;
  paper: 'letter' | 'a4';
  cols: number;
  rows: number;
  /** One label, in points. */
  w: number;
  h: number;
  /** Top-left of the first label. */
  left: number;
  top: number;
  /** Distance from one label's left (top) edge to the next one's. */
  pitchX: number;
  pitchY: number;
  /** What it suits; the Labels page filters by this. */
  suits: Array<'asset' | 'cable' | 'patch' | 'wifi'>;
}

const sheet = (
  key: string,
  label: string,
  paper: 'letter' | 'a4',
  cols: number,
  rows: number,
  size: [number, number],
  origin: [number, number],
  pitch: [number, number],
  suits: LabelSheet['suits'],
): LabelSheet => ({
  key,
  label,
  paper,
  cols,
  rows,
  w: size[0],
  h: size[1],
  left: origin[0],
  top: origin[1],
  pitchX: pitch[0],
  pitchY: pitch[1],
  suits,
});

/** Common sheet layouts (dimensions from the published templates). */
export const LABEL_SHEETS: LabelSheet[] = [
  sheet(
    'avery-5160',
    'Avery 5160 / 8160 — 1 × 2⅝ in, 30 per sheet',
    'letter',
    3,
    10,
    [inch(2.625), inch(1)],
    [inch(0.1875), inch(0.5)],
    [inch(2.75), inch(1)],
    ['asset', 'patch'],
  ),
  sheet(
    'avery-5167',
    'Avery 5167 — ½ × 1¾ in, 80 per sheet',
    'letter',
    4,
    20,
    [inch(1.75), inch(0.5)],
    [inch(0.28125), inch(0.5)],
    [inch(2.0625), inch(0.5)],
    ['cable', 'patch'],
  ),
  sheet(
    'avery-5163',
    'Avery 5163 — 2 × 4 in, 10 per sheet',
    'letter',
    2,
    5,
    [inch(4), inch(2)],
    [inch(0.15625), inch(0.5)],
    [inch(4.1875), inch(2)],
    ['asset', 'wifi'],
  ),
  sheet(
    'avery-5371',
    'Avery 5371 business cards — 2 × 3½ in, 10 per sheet',
    'letter',
    2,
    5,
    [inch(3.5), inch(2)],
    [inch(0.75), inch(0.5)],
    [inch(3.5), inch(2)],
    ['wifi'],
  ),
  sheet(
    'avery-l7160',
    'Avery L7160 — 63.5 × 38.1 mm, 21 per sheet',
    'a4',
    3,
    7,
    [mm(63.5), mm(38.1)],
    [mm(7.2), mm(15.15)],
    [mm(66), mm(38.1)],
    ['asset', 'patch'],
  ),
  sheet(
    'avery-l7651',
    'Avery L7651 — 38.1 × 21.2 mm, 65 per sheet',
    'a4',
    5,
    13,
    [mm(38.1), mm(21.2)],
    [mm(4.75), mm(10.7)],
    [mm(40.6), mm(21.2)],
    ['cable', 'patch', 'asset'],
  ),
  sheet(
    'avery-c32011',
    'Avery C32011 business cards — 85 × 54 mm, 10 per sheet',
    'a4',
    2,
    5,
    [mm(85), mm(54)],
    [mm(15), mm(13.5)],
    [mm(95), mm(54)],
    ['wifi'],
  ),
];

export const labelSheet = (key: string): LabelSheet | undefined => LABEL_SHEETS.find((s) => s.key === key);

export interface PlacedLabel extends Rect {
  page: number;
  /** Index into the items passed in. */
  item: number;
}

/**
 * Place `count` labels on sheets, row by row, starting after `skip` already-used labels on the
 * first sheet. Returns one rect per label, in points from the page's top-left.
 */
export function placeLabels(s: LabelSheet, count: number, skip = 0): PlacedLabel[] {
  const perPage = s.cols * s.rows;
  const start = Math.max(0, Math.min(skip, perPage - 1));
  const out: PlacedLabel[] = [];
  for (let i = 0; i < count; i++) {
    const slot = start + i;
    const page = Math.floor(slot / perPage);
    const onPage = slot % perPage;
    const row = Math.floor(onPage / s.cols);
    const col = onPage % s.cols;
    out.push({ page, item: i, x: s.left + col * s.pitchX, y: s.top + row * s.pitchY, w: s.w, h: s.h });
  }
  return out;
}

export const sheetsNeeded = (s: LabelSheet, count: number, skip = 0): number =>
  count === 0 ? 0 : Math.ceil((Math.min(skip, s.cols * s.rows - 1) + count) / (s.cols * s.rows));

/**
 * Shrink a font size until `text` fits `width`, given an average glyph width ratio. The PDF
 * renderer measures exactly; this is the estimate the app uses for previews.
 */
export function fitFontSize(text: string, width: number, max: number, min = 5, ratio = 0.55): number {
  if (!text) return max;
  return Math.max(min, Math.min(max, width / (text.length * ratio)));
}

// ---------------------------------------------------------------- wiki

/** "How to restore the NAS!" → "how-to-restore-the-nas" */
export function slugify(title: string): string {
  return (
    title
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120)
      .replace(/-+$/g, '') || 'page'
  );
}

/** Make a slug unique against those already taken: "x", "x-2", "x-3" … */
export function uniqueSlug(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) {
    const s = `${base}-${i}`;
    if (!used.has(s)) return s;
  }
}

export interface WikiRef {
  /** "page" for [[Page title]], otherwise an entity type such as "device". */
  kind: string;
  target: string;
  /** Text to show: the part after "|", or the target. */
  text: string;
}

const WIKI_LINK = /\[\[([^\]|\n]{1,200})(?:\|([^\]\n]{1,200}))?\]\]/g;
const ENTITY_PREFIXES = ['device', 'service', 'project', 'vlan', 'ssid', 'rack', 'room'] as const;

/**
 * Find `[[Page title]]`, `[[Page title|shown text]]` and `[[device:nas-01]]` references in a
 * page body. Entity refs name the thing (device name, VLAN id or name …); the server resolves them.
 */
export function parseWikiRefs(body: string): WikiRef[] {
  const out: WikiRef[] = [];
  const seen = new Set<string>();
  for (const m of body.matchAll(WIKI_LINK)) {
    const raw = m[1]!.trim();
    const colon = raw.indexOf(':');
    const prefix = colon > 0 ? raw.slice(0, colon).trim().toLowerCase() : '';
    const isEntity = (ENTITY_PREFIXES as readonly string[]).includes(prefix);
    const ref: WikiRef = {
      kind: isEntity ? prefix : 'page',
      target: isEntity ? raw.slice(colon + 1).trim() : raw,
      text: (m[2] ?? (isEntity ? raw.slice(colon + 1) : raw)).trim(),
    };
    const key = `${ref.kind}:${ref.target.toLowerCase()}`;
    if (ref.target && !seen.has(key)) {
      seen.add(key);
      out.push(ref);
    }
  }
  return out;
}

/**
 * Rewrite wiki refs to ordinary markdown links using a resolver (null = unresolved, shown as
 * plain text with a marker so broken links are visible).
 */
export function renderWikiRefs(body: string, resolve: (ref: WikiRef) => string | null): string {
  return body.replace(WIKI_LINK, (_all, target: string, text?: string) => {
    const [ref] = parseWikiRefs(`[[${target}${text ? `|${text}` : ''}]]`);
    if (!ref) return _all;
    const url = resolve(ref);
    const label = ref.text.replace(/[[\]]/g, '');
    return url ? `[${label}](${url})` : `${label} (missing page)`;
  });
}

export interface WikiTemplate {
  key: string;
  title: string;
  description: string;
  /** Device types this suits; used to offer it from a device's Wiki tab. */
  forTypes?: DeviceType[];
  /** Body with {{device}} and {{site}} placeholders. */
  body: string;
}

export const WIKI_TEMPLATES: WikiTemplate[] = [
  {
    key: 'restore-nas',
    title: 'How to restore {{device}}',
    description: 'Get files back after a disk, NAS or backup failure.',
    forTypes: ['nas', 'server', 'hypervisor'],
    body: `## When to use this
{{device}} is down, a disk failed, or files were deleted.

## Before you start
- Do **not** reformat or initialise any disk.
- Find the most recent good backup (see "Where backups go" below).

## Steps
1. Check the front panel lights and note any amber/red disk.
2. Log in to the admin page (see [[device:{{device}}]] for its address).
3. If a single disk failed: replace it with the same size or larger, then start a repair.
4. If files were deleted: restore from the snapshot or backup job.
5. Write what happened in the Journal.

## Where backups go
- Local:
- Off-site:

## Who to call
See the Network Bible's "Who to call" page.
`,
  },
  {
    key: 'internet-down',
    title: 'Internet is down',
    description: 'A calm checklist for when nothing loads.',
    body: `## 1. Is it just one device?
Try a second phone or laptop. If that works, restart the first device.

## 2. Restart in order
Unplug, wait 30 seconds, plug back in, and wait for each to settle before the next:
1. Modem / ONT
2. Router / firewall
3. Main switch
4. Wi-Fi access points

## 3. Still down?
Check the provider's outage page from a phone on mobile data, then call them (see Contacts).
Have the account reference ready.
`,
  },
  {
    key: 'replace-device',
    title: 'Replace {{device}}',
    description: 'Swap a failed box for a spare without losing settings.',
    body: `## Before
- Spare on hand? Check Inventory → Spares.
- Latest config backup:

## Swap
1. Label every cable before unplugging (see Cabling).
2. Move cables one at a time to the same ports.
3. Restore the configuration.
4. Update the serial number on [[device:{{device}}]].

## After
Check the Map for anything still red, and log the swap in the Journal.
`,
  },
  {
    key: 'power-outage',
    title: 'After a power cut',
    description: 'Bring things back in a safe order once power returns.',
    body: `1. Wait until power has been stable for a few minutes.
2. Check the UPS has power and is charging.
3. Start equipment in the boot order printed in the Network Bible.
4. Check storage and VMs came back cleanly.
5. Note the outage length in the Journal.
`,
  },
  {
    key: 'blank',
    title: 'New page',
    description: 'An empty page.',
    body: '',
  },
];

export function applyWikiTemplate(
  t: WikiTemplate,
  vars: { device?: string; site?: string },
): { title: string; body: string } {
  const fill = (s: string) =>
    s.replace(
      /\{\{(device|site)\}\}/g,
      (_m, k: 'device' | 'site') => vars[k] ?? (k === 'device' ? 'the device' : ''),
    );
  return { title: fill(t.title), body: fill(t.body) };
}

// ---------------------------------------------------------------- standards: naming

export interface NamingIssue {
  problem: 'case' | 'prefix';
  message: string;
  suggestion: string;
}

const CASE_TEST: Record<NameCase, RegExp> = {
  kebab: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  snake: /^[a-z0-9]+(?:_[a-z0-9]+)*$/,
  lower: /^[^A-Z\s]+$/,
  any: /^/,
};

function toCase(name: string, c: NameCase): string {
  const words = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (c === 'snake') return words.join('_');
  if (c === 'lower') return name.toLowerCase().replace(/\s+/g, '-');
  return words.join('-');
}

/** Check a device name against the naming standard. Empty = fine. */
export function checkName(name: string, type: DeviceType, naming: Standards['naming']): NamingIssue[] {
  if (!naming.enabled || naming.ignoreTypes.includes(type)) return [];
  const issues: NamingIssue[] = [];
  const cased = CASE_TEST[naming.case].test(name) ? name : toCase(name, naming.case);
  if (cased !== name)
    issues.push({
      problem: 'case',
      message: `"${name}" isn't ${NAME_CASE_LABELS_SHORT[naming.case]}`,
      suggestion: cased,
    });
  const prefix = naming.prefixes[type];
  if (prefix && !cased.startsWith(prefix)) {
    const label = DEVICE_TYPE_LABELS[type].toLowerCase();
    issues.push({
      problem: 'prefix',
      message: `${label} names should start with "${prefix}"`,
      suggestion: `${prefix}${cased}`,
    });
  }
  return issues;
}

export interface NameContext {
  type: DeviceType;
  room?: string | null;
  floor?: string | null;
}

/** Default pattern when Standards leaves it empty. */
export const DEFAULT_NAME_PATTERN = '{prefix}{room}-{n}';
export const NAME_PATTERN_TOKENS = ['{prefix}', '{type}', '{room}', '{floor}', '{n}', '{nn}'] as const;

/**
 * A name for a new device from the naming pattern: {prefix} is the type's prefix (or the type
 * itself followed by "-" when it has none), {room}/{floor} the location, {n}/{nn} the first number
 * that makes the name unique. Empty tokens drop out with their separator.
 */
export function suggestName(naming: Standards['naming'], ctx: NameContext, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  const word = (s: string | null | undefined) => (s ? toCase(s, 'kebab') : '');
  const typeWord = word(DEVICE_TYPE_LABELS[ctx.type]);
  const prefix = naming.prefixes[ctx.type] ?? `${typeWord}-`;
  const pattern = naming.pattern?.trim() || DEFAULT_NAME_PATTERN;
  const hasNumber = /\{nn?\}/.test(pattern);
  const render = (n: number) => {
    let out = pattern
      .replace(/\{prefix\}/g, prefix)
      .replace(/\{type\}/g, typeWord)
      .replace(/\{room\}/g, word(ctx.room))
      .replace(/\{floor\}/g, word(ctx.floor))
      .replace(/\{nn\}/g, String(n).padStart(2, '0'))
      .replace(/\{n\}/g, String(n));
    // Collapse separators left behind by empty tokens.
    out = out.replace(/([-_.])[-_.]+/g, '$1').replace(/^[-_.]+|[-_.]+$/g, '');
    if (naming.case !== 'any') {
      const keepPrefix = naming.prefixes[ctx.type];
      const cased = toCase(out, naming.case);
      out =
        keepPrefix && out.startsWith(keepPrefix)
          ? keepPrefix + toCase(out.slice(keepPrefix.length), naming.case)
          : cased;
    }
    return out || typeWord;
  };
  if (!hasNumber) {
    const base = render(1);
    if (!used.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) {
      const v = `${base}${naming.case === 'snake' ? '_' : '-'}${n}`;
      if (!used.has(v.toLowerCase())) return v;
    }
  }
  for (let n = 1; ; n++) {
    const v = render(n);
    if (!used.has(v.toLowerCase())) return v;
  }
}

const NAME_CASE_LABELS_SHORT: Record<NameCase, string> = {
  kebab: 'lowercase-with-dashes',
  snake: 'lowercase_with_underscores',
  lower: 'lowercase',
  any: '',
};

export const DEFAULT_LEGEND: LegendEntry[] = [
  { label: 'Planned', color: '#94a3b8', meaning: 'Not installed yet (dashed)' },
  { label: 'Active', color: '#22c55e', meaning: 'Installed and in use' },
  { label: 'Uplink', color: '#3b82f6', meaning: 'Switch-to-switch or WAN link' },
  { label: 'PoE', color: '#f59e0b', meaning: 'Powers the far end' },
];

// ---------------------------------------------------------------- contacts

export function renewalState(
  renewalDate: string | null | undefined,
  today: string,
  remindDays: number,
): DateState {
  return dateState(renewalDate, today, remindDays);
}

// ---------------------------------------------------------------- Network Bible

export interface BibleDevice {
  id: string;
  name: string;
  type: DeviceType;
  status: string;
  room?: string | null;
  rack?: string | null;
  model?: string | null;
  ip?: string | null;
  notes?: string | null;
  /** On a UPS outlet. */
  onUps?: boolean;
}

export interface BibleContact {
  name: string;
  kind: string;
  phone?: string | null;
  email?: string | null;
  url?: string | null;
  accountRef?: string | null;
  plan?: string | null;
  downMbps?: number | null;
  upMbps?: number | null;
  renewalDate?: string | null;
  notes?: string | null;
  callOrder?: number | null;
}

export interface BibleSsid {
  name: string;
  security: string;
  guest: boolean;
  hidden?: boolean;
  vlan?: string | null;
}

export interface BibleInput {
  siteName: string;
  address?: string | null;
  generatedOn: string;
  revision: string;
  devices: BibleDevice[];
  contacts: BibleContact[];
  ssids: BibleSsid[];
  includeGuest: boolean;
  /** Titles of runbook pages to point people at. */
  runbooks: string[];
}

export type BibleBlock =
  | { kind: 'para'; text: string }
  | { kind: 'steps'; items: string[] }
  | { kind: 'table'; head: string[]; rows: string[][]; widths?: number[] }
  | { kind: 'note'; text: string }
  | { kind: 'fill'; label: string }
  /** A drawing (an SVG made from the plan, e.g. a floor-plan snippet), `w`×`h` in its own units. */
  | { kind: 'figure'; svg: string; w: number; h: number; caption?: string };

export interface BibleSection {
  title: string;
  blocks: BibleBlock[];
}

export interface Bible {
  title: string;
  subtitle: string;
  revision: string;
  generatedOn: string;
  sections: BibleSection[];
}

/** Lower boots first. Power and the internet path come up before what depends on them. */
const BOOT_RANK: Partial<Record<DeviceType, number>> = {
  ups: 0,
  pdu: 0,
  ont: 1,
  modem: 1,
  router: 2,
  firewall: 2,
  switch: 3,
  access_point: 4,
  nas: 5,
  server: 6,
  hypervisor: 6,
  nvr: 7,
  mini_pc: 7,
  sbc: 7,
  iot_hub: 8,
};

/** Plain-English "what it does", by type. */
export const DEVICE_DOES: Partial<Record<DeviceType, string>> = {
  modem: 'Connects the house to the internet provider.',
  ont: "The fibre box: turns the provider's fibre into a normal network cable.",
  router: 'Shares the internet with everything in the house.',
  firewall: 'Shares the internet and keeps the outside out. Nothing works without it.',
  switch: 'Joins wired devices together. If it is off, wired things lose the network.',
  access_point: 'Provides Wi-Fi in its part of the house.',
  nas: 'Stores shared files and backups.',
  server: 'Runs home services.',
  hypervisor: 'Runs several virtual computers (home services).',
  sbc: 'A small computer running a home service.',
  mini_pc: 'A small computer running home services.',
  camera: 'Security camera.',
  nvr: 'Records the security cameras.',
  iot_hub: 'Controls smart-home devices.',
  ups: 'Battery backup: keeps key equipment on during short power cuts.',
  pdu: 'Power strip for the rack.',
  printer: 'Printer.',
};

/** Types that are infrastructure worth listing in "What each box does". */
export const INFRA_TYPES: ReadonlySet<DeviceType> = new Set([
  'modem',
  'ont',
  'router',
  'firewall',
  'switch',
  'access_point',
  'nas',
  'server',
  'hypervisor',
  'sbc',
  'mini_pc',
  'nvr',
  'iot_hub',
  'ups',
  'pdu',
]);

const where = (d: BibleDevice) => [d.room, d.rack].filter(Boolean).join(' · ') || '—';

export function bootOrder(devices: BibleDevice[]): BibleDevice[][] {
  const live = devices.filter((d) => d.status === 'active' && BOOT_RANK[d.type] !== undefined);
  const byRank = new Map<number, BibleDevice[]>();
  for (const d of live) {
    const r = BOOT_RANK[d.type]!;
    byRank.set(r, [...(byRank.get(r) ?? []), d]);
  }
  return [...byRank.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, ds]) => ds.sort((a, b) => a.name.localeCompare(b.name)));
}

const speed = (c: BibleContact) =>
  c.downMbps || c.upMbps ? `${c.downMbps ?? '?'} down / ${c.upMbps ?? '?'} up Mbps` : '';

/** Contacts in call order, then by name. */
export const sortContacts = (list: BibleContact[]): BibleContact[] =>
  [...list].sort((a, b) => (a.callOrder ?? 100) - (b.callOrder ?? 100) || a.name.localeCompare(b.name));

/** First aid for a dead connection, pointing at the first internet provider to call. */
export function internetDownSection(contacts: BibleContact[]): BibleSection {
  const isps = sortContacts(contacts).filter((c) => c.kind === 'isp');
  return {
    title: 'If the internet stops working',
    blocks: [
      {
        kind: 'steps',
        items: [
          'Check it is not just one device: try a second phone or laptop.',
          'Look at the lights on the internet box (modem / fibre box). Red or off usually means the provider has a problem.',
          'Restart the equipment in the order on the next page. Wait for each step to settle (about 2 minutes) before the next.',
          isps.length
            ? `Still down after 10 minutes? Call ${isps[0]!.name}${isps[0]!.phone ? ` on ${isps[0]!.phone}` : ''}${isps[0]!.accountRef ? ` and quote account ${isps[0]!.accountRef}` : ''}.`
            : 'Still down after 10 minutes? Call the internet provider (see "Who to call").',
        ],
      },
      {
        kind: 'note',
        text: 'Never press a "reset" pinhole: it erases the settings. A restart means unplug, wait 30 seconds, plug back in.',
      },
    ],
  };
}

/** Everyone to call, in call order. */
export function whoToCallSection(contacts: BibleContact[]): BibleSection {
  const list = sortContacts(contacts);
  return {
    title: 'Who to call',
    blocks: list.length
      ? [
          {
            kind: 'table',
            head: ['Who', 'For', 'Phone / web', 'Account / plan'],
            widths: [0.25, 0.2, 0.3, 0.25],
            rows: list.map((c) => [
              c.name,
              CONTACT_KIND_TEXT[c.kind] ?? c.kind,
              [c.phone, c.email, c.url].filter(Boolean).join('\n'),
              [c.accountRef ? `Acct ${c.accountRef}` : '', c.plan ?? '', speed(c)].filter(Boolean).join('\n'),
            ]),
          },
        ]
      : [{ kind: 'para', text: 'No contacts recorded. Add them under Docs → Contacts.' }],
  };
}

/**
 * Assemble the Network Bible. It reads like a note left for a house-sitter: what to try first,
 * which order to restart things, who to call and what each box is for. Wi-Fi passwords are never
 * stored, so the guide leaves a line to write them in by hand.
 */
export function buildBible(input: BibleInput): Bible {
  const sections: BibleSection[] = [];
  const active = input.devices.filter((d) => d.status === 'active');
  const order = bootOrder(input.devices);
  const contacts = sortContacts(input.contacts);

  sections.push(internetDownSection(contacts));

  sections.push({
    title: 'Restart order',
    blocks: order.length
      ? [
          { kind: 'para', text: 'Turn things off in any order. Turn them back on top to bottom:' },
          {
            kind: 'table',
            head: ['Step', 'Device', 'Where', 'Wait'],
            widths: [0.1, 0.4, 0.35, 0.15],
            rows: order.map((group, i) => [
              String(i + 1),
              group.map((d) => d.name).join(', '),
              [...new Set(group.map(where))].join('; '),
              i === order.length - 1 ? '—' : '2 min',
            ]),
          },
        ]
      : [{ kind: 'para', text: 'No active network equipment is recorded yet.' }],
  });

  const infra = active
    .filter((d) => INFRA_TYPES.has(d.type))
    .sort((a, b) => (BOOT_RANK[a.type] ?? 9) - (BOOT_RANK[b.type] ?? 9) || a.name.localeCompare(b.name));
  sections.push({
    title: 'What each box does',
    blocks: infra.length
      ? [
          {
            kind: 'table',
            head: ['Name', 'What it does', 'Where', 'Address'],
            widths: [0.2, 0.45, 0.2, 0.15],
            rows: infra.map((d) => [
              d.name,
              `${DEVICE_DOES[d.type] ?? DEVICE_TYPE_LABELS[d.type]}${d.onUps ? ' On battery backup.' : ''}`,
              where(d),
              d.ip ?? '',
            ]),
          },
        ]
      : [{ kind: 'para', text: 'No active equipment recorded yet.' }],
  });

  const ssids = input.ssids.filter((s) => input.includeGuest || !s.guest);
  sections.push({
    title: 'Wi-Fi',
    blocks: ssids.length
      ? [
          {
            kind: 'table',
            head: ['Network name', 'For', 'Security'],
            widths: [0.4, 0.3, 0.3],
            rows: ssids.map((s) => [
              `${s.name}${s.hidden ? ' (hidden)' : ''}`,
              s.guest ? 'Guests' : s.vlan ? s.vlan : 'Household',
              s.security.toUpperCase().replace('_', ' '),
            ]),
          },
          { kind: 'note', text: 'Passwords are not stored in HomeNet Planner. Write them below in pen.' },
          ...ssids.map((s): BibleBlock => ({ kind: 'fill', label: `${s.name} password` })),
        ]
      : [{ kind: 'para', text: 'No Wi-Fi networks recorded.' }],
  });

  sections.push(whoToCallSection(contacts));

  if (input.runbooks.length)
    sections.push({
      title: 'Runbooks',
      blocks: [
        { kind: 'para', text: 'Step-by-step guides are kept in HomeNet Planner under Docs → Wiki:' },
        { kind: 'steps', items: input.runbooks },
      ],
    });

  return {
    title: `${input.siteName} network guide`,
    subtitle: input.address ? input.address : 'Emergency guide — keep near the router',
    revision: input.revision,
    generatedOn: input.generatedOn,
    sections,
  };
}

const CONTACT_KIND_TEXT: Record<string, string> = {
  isp: 'Internet',
  vendor: 'Vendor',
  support: 'IT help',
  utility: 'Utility',
  person: 'Person',
  other: 'Other',
};
