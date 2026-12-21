/**
 * Plan branches (§10.2) and templates (§10.4): the pure parts.
 *
 * A branch is a copy of the plan taken at a point in time (the base). Comparing the base with the
 * branch says what the branch changed; comparing the base with main says what happened on main
 * since. `threeWay()` puts the two together per row, and finds conflicts: the same field changed
 * to different values on both sides, or a row edited on one side and deleted on the other.
 *
 * `mergeOrder()` sorts tables so parents are written before children (and deleted after them), and
 * `planMigration()` turns a branch's changes into an ordered checklist with rollback steps.
 */
import { z } from 'zod';
import { zId, zNullableStr } from './schemas/common.js';

export type PlanRow = Record<string, unknown>;

/** Columns that change on every write and never mean anything for a diff. */
export const DIFF_IGNORED_KEYS: readonly string[] = ['createdAt', 'updatedAt'];

/** Deep equality for the JSON-ish values rows hold (arrays, objects, scalars). */
const ACRONYMS: Record<string, string> = {
  vlan: 'VLAN',
  ssid: 'SSID',
  ap: 'AP',
  dhcp: 'DHCP',
  ip: 'IP',
  nat: 'NAT',
  ups: 'UPS',
  pdu: 'PDU',
  bom: 'BOM',
  iot: 'IoT',
  mac: 'MAC',
  vpn: 'VPN',
};

/** "dhcp_range" → "DHCP range", "rack_item" → "rack item" (reads well mid-sentence in checklists). */
export function entityTypeLabel(type: string): string {
  return type
    .split('_')
    .map((w) => ACRONYMS[w] ?? w)
    .join(' ');
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => sameValue(x, bb[i]));
  }
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => sameValue((a as PlanRow)[k], (b as PlanRow)[k]));
}

/** Keys whose values differ between two versions of a row (ignoring timestamps). */
export function changedFields(before: PlanRow, after: PlanRow): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => !DIFF_IGNORED_KEYS.includes(k) && !sameValue(before[k], after[k])).sort();
}

export type ChangeOp = 'create' | 'update' | 'delete';

/** One side's change to a row relative to the base, or null when it didn't change it. */
export function sideChange(
  base: PlanRow | null,
  side: PlanRow | null,
): { op: ChangeOp; keys: string[] } | null {
  if (!base && !side) return null;
  if (!base) return { op: 'create', keys: Object.keys(side!).filter((k) => !DIFF_IGNORED_KEYS.includes(k)) };
  if (!side) return { op: 'delete', keys: [] };
  const keys = changedFields(base, side);
  return keys.length ? { op: 'update', keys } : null;
}

export type ConflictKind =
  'both-edited' | 'edited-here-deleted-on-main' | 'deleted-here-edited-on-main' | 'both-created';

export interface RowConflict {
  kind: ConflictKind;
  /** The fields both sides set to different values (both-edited, both-created). */
  keys: string[];
}

export interface ThreeWay {
  /** What the branch did (null: nothing, so there's nothing to merge). */
  branch: { op: ChangeOp; keys: string[] } | null;
  /** What main did since the branch was made. */
  main: { op: ChangeOp; keys: string[] } | null;
  conflict: RowConflict | null;
}

/** Compare one row across base, branch and main. */
export function threeWay(base: PlanRow | null, branch: PlanRow | null, main: PlanRow | null): ThreeWay {
  const b = sideChange(base, branch);
  const m = sideChange(base, main);
  let conflict: RowConflict | null = null;
  if (b && m) {
    if (b.op === 'create' && m.op === 'create') {
      // The same id made on both sides (only possible with fixed keys such as a 1:1 detail row).
      const keys = changedFields(main!, branch!);
      if (keys.length) conflict = { kind: 'both-created', keys };
    } else if (b.op === 'update' && m.op === 'delete')
      conflict = { kind: 'edited-here-deleted-on-main', keys: [] };
    else if (b.op === 'delete' && m.op === 'update')
      conflict = { kind: 'deleted-here-edited-on-main', keys: [] };
    else if (b.op === 'update' && m.op === 'update') {
      const keys = b.keys.filter((k) => m.keys.includes(k) && !sameValue(branch![k], main![k]));
      if (keys.length) conflict = { kind: 'both-edited', keys };
    }
  }
  return { branch: b, main: m, conflict };
}

/** How the user settles a conflict: keep main's version or take the branch's. */
export type Resolution = 'main' | 'branch';

/**
 * The patch to write on main for an update the branch made, given how conflicts were resolved.
 * Fields only the branch changed always come across; contested ones only when resolved "branch".
 */
export function mergePatch(
  base: PlanRow,
  branch: PlanRow,
  main: PlanRow,
  resolution: Resolution = 'main',
): PlanRow {
  const t = threeWay(base, branch, main);
  if (!t.branch || t.branch.op !== 'update') return {};
  const contested = new Set(t.conflict?.keys ?? []);
  const patch: PlanRow = {};
  for (const k of t.branch.keys) {
    if (contested.has(k) && resolution === 'main') continue;
    if (!sameValue(main[k], branch[k])) patch[k] = branch[k];
  }
  return patch;
}

/**
 * Order tables so each comes after the tables it references (self-references ignored). Writes
 * go in this order; deletes in reverse. Cycles, if any, fall back to name order for the rest.
 */
export function mergeOrder(tables: ReadonlyArray<{ name: string; dependsOn: readonly string[] }>): string[] {
  const deps = new Map(tables.map((t) => [t.name, new Set(t.dependsOn.filter((d) => d !== t.name))]));
  const out: string[] = [];
  const done = new Set<string>();
  const names = tables.map((t) => t.name).sort();
  while (out.length < names.length) {
    const ready = names.filter(
      (n) => !done.has(n) && [...deps.get(n)!].every((d) => done.has(d) || !deps.has(d)),
    );
    const next = ready.length ? ready : names.filter((n) => !done.has(n)).slice(0, 1);
    for (const n of next) {
      done.add(n);
      out.push(n);
    }
  }
  return out;
}

// ---------------------------------------------------------------- branch DTOs

export const BRANCH_STATUSES = ['open', 'merged', 'abandoned'] as const;
export type BranchStatus = (typeof BRANCH_STATUSES)[number];

export const zBranchCreate = z.object({
  siteId: zId,
  name: z.string().trim().min(1).max(80),
  description: zNullableStr(500),
  /** Optional project that owns the branch (its migration plan goes to this project's tasks). */
  projectId: zId.nullish(),
});
export const zBranchUpdate = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: zNullableStr(500),
  status: z.enum(['open', 'abandoned']).optional(),
  projectId: zId.nullish(),
});
export const zBranchMerge = z.object({
  /** Per conflicting row ("table:key"): keep main's version or take the branch's. Default main. */
  resolutions: z.record(z.string(), z.enum(['main', 'branch'])).default({}),
});
export const zMigrationToProject = z.object({ projectId: zId });

export interface BranchView {
  id: string;
  siteId: string;
  name: string;
  description: string | null;
  status: BranchStatus;
  projectId: string | null;
  projectName: string | null;
  createdBy: string | null;
  createdAt: string;
  mergedAt: string | null;
  /** Rows the branch changed (null when the branch's files are gone, e.g. after merging). */
  changes: number | null;
  conflicts: number | null;
}

export interface BranchChange {
  /** "table:key", stable across base, branch and main. */
  ref: string;
  table: string;
  /** Entity type when the table is a registered entity, else the table name. */
  entityType: string;
  typeLabel: string;
  key: string;
  label: string;
  siteId: string | null;
  op: ChangeOp;
  /** The fields the branch set (update) or all of them (create). */
  keys: string[];
  base: PlanRow | null;
  branch: PlanRow | null;
  main: PlanRow | null;
  conflict: RowConflict | null;
}

export interface BranchDiff {
  branch: BranchView;
  changes: BranchChange[];
  /** Rows main changed since the branch was made (they're kept on merge). */
  mainChanges: number;
  conflicts: number;
}

export interface MergeResult {
  applied: number;
  skipped: Array<{ ref: string; reason: string }>;
}

// ---------------------------------------------------------------- migration planner

/** Rollout phase per entity type: places, then segments, policy, gear, cabling, addressing, services. */
const PHASE_OF: Record<string, number> = {
  site: 0,
  floor: 0,
  room: 0,
  rack: 0,
  vlan: 1,
  subnet: 2,
  dhcp_range: 2,
  schedule: 3,
  firewall_policy: 3,
  policy_exception: 3,
  access_profile: 3,
  device: 4,
  ups: 4,
  pdu: 4,
  rack_item: 4,
  interface: 5,
  link: 6,
  cable_route: 6,
  outlet: 6,
  ip_assignment: 7,
  ssid: 8,
  wifi_radio: 8,
  wifi_reading: 8,
  vpn_tunnel: 8,
  vpn_peer: 9,
  service: 9,
  service_dep: 9,
  exposure: 9,
  certificate: 9,
};
const PHASE_NAMES = [
  'Places',
  'VLANs',
  'Subnets and DHCP',
  'Firewall policy',
  'Devices',
  'Ports and VLAN tagging',
  'Cabling and power',
  'Addresses',
  'Wi-Fi',
  'Services and exposure',
  'Everything else',
];
const LAST_PHASE = PHASE_NAMES.length - 1;

export interface MigrationStep {
  id: string;
  /** Change ref this step applies. */
  ref: string;
  phase: string;
  title: string;
  detail: string | null;
  rollback: string;
  /** Steps that must be done first. */
  after: string[];
}

const LOCATION_KEYS = ['roomId', 'rackId', 'rackU', 'posX', 'posY', 'floorId'];
const TAG_KEYS = ['mode', 'nativeVlanId', 'taggedVlanIds', 'untaggedVlanId', 'vlanId', 'accessVlanId'];

const fmt = (v: unknown): string =>
  v == null ? 'empty' : typeof v === 'object' ? JSON.stringify(v) : String(v);

function stepTitle(c: BranchChange): string {
  const what = `${c.typeLabel} ${c.label}`.trim();
  if (c.op === 'create') return `Create ${what}`;
  if (c.op === 'delete') return `Remove ${what}`;
  if (c.entityType === 'device' && c.keys.some((k) => LOCATION_KEYS.includes(k))) return `Move ${what}`;
  if (c.entityType === 'interface' && c.keys.some((k) => TAG_KEYS.includes(k))) return `Retag ${what}`;
  if (c.entityType === 'dhcp_range') return `Update DHCP pool ${c.label}`;
  return `Change ${what}`;
}

function stepDetail(c: BranchChange): string | null {
  if (c.op !== 'update') return null;
  return c.keys.map((k) => `${k}: ${fmt(c.base?.[k])} → ${fmt(c.branch?.[k])}`).join('; ');
}

function stepRollback(c: BranchChange): string {
  const what = `${c.typeLabel} ${c.label}`.trim();
  if (c.op === 'create') return `Remove ${what}`;
  if (c.op === 'delete') return `Recreate ${what} as it was`;
  return `Set back ${c.keys.map((k) => `${k} to ${fmt(c.base?.[k])}`).join(', ')}`;
}

/** Every string value in a row, for spotting references to rows the branch creates. */
function referencedKeys(row: PlanRow | null): Set<string> {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(row ?? {})) {
    if (k === 'id') continue;
    if (typeof v === 'string') out.add(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') out.add(x);
  }
  return out;
}

/**
 * Turn a branch's changes into an ordered rollout: creates and edits phase by phase (VLAN before
 * subnet before device before port before cable before address), then removals in reverse.
 * A step waits for the steps that create anything it points at, and a removal waits for the
 * removals of rows that point at it.
 */
export function planMigration(changes: readonly BranchChange[]): MigrationStep[] {
  const phase = (c: BranchChange) => PHASE_OF[c.entityType] ?? LAST_PHASE;
  const forward = changes
    .filter((c) => c.op !== 'delete')
    .sort(
      (a, b) =>
        phase(a) - phase(b) ||
        Number(b.op === 'create') - Number(a.op === 'create') ||
        a.label.localeCompare(b.label),
    );
  const removals = changes
    .filter((c) => c.op === 'delete')
    .sort((a, b) => phase(b) - phase(a) || a.label.localeCompare(b.label));

  const steps: MigrationStep[] = [];
  const stepOfCreated = new Map<string, string>(); // created key → step id
  for (const c of forward) {
    const id = `s${steps.length + 1}`;
    const refs = referencedKeys(c.branch);
    const after = [...refs].map((k) => stepOfCreated.get(k)).filter((x): x is string => !!x);
    steps.push({
      id,
      ref: c.ref,
      phase: PHASE_NAMES[phase(c)]!,
      title: stepTitle(c),
      detail: stepDetail(c),
      rollback: stepRollback(c),
      after: [...new Set(after)],
    });
    if (c.op === 'create') stepOfCreated.set(c.key, id);
  }
  const removed = new Map<string, string>(); // removed key → step id
  const removalSteps: Array<{ step: MigrationStep; refs: Set<string>; key: string }> = [];
  for (const c of removals) {
    const id = `s${steps.length + removalSteps.length + 1}`;
    removalSteps.push({
      key: c.key,
      refs: referencedKeys(c.base),
      step: {
        id,
        ref: c.ref,
        phase: `Remove: ${PHASE_NAMES[phase(c)]!.toLowerCase()}`,
        title: stepTitle(c),
        detail: null,
        rollback: stepRollback(c),
        after: [],
      },
    });
    removed.set(c.key, id);
  }
  // A row is removed after the rows that point at it (a cable before its port, a port before its device).
  for (const r of removalSteps) {
    r.step.after = removalSteps.filter((o) => o !== r && o.refs.has(r.key)).map((o) => o.step.id);
  }
  // Removals also wait for the forward work (moves away from what's being removed come first).
  const lastForward = steps.at(-1)?.id;
  for (const r of removalSteps) if (lastForward && !r.step.after.length) r.step.after = [lastForward];
  return [...steps, ...removalSteps.map((r) => r.step)];
}

/** The checklist as Markdown, for printing or pasting into a ticket. */
export function migrationMarkdown(name: string, steps: readonly MigrationStep[]): string {
  const lines = [`# Migration plan: ${name}`, ''];
  let phase = '';
  steps.forEach((s, i) => {
    if (s.phase !== phase) {
      phase = s.phase;
      lines.push(`## ${phase}`, '');
    }
    const n = i + 1;
    const deps = s.after.length
      ? ` _(after ${s.after.map((a) => `#${steps.findIndex((x) => x.id === a) + 1}`).join(', ')})_`
      : '';
    lines.push(`- [ ] **${n}. ${s.title}**${deps}`);
    if (s.detail) lines.push(`  - ${s.detail}`);
    lines.push(`  - Rollback: ${s.rollback}`);
  });
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- templates

export const TEMPLATE_KINDS = ['device', 'vlan_set', 'rack', 'build', 'project'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
export const TEMPLATE_KIND_LABELS: Record<TemplateKind, string> = {
  device: 'Device',
  vlan_set: 'VLAN set',
  rack: 'Rack',
  build: 'Build',
  project: 'Project',
};

export const zTemplateCreate = z.object({
  kind: z.enum(TEMPLATE_KINDS),
  /** The thing to copy: a device, rack, build or project id, or the site id for a VLAN set. */
  sourceId: zId,
  name: z.string().trim().min(1).max(120),
  description: zNullableStr(1000),
});
export const zTemplateUpdate = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: zNullableStr(1000),
});
export const zTemplateApply = z.object({
  siteId: zId,
  /** Name for the new device, rack, build or project (ignored for VLAN sets). */
  name: z.string().trim().min(1).max(120).optional(),
});

export interface TemplateView {
  id: string;
  kind: TemplateKind;
  name: string;
  description: string | null;
  /** A one-line summary of what's inside ("8 ports", "6 VLANs", "12 lines"). */
  summary: string;
  createdAt: string;
}
