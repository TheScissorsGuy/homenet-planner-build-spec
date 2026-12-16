/**
 * Sizing assistant (§6.2): from what you plan to connect, recommend switch ports, PoE ports and
 * budget, UPS size and access point count. Pure and explained: every number comes with the
 * line of reasoning behind it, so the recommendation can be checked rather than trusted.
 */

export interface SizingInput {
  /** Wired devices that don't need PoE (PCs, NAS, TVs, consoles …). */
  wiredDevices: number;
  /** PoE devices by typical draw. */
  poeDevices: Array<{ label: string; count: number; watts: number }>;
  /** Floors to cover with Wi-Fi and the area of each (m²). */
  floors: number;
  areaPerFloorM2: number;
  walls: 'open' | 'drywall' | 'brick';
  /** Mains-powered network gear the UPS should carry besides the switch's PoE (router, NAS, modem …), in W. */
  otherLoadW: number;
  upsRuntimeMin: number;
  /** Spare capacity to plan for, in %. */
  growthPct: number;
}

export const DEFAULT_SIZING: SizingInput = {
  wiredDevices: 6,
  poeDevices: [
    { label: 'Access points', count: 0, watts: 13 },
    { label: 'Cameras', count: 0, watts: 7 },
    { label: 'Other PoE', count: 0, watts: 5 },
  ],
  floors: 1,
  areaPerFloorM2: 120,
  walls: 'drywall',
  otherLoadW: 60,
  upsRuntimeMin: 15,
  growthPct: 25,
};

export interface SizingResult {
  switchPorts: number;
  poePorts: number;
  poeBudgetW: number;
  apCount: number;
  upsW: number;
  upsVa: number;
  batteryWh: number;
  reasoning: string[];
}

/** Coverage per AP indoors, by construction (rough planning figures, not a survey). */
export const AP_COVERAGE_M2 = { open: 140, drywall: 90, brick: 55 } as const;
const SWITCH_SIZES = [5, 8, 16, 24, 48];
const POE_BUDGETS = [30, 65, 120, 150, 250, 370, 500, 740];
const UPS_VA = [600, 850, 1000, 1500, 2200, 3000];

const roundUpTo = (v: number, sizes: number[]) => sizes.find((s) => s >= v) ?? Math.ceil(v);

export function recommendSizing(input: SizingInput): SizingResult {
  const r: string[] = [];
  const grow = 1 + Math.max(0, input.growthPct) / 100;

  const coverage = AP_COVERAGE_M2[input.walls];
  const perFloor = input.areaPerFloorM2 > 0 ? Math.max(1, Math.ceil(input.areaPerFloorM2 / coverage)) : 0;
  const apCount = perFloor * Math.max(0, input.floors);
  if (apCount)
    r.push(
      `Wi-Fi: ${input.areaPerFloorM2} m² per floor ÷ ~${coverage} m² per AP (${input.walls} walls) = ${perFloor} per floor × ${input.floors} floor(s) = ${apCount} AP(s).`,
    );

  // APs from the coverage estimate replace whatever was entered on the "Access points" line.
  const poe = input.poeDevices.map((d) =>
    /access point/i.test(d.label) ? { ...d, count: Math.max(d.count, apCount) } : d,
  );
  const poeCount = poe.reduce((s, d) => s + d.count, 0);
  const poeDraw = poe.reduce((s, d) => s + d.count * d.watts, 0);
  const poePorts = Math.ceil(poeCount * grow);
  const poeBudgetW = poeCount ? roundUpTo(poeDraw * grow, POE_BUDGETS) : 0;
  if (poeCount)
    r.push(
      `PoE: ${poeCount} device(s) drawing ${poeDraw} W; +${input.growthPct}% growth → ${poePorts} PoE ports and at least ${Math.ceil(poeDraw * grow)} W, so a ${poeBudgetW} W budget.`,
    );

  const used = input.wiredDevices + poeCount + 1; // +1 uplink to the router
  const switchPorts = roundUpTo(Math.ceil(used * grow), SWITCH_SIZES);
  r.push(
    `Ports: ${input.wiredDevices} wired + ${poeCount} PoE + 1 uplink = ${used}; +${input.growthPct}% → ${Math.ceil(used * grow)}, so a ${switchPorts}-port switch${switchPorts >= 48 && used * grow > 48 ? ' (or several)' : ''}.`,
  );

  const load = input.otherLoadW + poeDraw / 0.9;
  const upsW = Math.ceil(load / 0.8);
  // Consumer line-interactive units are rated at roughly 0.6 W per VA.
  const upsVa = roundUpTo(upsW / 0.6, UPS_VA);
  const batteryWh = Math.ceil((load * input.upsRuntimeMin) / 60 / (0.85 * 0.9));
  r.push(
    `UPS: ${input.otherLoadW} W of gear + ${Math.round(poeDraw / 0.9)} W for PoE (at 90% PSU efficiency) = ${Math.round(load)} W. Keeping it under 80% needs ${upsW} W, about ${upsVa} VA. ${input.upsRuntimeMin} min of runtime needs ~${batteryWh} Wh of battery.`,
  );

  return { switchPorts, poePorts, poeBudgetW, apCount, upsW, upsVa, batteryWh, reasoning: r };
}
