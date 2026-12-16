/**
 * Catalog categories and their typed specs (§6.1). Each category is a registry entry with a list
 * of spec fields; that one list generates the Zod schema that validates specs, drives the spec
 * form and the side-by-side compare table, and names the keys the compatibility engine reads.
 * Extensions register categories (and fields) the same way the built-ins do.
 *
 * Specs are stored in base units like the rest of the app (mm, g, W, Mbps) and converted only
 * for display.
 */
import { z } from 'zod';
import { Registry, type RegistryEntry } from './registry.js';
import {
  CABLE_TYPES,
  CLOUD_DEPENDENCY,
  IOT_PROTOCOLS,
  POE_STANDARDS,
  PORT_MEDIA,
  type DeviceType,
  type PoeStandard,
  type PortMedia,
} from './enums.js';

// ------------------------------------------------------------------------------------ fields

export type SpecFieldKind = 'int' | 'number' | 'bool' | 'enum' | 'multi' | 'text' | 'ports';
/** How a number is shown: lengths and weights follow the unit toggle, the rest are fixed units. */
export type SpecUnit =
  'W' | 'VA' | 'Wh' | 'A' | 'V' | 'U' | 'Mbps' | 'GB' | 'MP' | 'mm_short' | 'mm_long' | 'g';

export interface SpecField {
  key: string;
  label: string;
  kind: SpecFieldKind;
  unit?: SpecUnit;
  options?: readonly string[];
  help?: string;
}

/** A group of identical ports, e.g. 24 × 1G RJ45 with PoE+ or 4 × 10G SFP+. */
export interface PortGroup {
  count: number;
  speedMbps: number;
  media: PortMedia;
  /** PoE this port group can supply (switches, PoE routers). */
  poe: PoeStandard;
  /** wan ports aren't offered to other devices; uplink is informational. */
  role?: 'lan' | 'wan' | 'uplink';
}

export const zPortGroup = z.object({
  count: z.number().int().min(1).max(512),
  speedMbps: z.number().int().min(1).max(800_000),
  media: z.enum(PORT_MEDIA),
  poe: z.enum(POE_STANDARDS).default('none'),
  role: z.enum(['lan', 'wan', 'uplink']).optional(),
});

/**
 * Every spec key a built-in category uses, all optional. Categories validate their own subset;
 * the compatibility engine reads this shape so rules work across categories (anything can have
 * a power draw or a rack height).
 */
export interface CatalogSpecs {
  powerIdleW?: number;
  powerMaxW?: number;
  /** PoE the device needs to be powered (PD). */
  poeIn?: PoeStandard;
  poeInW?: number;
  /** Total PoE a switch/router can supply (PSE). */
  poeBudgetW?: number;
  ports?: PortGroup[];
  uHeight?: number;
  rackWidth?: '10in' | '19in';
  depthMm?: number;
  weightG?: number;
  maxLoadG?: number;
  layer?: 'l2' | 'l3';
  managed?: boolean;
  fanless?: boolean;
  throughputMbps?: number;
  vpnMbps?: number;
  wanType?: string;
  wifiStandard?: 'wifi4' | 'wifi5' | 'wifi6' | 'wifi6e' | 'wifi7';
  bands?: string[];
  mount?: string;
  bays35?: number;
  bays25?: number;
  m2Slots?: number;
  ramGb?: number;
  cpu?: string;
  formFactor?: string;
  driveInterface?: string;
  capacityGb?: number;
  speedMbps?: number;
  fiberMode?: 'copper' | 'mm' | 'sm';
  connector?: string;
  reachMm?: number;
  dacKind?: 'passive_dac' | 'active_dac' | 'aoc';
  lengthMm?: number;
  cableKind?: 'bulk' | 'patch';
  cableType?: string;
  jacket?: string;
  shielded?: boolean;
  passiveKind?: string;
  portCount?: number;
  conduitKind?: string;
  diameterMm?: number;
  rackType?: string;
  accessoryKind?: string;
  va?: number;
  capacityW?: number;
  outletsBattery?: number;
  outletsSurge?: number;
  batteryWh?: number;
  topology?: string;
  nut?: boolean;
  outlets?: number;
  maxAmps?: number;
  voltage?: number;
  metered?: boolean;
  switched?: boolean;
  protocols?: string[];
  hubRoles?: string[];
  protocol?: string;
  batteryPowered?: boolean;
  cloud?: 'none' | 'optional' | 'required';
  localControl?: boolean;
  cameraKind?: string;
  resolutionMp?: number;
  channels?: number;
  outdoor?: boolean;
  toolKind?: string;
  consumable?: boolean;
}

const f = (key: string, label: string, kind: SpecFieldKind, extra: Partial<SpecField> = {}): SpecField => ({
  key,
  label,
  kind,
  ...extra,
});

export const SFP_FORM_FACTORS = ['sfp', 'sfp_plus', 'sfp28', 'qsfp'] as const;
export const WIFI_STANDARDS = ['wifi4', 'wifi5', 'wifi6', 'wifi6e', 'wifi7'] as const;
export const RACK_WIDTHS = ['10in', '19in'] as const;

// Reusable field groups.
const POWER = [
  f('powerIdleW', 'Idle power', 'number', { unit: 'W' }),
  f('powerMaxW', 'Max power', 'number', { unit: 'W' }),
];
const POE_PD = [
  f('poeIn', 'Powered by PoE', 'enum', {
    options: POE_STANDARDS,
    help: 'The PoE standard it needs, or none for mains/USB power.',
  }),
  f('poeInW', 'PoE draw', 'number', { unit: 'W', help: 'Maximum draw over PoE.' }),
];
const PORTS = f('ports', 'Ports', 'ports');
const RACK_MOUNT = [
  f('uHeight', 'Rack height', 'int', { unit: 'U', help: 'Leave empty if it is not rack-mountable.' }),
  f('rackWidth', 'Rack width', 'enum', { options: RACK_WIDTHS }),
  f('depthMm', 'Depth', 'number', { unit: 'mm_short' }),
  f('weightG', 'Weight', 'number', { unit: 'g' }),
];

// ------------------------------------------------------------------------------------ categories

export interface CatalogCategoryDef extends RegistryEntry {
  label: string;
  /** Sidebar/slot grouping in the part picker. */
  group: 'Network' | 'Compute & storage' | 'Cabling' | 'Rack & power' | 'Smart home & cameras' | 'Other';
  fields: SpecField[];
  /** The inventory device type an item of this category becomes, if any. */
  deviceType?: DeviceType;
  description?: string;
}

export const catalogCategories = new Registry<CatalogCategoryDef>('catalogCategories');

const BUILTIN: CatalogCategoryDef[] = [
  {
    id: 'modem',
    order: 10,
    label: 'Modem / ONT',
    group: 'Network',
    deviceType: 'modem',
    fields: [
      f('wanType', 'WAN type', 'enum', {
        options: ['docsis30', 'docsis31', 'gpon', 'xgspon', 'dsl', 'lte', '5g', 'other'],
      }),
      PORTS,
      ...POWER,
    ],
  },
  {
    id: 'router',
    order: 20,
    label: 'Router / Firewall',
    group: 'Network',
    deviceType: 'firewall',
    fields: [
      PORTS,
      f('throughputMbps', 'Firewall throughput', 'int', { unit: 'Mbps' }),
      f('vpnMbps', 'VPN throughput', 'int', { unit: 'Mbps' }),
      f('poeBudgetW', 'PoE budget', 'number', { unit: 'W' }),
      f('fanless', 'Fanless', 'bool'),
      ...POWER,
      ...RACK_MOUNT,
    ],
  },
  {
    id: 'switch',
    order: 30,
    label: 'Switch',
    group: 'Network',
    deviceType: 'switch',
    description: 'Switches and PoE injectors.',
    fields: [
      PORTS,
      f('poeBudgetW', 'PoE budget', 'number', { unit: 'W' }),
      f('layer', 'Layer', 'enum', { options: ['l2', 'l3'] }),
      f('managed', 'Managed', 'bool'),
      f('fanless', 'Fanless', 'bool'),
      ...POE_PD,
      ...POWER,
      ...RACK_MOUNT,
    ],
  },
  {
    id: 'access_point',
    order: 40,
    label: 'Access point',
    group: 'Network',
    deviceType: 'access_point',
    fields: [
      f('wifiStandard', 'Wi-Fi standard', 'enum', { options: WIFI_STANDARDS }),
      f('bands', 'Bands', 'multi', { options: ['2.4', '5', '6'] }),
      f('mount', 'Mount', 'enum', { options: ['ceiling', 'wall', 'desk', 'outdoor', 'in_wall'] }),
      PORTS,
      ...POE_PD,
      ...POWER,
    ],
  },
  {
    id: 'server',
    order: 50,
    label: 'Server / NAS',
    group: 'Compute & storage',
    deviceType: 'server',
    fields: [
      f('cpu', 'CPU', 'text'),
      f('ramGb', 'RAM', 'int', { unit: 'GB' }),
      f('bays35', '3.5" bays', 'int'),
      f('bays25', '2.5" bays', 'int'),
      f('m2Slots', 'M.2 slots', 'int'),
      PORTS,
      ...POWER,
      ...RACK_MOUNT,
    ],
  },
  {
    id: 'sbc',
    order: 60,
    label: 'SBC (Pi etc.)',
    group: 'Compute & storage',
    deviceType: 'sbc',
    fields: [
      f('cpu', 'CPU', 'text'),
      f('ramGb', 'RAM', 'int', { unit: 'GB' }),
      f('m2Slots', 'M.2 slots', 'int'),
      PORTS,
      ...POE_PD,
      ...POWER,
    ],
  },
  {
    id: 'mini_pc',
    order: 70,
    label: 'Mini PC',
    group: 'Compute & storage',
    deviceType: 'mini_pc',
    fields: [
      f('cpu', 'CPU', 'text'),
      f('ramGb', 'RAM', 'int', { unit: 'GB' }),
      f('bays25', '2.5" bays', 'int'),
      f('m2Slots', 'M.2 slots', 'int'),
      PORTS,
      ...POWER,
    ],
  },
  {
    id: 'drive',
    order: 80,
    label: 'Storage / drive',
    group: 'Compute & storage',
    fields: [
      f('formFactor', 'Form factor', 'enum', { options: ['3.5', '2.5', 'm2_2280', 'm2_2242', 'u2'] }),
      f('driveInterface', 'Interface', 'enum', { options: ['sata', 'sas', 'nvme'] }),
      f('capacityGb', 'Capacity', 'int', { unit: 'GB' }),
      ...POWER,
    ],
  },
  {
    id: 'nic',
    order: 90,
    label: 'NIC',
    group: 'Compute & storage',
    description: 'Adds ports to the server it goes in.',
    fields: [
      PORTS,
      f('formFactor', 'Card', 'enum', { options: ['pcie_lp', 'pcie_fh', 'm2', 'usb', 'thunderbolt'] }),
      ...POWER,
    ],
  },
  {
    id: 'transceiver',
    order: 100,
    label: 'SFP / transceiver',
    group: 'Cabling',
    fields: [
      f('formFactor', 'Form factor', 'enum', { options: SFP_FORM_FACTORS }),
      f('speedMbps', 'Speed', 'int', { unit: 'Mbps' }),
      f('fiberMode', 'Media', 'enum', {
        options: ['copper', 'mm', 'sm'],
        help: 'mm = multimode, sm = single-mode.',
      }),
      f('connector', 'Connector', 'enum', { options: ['rj45', 'lc', 'sc'] }),
      f('reachMm', 'Reach', 'number', { unit: 'mm_long' }),
      f('powerMaxW', 'Max power', 'number', { unit: 'W' }),
    ],
  },
  {
    id: 'dac',
    order: 110,
    label: 'DAC / AOC',
    group: 'Cabling',
    fields: [
      f('formFactor', 'Form factor', 'enum', { options: SFP_FORM_FACTORS }),
      f('speedMbps', 'Speed', 'int', { unit: 'Mbps' }),
      f('dacKind', 'Kind', 'enum', { options: ['passive_dac', 'active_dac', 'aoc'] }),
      f('lengthMm', 'Length', 'number', { unit: 'mm_long' }),
    ],
  },
  {
    id: 'cable',
    order: 120,
    label: 'Cable (bulk / patch)',
    group: 'Cabling',
    fields: [
      f('cableKind', 'Kind', 'enum', { options: ['bulk', 'patch'] }),
      f('cableType', 'Type', 'enum', { options: CABLE_TYPES }),
      f('lengthMm', 'Length', 'number', {
        unit: 'mm_long',
        help: 'Per patch cord, or per box/spool for bulk cable.',
      }),
      f('connector', 'Connector', 'enum', { options: ['rj45', 'lc', 'sc', 'f', 'none'] }),
      f('jacket', 'Jacket rating', 'enum', { options: ['cm', 'cmr', 'cmp', 'cmx', 'lszh'] }),
      f('shielded', 'Shielded', 'bool'),
    ],
  },
  {
    id: 'passive',
    order: 130,
    label: 'Keystone / wall plate / patch panel',
    group: 'Cabling',
    fields: [
      f('passiveKind', 'Kind', 'enum', {
        options: ['keystone', 'wall_plate', 'patch_panel', 'coupler', 'surface_box'],
      }),
      f('portCount', 'Ports', 'int'),
      f('cableType', 'Rated for', 'enum', { options: CABLE_TYPES }),
      f('shielded', 'Shielded', 'bool'),
      ...RACK_MOUNT,
    ],
  },
  {
    id: 'conduit',
    order: 140,
    label: 'Conduit / raceway',
    group: 'Cabling',
    fields: [
      f('conduitKind', 'Kind', 'enum', { options: ['conduit', 'raceway', 'innerduct', 'ring'] }),
      f('diameterMm', 'Inner diameter', 'number', { unit: 'mm_short' }),
      f('lengthMm', 'Length', 'number', { unit: 'mm_long' }),
    ],
  },
  {
    id: 'rack',
    order: 150,
    label: 'Rack',
    group: 'Rack & power',
    fields: [
      f('rackType', 'Type', 'enum', { options: ['open_2post', 'open_4post', 'wall_cabinet', 'enclosed'] }),
      f('uHeight', 'Height', 'int', { unit: 'U' }),
      f('rackWidth', 'Width', 'enum', { options: RACK_WIDTHS }),
      f('depthMm', 'Mounting depth', 'number', { unit: 'mm_short' }),
      f('maxLoadG', 'Load limit', 'number', { unit: 'g' }),
      f('weightG', 'Weight', 'number', { unit: 'g' }),
    ],
  },
  {
    id: 'rack_accessory',
    order: 160,
    label: 'Rack accessory',
    group: 'Rack & power',
    description: 'Shelves, blanks, cable managers, rails, fans.',
    fields: [
      f('accessoryKind', 'Kind', 'enum', {
        options: ['shelf', 'blank', 'cable_manager', 'rails', 'fan', 'brush', 'other'],
      }),
      f('uHeight', 'Height', 'int', { unit: 'U' }),
      f('rackWidth', 'Width', 'enum', { options: RACK_WIDTHS }),
      f('depthMm', 'Depth', 'number', { unit: 'mm_short' }),
      f('maxLoadG', 'Load limit', 'number', { unit: 'g' }),
      ...POWER,
    ],
  },
  {
    id: 'ups',
    order: 170,
    label: 'UPS',
    group: 'Rack & power',
    deviceType: 'ups',
    fields: [
      f('va', 'VA rating', 'int', { unit: 'VA' }),
      f('capacityW', 'Watt rating', 'int', { unit: 'W' }),
      f('batteryWh', 'Battery energy', 'number', { unit: 'Wh', help: 'Used to estimate runtime.' }),
      f('outletsBattery', 'Battery outlets', 'int'),
      f('outletsSurge', 'Surge-only outlets', 'int'),
      f('topology', 'Topology', 'enum', { options: ['standby', 'line_interactive', 'online'] }),
      f('nut', 'USB/NUT monitoring', 'bool'),
      ...POWER,
      ...RACK_MOUNT,
    ],
  },
  {
    id: 'pdu',
    order: 180,
    label: 'PDU',
    group: 'Rack & power',
    deviceType: 'pdu',
    fields: [
      f('outlets', 'Outlets', 'int'),
      f('maxAmps', 'Max current', 'number', { unit: 'A' }),
      f('voltage', 'Voltage', 'int', { unit: 'V' }),
      f('metered', 'Metered', 'bool'),
      f('switched', 'Switched', 'bool'),
      ...RACK_MOUNT,
    ],
  },
  {
    id: 'iot_hub',
    order: 190,
    label: 'IoT hub / coordinator / border router',
    group: 'Smart home & cameras',
    deviceType: 'iot_hub',
    fields: [
      f('protocols', 'Radios', 'multi', { options: IOT_PROTOCOLS }),
      f('hubRoles', 'Roles', 'multi', { options: ['coordinator', 'controller', 'border_router', 'bridge'] }),
      PORTS,
      ...POE_PD,
      ...POWER,
    ],
  },
  {
    id: 'smart_device',
    order: 200,
    label: 'Smart device',
    group: 'Smart home & cameras',
    deviceType: 'iot_device',
    fields: [
      f('protocol', 'Protocol', 'enum', { options: IOT_PROTOCOLS }),
      f('batteryPowered', 'Battery powered', 'bool'),
      f('cloud', 'Cloud dependency', 'enum', { options: CLOUD_DEPENDENCY }),
      f('localControl', 'Local control', 'bool'),
      PORTS,
      ...POE_PD,
      ...POWER,
    ],
  },
  {
    id: 'camera',
    order: 210,
    label: 'Camera / NVR',
    group: 'Smart home & cameras',
    deviceType: 'camera',
    fields: [
      f('cameraKind', 'Kind', 'enum', { options: ['camera', 'doorbell', 'nvr'] }),
      f('resolutionMp', 'Resolution', 'number', { unit: 'MP' }),
      f('channels', 'NVR channels', 'int'),
      f('bays35', '3.5" bays', 'int'),
      f('outdoor', 'Outdoor rated', 'bool'),
      f('cloud', 'Cloud dependency', 'enum', { options: CLOUD_DEPENDENCY }),
      PORTS,
      ...POE_PD,
      ...POWER,
    ],
  },
  {
    id: 'tool',
    order: 220,
    label: 'Tools / consumables',
    group: 'Other',
    fields: [f('toolKind', 'Kind', 'text'), f('consumable', 'Consumable', 'bool')],
  },
];

let registered = false;
/** Register the built-in categories (idempotent; called by the server and the app at startup). */
export function registerBuiltinCategories(): void {
  if (registered) return;
  registered = true;
  for (const c of BUILTIN) catalogCategories.register(c);
}
registerBuiltinCategories();

export const categoryLabel = (id: string): string => catalogCategories.get(id)?.label ?? id;

// ------------------------------------------------------------------------------------ validation

const fieldSchema = (fd: SpecField): z.ZodType => {
  const num = z.number().finite().nonnegative();
  switch (fd.kind) {
    case 'int':
      return num.int();
    case 'number':
      return num;
    case 'bool':
      return z.boolean();
    case 'enum':
      return z.enum(fd.options as [string, ...string[]]);
    case 'multi':
      return z.array(z.enum(fd.options as [string, ...string[]])).max(32);
    case 'text':
      return z.string().trim().max(200);
    case 'ports':
      return z.array(zPortGroup).max(32);
  }
};

/**
 * The Zod schema for a category's specs. Unknown keys are kept (a pack from a newer version or an
 * extension's extra fields survive a round trip); empty values (null, "") are dropped.
 */
export function specSchemaFor(categoryId: string): z.ZodType<Record<string, unknown>> {
  const cat = catalogCategories.get(categoryId);
  const shape: Record<string, z.ZodType> = {};
  for (const fd of cat?.fields ?? []) shape[fd.key] = fieldSchema(fd).optional();
  return z.preprocess(
    (v) =>
      v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== '' && x !== undefined))
        : v,
    z.looseObject(shape),
  ) as unknown as z.ZodType<Record<string, unknown>>;
}

/** Validate specs for a category, returning cleaned specs or a list of "field: problem" messages. */
export function validateSpecs(
  categoryId: string,
  specs: unknown,
): { ok: true; specs: Record<string, unknown> } | { ok: false; errors: string[] } {
  if (!catalogCategories.get(categoryId)) return { ok: false, errors: [`Unknown category "${categoryId}"`] };
  const r = specSchemaFor(categoryId).safeParse(specs ?? {});
  if (r.success) return { ok: true, specs: r.data };
  return { ok: false, errors: r.error.issues.map((i) => `${i.path.join('.') || 'specs'}: ${i.message}`) };
}

// ------------------------------------------------------------------------------------ helpers

export const POE_LABELS: Record<PoeStandard, string> = {
  none: 'None',
  af: '802.3af (PoE)',
  at: '802.3at (PoE+)',
  bt3: '802.3bt Type 3',
  bt4: '802.3bt Type 4',
  passive24: 'Passive 24 V',
  passive48: 'Passive 48 V',
};
/** Power available at the device (PD) for each standard, used when an item doesn't state its draw. */
export const POE_PD_WATTS: Record<PoeStandard, number> = {
  none: 0,
  af: 12.95,
  at: 25.5,
  bt3: 51,
  bt4: 71.3,
  passive24: 12,
  passive48: 24,
};

export const SFP_FAMILY = new Set<string>(['sfp', 'sfp_plus', 'sfp28', 'qsfp']);
/** Coarse media families: copper RJ45 ports only meet copper, SFP cages only meet modules. */
export const mediaFamily = (m: string): 'rj45' | 'sfp' | 'other' =>
  m === 'rj45' ? 'rj45' : SFP_FAMILY.has(m) ? 'sfp' : 'other';

export const formatSpeed = (mbps: number): string =>
  mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)}G` : `${mbps}M`;

export const MEDIA_LABELS: Record<string, string> = {
  rj45: 'RJ45',
  sfp: 'SFP',
  sfp_plus: 'SFP+',
  sfp28: 'SFP28',
  qsfp: 'QSFP',
  wifi: 'Wi-Fi',
  usb: 'USB',
  other: 'Other',
};

/** "24× 1G RJ45 (PoE+), 4× 10G SFP+" */
export function describePorts(groups: PortGroup[] | undefined): string {
  return (groups ?? [])
    .map(
      (g) =>
        `${g.count}× ${formatSpeed(g.speedMbps)} ${MEDIA_LABELS[g.media] ?? g.media}${g.poe && g.poe !== 'none' ? ` (${POE_LABELS[g.poe].replace(/^802\.3\w+ \(|\)$/g, '')})` : ''}${g.role === 'wan' ? ' WAN' : ''}`,
    )
    .join(', ');
}

// ------------------------------------------------------------------------------------ packs

/** A shareable catalog pack: plain JSON that can live in git. Item keys make re-imports update in place. */
export const CATALOG_PACK_FORMAT = 'homenet-catalog-pack';

export const zCatalogPackItem = z.object({
  key: z.string().trim().min(1).max(120),
  category: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(200),
  vendor: z.string().trim().max(120).nullish(),
  model: z.string().trim().max(120).nullish(),
  isGeneric: z.boolean().default(false),
  verifySpecs: z.boolean().default(false),
  specs: z.record(z.string(), z.unknown()).default({}),
  tags: z.array(z.string().trim().min(1).max(40)).max(50).default([]),
  notes: z.string().max(4000).nullish(),
  prices: z
    .array(
      z.object({
        store: z.string().trim().min(1).max(120),
        priceCents: z.number().int().nonnegative(),
        currency: z.string().length(3).default('USD'),
        observedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
        url: z.string().max(2000).nullish(),
      }),
    )
    .max(500)
    .default([]),
});
export type CatalogPackItem = z.infer<typeof zCatalogPackItem>;

export const zCatalogPack = z.object({
  format: z.literal(CATALOG_PACK_FORMAT),
  formatVersion: z.literal(1),
  pack: z.object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9][a-z0-9._-]*$/, 'Use lowercase letters, digits, dots, dashes'),
    name: z.string().trim().min(1).max(200),
    version: z.string().trim().max(40).nullish(),
    description: z.string().max(2000).nullish(),
  }),
  items: z.array(zCatalogPackItem).max(20_000),
});
export type CatalogPack = z.infer<typeof zCatalogPack>;
