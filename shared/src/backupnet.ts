/**
 * Backup internet planner: what happens to the household's connection when the ISP goes down, when
 * the power goes out, and when both happen at once (a storm). It answers "are we still online, how
 * fast, for how long, and what stops working", from the plan's internet connections, the UPS
 * runtimes, where DNS runs, the busy-time demand and which devices need the cloud.
 * Pure: the server gathers the input from the plan.
 */
import { z } from 'zod';

export const WAN_KINDS = [
  'fiber',
  'cable',
  'dsl',
  'fixed_wireless',
  'satellite',
  '5g',
  '4g',
  'other',
] as const;
export type WanKind = (typeof WAN_KINDS)[number];
export const WAN_KIND_LABELS: Record<WanKind, string> = {
  fiber: 'Fiber',
  cable: 'Cable',
  dsl: 'DSL',
  fixed_wireless: 'Fixed wireless',
  satellite: 'Satellite',
  '5g': '5G',
  '4g': '4G / LTE',
  other: 'Other',
};
export const WAN_ROLES = ['primary', 'backup'] as const;
export const FAILOVER_MODES = ['automatic', 'manual'] as const;

export const zWanLinkFields = z.object({
  name: z.string().trim().min(1).max(120),
  role: z.enum(WAN_ROLES),
  kind: z.enum(WAN_KINDS),
  /** The ISP contact (phone, account), if any. */
  contactId: z.string().min(1).max(64).nullable(),
  /** The modem, ONT or 5G router it comes in on. */
  deviceId: z.string().min(1).max(64).nullable(),
  downMbps: z.number().min(0).max(100_000).nullable(),
  upMbps: z.number().min(0).max(100_000).nullable(),
  /** Monthly data allowance; null = unlimited. */
  dataCapGb: z.number().min(0).max(1_000_000).nullable(),
  /** Data used in a typical month (the ISP's app shows it); null = assume a typical household. */
  usageGb: z.number().min(0).max(1_000_000).nullable(),
  monthlyCostCents: z.number().int().min(0).max(10_000_000).nullable(),
  /** Does the router switch over by itself, or does someone plug it in? */
  failover: z.enum(FAILOVER_MODES),
  notes: z.string().max(4000).nullable(),
});
export const zWanLinkCreate = zWanLinkFields.extend({ siteId: z.string().min(1).max(64) }).partial({
  contactId: true,
  deviceId: true,
  downMbps: true,
  upMbps: true,
  dataCapGb: true,
  usageGb: true,
  monthlyCostCents: true,
  failover: true,
  notes: true,
});
export const zWanLinkUpdate = zWanLinkFields.partial();
export type WanLinkFields = z.infer<typeof zWanLinkFields>;

/**
 * Does the service keep working in an area-wide power cut, given power at the house? Fiber and
 * cable networks often have battery-backed street cabinets for a few hours; cell towers usually
 * have batteries or generators; fixed wireless and satellite depend on the far end.
 */
export const AREA_OUTAGE_NOTE: Record<WanKind, string> = {
  fiber: 'Fiber usually keeps working in a local power cut as long as the ONT has power.',
  cable: 'Cable street amplifiers often have a few hours of battery; after that the service drops.',
  dsl: 'DSL cabinets often have a few hours of battery; after that the service drops.',
  fixed_wireless: 'Depends on the tower: ask the provider whether it has backup power.',
  satellite: 'Works without local infrastructure, but the dish draws a lot of power (50–100 W).',
  '5g': 'Cell towers usually have batteries or generators, so mobile data often outlasts a power cut.',
  '4g': 'Cell towers usually have batteries or generators, so mobile data often outlasts a power cut.',
  other: 'Ask the provider what happens in a power cut.',
};

/** A typical US household's monthly data use, when the plan doesn't say. */
export const TYPICAL_MONTHLY_GB = 600;

// ---------- input ----------

export interface PoweredDevice {
  id: string;
  name: string;
  type: string;
  /** The UPS keeping it running on battery, if any. */
  upsId: string | null;
  upsName: string | null;
  /** That UPS's estimated runtime at its present load, minutes. */
  runtimeMin: number | null;
}

export interface WanInput extends WanLinkFields {
  id: string;
  device: PoweredDevice | null;
  contactName: string | null;
}

export interface BackupNetInput {
  links: WanInput[];
  /** The router and the switches and APs between it and the household. */
  path: PoweredDevice[];
  /** Where DNS is answered (Pi-hole, the router…). Empty = the ISP's DNS. */
  dns: PoweredDevice[];
  demand: { downMbps: number; upMbps: number };
  /** Devices that stop working without the internet. */
  cloudOnly: Array<{ id: string; name: string }>;
  /** Devices that lose some features without the internet. */
  cloudPartly: Array<{ id: string; name: string }>;
  /** Important devices (core gear, critical, recorders) and what powers them. */
  important: PoweredDevice[];
}

// ---------- output ----------

export type ScenarioStatus = 'online' | 'slow' | 'manual' | 'offline';

export interface Scenario {
  key: 'isp' | 'power' | 'both';
  title: string;
  status: ScenarioStatus;
  /** One line: what the household notices. */
  summary: string;
  /** The connection carrying traffic, if any. */
  via: string | null;
  speed: { downMbps: number | null; upMbps: number | null } | null;
  /** Share of busy-time demand the connection covers, 0–100. */
  coversPct: number | null;
  /** How long it lasts: battery minutes in a power cut, days to the data cap otherwise; null = no limit. */
  lastsMin: number | null;
  daysToCap: number | null;
  /** What runs out first. */
  limitedBy: string | null;
  stopsWorking: string[];
  details: string[];
}

export interface BackupNetPlan {
  primary: WanInput | null;
  backups: WanInput[];
  scenarios: Scenario[];
  recommendations: string[];
  monthlyCostCents: number;
  dailyGb: number;
}

// ---------- maths ----------

const r1 = (n: number) => Math.round(n * 10) / 10;

/** GB a day from a month's use. */
export const dailyGb = (monthlyGb: number): number => r1(monthlyGb / 30);

export const daysToCap = (capGb: number | null, perDayGb: number): number | null =>
  capGb == null || perDayGb <= 0 ? null : Math.floor((capGb / perDayGb) * 10) / 10;

const coverage = (link: WanInput, demand: BackupNetInput['demand']): number | null => {
  if (link.downMbps == null) return null;
  const parts = [
    demand.downMbps > 0 ? link.downMbps / demand.downMbps : 1,
    demand.upMbps > 0 && link.upMbps != null ? link.upMbps / demand.upMbps : 1,
  ];
  return Math.min(100, Math.round(Math.min(...parts) * 100));
};

/**
 * Battery life of a chain of devices: the shortest UPS runtime among them. A device without a
 * UPS ends it at once; unknown runtimes make the result unknown.
 */
export function chainRuntime(chain: PoweredDevice[]): {
  minutes: number | null;
  down: PoweredDevice[];
  weakest: PoweredDevice | null;
  unknown: boolean;
} {
  const down = chain.filter((d) => !d.upsId);
  if (down.length) return { minutes: 0, down, weakest: down[0]!, unknown: false };
  let weakest: PoweredDevice | null = null;
  let unknown = false;
  for (const d of chain) {
    if (d.runtimeMin == null) {
      unknown = true;
      continue;
    }
    if (!weakest || d.runtimeMin < weakest.runtimeMin!) weakest = d;
  }
  return { minutes: unknown ? null : (weakest?.runtimeMin ?? null), down: [], weakest, unknown };
}

const names = (xs: Array<{ name: string }>) => xs.map((x) => x.name).join(', ');

export function planBackupNet(input: BackupNetInput): BackupNetPlan {
  const primary = input.links.find((l) => l.role === 'primary') ?? null;
  const backups = input.links.filter((l) => l.role === 'backup');
  const backup = backups[0] ?? null;
  const monthly = primary?.usageGb ?? TYPICAL_MONTHLY_GB;
  const perDay = dailyGb(monthly);
  const usageNote = primary?.usageGb != null ? 'the usual' : 'a typical household’s';
  const cloudLoss = [...input.cloudOnly.map((d) => `${d.name} (needs the cloud)`)];
  const cloudSome = input.cloudPartly.map((d) => `${d.name} (some features)`);
  const recommendations: string[] = [];

  const onLink = (
    key: Scenario['key'],
    title: string,
    link: WanInput,
    extra: Partial<Scenario> = {},
  ): Scenario => {
    const covers = coverage(link, input.demand);
    const days = daysToCap(link.dataCapGb, perDay);
    const manual = link.role === 'backup' && link.failover === 'manual';
    const status: ScenarioStatus = manual ? 'manual' : covers != null && covers < 100 ? 'slow' : 'online';
    const speed = `${link.downMbps ?? '?'}/${link.upMbps ?? '?'} Mbps`;
    return {
      key,
      title,
      status,
      summary:
        status === 'manual'
          ? `Back online once someone switches to ${link.name} (${speed}).`
          : status === 'slow'
            ? `Online through ${link.name} at ${speed}, about ${covers}% of what the evening needs: video drops to lower quality and big downloads wait.`
            : `Online through ${link.name} at ${speed}; nobody notices much.`,
      via: link.name,
      speed: { downMbps: link.downMbps, upMbps: link.upMbps },
      coversPct: covers,
      lastsMin: null,
      daysToCap: days,
      limitedBy: days != null ? `${link.name}'s ${link.dataCapGb} GB data allowance` : null,
      stopsWorking: manual ? [...cloudLoss, ...cloudSome].map((x) => `${x} until it’s switched`) : [],
      details:
        days != null
          ? [
              `At ${usageNote} ~${perDay} GB a day, the ${link.dataCapGb} GB allowance lasts about ${days} days.`,
            ]
          : [],
      ...extra,
    };
  };
  const offline = (
    key: Scenario['key'],
    title: string,
    summary: string,
    extra: Partial<Scenario> = {},
  ): Scenario => ({
    key,
    title,
    status: 'offline',
    summary,
    via: null,
    speed: null,
    coversPct: 0,
    lastsMin: 0,
    daysToCap: null,
    limitedBy: null,
    stopsWorking: [...cloudLoss, ...cloudSome],
    details: [],
    ...extra,
  });

  // ---- 1. the ISP goes down, power is fine
  const isp: Scenario = backup
    ? onLink('isp', 'The ISP goes down', backup)
    : offline(
        'isp',
        'The ISP goes down',
        'Offline until the ISP fixes it. Local things keep working: the network, Wi-Fi, local services and anything controlled locally.',
      );

  // ---- 2. the power goes out at the house (the ISP keeps working)
  const dnsLocal = input.dns.length > 0;
  const dnsRun = dnsLocal ? chainRuntime(input.dns) : null;
  const powerScenario = (key: 'power' | 'both', title: string, link: WanInput | null): Scenario => {
    if (!link)
      return offline(
        key,
        title,
        key === 'both'
          ? 'Offline: with the ISP down too there is nothing to fail over to.'
          : 'Offline: there is no internet connection on record.',
      );
    const chain = [...(link.device ? [link.device] : []), ...input.path];
    const run = chainRuntime(chain);
    const missingDevice = !link.device;
    const details: string[] = [];
    if (missingDevice) details.push(`${link.name} has no device on record, so its own power isn't checked.`);
    details.push(AREA_OUTAGE_NOTE[link.kind]);
    if (run.down.length) {
      return offline(
        key,
        title,
        `Offline as soon as the power goes: ${names(run.down)} ${run.down.length === 1 ? 'isn’t' : 'aren’t'} on a UPS.`,
        {
          via: link.name,
          limitedBy: names(run.down),
          details,
        },
      );
    }
    let minutes = run.minutes;
    let limitedBy = run.weakest ? `${run.weakest.upsName ?? 'the UPS'} (${run.weakest.name})` : null;
    if (dnsRun && dnsRun.minutes != null && (minutes == null || dnsRun.minutes < minutes)) {
      minutes = dnsRun.minutes;
      limitedBy = dnsRun.down.length ? `DNS on ${names(dnsRun.down)} (no UPS)` : `DNS on ${names(input.dns)}`;
    }
    const base = onLink(key, title, link);
    const dnsDown = dnsRun?.down.length ? dnsRun.down : [];
    if (dnsDown.length)
      details.unshift(
        `${names(dnsDown)} answers DNS but isn’t on a UPS: the connection stays up but names stop resolving, so to the household it looks offline.`,
      );
    const looksOffline = dnsDown.length > 0;
    const stillManual = base.status === 'manual';
    return {
      ...base,
      status: looksOffline ? 'offline' : base.status,
      summary: looksOffline
        ? `The connection stays up on battery but DNS doesn’t, so nothing loads.`
        : stillManual
          ? base.summary
          : minutes == null
            ? `${base.status === 'slow' ? 'Online, slower,' : 'Online'} on battery through ${link.name}; how long is unknown (UPS battery size missing).`
            : `${base.status === 'slow' ? 'Online, slower,' : 'Online'} on battery through ${link.name} for about ${minutes} minutes.`,
      lastsMin: looksOffline ? 0 : minutes,
      limitedBy,
      stopsWorking: input.important.filter((d) => !d.upsId).map((d) => `${d.name} (no UPS)`),
      details: [...details, ...base.details],
    };
  };
  let power = powerScenario('power', 'The power goes out', primary);
  // The primary's modem dies with the power but the backup's doesn't: the router fails over to it.
  if (power.status === 'offline' && power.lastsMin === 0 && backup && power.via === primary?.name) {
    const alt = powerScenario('power', 'The power goes out', backup);
    if (alt.status !== 'offline')
      power = {
        ...alt,
        details: [
          `${primary.name} goes down with the power (${power.limitedBy}), so the router falls back to ${backup.name}.`,
          ...alt.details,
        ],
      };
  }
  // ---- 3. both: a storm takes out the power and the ISP's network
  const both = powerScenario('both', 'Power and ISP both go down', backup);
  if (both.status !== 'offline' && backup?.failover === 'manual') both.status = 'manual';

  // ---- recommendations
  if (!primary) recommendations.push('Add your main internet connection so the plan knows what you have.');
  if (!backup)
    recommendations.push(
      'Add a backup: a 5G home internet plan or a phone hotspot plugged into the router’s second WAN port keeps you online when the ISP is down.',
    );
  if (backup && backup.failover === 'manual')
    recommendations.push(
      `Set the router to fail over to ${backup.name} by itself, so nobody has to be home to switch it.`,
    );
  if (backup && isp.coversPct != null && isp.coversPct < 50)
    recommendations.push(
      `${backup.name} covers only ${isp.coversPct}% of a busy evening; pause big downloads and 4K while on it.`,
    );
  if (isp.daysToCap != null && isp.daysToCap < 7)
    recommendations.push(
      `${backup!.name}'s allowance lasts ~${isp.daysToCap} days at ${usageNote} use; set a data warning on it and keep to essentials while on it.`,
    );
  const powerChain = [...(primary?.device ? [primary.device] : []), ...input.path];
  const notOnUps = chainRuntime(powerChain).down;
  if (notOnUps.length)
    recommendations.push(
      `Put ${names(notOnUps)} on the UPS: the internet needs ${notOnUps.length === 1 ? 'it' : 'them'} in a power cut.`,
    );
  if (dnsRun?.down.length)
    recommendations.push(
      `Move ${names(dnsRun.down)} to a battery outlet on the UPS: without DNS, nothing loads.`,
    );
  if (backup?.device && !backup.device.upsId)
    recommendations.push(`Put ${backup.device.name} on the UPS too, so the backup works in a storm.`);
  if (power.lastsMin != null && power.lastsMin > 0 && power.lastsMin < 30)
    recommendations.push(
      `About ${power.lastsMin} minutes on battery: a bigger battery, or fewer devices on it, buys time for a short outage.`,
    );

  return {
    primary,
    backups,
    scenarios: [isp, power, both],
    recommendations,
    monthlyCostCents: input.links.reduce((s, l) => s + (l.monthlyCostCents ?? 0), 0),
    dailyGb: perDay,
  };
}
