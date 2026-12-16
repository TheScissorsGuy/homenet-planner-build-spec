/**
 * Build compatibility engine and live totals (§6.2). Pure: it takes the build's items (plus, in
 * upgrade mode, what the site already owns), works out a port and PoE allocation once, and runs
 * every registered rule over that analysis. Rules return plain-English findings with a fix; they
 * register through `compatRules` the same way extension rules will.
 */
import { Registry, type RegistryEntry } from './registry.js';
import { POE_RANK, type LintSeverity, type PoeStandard } from './enums.js';
import { wattsToBtuHr } from './units.js';
import {
  POE_LABELS,
  POE_PD_WATTS,
  formatSpeed,
  mediaFamily,
  MEDIA_LABELS,
  type CatalogSpecs,
} from './catalog.js';

// ------------------------------------------------------------------------------------ inputs

export interface CompatItem {
  /** Build item id, or `dev:<deviceId>` for something already owned. */
  id: string;
  source: 'build' | 'existing';
  name: string;
  category: string;
  qty: number;
  specs: CatalogSpecs;
  rackId?: string | null;
  roomId?: string | null;
  vlanId?: string | null;
  /** For cable lines: the run length this line is for (otherwise specs.lengthMm × qty). */
  lengthMm?: number | null;
  /** Latest known unit price. */
  priceCents?: number | null;
}

export interface CompatRack {
  id: string;
  name: string;
  uHeight: number;
  depthMm?: number | null;
  rackWidth?: '10in' | '19in' | null;
  maxLoadG?: number | null;
  /** U already taken by devices in an existing rack (upgrade mode counts owned gear separately). */
  usedU?: number;
}

export interface CompatVlan {
  id: string;
  name: string;
  vid: number;
  /** Whether devices on this VLAN can reach the internet (from the policy). */
  internet: boolean;
}

export interface CompatOptions {
  /** Minutes of UPS runtime the build should reach at its idle load. */
  upsRuntimeTargetMin: number;
  /** Warn when PoE draw goes over this share of the budget. */
  poeWarnPct: number;
  energyPricePerKwh: number;
}

export const DEFAULT_COMPAT_OPTIONS: CompatOptions = {
  upsRuntimeTargetMin: 10,
  poeWarnPct: 80,
  energyPricePerKwh: 0.15,
};

export interface CompatContext {
  items: CompatItem[];
  racks: CompatRack[];
  vlans: CompatVlan[];
  options: CompatOptions;
}

// ------------------------------------------------------------------------------------ outputs

export type CompatFix =
  | { kind: 'add'; category: string; label: string }
  | { kind: 'edit'; itemId: string; label: string }
  | { kind: 'href'; href: string; label: string };

export interface CompatFinding {
  ruleId: string;
  /** Upgrade builds: every item involved is already owned, so this is true today, not new. */
  preexisting?: boolean;
  severity: LintSeverity;
  message: string;
  itemIds: string[];
  fix: CompatFix | null;
}

export interface PortTotal {
  family: 'rj45' | 'sfp' | 'other';
  speedMbps: number;
  label: string;
  available: number;
  used: number;
}

export interface BuildTotals {
  costCents: number;
  /** Lines without any price, so the total is a lower bound. */
  unpricedLines: number;
  powerIdleW: number;
  powerMaxW: number;
  btuHrIdle: number;
  btuHrMax: number;
  /** At idle draw (max where idle is unknown), 730 hours a month. */
  energyMonthlyCents: number;
  poe: { budgetW: number; drawW: number; devices: number; ports: number };
  ports: PortTotal[];
  rackU: number;
  weightG: number;
  cableMm: number;
  cableByType: Record<string, number>;
  ups: {
    capacityW: number;
    va: number;
    batteryWh: number;
    /** Load on the UPSes: what's in their rack or room, or the whole build when unassigned. */
    loadIdleW: number;
    loadMaxW: number;
    runtimeMin: number | null;
  };
}

// ------------------------------------------------------------------------------------ analysis

/** Categories whose ports serve other devices. */
const SUPPLIERS = new Set(['switch', 'router']);
/** Categories that don't take a network port of their own. */
const NO_PORT = new Set([
  'drive',
  'nic',
  'transceiver',
  'dac',
  'cable',
  'passive',
  'conduit',
  'rack',
  'rack_accessory',
  'tool',
  'pdu',
]);
/** Categories that never draw mains power through an outlet. */
const NO_OUTLET = new Set([
  'drive',
  'nic',
  'transceiver',
  'dac',
  'cable',
  'passive',
  'conduit',
  'rack',
  'rack_accessory',
  'tool',
]);

interface Demand {
  itemId: string;
  family: 'rj45' | 'sfp' | 'other';
  speedMbps: number;
  /** Assigned port speed, null when no port was free. */
  gotMbps: number | null;
}
interface PoeDemand {
  itemId: string;
  standard: PoeStandard;
  watts: number;
  got: PoeStandard | null;
}

export interface CompatAnalysis {
  ctx: CompatContext;
  /** Items expanded by qty (index → original item). */
  units: CompatItem[];
  demands: Demand[];
  supply: Map<string, { family: Demand['family']; speedMbps: number; count: number; used: number }>;
  poeDemands: PoeDemand[];
  poeBudgetW: number;
  /** Highest PoE standard any port supplies. */
  bestPoe: PoeStandard;
  byCategory: (cat: string) => CompatItem[];
  qtyOf: (cat: string) => number;
}

const n = (v: number | undefined | null) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** The port a device plugs in with: its fastest non-WAN port. */
function uplinkOf(specs: CatalogSpecs): { family: Demand['family']; speedMbps: number } | null {
  const groups = (specs.ports ?? []).filter(
    (g) => g.role !== 'wan' && g.media !== 'wifi' && g.media !== 'usb',
  );
  if (!groups.length) return null;
  const best = [...groups].sort((a, b) => b.speedMbps - a.speedMbps)[0]!;
  return { family: mediaFamily(best.media), speedMbps: best.speedMbps };
}

export function analyze(ctx: CompatContext): CompatAnalysis {
  const units: CompatItem[] = [];
  for (const it of ctx.items) for (let i = 0; i < Math.max(0, it.qty); i++) units.push(it);

  // Port supply: every LAN port of switches and routers, pooled per unit so a link between two
  // switches can use one port on each end.
  interface Pool {
    owner: number;
    family: Demand['family'];
    speedMbps: number;
    count: number;
    used: number;
  }
  const pools: Pool[] = [];
  const supplierUnits: number[] = [];
  units.forEach((it, idx) => {
    if (!SUPPLIERS.has(it.category)) return;
    supplierUnits.push(idx);
    for (const g of it.specs.ports ?? []) {
      if (g.role === 'wan') continue;
      pools.push({
        owner: idx,
        family: mediaFamily(g.media),
        speedMbps: g.speedMbps,
        count: g.count,
        used: 0,
      });
    }
  });
  const free = (p: Pool) => p.used < p.count;
  /** The slowest free port at least as fast, else the fastest free one (a bottleneck). */
  const pickPort = (cands: Pool[], speed: number) =>
    cands.filter((p) => p.speedMbps >= speed).sort((a, b) => a.speedMbps - b.speedMbps)[0] ??
    [...cands].sort((a, b) => b.speedMbps - a.speedMbps)[0];

  const demands: Demand[] = [];
  // The router (or the first switch) is the root; every other switch/router links to one already
  // placed, over the fastest port family both have.
  const root = supplierUnits.find((i) => units[i]!.category === 'router') ?? supplierUnits[0];
  const placed = new Set(root == null ? [] : [root]);
  // Fastest, then biggest, switches link first, so a core switch sits next to the router and
  // smaller switches hang off it rather than the other way round.
  const portsOf = (i: number) => (units[i]!.specs.ports ?? []).filter((g) => g.role !== 'wan');
  const order = supplierUnits
    .filter((i) => i !== root)
    .sort(
      (x, y) =>
        Math.max(0, ...portsOf(y).map((g) => g.speedMbps)) -
          Math.max(0, ...portsOf(x).map((g) => g.speedMbps)) ||
        portsOf(y).reduce((s, g) => s + g.count, 0) - portsOf(x).reduce((s, g) => s + g.count, 0),
    );
  for (const idx of order) {
    const own = pools.filter((p) => p.owner === idx && free(p)).sort((a, b) => b.speedMbps - a.speedMbps);
    let linked = false;
    for (const mine of own) {
      const theirs = pickPort(
        pools.filter((p) => placed.has(p.owner) && p.family === mine.family && free(p)),
        mine.speedMbps,
      );
      if (!theirs) continue;
      mine.used++;
      theirs.used++;
      demands.push({
        itemId: units[idx]!.id,
        family: mine.family,
        speedMbps: mine.speedMbps,
        gotMbps: Math.min(mine.speedMbps, theirs.speedMbps),
      });
      linked = true;
      break;
    }
    if (!linked) {
      const up = uplinkOf(units[idx]!.specs);
      if (up) demands.push({ itemId: units[idx]!.id, ...up, gotMbps: null });
    }
    placed.add(idx);
  }

  // Endpoints: one uplink each, fastest first.
  const endpoints: Demand[] = [];
  for (const it of units) {
    if (NO_PORT.has(it.category) || SUPPLIERS.has(it.category) || it.category === 'modem') continue;
    const up = uplinkOf(it.specs);
    if (!up || up.family === 'other') continue;
    endpoints.push({ itemId: it.id, ...up, gotMbps: null });
  }
  endpoints.sort((a, b) => b.speedMbps - a.speedMbps);
  for (const d of endpoints) {
    const pick = pickPort(
      pools.filter((p) => p.family === d.family && free(p)),
      d.speedMbps,
    );
    if (pick) {
      pick.used++;
      d.gotMbps = pick.speedMbps;
    }
    demands.push(d);
  }

  const supply: CompatAnalysis['supply'] = new Map();
  for (const p of pools) {
    const key = `${p.family}:${p.speedMbps}`;
    const s = supply.get(key) ?? { family: p.family, speedMbps: p.speedMbps, count: 0, used: 0 };
    s.count += p.count;
    s.used += p.used;
    supply.set(key, s);
  }

  // PoE: powered devices vs PoE ports and budget.
  const poeDemands: PoeDemand[] = [];
  for (const it of units) {
    const std = it.specs.poeIn;
    if (!std || std === 'none') continue;
    poeDemands.push({
      itemId: it.id,
      standard: std,
      watts: n(it.specs.poeInW) || POE_PD_WATTS[std],
      got: null,
    });
  }
  const psePorts: PoeStandard[] = [];
  let poeBudgetW = 0;
  for (const it of units) {
    poeBudgetW += n(it.specs.poeBudgetW);
    for (const g of it.specs.ports ?? [])
      if (g.poe && g.poe !== 'none') for (let i = 0; i < g.count; i++) psePorts.push(g.poe);
  }
  const rank = (s: PoeStandard) => POE_RANK[s] ?? 0;
  const isPassive = (s: PoeStandard) => s === 'passive24' || s === 'passive48';
  // Most demanding first; each takes the weakest port that can power it.
  const freePse = [...psePorts].sort((a, b) => rank(a) - rank(b));
  for (const d of [...poeDemands].sort((a, b) => rank(b.standard) - rank(a.standard))) {
    const i = freePse.findIndex((p) =>
      isPassive(d.standard) ? p === d.standard : !isPassive(p) && rank(p) >= rank(d.standard),
    );
    if (i >= 0) d.got = freePse.splice(i, 1)[0]!;
  }
  const bestPoe = psePorts.reduce<PoeStandard>((best, p) => (rank(p) > rank(best) ? p : best), 'none');

  const byCategory = (cat: string) => ctx.items.filter((i) => i.category === cat && i.qty > 0);
  return {
    ctx,
    units,
    demands,
    supply,
    poeDemands,
    poeBudgetW,
    bestPoe,
    byCategory,
    qtyOf: (cat) => byCategory(cat).reduce((s, i) => s + i.qty, 0),
  };
}

// ------------------------------------------------------------------------------------ totals

const isPoePowered = (it: CompatItem) => !!it.specs.poeIn && it.specs.poeIn !== 'none';

/**
 * Power at the wall. PoE-powered devices are fed by their switch, so they count through the PoE
 * load (at ~90% PSU efficiency, ~60% of peak when idle). A PoE switch's rated maximum already
 * includes its full PoE budget, so only the rest counts as the switch's own draw.
 */
export function wallPower(units: CompatItem[], poeDraw: number): { idleW: number; maxW: number } {
  let idleW = 0;
  let maxW = 0;
  for (const it of units) {
    if (isPoePowered(it)) continue;
    const idle = n(it.specs.powerIdleW) || n(it.specs.powerMaxW);
    let max = n(it.specs.powerMaxW) || n(it.specs.powerIdleW);
    if (n(it.specs.poeBudgetW) > 0) max = Math.max(idle, max - n(it.specs.poeBudgetW) / 0.9);
    idleW += idle;
    maxW += max;
  }
  return { idleW: idleW + (poeDraw * 0.6) / 0.9, maxW: maxW + poeDraw / 0.9 };
}

/**
 * What the UPSes carry. A UPS assigned to a rack or room protects what's in that rack or room
 * (plus PoE devices, in proportion to the PoE budget of switches there); otherwise it's taken to
 * protect the whole build.
 */
export function upsLoad(a: CompatAnalysis): { idleW: number; maxW: number; units: CompatItem[] } {
  const ups = a.byCategory('ups');
  const racks = new Set(ups.map((u) => u.rackId).filter(Boolean));
  const rooms = new Set(ups.map((u) => u.roomId).filter(Boolean));
  const scoped = racks.size || rooms.size;
  const inScope = (u: CompatItem) =>
    !scoped || (!!u.rackId && racks.has(u.rackId)) || (!!u.roomId && rooms.has(u.roomId));
  const units = a.units.filter((u) => inScope(u) && !isPoePowered(u));
  const budget = (list: CompatItem[]) => list.reduce((s, u) => s + n(u.specs.poeBudgetW), 0);
  const share = a.poeBudgetW > 0 ? budget(units) / a.poeBudgetW : 0;
  const poeDraw = a.poeDemands.reduce((s, d) => s + d.watts, 0) * Math.min(1, share);
  return { ...wallPower(units, poeDraw), units };
}

export function computeTotals(a: CompatAnalysis): BuildTotals {
  const { ctx, units } = a;
  const build = ctx.items.filter((i) => i.source === 'build');
  let weightG = 0;
  let rackU = 0;
  for (const it of units) {
    weightG += n(it.specs.weightG);
    if (it.category !== 'rack') rackU += n(it.specs.uHeight);
  }
  const poeDraw = a.poeDemands.reduce((s, d) => s + d.watts, 0);
  const { idleW: powerIdleW, maxW: powerMaxW } = wallPower(units, poeDraw);

  let cableMm = 0;
  const cableByType: Record<string, number> = {};
  for (const it of ctx.items) {
    if (it.category !== 'cable' && it.category !== 'dac') continue;
    const mm = it.lengthMm ?? n(it.specs.lengthMm) * it.qty;
    cableMm += mm;
    const t = it.category === 'dac' ? (it.specs.dacKind ?? 'dac') : (it.specs.cableType ?? 'other');
    cableByType[t] = (cableByType[t] ?? 0) + mm;
  }

  const ports: PortTotal[] = [...a.supply.values()]
    .map((s) => ({
      family: s.family,
      speedMbps: s.speedMbps,
      label: `${formatSpeed(s.speedMbps)} ${s.family === 'rj45' ? 'RJ45' : s.family === 'sfp' ? 'SFP' : 'other'}`,
      available: s.count,
      used: s.used,
    }))
    .sort((x, y) => x.family.localeCompare(y.family) || x.speedMbps - y.speedMbps);

  const ups = a.byCategory('ups');
  const upsW = ups.reduce((s, u) => s + n(u.specs.capacityW) * u.qty, 0);
  const upsWh = ups.reduce((s, u) => s + n(u.specs.batteryWh) * u.qty, 0);
  const load = upsLoad(a);

  return {
    costCents: build.reduce((s, i) => s + n(i.priceCents) * i.qty, 0),
    unpricedLines: build.filter((i) => i.priceCents == null).length,
    powerIdleW: round1(powerIdleW),
    powerMaxW: round1(powerMaxW),
    btuHrIdle: Math.round(wattsToBtuHr(powerIdleW)),
    btuHrMax: Math.round(wattsToBtuHr(powerMaxW)),
    energyMonthlyCents: Math.round(((powerIdleW * 730) / 1000) * ctx.options.energyPricePerKwh * 100),
    poe: {
      budgetW: round1(a.poeBudgetW),
      drawW: round1(poeDraw),
      devices: a.poeDemands.length,
      ports: countPsePorts(a),
    },
    ports,
    rackU,
    weightG,
    cableMm,
    cableByType,
    ups: {
      capacityW: upsW,
      va: ups.reduce((s, u) => s + n(u.specs.va) * u.qty, 0),
      batteryWh: upsWh,
      loadIdleW: round1(load.idleW),
      loadMaxW: round1(load.maxW),
      runtimeMin: upsWh > 0 ? Math.round(upsRuntimeMin(upsWh, Math.max(load.idleW, 1))) : null,
    },
  };
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const countPsePorts = (a: CompatAnalysis) =>
  a.units.reduce(
    (s, it) =>
      s + (it.specs.ports ?? []).filter((g) => g.poe && g.poe !== 'none').reduce((t, g) => t + g.count, 0),
    0,
  );

/** Usable battery energy (inverter ~90%, ~85% depth) over the load, in minutes. */
export const upsRuntimeMin = (batteryWh: number, loadW: number): number =>
  (batteryWh * 0.85 * 0.9 * 60) / Math.max(loadW, 1);

// ------------------------------------------------------------------------------------ rules

export interface CompatRule extends RegistryEntry {
  title: string;
  category: string;
  run: (a: CompatAnalysis) => Array<Omit<CompatFinding, 'ruleId'>>;
}

export const compatRules = new Registry<CompatRule>('compatRules');

const find = (
  severity: LintSeverity,
  message: string,
  itemIds: string[] = [],
  fix: CompatFix | null = null,
): Omit<CompatFinding, 'ruleId'> => ({ severity, message, itemIds: [...new Set(itemIds)], fix });

const itemById = (a: CompatAnalysis, id: string) => a.ctx.items.find((i) => i.id === id);
const names = (a: CompatAnalysis, ids: string[], max = 4) => {
  const list = [...new Set(ids)].map((id) => itemById(a, id)?.name ?? id);
  return list.length > max
    ? `${list.slice(0, max).join(', ')} and ${list.length - max} more`
    : list.join(', ');
};

const BUILTIN_RULES: CompatRule[] = [
  {
    id: 'poe.budget',
    title: 'PoE budget',
    category: 'poe',
    run: (a) => {
      const draw = a.poeDemands.reduce((s, d) => s + d.watts, 0);
      if (!a.poeDemands.length) return [];
      const ids = a.poeDemands.map((d) => d.itemId);
      if (!a.poeBudgetW)
        return [
          find(
            'error',
            `${plural(a.poeDemands.length, 'device')} need PoE (${names(a, ids)}), but nothing in the build supplies it.`,
            ids,
            { kind: 'add', category: 'switch', label: 'Add a PoE switch' },
          ),
        ];
      if (draw > a.poeBudgetW)
        return [
          find(
            'error',
            `PoE draw is ${round1(draw)} W but the budget is ${round1(a.poeBudgetW)} W. Powered devices will shut off under load.`,
            ids,
            { kind: 'add', category: 'switch', label: 'Add a switch with a bigger PoE budget' },
          ),
        ];
      const pct = (draw / a.poeBudgetW) * 100;
      if (pct > a.ctx.options.poeWarnPct)
        return [
          find(
            'warning',
            `PoE draw is ${Math.round(pct)}% of the ${round1(a.poeBudgetW)} W budget; above ${a.ctx.options.poeWarnPct}% leaves no headroom for startup peaks or another device.`,
            ids,
          ),
        ];
      return [];
    },
  },
  {
    id: 'poe.standard',
    title: 'PoE standard and port count',
    category: 'poe',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      if (!a.poeBudgetW && !a.poeDemands.some((d) => d.got)) return out; // poe.budget already says "no PoE"
      const missing = a.poeDemands.filter((d) => !d.got);
      const byStd = new Map<PoeStandard, PoeDemand[]>();
      for (const d of missing) byStd.set(d.standard, [...(byStd.get(d.standard) ?? []), d]);
      for (const [std, list] of byStd) {
        const ids = list.map((d) => d.itemId);
        const passive = std === 'passive24' || std === 'passive48';
        const msg = passive
          ? `${names(a, ids)} need ${POE_LABELS[std]}, which 802.3 PoE ports don't supply. Use a passive injector or a switch with passive PoE.`
          : (POE_RANK[a.bestPoe] ?? 0) < (POE_RANK[std] ?? 0)
            ? `${names(a, ids)} need ${POE_LABELS[std]}, but the best PoE port in the build is ${POE_LABELS[a.bestPoe]}.`
            : `Not enough ${POE_LABELS[std]} ports: ${plural(list.length, 'device')} (${names(a, ids)}) have no PoE port left.`;
        out.push(
          find('error', msg, ids, {
            kind: 'add',
            category: 'switch',
            label: `Add a ${POE_LABELS[std]} switch or injector`,
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'ports.count',
    title: 'Enough ports',
    category: 'ports',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      const unassigned = a.demands.filter((d) => d.gotMbps == null);
      if (!unassigned.length) return out;
      const hasSuppliers = a.units.some((u) => SUPPLIERS.has(u.category));
      if (!hasSuppliers) {
        return [
          find(
            'warning',
            `${plural(unassigned.length, 'device')} need a network port, but the build has no switch or router.`,
            unassigned.map((d) => d.itemId),
            { kind: 'add', category: 'switch', label: 'Add a switch' },
          ),
        ];
      }
      for (const fam of ['rj45', 'sfp'] as const) {
        const list = unassigned.filter((d) => d.family === fam);
        if (!list.length) continue;
        const have = [...a.supply.values()].filter((s) => s.family === fam).reduce((s, x) => s + x.count, 0);
        const need = have + list.length;
        out.push(
          find(
            'error',
            `Not enough ${fam === 'rj45' ? 'RJ45' : 'SFP'} ports: the build needs ${need} (including switch uplinks) but has ${have}. Short: ${names(
              a,
              list.map((d) => d.itemId),
            )}.`,
            list.map((d) => d.itemId),
            {
              kind: 'add',
              category: 'switch',
              label: `Add a switch with more ${fam === 'rj45' ? 'RJ45' : 'SFP'} ports`,
            },
          ),
        );
      }
      return out;
    },
  },
  {
    id: 'ports.bottleneck',
    title: 'Uplink speed',
    category: 'ports',
    run: (a) => {
      const slow = a.demands.filter(
        (d) =>
          d.gotMbps != null && d.gotMbps < d.speedMbps && itemById(a, d.itemId)?.category !== 'access_point',
      );
      if (!slow.length) return [];
      const groups = new Map<string, Demand[]>();
      for (const d of slow) {
        const k = `${d.speedMbps}>${d.gotMbps}`;
        groups.set(k, [...(groups.get(k) ?? []), d]);
      }
      return [...groups.values()].map((list) =>
        find(
          'warning',
          `${names(
            a,
            list.map((d) => d.itemId),
          )} ${list.length === 1 ? 'has' : 'have'} ${formatSpeed(list[0]!.speedMbps)} ports but will land on ${formatSpeed(list[0]!.gotMbps!)} switch ports, so ${list.length === 1 ? 'it runs' : 'they run'} at ${formatSpeed(list[0]!.gotMbps!)}.`,
          list.map((d) => d.itemId),
          { kind: 'add', category: 'switch', label: `Add ${formatSpeed(list[0]!.speedMbps)} switch ports` },
        ),
      );
    },
  },
  {
    id: 'wifi.backhaul',
    title: 'Access point backhaul',
    category: 'wifi',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      for (const d of a.demands) {
        const it = itemById(a, d.itemId);
        if (it?.category !== 'access_point') continue;
        const std = it.specs.wifiStandard;
        const wants = std === 'wifi7' ? 5000 : std === 'wifi6e' ? 2500 : 0;
        if (d.gotMbps != null && d.gotMbps < d.speedMbps)
          out.push(
            find(
              'warning',
              `${it.name} has a ${formatSpeed(d.speedMbps)} uplink but will get a ${formatSpeed(d.gotMbps)} switch port.`,
              [it.id],
              {
                kind: 'add',
                category: 'switch',
                label: 'Add multi-gig PoE ports',
              },
            ),
          );
        else if (wants && d.speedMbps < wants)
          out.push(
            find(
              'info',
              `${it.name} is ${std === 'wifi7' ? 'Wi-Fi 7' : 'Wi-Fi 6E'} on a ${formatSpeed(d.speedMbps)} uplink; its wireless speed can exceed the cable. ${formatSpeed(wants)} backhaul avoids the bottleneck.`,
              [it.id],
            ),
          );
      }
      return dedupe(out);
    },
  },
  {
    id: 'sfp.fit',
    title: 'SFP modules and cages',
    category: 'sfp',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      const cages = new Map<string, number>(); // form factor → count (from port media)
      let cageMax = 0;
      for (const it of a.units)
        for (const g of it.specs.ports ?? [])
          if (mediaFamily(g.media) === 'sfp') {
            cages.set(g.media, (cages.get(g.media) ?? 0) + g.count);
            cageMax = Math.max(cageMax, g.speedMbps);
          }
      const totalCages = [...cages.values()].reduce((s, x) => s + x, 0);
      const modules = [...a.byCategory('transceiver'), ...a.byCategory('dac')];
      if (!modules.length) return out;
      if (!totalCages) {
        out.push(
          find(
            'error',
            `The build has SFP modules or DACs (${names(
              a,
              modules.map((m) => m.id),
            )}) but no SFP cages to put them in.`,
            modules.map((m) => m.id),
            {
              kind: 'add',
              category: 'switch',
              label: 'Add a switch with SFP ports',
            },
          ),
        );
        return out;
      }
      // A DAC fills a cage at each end.
      const ends = modules.reduce((s, m) => s + m.qty * (m.category === 'dac' ? 2 : 1), 0);
      if (ends > totalCages)
        out.push(
          find(
            'warning',
            `${ends} module ends need cages but the build has ${totalCages} SFP cages.`,
            modules.map((m) => m.id),
          ),
        );
      const ORDER = ['sfp', 'sfp_plus', 'sfp28', 'qsfp'];
      for (const m of modules) {
        const ff = m.specs.formFactor;
        if (!ff) continue;
        if (ff === 'qsfp' && !cages.has('qsfp'))
          out.push(find('error', `${m.name} is QSFP, which doesn't fit SFP/SFP+ cages.`, [m.id]));
        else if (
          ff !== 'qsfp' &&
          ![...cages.keys()].some((c) => ORDER.indexOf(c) >= ORDER.indexOf(ff) && c !== 'qsfp')
        )
          out.push(
            find(
              'error',
              `${m.name} is ${MEDIA_LABELS[ff]}, faster than every SFP cage in the build (best: ${formatSpeed(cageMax)}).`,
              [m.id],
              {
                kind: 'edit',
                itemId: m.id,
                label: 'Pick a slower module',
              },
            ),
          );
        else if (ff === 'sfp' && !cages.has('sfp'))
          out.push(
            find(
              'info',
              `${m.name} is a 1G SFP module in an SFP+ cage. Most SFP+ ports accept it at 1G, but check the switch's support list.`,
              [m.id],
            ),
          );
        else if (n(m.specs.speedMbps) > cageMax)
          out.push(
            find(
              'error',
              `${m.name} runs at ${formatSpeed(n(m.specs.speedMbps))}, faster than any cage (${formatSpeed(cageMax)}).`,
              [m.id],
            ),
          );
        if (m.specs.fiberMode === 'copper' && n(m.specs.speedMbps) >= 10000)
          out.push(
            find(
              'info',
              `${m.name} is a 10GBASE-T module; they run hot (2.5–3 W each). Leave a cage free between them where you can.`,
              [m.id],
            ),
          );
      }
      return dedupe(out);
    },
  },
  {
    id: 'fiber.match',
    title: 'Fiber type and connectors',
    category: 'sfp',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      const optics = a
        .byCategory('transceiver')
        .filter((t) => t.specs.fiberMode === 'mm' || t.specs.fiberMode === 'sm');
      if (!optics.length) return out;
      const mm = optics.filter((t) => t.specs.fiberMode === 'mm');
      const sm = optics.filter((t) => t.specs.fiberMode === 'sm');
      if (mm.length && sm.length)
        out.push(
          find(
            'warning',
            `The build mixes multimode (${names(
              a,
              mm.map((t) => t.id),
            )}) and single-mode (${names(
              a,
              sm.map((t) => t.id),
            )}) optics. Both ends of a link must match.`,
            [...mm.map((t) => t.id), ...sm.map((t) => t.id)],
          ),
        );
      const fibers = a
        .byCategory('cable')
        .filter((c) => String(c.specs.cableType ?? '').startsWith('fiber_'));
      for (const c of fibers) {
        const single = c.specs.cableType === 'fiber_os2';
        const wrong = single ? mm : sm;
        if (wrong.length)
          out.push(
            find(
              'error',
              `${c.name} is ${single ? 'single-mode (OS2)' : 'multimode (OM3/OM4)'} fiber but ${names(
                a,
                wrong.map((t) => t.id),
              )} ${wrong.length === 1 ? 'is a' : 'are'} ${single ? 'multimode' : 'single-mode'} optic${wrong.length === 1 ? '' : 's'}.`,
              [c.id, ...wrong.map((t) => t.id)],
              { kind: 'edit', itemId: c.id, label: 'Match the fiber to the optics' },
            ),
          );
        const conns = new Set(optics.map((t) => t.specs.connector).filter(Boolean));
        if (c.specs.connector && conns.size && !conns.has(c.specs.connector))
          out.push(
            find(
              'warning',
              `${c.name} has ${String(c.specs.connector).toUpperCase()} connectors but the optics use ${[...conns].map((x) => String(x).toUpperCase()).join('/')}.`,
              [c.id],
            ),
          );
      }
      const count = optics.reduce((s, t) => s + t.qty, 0);
      if (count % 2 === 1)
        out.push(
          find(
            'info',
            `There's an odd number of fiber optics (${count}); each link needs one at both ends.`,
            optics.map((t) => t.id),
          ),
        );
      return out;
    },
  },
  {
    id: 'dac.length',
    title: 'DAC length',
    category: 'sfp',
    run: (a) =>
      a
        .byCategory('dac')
        .filter((d) => d.specs.dacKind === 'passive_dac' && n(d.specs.lengthMm) > 0)
        .flatMap((d) => {
          const limit = d.specs.formFactor === 'qsfp' ? 5000 : d.specs.formFactor === 'sfp28' ? 5000 : 7000;
          return n(d.specs.lengthMm) > limit
            ? [
                find(
                  'error',
                  `${d.name} is a ${n(d.specs.lengthMm) / 1000} m passive DAC; passive ${MEDIA_LABELS[d.specs.formFactor ?? 'sfp_plus']} DACs are only reliable up to ${limit / 1000} m. Use an active DAC or AOC.`,
                  [d.id],
                  { kind: 'add', category: 'dac', label: 'Pick an AOC or active DAC' },
                ),
              ]
            : [];
        }),
  },
  {
    id: 'copper.distance',
    title: 'Copper category vs speed and distance',
    category: 'cabling',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      let fastest = 0;
      for (const it of a.units)
        for (const g of it.specs.ports ?? [])
          if (g.media === 'rj45') fastest = Math.max(fastest, g.speedMbps);
      for (const c of a.byCategory('cable')) {
        const t = c.specs.cableType;
        if (!t || !['cat5e', 'cat6', 'cat6a', 'cat8'].includes(t)) continue;
        const run = c.lengthMm ?? (c.specs.cableKind === 'patch' ? n(c.specs.lengthMm) : 0);
        const runM = run / 1000;
        const limit = t === 'cat8' ? 30 : 100;
        if (runM > limit)
          out.push(
            find(
              'error',
              `${c.name}: a ${runM} m run is over the ${limit} m limit for ${t.toUpperCase()}. Add a switch midway or use fiber.`,
              [c.id],
            ),
          );
        if (fastest >= 25000 && t !== 'cat8')
          out.push(
            find(
              'error',
              `${c.name} is ${t.toUpperCase()}, but the build has ${formatSpeed(fastest)} copper ports, which need Cat8.`,
              [c.id],
            ),
          );
        else if (fastest >= 10000 && t === 'cat5e')
          out.push(
            find(
              'error',
              `${c.name} is Cat5e, which isn't rated for 10GBASE-T (the build has 10G copper ports). Use Cat6a.`,
              [c.id],
              {
                kind: 'edit',
                itemId: c.id,
                label: 'Switch to Cat6a',
              },
            ),
          );
        else if (fastest >= 10000 && t === 'cat6' && runM > 55)
          out.push(
            find(
              'warning',
              `${c.name}: 10GBASE-T over Cat6 is only rated to about 55 m, and this run is ${runM} m. Use Cat6a for 10G at this length.`,
              [c.id],
              {
                kind: 'edit',
                itemId: c.id,
                label: 'Switch to Cat6a',
              },
            ),
          );
      }
      return out;
    },
  },
  {
    id: 'rack.fit',
    title: 'Rack fit',
    category: 'rack',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      const mountable = a.ctx.items.filter((i) => n(i.specs.uHeight) > 0 && i.category !== 'rack');
      // Racks to check: the site's racks items are assigned to, and (if there's exactly one)
      // a rack being bought in this build for anything not assigned to a site rack.
      const buildRacks = a.byCategory('rack');
      const targets: Array<{ rack: CompatRack; items: CompatItem[] }> = [];
      for (const r of a.ctx.racks) {
        const items = mountable.filter((i) => i.rackId === r.id);
        if (items.length) targets.push({ rack: r, items });
      }
      const loose = mountable.filter((i) => !i.rackId || !a.ctx.racks.some((r) => r.id === i.rackId));
      const looseBuild = loose.filter((i) => i.source === 'build');
      if (buildRacks.length === 1 && looseBuild.length) {
        const r = buildRacks[0]!;
        targets.push({
          rack: {
            id: r.id,
            name: r.name,
            uHeight: n(r.specs.uHeight),
            depthMm: r.specs.depthMm,
            rackWidth: r.specs.rackWidth,
            maxLoadG: r.specs.maxLoadG,
          },
          items: looseBuild,
        });
      } else if (!buildRacks.length && !a.ctx.racks.length && looseBuild.length) {
        out.push(
          find(
            'info',
            `${names(
              a,
              looseBuild.map((i) => i.id),
            )} ${looseBuild.length === 1 ? 'is' : 'are'} rack-mountable but there's no rack in the build or on this site.`,
            looseBuild.map((i) => i.id),
            {
              kind: 'add',
              category: 'rack',
              label: 'Add a rack',
            },
          ),
        );
      }
      for (const { rack, items } of targets) {
        const used = items.reduce((s, i) => s + n(i.specs.uHeight) * i.qty, 0) + n(rack.usedU);
        if (rack.uHeight && used > rack.uHeight)
          out.push(
            find(
              'error',
              `${rack.name} is ${rack.uHeight}U but ${used}U is planned in it${rack.usedU ? ` (${rack.usedU}U already installed)` : ''}.`,
              items.map((i) => i.id),
              {
                kind: 'add',
                category: 'rack',
                label: 'Pick a taller rack',
              },
            ),
          );
        for (const i of items) {
          if (rack.depthMm && n(i.specs.depthMm) > rack.depthMm)
            out.push(
              find(
                'error',
                `${i.name} is ${n(i.specs.depthMm)} mm deep; ${rack.name} takes ${rack.depthMm} mm.`,
                [i.id],
              ),
            );
          if (rack.rackWidth === '10in' && i.specs.rackWidth === '19in')
            out.push(find('error', `${i.name} is 19" wide and won't fit the 10" ${rack.name}.`, [i.id]));
          if (rack.rackWidth === '19in' && i.specs.rackWidth === '10in')
            out.push(
              find(
                'info',
                `${i.name} is 10" gear in a 19" rack; it needs 19" mounting ears or a shelf.`,
                [i.id],
                { kind: 'add', category: 'rack_accessory', label: 'Add a shelf' },
              ),
            );
        }
        const load = items.reduce((s, i) => s + n(i.specs.weightG) * i.qty, 0);
        if (rack.maxLoadG && load > rack.maxLoadG)
          out.push(
            find(
              'error',
              `${rack.name} holds ${rack.maxLoadG / 1000} kg but ${round1(load / 1000)} kg is planned in it.`,
              items.map((i) => i.id),
            ),
          );
        const deep = items.filter((i) => n(i.specs.depthMm) > 400);
        if (
          deep.length &&
          !a
            .byCategory('rack_accessory')
            .some((x) => x.specs.accessoryKind === 'rails' || x.specs.accessoryKind === 'shelf')
        )
          out.push(
            find(
              'info',
              `${names(
                a,
                deep.map((i) => i.id),
              )} ${deep.length === 1 ? 'is' : 'are'} deeper than 40 cm; deep gear usually needs rails or a shelf rather than front ears alone.`,
              deep.map((i) => i.id),
              {
                kind: 'add',
                category: 'rack_accessory',
                label: 'Add rails or a shelf',
              },
            ),
          );
      }
      return out;
    },
  },
  {
    id: 'ups.capacity',
    title: 'UPS capacity, runtime and outlets',
    category: 'power',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      const ups = a.byCategory('ups');
      if (!ups.length) return out;
      const t = computeTotals(a);
      const capW = t.ups.capacityW;
      const va = t.ups.va;
      const ids = ups.map((u) => u.id);
      if (capW && t.ups.loadMaxW > capW)
        out.push(
          find(
            'error',
            `Peak load is ${t.ups.loadMaxW} W but the UPS is rated for ${capW} W. It will shut off or refuse to switch to battery.`,
            ids,
            {
              kind: 'add',
              category: 'ups',
              label: 'Pick a bigger UPS',
            },
          ),
        );
      else if (capW && t.ups.loadMaxW > capW * 0.8)
        out.push(
          find(
            'warning',
            `Peak load is ${Math.round((t.ups.loadMaxW / capW) * 100)}% of the UPS's ${capW} W; keep it under 80% for headroom and battery life.`,
            ids,
          ),
        );
      if (va && t.ups.loadMaxW / 0.9 > va)
        out.push(
          find(
            'warning',
            `At a typical 0.9 power factor the peak load needs about ${Math.round(t.ups.loadMaxW / 0.9)} VA; the UPS is ${va} VA.`,
            ids,
          ),
        );
      const target = a.ctx.options.upsRuntimeTargetMin;
      if (t.ups.runtimeMin != null && t.ups.runtimeMin < target)
        out.push(
          find(
            'warning',
            `Estimated runtime at idle load (${t.ups.loadIdleW} W) is about ${t.ups.runtimeMin} min, short of the ${target} min target.`,
            ids,
            {
              kind: 'add',
              category: 'ups',
              label: 'Pick a UPS with more battery',
            },
          ),
        );
      const outlets = ups.reduce((s, u) => s + n(u.specs.outletsBattery) * u.qty, 0);
      const pduOutlets = a.byCategory('pdu').reduce((s, p) => s + n(p.specs.outlets) * p.qty, 0);
      const plugs = upsLoad(a).units.filter(
        (u) =>
          !NO_OUTLET.has(u.category) &&
          u.category !== 'ups' &&
          u.category !== 'pdu' &&
          !u.specs.batteryPowered &&
          (n(u.specs.powerMaxW) || n(u.specs.powerIdleW)),
      ).length;
      // A PDU takes one UPS outlet and offers its own.
      const avail = outlets - (pduOutlets ? a.qtyOf('pdu') : 0) + pduOutlets;
      if (outlets && plugs > avail)
        out.push(
          find(
            'warning',
            `${plural(plugs, 'device')} need an outlet but the UPS${pduOutlets ? ' and PDUs' : ''} offer${pduOutlets ? '' : 's'} ${avail} battery-backed outlets.`,
            ids,
            {
              kind: 'add',
              category: 'pdu',
              label: 'Add a PDU',
            },
          ),
        );
      return out;
    },
  },
  {
    id: 'iot.coordinator',
    title: 'IoT coordinators and border routers',
    category: 'iot',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      const hubs = a.ctx.items.filter((i) => (i.specs.protocols ?? []).length);
      const has = (proto: string, role?: string) =>
        hubs.some(
          (h) =>
            (h.specs.protocols ?? []).includes(proto) &&
            (!role || !(h.specs.hubRoles ?? []).length || (h.specs.hubRoles ?? []).includes(role)),
        );
      const needs: Array<{ proto: string; role: string; what: string }> = [
        { proto: 'zigbee', role: 'coordinator', what: 'a Zigbee coordinator' },
        { proto: 'zwave', role: 'controller', what: 'a Z-Wave controller' },
        { proto: 'thread', role: 'border_router', what: 'a Thread border router' },
      ];
      for (const nd of needs) {
        const list = a.byCategory('smart_device').filter((d) => d.specs.protocol === nd.proto);
        if (list.length && !has(nd.proto, nd.role))
          out.push(
            find(
              'error',
              `${names(
                a,
                list.map((d) => d.id),
              )} ${list.length === 1 ? 'uses' : 'use'} ${nd.proto === 'zwave' ? 'Z-Wave' : nd.proto[0]!.toUpperCase() + nd.proto.slice(1)} but there's no ${nd.what.replace(/^an? /, '')} in the build or already owned.`,
              list.map((d) => d.id),
              {
                kind: 'add',
                category: 'iot_hub',
                label: `Add ${nd.what}`,
              },
            ),
          );
      }
      const matter = a.byCategory('smart_device').filter((d) => d.specs.protocol === 'matter');
      if (matter.length && !has('matter') && !has('thread'))
        out.push(
          find(
            'info',
            `${names(
              a,
              matter.map((d) => d.id),
            )} ${matter.length === 1 ? 'is' : 'are'} Matter devices; you'll need a Matter controller (and a Thread border router if they use Thread).`,
            matter.map((d) => d.id),
          ),
        );
      return out;
    },
  },
  {
    id: 'iot.cloud-vlan',
    title: 'Cloud-required devices on a no-internet VLAN',
    category: 'iot',
    run: (a) =>
      a.ctx.items
        .filter((i) => i.specs.cloud === 'required' && i.vlanId)
        .flatMap((i) => {
          const v = a.ctx.vlans.find((x) => x.id === i.vlanId);
          return v && !v.internet
            ? [
                find(
                  'error',
                  `${i.name} needs its cloud service but is planned for VLAN ${v.vid} (${v.name}), which has no internet access.`,
                  [i.id],
                  {
                    kind: 'edit',
                    itemId: i.id,
                    label: 'Pick a VLAN with internet',
                  },
                ),
              ]
            : [];
        }),
  },
  {
    id: 'storage.bays',
    title: 'Drive bays and slots',
    category: 'storage',
    run: (a) => {
      const out: Array<Omit<CompatFinding, 'ruleId'>> = [];
      const drives = a.byCategory('drive');
      if (!drives.length) return out;
      const hosts = a.ctx.items.filter((i) => ['server', 'mini_pc', 'sbc', 'camera'].includes(i.category));
      const total = (k: 'bays35' | 'bays25' | 'm2Slots') =>
        hosts.reduce((s, h) => s + n(h.specs[k]) * h.qty, 0);
      const count = (pred: (ff: string) => boolean) =>
        drives.filter((d) => pred(String(d.specs.formFactor ?? ''))).reduce((s, d) => s + d.qty, 0);
      const d35 = count((f) => f === '3.5');
      const d25 = count((f) => f === '2.5');
      const m2 = count((f) => f.startsWith('m2'));
      const b35 = total('bays35');
      const b25 = total('bays25');
      const slots = total('m2Slots');
      const idsOf = (pred: (ff: string) => boolean) =>
        drives.filter((d) => pred(String(d.specs.formFactor ?? ''))).map((d) => d.id);
      if (d35 > b35)
        out.push(
          find(
            'error',
            `${plural(d35, '3.5" drive')} but only ${plural(b35, '3.5" bay')} in the build${hosts.length ? '' : ' (no NAS or server)'}.`,
            idsOf((f) => f === '3.5'),
            {
              kind: 'add',
              category: 'server',
              label: 'Pick a NAS with more bays',
            },
          ),
        );
      const spare35 = Math.max(0, b35 - d35);
      if (d25 > b25 + spare35)
        out.push(
          find(
            'error',
            `${plural(d25, '2.5" drive')} but only ${b25} 2.5" bays (plus ${spare35} free 3.5" bays).`,
            idsOf((f) => f === '2.5'),
          ),
        );
      else if (d25 > b25)
        out.push(
          find(
            'info',
            `${d25 - b25} 2.5" drive(s) will use 3.5" bays; check the trays take 2.5" drives or add adapters.`,
            idsOf((f) => f === '2.5'),
          ),
        );
      if (m2 > slots)
        out.push(
          find(
            'error',
            `${plural(m2, 'M.2 drive')} but only ${plural(slots, 'M.2 slot')} in the build.`,
            idsOf((f) => f.startsWith('m2')),
          ),
        );
      return out;
    },
  },
];

/** Repeated identical messages (one per unit of a qty>1 line) collapse into one. */
function dedupe(list: Array<Omit<CompatFinding, 'ruleId'>>) {
  const seen = new Set<string>();
  return list.filter((x) => (seen.has(x.message) ? false : (seen.add(x.message), true)));
}

let rulesRegistered = false;
export function registerBuiltinCompatRules(): void {
  if (rulesRegistered) return;
  rulesRegistered = true;
  BUILTIN_RULES.forEach((r, i) => compatRules.register({ order: (i + 1) * 10, ...r }));
}
registerBuiltinCompatRules();

const SEVERITY_ORDER: Record<LintSeverity, number> = { error: 0, warning: 1, info: 2 };

export interface CompatReport {
  totals: BuildTotals;
  findings: CompatFinding[];
}

/** Run every rule. A rule that throws becomes an info finding instead of breaking the report. */
export function checkBuild(ctx: CompatContext): CompatReport {
  const a = analyze(ctx);
  const owned = new Set(ctx.items.filter((i) => i.source === 'existing').map((i) => i.id));
  const findings: CompatFinding[] = [];
  for (const rule of compatRules.list()) {
    try {
      for (const fd of rule.run(a)) {
        const preexisting = fd.itemIds.length > 0 && fd.itemIds.every((id) => owned.has(id));
        findings.push({ ruleId: rule.id, ...fd, ...(preexisting ? { preexisting } : {}) });
      }
    } catch (e) {
      findings.push({
        ruleId: rule.id,
        severity: 'info',
        message: `Rule "${rule.title}" failed: ${String(e)}`,
        itemIds: [],
        fix: null,
      });
    }
  }
  // New problems first, then by severity.
  findings.sort(
    (x, y) =>
      Number(!!x.preexisting) - Number(!!y.preexisting) ||
      SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity],
  );
  return { totals: computeTotals(a), findings };
}
