/**
 * Guided first plan: a short questionnaire about the home and how it's used, turned into a
 * starter network: which VLANs (with subnets and DHCP pools), how many access points and roughly
 * where, a parts list from the built-in generic catalog with typical prices, and how that compares
 * with the budget. Pure and explained: every VLAN and part says why it's there.
 *
 * The server supplies the catalog prices, the site's floors and rooms (for AP spots) and the VLANs
 * that already exist; it can then create the VLANs, subnets and a Part Picker build from the result.
 */
import { z } from 'zod';
import { VLAN_TEMPLATE, type PolicyAction, type VlanRole } from './enums.js';
import { pointInPolygon, polygonCentroid } from './floorplan.js';
import type { Point } from './schemas/floorplan.js';
import { AP_COVERAGE_M2, recommendSizing, type SizingResult } from './sizing.js';
import type { UnitSystem } from './units.js';

// ---------- answers ----------

export const CONNECTION_KINDS = ['cable', 'fiber', 'dsl', 'fixed_wireless', 'other'] as const;
export const PLAN_TIERS = ['budget', 'balanced', 'performance'] as const;
export const SMART_HOME_LEVELS = ['none', 'some', 'lots'] as const;
export const SELF_HOST_LEVELS = ['none', 'nas', 'homelab'] as const;
export const SMART_RADIOS = ['zigbee', 'zwave', 'thread'] as const;

export const zFirstPlanAnswers = z.object({
  floors: z.number().int().min(1).max(6).default(1),
  /** Area of each floor in m² (the page converts from ft²). */
  areaPerFloorM2: z.number().min(10).max(5000).default(140),
  walls: z.enum(['open', 'drywall', 'brick']).default('drywall'),
  connection: z.enum(CONNECTION_KINDS).default('cable'),
  downMbps: z.number().int().min(1).max(100_000).default(500),
  people: z.number().int().min(1).max(30).default(3),
  workFromHome: z.boolean().default(false),
  /** Wired devices: desktops, TVs, consoles, printers. */
  wiredDevices: z.number().int().min(0).max(200).default(4),
  smartHome: z.enum(SMART_HOME_LEVELS).default('some'),
  /** Some smart devices should never reach the internet. */
  localOnly: z.boolean().default(false),
  radios: z.array(z.enum(SMART_RADIOS)).max(3).default([]),
  cameras: z.number().int().min(0).max(32).default(0),
  doorbell: z.boolean().default(false),
  selfHost: z.enum(SELF_HOST_LEVELS).default('none'),
  guests: z.boolean().default(true),
  ups: z.boolean().default(true),
  upsRuntimeMin: z.number().int().min(5).max(120).default(15),
  tier: z.enum(PLAN_TIERS).default('balanced'),
  /** Target spend in cents; null for no target. */
  budgetCents: z.number().int().min(0).max(100_000_000).nullable().default(null),
});
export type FirstPlanAnswers = z.infer<typeof zFirstPlanAnswers>;
export const DEFAULT_FIRST_PLAN: FirstPlanAnswers = zFirstPlanAnswers.parse({});

// ---------- context and result ----------

export interface FirstPlanFloor {
  id: string;
  name: string;
  rooms: Array<{ id: string; name: string; polygon: Point[] | null }>;
}

export interface FirstPlanContext {
  /** Typical price per generic-catalog item key, in cents; a missing key means the item isn't in the catalog. */
  prices: Record<string, number | null>;
  /** The site's floors, lowest first, for AP spots. */
  floors: FirstPlanFloor[];
  /** VIDs that already exist on the site. */
  existingVids: number[];
  units: UnitSystem;
}

export interface PlanVlan {
  vid: number;
  name: string;
  role: VlanRole;
  color: string;
  purpose: string;
  internet: PolicyAction;
  cidr: string;
  gateway: string;
  dhcp: { start: string; end: string };
  why: string;
  exists: boolean;
}

export interface PlanApSpot {
  /** Position on the floor plan in mm, when the floor has rooms drawn. */
  x: number;
  y: number;
  roomId: string | null;
  roomName: string | null;
}

export interface PlanApFloor {
  floor: string;
  floorId: string | null;
  count: number;
  spots: PlanApSpot[];
  advice: string;
}

export interface PlanPart {
  /** Item key in the built-in generic catalog. */
  key: string;
  label: string;
  qty: number;
  unitCents: number | null;
  totalCents: number;
  why: string;
  /** Nice to have: what to leave out first if the budget is tight. */
  optional: boolean;
  /** The VLAN the part goes on, by VID. */
  vid: number | null;
  /** In the catalog, so it can go into a build. */
  inCatalog: boolean;
}

export interface FirstPlan {
  vlans: PlanVlan[];
  sizing: SizingResult;
  aps: PlanApFloor[];
  parts: PlanPart[];
  totalCents: number;
  budget: { targetCents: number; diffCents: number; cuts: string[] } | null;
  reasoning: string[];
  nextSteps: string[];
}

// ---------- VLANs ----------

const template = (role: VlanRole) => VLAN_TEMPLATE.find((t) => t.role === role)!;

export function chooseVlans(a: FirstPlanAnswers): Array<{ role: VlanRole; why: string }> {
  const out: Array<{ role: VlanRole; why: string }> = [
    {
      role: 'management',
      why: 'Keeps the router, switch and access point admin pages away from everyday devices.',
    },
    { role: 'trusted', why: `Laptops and phones for ${a.people} ${a.people === 1 ? 'person' : 'people'}.` },
  ];
  if (a.selfHost !== 'none')
    out.push({
      role: 'servers',
      why: 'The NAS and self-hosted apps, reachable from Trusted but not from IoT.',
    });
  if (a.smartHome !== 'none')
    out.push({
      role: 'iot',
      why: 'Smart devices that need their cloud app, kept off the network your laptops use.',
    });
  if (a.localOnly || a.smartHome === 'lots')
    out.push({
      role: 'iot_isolated',
      why: a.localOnly
        ? 'Smart devices that should never reach the internet.'
        : 'With lots of smart devices, the ones that work locally can be cut off from the internet.',
    });
  if (a.cameras > 0 || a.doorbell)
    out.push({ role: 'cameras', why: 'Cameras record locally and are blocked from the internet.' });
  if (a.guests) out.push({ role: 'guest', why: 'Guest Wi-Fi that reaches the internet and nothing else.' });
  return out;
}

// ---------- parts ----------

interface PartSpec {
  key: string;
  qty: number;
  why: string;
  optional?: boolean;
  vid?: number | null;
}

const LABELS: Record<string, string> = {
  'modem-docsis31': 'Cable modem (DOCSIS 3.1)',
  'ont-xgspon': 'Fiber ONT (usually from the ISP)',
  'router-mini-4x25': 'Firewall/router, 4× 2.5G',
  'router-1u-sfp': '1U firewall/router with SFP+',
  'switch-8-poe': 'Managed 8-port PoE+ switch (120 W)',
  'switch-8-25-poe': 'Managed 8-port 2.5G PoE+ switch',
  'switch-24-poe': 'Managed 24-port PoE+ switch (370 W)',
  'switch-8-1g': 'Unmanaged 8-port desk switch',
  'ap-wifi6': 'Wi-Fi 6 ceiling access point',
  'ap-wifi7': 'Wi-Fi 7 ceiling access point',
  'ups-1500': 'UPS, 1500 VA',
  'nas-4bay': '4-bay NAS',
  'hdd-8tb-nas': '8 TB NAS hard drive',
  'minipc-n100': 'Mini PC for self-hosted apps',
  'cam-poe-4k': 'PoE camera, 8 MP',
  'doorbell-poe': 'PoE video doorbell',
  'nvr-8ch': '8-channel recorder (NVR)',
  'zigbee-usb': 'Zigbee USB coordinator',
  'zwave-usb': 'Z-Wave USB controller',
  'thread-br': 'Thread border router',
  'cat6-bulk-305': 'Cat6 bulk cable, 305 m box',
  'keystone-cat6': 'Cat6 keystone jack',
  'wallplate-2': 'Wall plate, 2 ports',
  'patchpanel-24': '24-port patch panel',
  'cat6-patch-1m': 'Cat6 patch cable, 1 m',
  'cat6-patch-3m': 'Cat6 patch cable, 3 m',
  'rack-12u-wall': '12U wall-mount cabinet',
  'punch-tool': 'Punch-down tool',
  'cable-tester': 'Cable tester',
};

/** Average cable run from the closet, in m: longer for each floor it has to climb. */
export const runLengthM = (floors: number): number => 15 + 4 * Math.max(0, floors - 1);

export function chooseParts(a: FirstPlanAnswers, sizing: SizingResult): PartSpec[] {
  const p: PartSpec[] = [];
  const perf = a.tier === 'performance';
  if (a.connection === 'cable')
    p.push({
      key: 'modem-docsis31',
      qty: 1,
      why: 'Your own modem saves the monthly rental; skip it if the ISP gives you one.',
      optional: true,
    });
  if (a.connection === 'fiber')
    p.push({ key: 'ont-xgspon', qty: 1, why: 'Fiber needs an ONT; the ISP normally supplies it.' });

  p.push({
    key: perf || a.downMbps > 2500 ? 'router-1u-sfp' : 'router-mini-4x25',
    qty: 1,
    why:
      a.downMbps > 2500
        ? `${a.downMbps} Mbps needs a 10G (SFP+) WAN port.`
        : 'A firewall that runs OPNsense or pfSense handles VLANs, the firewall rules and DNS.',
    vid: 10,
  });

  // One 8-port PoE switch while the PoE fits; a desk switch takes the overflow of wired devices
  // (up to 16 ports in all); past that, a 24-port PoE switch.
  const poeFits8 = sizing.poePorts <= 8 && sizing.poeBudgetW <= 120;
  const need = `Needs ${sizing.switchPorts} ports with ${sizing.poePorts} PoE and ${sizing.poeBudgetW} W of PoE (see the reasoning).`;
  if (poeFits8 && sizing.switchPorts <= 16) {
    p.push({ key: perf ? 'switch-8-25-poe' : 'switch-8-poe', qty: 1, why: need, vid: 10 });
    if (sizing.switchPorts > 8)
      p.push({
        key: 'switch-8-1g',
        qty: 1,
        why: 'A desk or TV-corner switch for wired devices that share one VLAN, with room to grow.',
        vid: 20,
      });
  } else p.push({ key: 'switch-24-poe', qty: 1, why: need, vid: 10 });

  p.push({
    key: perf ? 'ap-wifi7' : 'ap-wifi6',
    qty: sizing.apCount,
    why: `${sizing.apCount} AP(s) to cover ${a.floors} floor(s); powered from the switch (PoE).`,
    vid: 10,
  });

  if (a.ups)
    p.push({
      key: 'ups-1500',
      qty: sizing.upsVa > 1500 ? 2 : 1,
      why: `Keeps the internet and Wi-Fi up for ~${a.upsRuntimeMin} min in a power cut (needs ~${sizing.upsVa} VA).`,
      optional: true,
    });

  if (a.selfHost !== 'none') {
    p.push({ key: 'nas-4bay', qty: 1, why: 'Backups, shared files and photos.', optional: true, vid: 30 });
    p.push({
      key: 'hdd-8tb-nas',
      qty: 2,
      why: 'Two drives mirrored, so one can fail.',
      optional: true,
      vid: 30,
    });
  }
  if (a.selfHost === 'homelab')
    p.push({
      key: 'minipc-n100',
      qty: 1,
      why: 'Runs Home Assistant, Pi-hole and containers at about 7 W.',
      optional: true,
      vid: 30,
    });

  if (a.cameras > 0)
    p.push({ key: 'cam-poe-4k', qty: a.cameras, why: 'One cable each for power and video.', vid: 50 });
  if (a.doorbell) p.push({ key: 'doorbell-poe', qty: 1, why: 'Wired, so no batteries to charge.', vid: 50 });
  const camCount = a.cameras + (a.doorbell ? 1 : 0);
  if (camCount > 0 && a.selfHost === 'none') {
    const nvrs = Math.ceil(camCount / 8);
    p.push({ key: 'nvr-8ch', qty: nvrs, why: 'Records the cameras locally, with no subscription.', vid: 50 });
    p.push({ key: 'hdd-8tb-nas', qty: nvrs, why: 'Recording space for the NVR (about two weeks).', vid: 50 });
  }

  const radioKey = { zigbee: 'zigbee-usb', zwave: 'zwave-usb', thread: 'thread-br' } as const;
  for (const r of a.radios)
    p.push({
      key: radioKey[r],
      qty: 1,
      why: `Controls ${r === 'zwave' ? 'Z-Wave' : r === 'zigbee' ? 'Zigbee' : 'Thread/Matter'} devices locally.`,
      vid: 30,
    });

  // Cabling: one run per AP and camera, and wired devices mostly in other rooms (assume 3 in 4).
  const wiredDrops = Math.ceil(a.wiredDevices * 0.75);
  const runs = sizing.apCount + camCount + wiredDrops;
  if (runs > 0) {
    const metres = runs * runLengthM(a.floors);
    p.push({
      key: 'cat6-bulk-305',
      qty: Math.max(1, Math.ceil((metres * 1.1) / 305)),
      why: `${runs} cable runs × ~${runLengthM(a.floors)} m, plus 10% for waste.`,
    });
    p.push({ key: 'keystone-cat6', qty: runs * 2, why: 'One at each end of every run.' });
    if (wiredDrops)
      p.push({ key: 'wallplate-2', qty: Math.ceil(wiredDrops / 2), why: 'For the wired drops in rooms.' });
    if (runs > 6)
      p.push({ key: 'patchpanel-24', qty: Math.ceil(runs / 24), why: 'Ends the runs neatly in the closet.' });
    p.push({ key: 'cat6-patch-1m', qty: runs, why: 'Patch panel to switch.' });
    if (wiredDrops) p.push({ key: 'cat6-patch-3m', qty: wiredDrops, why: 'Wall plate to device.' });
    if (runs > 6 || perf)
      p.push({
        key: 'rack-12u-wall',
        qty: 1,
        why: 'Holds the patch panel, switch and router.',
        optional: true,
      });
    p.push({ key: 'punch-tool', qty: 1, why: 'Terminates the keystones.', optional: true });
    p.push({ key: 'cable-tester', qty: 1, why: 'Checks every run before the walls close.', optional: true });
  }

  // Merge lines for the same item (the NAS drives and the NVR drives).
  const merged: PartSpec[] = [];
  for (const x of p) {
    const same = merged.find((m) => m.key === x.key && m.vid === x.vid);
    if (same) {
      same.qty += x.qty;
      same.why += ` ${x.why}`;
    } else merged.push({ ...x });
  }
  return merged;
}

// ---------- AP spots ----------

const AP_ADVICE: Record<FirstPlanAnswers['walls'], string> = {
  open: 'Ceiling mount near the middle of each area. Open plan carries well, so keep APs apart.',
  drywall:
    'Ceiling mount in a hallway or central room, away from the kitchen and metal. Stagger APs between floors.',
  brick: 'Brick and concrete block a lot of signal: put an AP on each side of thick walls, on the ceiling.',
};

/** Spread n APs along the longer side of the drawn floor, each named after the room it lands in. */
export function apSpots(floor: FirstPlanFloor, n: number): PlanApSpot[] {
  const rooms = floor.rooms.filter((r) => r.polygon && r.polygon.length >= 3);
  if (!rooms.length || n <= 0) return [];
  const pts = rooms.flatMap((r) => r.polygon!);
  const minX = Math.min(...pts.map((p) => p[0]));
  const maxX = Math.max(...pts.map((p) => p[0]));
  const minY = Math.min(...pts.map((p) => p[1]));
  const maxY = Math.max(...pts.map((p) => p[1]));
  const wide = maxX - minX >= maxY - minY;
  return Array.from({ length: n }, (_, i) => {
    const t = (i + 0.5) / n;
    let p: Point = wide
      ? [minX + t * (maxX - minX), (minY + maxY) / 2]
      : [(minX + maxX) / 2, minY + t * (maxY - minY)];
    let room = rooms.find((r) => pointInPolygon(p, r.polygon!));
    if (!room) {
      // Off the drawn rooms (a courtyard, an L-shaped plan): move to the nearest room's middle.
      const near = rooms
        .map((r) => ({ r, c: polygonCentroid(r.polygon!) }))
        .sort(
          (a, b) => Math.hypot(a.c[0] - p[0], a.c[1] - p[1]) - Math.hypot(b.c[0] - p[0], b.c[1] - p[1]),
        )[0]!;
      room = near.r;
      p = near.c;
    }
    return { x: Math.round(p[0]), y: Math.round(p[1]), roomId: room.id, roomName: room.name };
  });
}

// ---------- the plan ----------

const SQFT_PER_M2 = 10.7639;

export function buildFirstPlan(a: FirstPlanAnswers, ctx: FirstPlanContext): FirstPlan {
  const camCount = a.cameras + (a.doorbell ? 1 : 0);
  const otherLoadW =
    40 +
    (a.selfHost === 'nas' ? 35 : a.selfHost === 'homelab' ? 55 : 0) +
    (camCount && a.selfHost === 'none' ? 20 : 0);
  const sizing = recommendSizing({
    wiredDevices:
      a.wiredDevices +
      (a.selfHost === 'nas' ? 1 : a.selfHost === 'homelab' ? 2 : 0) +
      (camCount && a.selfHost === 'none' ? 1 : 0),
    poeDevices: [
      { label: 'Access points', count: 0, watts: a.tier === 'performance' ? 21 : 13 },
      { label: 'Cameras', count: camCount, watts: 7 },
    ],
    floors: a.floors,
    areaPerFloorM2: a.areaPerFloorM2,
    walls: a.walls,
    otherLoadW,
    upsRuntimeMin: a.upsRuntimeMin,
    growthPct: 25,
  });

  const existing = new Set(ctx.existingVids);
  const vlans: PlanVlan[] = chooseVlans(a).map(({ role, why }) => {
    const t = template(role);
    return {
      vid: t.vid,
      name: t.name,
      role,
      color: t.color,
      purpose: t.purpose,
      internet: t.internet,
      cidr: `10.0.${t.vid}.0/24`,
      gateway: `10.0.${t.vid}.1`,
      dhcp: { start: `10.0.${t.vid}.100`, end: `10.0.${t.vid}.250` },
      why,
      exists: existing.has(t.vid),
    };
  });
  const vids = new Set(vlans.map((v) => v.vid));

  const perFloor = Math.max(1, Math.ceil(a.areaPerFloorM2 / AP_COVERAGE_M2[a.walls]));
  const aps: PlanApFloor[] = Array.from({ length: a.floors }, (_, i) => {
    const f = ctx.floors[i];
    return {
      floor: f?.name ?? (a.floors === 1 ? 'Main floor' : `Floor ${i + 1}`),
      floorId: f?.id ?? null,
      count: perFloor,
      spots: f ? apSpots(f, perFloor) : [],
      advice: AP_ADVICE[a.walls],
    };
  });

  const parts: PlanPart[] = chooseParts(a, sizing).map((x) => {
    const inCatalog = x.key in ctx.prices;
    const unit = ctx.prices[x.key] ?? null;
    return {
      key: x.key,
      label: LABELS[x.key] ?? x.key,
      qty: x.qty,
      unitCents: unit,
      totalCents: (unit ?? 0) * x.qty,
      why: x.why,
      optional: x.optional ?? false,
      vid: x.vid != null && vids.has(x.vid) ? x.vid : null,
      inCatalog,
    };
  });
  const totalCents = parts.reduce((s, x) => s + x.totalCents, 0);

  let budget: FirstPlan['budget'] = null;
  if (a.budgetCents != null) {
    const diffCents = a.budgetCents - totalCents;
    const cuts: string[] = [];
    if (diffCents < 0) {
      let short = -diffCents;
      for (const x of parts
        .filter((y) => y.optional && y.totalCents > 0)
        .sort((y, z) => z.totalCents - y.totalCents)) {
        if (short <= 0) break;
        cuts.push(`Leave out the ${x.label.toLowerCase()} for now (saves ${dollars(x.totalCents)}).`);
        short -= x.totalCents;
      }
      if (a.tier === 'performance') cuts.push('Choose "balanced": Wi-Fi 6 and 1G cost much less.');
      if (short > 0)
        cuts.push(`Still ${dollars(short)} over: spread the plan over a few months as projects.`);
    }
    budget = { targetCents: a.budgetCents, diffCents, cuts };
  }

  const area =
    ctx.units === 'imperial'
      ? `${Math.round(a.areaPerFloorM2 * SQFT_PER_M2)} ft²`
      : `${Math.round(a.areaPerFloorM2)} m²`;
  const coverage =
    ctx.units === 'imperial'
      ? `${Math.round(AP_COVERAGE_M2[a.walls] * SQFT_PER_M2)} ft²`
      : `${AP_COVERAGE_M2[a.walls]} m²`;
  const reasoning = [
    `Wi-Fi: ${area} per floor ÷ ~${coverage} per AP with ${a.walls === 'open' ? 'open-plan' : a.walls} walls = ${perFloor} per floor × ${a.floors} floor(s) = ${sizing.apCount} AP(s).`,
    ...sizing.reasoning.filter((r) => !r.startsWith('Wi-Fi:') && (a.ups || !r.startsWith('UPS:'))),
  ];
  if (a.workFromHome)
    reasoning.push(
      'Work from home: wire the desk if you can, and give it a UPS outlet so calls survive a blip.',
    );
  if (a.downMbps > 1000 && a.tier !== 'performance')
    reasoning.push(`${a.downMbps} Mbps is more than 1G ports carry: the router's 2.5G ports matter here.`);

  const nextSteps = [
    'Create the plan: it adds the VLANs and subnets, and puts the parts in a build in the Part Picker.',
    'Draw the floors in the Floor Planner, then check Wi-Fi coverage on the heatmap.',
    'Send the build to a project to track buying and installing.',
  ];
  return { vlans, sizing, aps, parts, totalCents, budget, reasoning, nextSteps };
}

const dollars = (cents: number) => `$${Math.round(cents / 100).toLocaleString('en-US')}`;
