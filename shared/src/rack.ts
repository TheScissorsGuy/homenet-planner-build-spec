/**
 * Rack math (§6.5): what occupies which U on which face, and whether it all fits. Pure functions
 * over plain inputs so the Rack Builder, the server's lint rules and the tests share one answer.
 *
 * Model: a rack has `uHeight` units numbered from 1 at the bottom and a mounting depth. Every
 * occupant (a device or a rack accessory) sits at a bottom U, spans `units` U, and is mounted from
 * the front or the rear rail, reaching `depthMm` into the rack. Two occupants clash when their U
 * ranges overlap and either they share a face, or together they're deeper than the rack.
 */
import { wattsToBtuHr } from './units.js';

export const RACK_ITEM_KINDS = ['blank', 'shelf', 'cable_manager', 'brush', 'vent', 'fan', 'other'] as const;
export type RackItemKind = (typeof RACK_ITEM_KINDS)[number];

export const RACK_ITEM_LABELS: Record<RackItemKind, string> = {
  blank: 'Blank panel',
  shelf: 'Shelf',
  cable_manager: 'Cable manager',
  brush: 'Brush panel',
  vent: 'Vented panel',
  fan: 'Fan tray',
  other: 'Accessory',
};

/** Typical depth (mm) and weight (g) of an accessory when nothing more specific is known. */
export const RACK_ITEM_DEFAULTS: Record<RackItemKind, { depthMm: number; weightG: number }> = {
  blank: { depthMm: 20, weightG: 300 },
  shelf: { depthMm: 250, weightG: 1500 },
  cable_manager: { depthMm: 80, weightG: 600 },
  brush: { depthMm: 30, weightG: 300 },
  vent: { depthMm: 20, weightG: 300 },
  fan: { depthMm: 150, weightG: 1200 },
  other: { depthMm: 50, weightG: 500 },
};

export type RackFace = 'front' | 'rear';

export interface RackInput {
  id: string;
  name: string;
  uHeight: number;
  depthMm: number;
  maxWeightG: number | null;
}

export interface RackOccupant {
  id: string;
  kind: 'device' | 'item';
  name: string;
  /** Bottom U (1-based). */
  u: number;
  units: number;
  face: RackFace;
  depthMm: number | null;
  weightG: number | null;
  powerIdleW: number | null;
  powerMaxW: number | null;
}

export type RackIssueCode = 'overflow' | 'overlap' | 'depth' | 'depth-clash' | 'weight';

export interface RackIssue {
  code: RackIssueCode;
  severity: 'error' | 'warning';
  message: string;
  /** Occupants involved (first is the one to point at). */
  ids: string[];
}

export interface RackTotals {
  uHeight: number;
  /** U positions with anything in them, on either face. */
  uUsed: number;
  uFree: number;
  weightG: number;
  maxWeightG: number | null;
  /** Occupants whose weight we don't know (the total is a lower bound). */
  unknownWeight: number;
  powerIdleW: number;
  powerMaxW: number;
  btuHrIdle: number;
  btuHrMax: number;
}

export interface RackAnalysis {
  totals: RackTotals;
  issues: RackIssue[];
  /** Free U ranges (bottom U and height), front face, for "where can this go" hints. */
  freeFront: Array<{ u: number; units: number }>;
}

export const occupantTop = (o: Pick<RackOccupant, 'u' | 'units'>): number => o.u + Math.max(o.units, 1) - 1;

const overlaps = (a: RackOccupant, b: RackOccupant) => a.u <= occupantTop(b) && b.u <= occupantTop(a);
const uLabel = (o: RackOccupant) => (o.units > 1 ? `U${o.u}–U${occupantTop(o)}` : `U${o.u}`);

/** Problems `candidate` would cause at its U and face (its own current spot is ignored when moving). */
export function canPlace(rack: RackInput, occupants: RackOccupant[], candidate: RackOccupant): RackIssue[] {
  const others = occupants.filter((o) => o.id !== candidate.id);
  return analyzeRack(rack, [...others, candidate]).issues.filter((i) => i.ids.includes(candidate.id));
}

export function analyzeRack(rack: RackInput, occupants: RackOccupant[]): RackAnalysis {
  const issues: RackIssue[] = [];
  const used = new Set<number>();
  const usedFront = new Set<number>();

  for (const o of occupants) {
    const top = occupantTop(o);
    for (let u = o.u; u <= top; u++) {
      if (u >= 1 && u <= rack.uHeight) {
        used.add(u);
        // A device deeper than half the rack blocks the other face's view of "free" too.
        if (o.face === 'front' || (o.depthMm ?? 0) * 2 > rack.depthMm) usedFront.add(u);
      }
    }
    if (o.u < 1 || top > rack.uHeight)
      issues.push({
        code: 'overflow',
        severity: 'error',
        message: `${o.name} (${uLabel(o)}) doesn't fit in ${rack.name} (${rack.uHeight}U)`,
        ids: [o.id],
      });
    if (o.depthMm != null && o.depthMm > rack.depthMm)
      issues.push({
        code: 'depth',
        severity: 'error',
        message: `${o.name} is ${o.depthMm} mm deep; ${rack.name} only takes ${rack.depthMm} mm`,
        ids: [o.id],
      });
  }

  occupants.forEach((a, i) =>
    occupants.slice(i + 1).forEach((b) => {
      if (!overlaps(a, b)) return;
      if (a.face === b.face) {
        issues.push({
          code: 'overlap',
          severity: 'error',
          message: `${a.name} and ${b.name} overlap at ${uLabel(a)} on the ${a.face}`,
          ids: [a.id, b.id],
        });
        return;
      }
      const depth = (a.depthMm ?? 0) + (b.depthMm ?? 0);
      if (a.depthMm != null && b.depthMm != null && depth > rack.depthMm)
        issues.push({
          code: 'depth-clash',
          severity: 'error',
          message: `${a.name} (${a.face}, ${a.depthMm} mm) and ${b.name} (${b.face}, ${b.depthMm} mm) need ${depth} mm; ${rack.name} is ${rack.depthMm} mm deep`,
          ids: [a.id, b.id],
        });
    }),
  );

  const weightG = occupants.reduce((s, o) => s + (o.weightG ?? 0), 0);
  if (rack.maxWeightG != null && weightG > rack.maxWeightG)
    issues.push({
      code: 'weight',
      severity: 'error',
      message: `${rack.name} holds ${(weightG / 1000).toFixed(1)} kg; it's rated for ${(rack.maxWeightG / 1000).toFixed(1)} kg`,
      ids: [rack.id],
    });

  const powerIdleW = occupants.reduce((s, o) => s + (o.powerIdleW ?? o.powerMaxW ?? 0), 0);
  const powerMaxW = occupants.reduce((s, o) => s + (o.powerMaxW ?? o.powerIdleW ?? 0), 0);
  return {
    totals: {
      uHeight: rack.uHeight,
      uUsed: used.size,
      uFree: rack.uHeight - used.size,
      weightG,
      maxWeightG: rack.maxWeightG,
      unknownWeight: occupants.filter((o) => o.weightG == null).length,
      powerIdleW: Math.round(powerIdleW * 10) / 10,
      powerMaxW: Math.round(powerMaxW * 10) / 10,
      btuHrIdle: Math.round(wattsToBtuHr(powerIdleW)),
      btuHrMax: Math.round(wattsToBtuHr(powerMaxW)),
    },
    issues,
    freeFront: freeRanges(rack.uHeight, usedFront),
  };
}

function freeRanges(height: number, used: Set<number>): Array<{ u: number; units: number }> {
  const out: Array<{ u: number; units: number }> = [];
  let start: number | null = null;
  for (let u = 1; u <= height + 1; u++) {
    const free = u <= height && !used.has(u);
    if (free && start == null) start = u;
    if (!free && start != null) {
      out.push({ u: start, units: u - start });
      start = null;
    }
  }
  return out;
}

/** Lowest U where `units` fit on the front face, or null when the rack is full. */
export function firstFreeU(analysis: RackAnalysis, units: number): number | null {
  return analysis.freeFront.find((r) => r.units >= units)?.u ?? null;
}
