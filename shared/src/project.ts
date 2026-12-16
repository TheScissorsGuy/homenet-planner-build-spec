/**
 * Projects (§6.3): DTOs plus the pure logic the server and app share: budget maths, the task dependency
 * graph (cycles, blocked tasks, order), the timeline, turning a catalog item into an inventory device for
 * the install flow, and BOM exports. Money is in cents, and BOM costs are per unit (line total = unit × qty).
 */
import type { BuildReport, CatalogItem } from './build.js';
import { catalogCategories, categoryLabel, type CatalogSpecs, type PortGroup } from './catalog.js';
import type { DeviceType, PortMedia } from './enums.js';
import type { InterfaceInput } from './schemas/device.js';
import type {
  AttachmentOwner,
  BomStatus,
  ProjectStatus,
  TaskLinkType,
  TaskStatus,
} from './schemas/project.js';
import type { Timestamps } from './types.js';

// ---------------------------------------------------------------- DTOs

export interface Project extends Timestamps {
  id: string;
  siteId: string;
  name: string;
  goal: string | null;
  status: ProjectStatus;
  startDate: string | null;
  dueDate: string | null;
  budgetCents: number | null;
  /** Plan branch (Phase 10). */
  branchId: string | null;
  tags: string[];
  notes: string | null;
}

export interface ProjectListItem extends Project {
  lineCount: number;
  estimateCents: number;
  actualCents: number;
  taskCount: number;
  openTasks: number;
}

export interface BomLine extends Timestamps {
  id: string;
  projectId: string;
  catalogItemId: string | null;
  description: string | null;
  qty: number;
  estCostCents: number | null;
  actualCostCents: number | null;
  vendor: string | null;
  orderNo: string | null;
  url: string | null;
  status: BomStatus;
  roomId: string | null;
  rackId: string | null;
  /** The build this line came from, if any. */
  buildId: string | null;
  orderedAt: string | null;
  expectedAt: string | null;
  receivedAt: string | null;
  /** Units turned into inventory devices (or used, for non-device items) and units moved to Spares. */
  installedQty: number;
  sparesQty: number;
  installedDeviceIds: string[];
  notes: string | null;
}

/** A BOM line with what the page needs to show it. */
export interface BomLineView extends BomLine {
  item: Pick<CatalogItem, 'id' | 'name' | 'category' | 'vendor' | 'model'> | null;
  /** Name shown for the line: the description, else the catalog item's name. */
  label: string;
  category: string;
  /** Whether installing creates inventory devices. */
  becomesDevice: boolean;
  attachmentCount: number;
}

export interface ProjectTask extends Timestamps {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
  assigneeUserId: string | null;
  startDate: string | null;
  dueDate: string | null;
  sort: number;
  rollback: string | null;
  links: Array<{ entityType: TaskLinkType; entityId: string }>;
  notes: string | null;
  dependsOn: string[];
}

export interface JournalEntry extends Timestamps {
  id: string;
  siteId: string;
  projectId: string | null;
  deviceId: string | null;
  date: string;
  body: string;
}

export interface Attachment extends Timestamps {
  id: string;
  siteId: string | null;
  ownerType: AttachmentOwner;
  ownerId: string;
  filename: string;
  mime: string;
  sizeBytes: number;
}

export interface ProjectDetail {
  project: Project;
  lines: BomLineView[];
  tasks: ProjectTask[];
  journal: JournalEntry[];
  /** Files attached to the project itself (notes tab). */
  attachments: Attachment[];
  builds: Array<{ id: string; name: string }>;
  /** Rooms and racks this project touches through BOM placements and task links. */
  touches: {
    rooms: Array<{ id: string; name: string }>;
    racks: Array<{ id: string; name: string }>;
    devices: Array<{ id: string; name: string }>;
  };
}

export interface UserDirectoryEntry {
  id: string;
  name: string;
}

export interface InstallResult {
  line: BomLine;
  deviceIds: string[];
  spareId: string | null;
}

// ---------------------------------------------------------------- budget

const NOT_SPENT: ReadonlySet<BomStatus> = new Set(['returned']);

type CostLine = Pick<BomLine, 'qty' | 'estCostCents' | 'actualCostCents' | 'status' | 'vendor'> & {
  category?: string;
};

export interface BudgetBucket {
  key: string;
  label: string;
  estimateCents: number;
  actualCents: number;
}

export interface BudgetSummary {
  budgetCents: number | null;
  /** Sum of estimates (lines not returned). */
  estimateCents: number;
  /** Sum of actual costs entered so far. */
  actualCents: number;
  /** Where spend is heading: actual where known, else the estimate. */
  forecastCents: number;
  /** Budget minus forecast; null without a budget. */
  remainingCents: number | null;
  /** Lines with neither an estimate nor an actual cost. */
  unpricedLines: number;
  byCategory: BudgetBucket[];
  byVendor: BudgetBucket[];
  byStatus: Record<BomStatus, number>;
}

/** Budget vs estimate vs actual. Returned lines count for nothing. */
export function budgetSummary(lines: CostLine[], budgetCents: number | null): BudgetSummary {
  const cats = new Map<string, BudgetBucket>();
  const vendors = new Map<string, BudgetBucket>();
  const byStatus = Object.fromEntries(
    (['planned', 'ordered', 'shipped', 'received', 'installed', 'returned'] as const).map((s) => [s, 0]),
  ) as Record<BomStatus, number>;
  let estimate = 0;
  let actual = 0;
  let forecast = 0;
  let unpriced = 0;
  const bump = (map: Map<string, BudgetBucket>, key: string, label: string, e: number, a: number) => {
    const b = map.get(key) ?? { key, label, estimateCents: 0, actualCents: 0 };
    b.estimateCents += e;
    b.actualCents += a;
    map.set(key, b);
  };
  for (const l of lines) {
    byStatus[l.status] += 1;
    if (NOT_SPENT.has(l.status)) continue;
    const e = (l.estCostCents ?? 0) * l.qty;
    const a = (l.actualCostCents ?? 0) * l.qty;
    estimate += e;
    actual += a;
    forecast += l.actualCostCents != null ? a : e;
    if (l.estCostCents == null && l.actualCostCents == null) unpriced += 1;
    const cat = l.category ?? 'other';
    bump(cats, cat, cat === 'other' ? 'Other' : categoryLabel(cat), e, a);
    const v = l.vendor?.trim() || '';
    bump(vendors, v.toLowerCase(), v || 'No vendor', e, a);
  }
  const sorted = (m: Map<string, BudgetBucket>) =>
    [...m.values()].sort(
      (x, y) =>
        Math.max(y.actualCents, y.estimateCents) - Math.max(x.actualCents, x.estimateCents) ||
        x.label.localeCompare(y.label),
    );
  return {
    budgetCents,
    estimateCents: estimate,
    actualCents: actual,
    forecastCents: forecast,
    remainingCents: budgetCents == null ? null : budgetCents - forecast,
    unpricedLines: unpriced,
    byCategory: sorted(cats),
    byVendor: sorted(vendors),
    byStatus,
  };
}

/** The date a line's money counts against: ordered, else received, else the fallback (e.g. updatedAt). */
export const spendDate = (l: Pick<BomLine, 'orderedAt' | 'receivedAt'>, fallback: string): string =>
  l.orderedAt ?? l.receivedAt ?? fallback.slice(0, 10);

/** Actual spend per calendar year across projects, newest year first. */
export function spendByYear(
  lines: Array<
    Pick<BomLine, 'qty' | 'actualCostCents' | 'status' | 'orderedAt' | 'receivedAt' | 'updatedAt'>
  >,
): Array<{ year: number; actualCents: number }> {
  const years = new Map<number, number>();
  for (const l of lines) {
    if (l.actualCostCents == null || NOT_SPENT.has(l.status)) continue;
    const y = Number(spendDate(l, l.updatedAt).slice(0, 4));
    years.set(y, (years.get(y) ?? 0) + l.actualCostCents * l.qty);
  }
  return [...years.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([year, actualCents]) => ({ year, actualCents }));
}

// ---------------------------------------------------------------- task graph

type DepTask = Pick<ProjectTask, 'id' | 'status' | 'dependsOn' | 'sort'>;

/** Would making `taskId` depend on `dependsOnId` create a cycle (including depending on itself)? */
export function wouldCreateCycle(tasks: DepTask[], taskId: string, dependsOnId: string): boolean {
  if (taskId === dependsOnId) return true;
  const deps = new Map(tasks.map((t) => [t.id, t.dependsOn]));
  const seen = new Set<string>();
  const stack = [dependsOnId];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...(deps.get(cur) ?? []));
  }
  return false;
}

/** The ids of unfinished tasks each task is waiting on. A task with any is blocked. */
export function blockedBy(tasks: DepTask[]): Map<string, string[]> {
  const status = new Map(tasks.map((t) => [t.id, t.status]));
  const out = new Map<string, string[]>();
  for (const t of tasks) {
    if (t.status === 'done') continue;
    const open = t.dependsOn.filter((d) => status.has(d) && status.get(d) !== 'done');
    if (open.length) out.set(t.id, open);
  }
  return out;
}

/** Dependencies first, otherwise by `sort` (stable Kahn's algorithm). Tasks in a cycle keep their sort order at the end. */
export function orderTasks<T extends DepTask>(tasks: T[]): T[] {
  const ids = new Set(tasks.map((t) => t.id));
  const pending = new Map(
    tasks.map((t) => [t.id, t.dependsOn.filter((d) => ids.has(d) && d !== t.id).length]),
  );
  const bySort = [...tasks].sort((a, b) => a.sort - b.sort);
  const out: T[] = [];
  const done = new Set<string>();
  while (out.length < tasks.length) {
    const next = bySort.find((t) => !done.has(t.id) && pending.get(t.id) === 0);
    if (!next) {
      out.push(...bySort.filter((t) => !done.has(t.id)));
      break;
    }
    out.push(next);
    done.add(next.id);
    for (const t of tasks) if (t.dependsOn.includes(next.id)) pending.set(t.id, pending.get(t.id)! - 1);
  }
  return out;
}

// ---------------------------------------------------------------- timeline

const DAY = 86_400_000;
export const isoDay = (iso: string): number => Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY);
export const dayIso = (day: number): string => new Date(day * DAY).toISOString().slice(0, 10);

export interface TimelineRow {
  kind: 'task' | 'delivery';
  id: string;
  label: string;
  /** Days relative to the timeline start (inclusive). */
  start: number;
  end: number;
  status: string;
  /** Past its due/expected date and not finished. */
  late: boolean;
  /** Starts before a task it depends on is due. */
  conflict: boolean;
}

export interface Timeline {
  startDate: string;
  endDate: string;
  days: number;
  /** Today relative to start, or null when outside the range. */
  today: number | null;
  rows: TimelineRow[];
  /** Tasks with no dates, listed under the chart. */
  unscheduled: Array<{ id: string; title: string }>;
  arrows: Array<{ from: string; to: string }>;
}

/**
 * A simple Gantt: one bar per dated task (start → due; a single date makes a one-day bar) and one milestone
 * per delivery (received date, else expected). The range covers everything plus two days each side.
 */
export function buildTimeline(
  tasks: Array<Pick<ProjectTask, 'id' | 'title' | 'status' | 'startDate' | 'dueDate' | 'dependsOn' | 'sort'>>,
  lines: Array<Pick<BomLineView, 'id' | 'label' | 'status' | 'expectedAt' | 'receivedAt' | 'qty'>>,
  todayIso: string,
): Timeline | null {
  const today = isoDay(todayIso);
  const raw: Array<Omit<TimelineRow, 'start' | 'end'> & { s: number; e: number }> = [];
  const unscheduled: Timeline['unscheduled'] = [];
  const dueOf = new Map<string, number>();
  for (const t of orderTasks(tasks)) {
    const a = t.startDate ?? t.dueDate;
    const b = t.dueDate ?? t.startDate;
    if (!a || !b) {
      unscheduled.push({ id: t.id, title: t.title });
      continue;
    }
    const s = Math.min(isoDay(a), isoDay(b));
    const e = Math.max(isoDay(a), isoDay(b));
    dueOf.set(t.id, e);
    raw.push({
      kind: 'task',
      id: t.id,
      label: t.title,
      status: t.status,
      late: t.status !== 'done' && e < today,
      conflict: false,
      s,
      e,
    });
  }
  for (const r of raw) {
    const t = tasks.find((x) => x.id === r.id)!;
    r.conflict = t.dependsOn.some((d) => dueOf.has(d) && dueOf.get(d)! > r.s);
  }
  for (const l of lines) {
    const when = l.receivedAt ?? l.expectedAt;
    if (!when || l.status === 'returned') continue;
    const d = isoDay(when);
    const arrived = ['received', 'installed'].includes(l.status);
    raw.push({
      kind: 'delivery',
      id: l.id,
      label: l.qty > 1 ? `${l.label} ×${l.qty}` : l.label,
      status: l.status,
      late: !arrived && d < today,
      conflict: false,
      s: d,
      e: d,
    });
  }
  if (!raw.length) return unscheduled.length ? emptyTimeline(today, unscheduled) : null;
  const min = Math.min(...raw.map((r) => r.s)) - 2;
  const max = Math.max(...raw.map((r) => r.e)) + 2;
  const ids = new Set(raw.filter((r) => r.kind === 'task').map((r) => r.id));
  return {
    startDate: dayIso(min),
    endDate: dayIso(max),
    days: max - min + 1,
    today: today >= min && today <= max ? today - min : null,
    rows: raw.map(({ s, e, ...r }) => ({ ...r, start: s - min, end: e - min })),
    unscheduled,
    arrows: tasks.flatMap((t) =>
      ids.has(t.id) ? t.dependsOn.filter((d) => ids.has(d)).map((d) => ({ from: d, to: t.id })) : [],
    ),
  };
}

function emptyTimeline(today: number, unscheduled: Timeline['unscheduled']): Timeline {
  return {
    startDate: dayIso(today),
    endDate: dayIso(today),
    days: 1,
    today: 0,
    rows: [],
    unscheduled,
    arrows: [],
  };
}

// ---------------------------------------------------------------- install flow

const PASSIVE_KINDS: Partial<Record<string, DeviceType>> = {
  patch_panel: 'patch_panel',
  wall_plate: 'wall_plate',
  keystone: 'keystone',
};

/** The inventory device type a catalog item becomes, or null when it isn't a device (cable, tools …). */
export function deviceTypeFor(item: Pick<CatalogItem, 'category' | 'specs'>): DeviceType | null {
  const specs = item.specs as CatalogSpecs;
  if (item.category === 'passive') return PASSIVE_KINDS[specs.passiveKind ?? ''] ?? null;
  if (item.category === 'camera' && specs.cameraKind === 'nvr') return 'nvr';
  return catalogCategories.get(item.category)?.deviceType ?? null;
}

const SKIP_MEDIA: ReadonlySet<PortMedia> = new Set(['wifi', 'usb', 'other']);
const MAX_PORTS = 128;

/**
 * Ports for a device made from a catalog item. Switches and patch panels number their copper ports
 * 1…n like the faceplate; other devices get eth0…; SFP cages are sfp1…; WAN ports are wan, wan2 ….
 */
export function interfacesFromSpecs(type: DeviceType, specs: CatalogSpecs): InterfaceInput[] {
  const out: InterfaceInput[] = [];
  const numbered = type === 'switch' || type === 'patch_panel';
  let copper = 0;
  let sfp = 0;
  let wan = 0;
  const add = (name: string, g: Pick<PortGroup, 'speedMbps' | 'media' | 'poe'>) =>
    out.push({
      name,
      speedMbps: g.speedMbps,
      media: g.media,
      poeCapable: g.poe !== 'none',
      poeStandard: g.poe,
      mode: 'access',
      nativeVlanId: null,
      mac: null,
      notes: null,
    });
  if (PASSIVE_KINDS[specs.passiveKind ?? '']) {
    const n = Math.min(specs.portCount ?? (type === 'keystone' ? 1 : 0), MAX_PORTS);
    for (let i = 1; i <= n; i++) add(String(i), { speedMbps: 10_000, media: 'rj45', poe: 'none' });
    return out;
  }
  for (const g of specs.ports ?? []) {
    if (SKIP_MEDIA.has(g.media)) continue;
    for (let i = 0; i < g.count && out.length < MAX_PORTS; i++) {
      if (g.role === 'wan') {
        wan += 1;
        add(wan === 1 ? 'wan' : `wan${wan}`, g);
      } else if (g.media === 'rj45') {
        copper += 1;
        add(numbered ? String(copper) : `eth${copper - 1}`, g);
      } else {
        sfp += 1;
        add(`sfp${sfp}`, g);
      }
    }
  }
  return out;
}

/** Device fields pre-filled from the catalog item. Placement, name and status come from the install form. */
export function deviceFromCatalog(item: Pick<CatalogItem, 'id' | 'category' | 'specs' | 'vendor' | 'model'>) {
  const type = deviceTypeFor(item);
  if (!type) return null;
  const sp = item.specs as CatalogSpecs;
  const poeIn = sp.poeIn && sp.poeIn !== 'none';
  return {
    type,
    catalogItemId: item.id,
    vendor: item.vendor,
    model: item.model,
    powerIdleW: sp.powerIdleW ?? null,
    powerMaxW: sp.powerMaxW ?? null,
    poeBudgetW: sp.poeBudgetW ?? null,
    poeDrawW: poeIn ? (sp.poeInW ?? null) : null,
    rackUnits: sp.uHeight ?? null,
    interfaces: interfacesFromSpecs(type, sp),
  };
}

/** Units of a line not yet installed or moved to spares. */
export const remainingQty = (l: Pick<BomLine, 'qty' | 'installedQty' | 'sparesQty'>): number =>
  Math.max(0, l.qty - l.installedQty - l.sparesQty);

/** Lowercase, dash-separated base for device names ("Managed 8-port switch" → "managed-8-port-switch"). */
export function nameBase(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/\(.*?\)/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'device'
  );
}

/** `count` names "base-1", "base-2" … skipping any already taken (case-insensitive). */
export function suggestDeviceNames(base: string, count: number, taken: Iterable<string>): string[] {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  const out: string[] = [];
  for (let i = 1; out.length < count && i < 100_000; i++) {
    const n = `${base}-${i}`;
    if (!used.has(n)) {
      out.push(n);
      used.add(n);
    }
  }
  return out;
}

// ---------------------------------------------------------------- build → BOM, exports

/** BOM lines for a build: one per build line, priced at the catalog's latest price. */
export function bomLinesFromBuild(report: BuildReport) {
  return report.lines.map((l) => ({
    catalogItemId: l.catalogItemId,
    description: null,
    qty: l.qty,
    estCostCents: l.unitPriceCents,
    roomId: l.roomId,
    rackId: l.rackId,
    buildId: report.build.id,
    notes: l.notes,
  }));
}

const csvCell = (v: string | number | null | undefined): string => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const money = (c: number | null) => (c == null ? '' : (c / 100).toFixed(2));

export function bomToCsv(lines: BomLineView[]): string {
  const head = [
    'Item',
    'Category',
    'Qty',
    'Status',
    'Vendor',
    'Order #',
    'Est. each',
    'Actual each',
    'Est. total',
    'Actual total',
    'Ordered',
    'Expected',
    'Received',
    'Notes',
  ];
  const rows = lines.map((l) => [
    l.label,
    categoryLabel(l.category),
    l.qty,
    l.status,
    l.vendor,
    l.orderNo,
    money(l.estCostCents),
    money(l.actualCostCents),
    money(l.estCostCents == null ? null : l.estCostCents * l.qty),
    money(l.actualCostCents == null ? null : l.actualCostCents * l.qty),
    l.orderedAt,
    l.expectedAt,
    l.receivedAt,
    l.notes,
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}
