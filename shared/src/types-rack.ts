/** Response shapes for the Rack Builder, Cabling, Power & UPS, Spares and Lifecycle APIs. */
import type { DeviceStatus, DeviceType } from './enums.js';
import type { LifecycleStatus, SpareState } from './lifecycle.js';
import type { DeviceDraw, UpsCapacity, UpsReport } from './power.js';
import type { RackAnalysis, RackFace, RackItemKind, RackOccupant } from './rack.js';
import type { Device, Link, Outlet, Rack, Timestamps } from './types.js';

export interface RackItem extends Timestamps {
  id: string;
  siteId: string;
  rackId: string;
  kind: RackItemKind;
  label: string | null;
  catalogItemId: string | null;
  rackU: number;
  rackUnits: number;
  rackFace: RackFace;
  depthMm: number | null;
  weightG: number | null;
  notes: string | null;
}

export interface RackElevationOccupant extends RackOccupant {
  /** Device type, or null for an accessory (see itemKind). */
  deviceType: DeviceType | null;
  itemKind: RackItemKind | null;
  status: DeviceStatus | null;
  /** Number of ports (patch panels show their fill). */
  ports: number;
  portsUsed: number;
}

export interface RackElevation {
  rack: Rack;
  occupants: RackElevationOccupant[];
  analysis: RackAnalysis;
}

export interface PatchEnd {
  linkId: string;
  label: string | null;
  cableType: string;
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  interfaceId: string;
  interfaceName: string;
  roomName: string | null;
  lengthMm: number | null;
}

export interface PatchPort {
  interfaceId: string;
  name: string;
  /** Punch-down side: normally an in-wall run to a wall jack. */
  rear: PatchEnd | null;
  /** Patch cord side: normally to a switch port. */
  front: PatchEnd | null;
  /** What's plugged into the wall jack at the far end of the rear run, if anything. */
  beyond: Pick<PatchEnd, 'deviceId' | 'deviceName' | 'interfaceName' | 'roomName'> | null;
}

export interface PatchMap {
  panel: Pick<Device, 'id' | 'name' | 'rackId' | 'rackU'>;
  ports: PatchPort[];
  capacity: { ports: number; rearUsed: number; frontUsed: number; free: number };
}

export interface CableEnd {
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  interfaceId: string;
  interfaceName: string;
  face: string | null;
  roomName: string | null;
}

export type CableIssue = 'unlabeled' | 'one-ended';

export interface CableRow {
  link: Link;
  a: CableEnd;
  b: CableEnd;
  /** Actual if measured, else computed (mm). */
  lengthMm: number | null;
  /** Has a route on the floor plan. */
  routed: boolean;
  /** An in-wall run (punch-down at either end), as opposed to a patch cord. */
  run: boolean;
  issues: CableIssue[];
  /** For one-ended cables: the passive port whose other side is empty. */
  openAt: string | null;
}

export interface OutletView extends Outlet {
  deviceName: string | null;
}

export interface UpsView {
  deviceId: string;
  name: string;
  rackId: string | null;
  capacity: UpsCapacity;
  report: UpsReport;
  totalLoad: DeviceDraw;
  outlets: OutletView[];
}

export interface PduView {
  deviceId: string;
  name: string;
  rackId: string | null;
  outletCount: number;
  maxAmps: number | null;
  load: DeviceDraw;
  /** Which UPS keeps this PDU on battery, if any. */
  protectedBy: string | null;
  outlets: OutletView[];
}

export interface PowerDeviceRow {
  id: string;
  name: string;
  type: DeviceType;
  status: DeviceStatus;
  critical: boolean;
  rackId: string | null;
  /** Typical (idle) and max draw of the device itself, W. */
  idleW: number;
  maxW: number;
  /** Powered over Ethernet rather than from an outlet. */
  poeFed: boolean;
  outletId: string | null;
  outletLabel: string | null;
  /** The UPS device that keeps it running on battery (directly, through a PDU or via PoE). */
  protectedBy: string | null;
  monthlyKwh: number;
  monthlyCents: number;
}

export interface EnergyGroup {
  id: string | null;
  label: string;
  watts: number;
  monthlyCents: number;
}

export interface PowerSummary {
  currency: string;
  basePricePerKwh: number;
  /** After time-of-use blending. */
  pricePerKwh: number;
  upses: UpsView[];
  pdus: PduView[];
  wallOutlets: OutletView[];
  devices: PowerDeviceRow[];
  /** Critical (or core) devices with no UPS behind them. */
  unprotected: string[];
  energy: {
    total: EnergyGroup;
    byRack: EnergyGroup[];
    byVlan: EnergyGroup[];
    byProject: EnergyGroup[];
  };
}

export interface LifecycleRow {
  device: Pick<
    Device,
    | 'id'
    | 'name'
    | 'type'
    | 'status'
    | 'vendor'
    | 'model'
    | 'catalogItemId'
    | 'purchaseDate'
    | 'purchasePriceCents'
    | 'warrantyUntil'
    | 'eolDate'
    | 'replaceOn'
  >;
  status: LifecycleStatus;
  /** Spares on hand that list this device as one they'd replace. */
  sparesOnHand: number;
}

export interface Spare extends Timestamps {
  id: string;
  siteId: string;
  catalogItemId: string | null;
  description: string;
  qty: number;
  minQty: number;
  location: string | null;
  replacesDeviceIds: string[];
  notes: string | null;
}

export interface SpareView extends Spare {
  state: SpareState;
  catalogName: string | null;
  replaces: Array<Pick<Device, 'id' | 'name'>>;
}
