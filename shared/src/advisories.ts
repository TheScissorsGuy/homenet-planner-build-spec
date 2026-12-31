/**
 * Security advisories matched against the plan's devices. Advisories come from files the owner
 * imports (the CISA Known Exploited Vulnerabilities catalog as JSON, or a vendor list as CSV), or
 * from a daily KEV download the owner can turn on. Matching is by vendor, then product against the
 * device's model or OS, then the installed firmware against the affected versions:
 *  - affected: the installed version is in the affected range (or below the fixed version);
 *  - check:    the product matches but the version can't be told (no firmware recorded, no
 *              version range in the advisory, as with KEV), so someone has to look.
 * A device that's past the fix, or outside the range, isn't listed.
 */
import { z } from 'zod';
import { parseCsv } from './importers.js';
import { compareVersions } from './security.js';

export const ADVISORY_SEVERITIES = ['critical', 'high', 'medium', 'low', 'unknown'] as const;
export type AdvisorySeverity = (typeof ADVISORY_SEVERITIES)[number];

export const ADVISORY_SOURCES = ['kev', 'csv', 'demo'] as const;
export type AdvisorySource = (typeof ADVISORY_SOURCES)[number];
export const ADVISORY_SOURCE_LABELS: Record<AdvisorySource, string> = {
  kev: 'CISA KEV',
  csv: 'Imported CSV',
  demo: 'Demo',
};

/** CISA's Known Exploited Vulnerabilities feed: the one URL the optional download fetches. */
export const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';

export interface Advisory {
  id: string;
  source: AdvisorySource;
  /** CVE or the vendor's own id. */
  ref: string;
  vendor: string;
  product: string;
  title: string;
  summary: string | null;
  severity: AdvisorySeverity;
  /** Affected versions, e.g. "< 7.16.2", ">= 7.0 < 7.14.3", "6.48 - 6.49.10", "7.14.x"; null = unknown. */
  affected: string | null;
  fixed: string | null;
  /** Known to be exploited in the wild (everything in KEV is). */
  exploited: boolean;
  ransomware: boolean;
  published: string | null;
  /** CISA's remediation due date (for US federal agencies; a useful "how urgent"). */
  dueDate: string | null;
  action: string | null;
  url: string | null;
}
export type AdvisoryInput = Omit<Advisory, 'id'>;

export type AdvisoryStatus = 'affected' | 'check' | 'dismissed';
export const ADVISORY_STATUS_LABELS: Record<AdvisoryStatus, string> = {
  affected: 'Affected',
  check: 'Check version',
  dismissed: 'Dismissed',
};

export const DISMISS_REASONS = ['patched', 'not_affected', 'accepted'] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];
export const DISMISS_REASON_LABELS: Record<DismissReason, string> = {
  patched: 'Updated / patched',
  not_affected: 'Not affected',
  accepted: 'Risk accepted',
};

export const zAdvisoryDismiss = z.object({
  siteId: z.string().min(1),
  advisoryId: z.string().min(1),
  deviceId: z.string().min(1),
  reason: z.enum(DISMISS_REASONS),
  note: z.string().trim().max(500).optional().nullable(),
});

export const zAdvisoryImport = z.object({
  text: z.string().min(1),
  filename: z.string().max(200).optional(),
});

export const ADVISORY_SETTINGS_KEY = 'advisories';
export const zAdvisorySettings = z.object({
  /** Download the KEV catalog once a day. Off until the owner turns it on (an outbound request). */
  kevDownload: z.boolean().default(false),
});
export type AdvisorySettings = z.infer<typeof zAdvisorySettings>;

// ---------------------------------------------------------------- names

const COMPANY_WORDS = new Set([
  'inc',
  'incorporated',
  'corp',
  'corporation',
  'ltd',
  'limited',
  'llc',
  'co',
  'company',
  'gmbh',
  'ag',
  'sa',
  'bv',
  'technologies',
  'technology',
  'systems',
  'networks',
  'networking',
  'international',
  'electronics',
]);
const VENDOR_ALIASES: Record<string, string> = {
  ubnt: 'ubiquiti',
  hewlettpackardenterprise: 'hpe',
  hewlettpackard: 'hp',
  dlink: 'dlink',
  asustek: 'asus',
  asustekcomputer: 'asus',
  tplinktechnologies: 'tplink',
  synologyinc: 'synology',
  zyxelcommunications: 'zyxel',
  netgearinc: 'netgear',
};

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const compact = (s: string) => words(s).join('');

/** "TP-Link Technologies Co., Ltd." and "tp-link" are the same vendor: "tplink". */
export function vendorKey(vendor: string | null | undefined): string {
  if (!vendor) return '';
  const w = words(vendor).filter((x) => !COMPANY_WORDS.has(x));
  const key = w.join('') || compact(vendor);
  return VENDOR_ALIASES[key] ?? key;
}

/** Product names that only say "everything this vendor makes". */
const GENERIC = new Set([
  'multiple',
  'products',
  'product',
  'devices',
  'device',
  'routers',
  'router',
  'firmware',
  'all',
  'various',
  'and',
  'or',
  'cameras',
  'camera',
  'ip',
  'switches',
  'nas',
]);

/** "DiskStation Manager (DSM)" → ["diskstationmanager", "dsm"]; generic names → []. */
function productAlternatives(product: string): string[] {
  return product
    .split(/[()/,]|\bor\b/i)
    .map((p) => words(p))
    .filter((w) => w.length && !w.every((x) => GENERIC.has(x)))
    .map((w) => w.join(''))
    .filter((p) => p.length >= 2);
}
const isGenericProduct = (product: string) => productAlternatives(product).length === 0;

/** "RouterOS 7.16" → "RouterOS", "Proxmox VE 8.3" → "Proxmox VE". */
const osName = (os: string) => os.replace(/\s+v?\d[\w.-]*.*$/i, '').trim();
/** "OPNsense 25.7" → "25.7". */
const osVersion = (os: string | null | undefined) => os?.match(/\bv?(\d+(?:\.\d+)+[\w.-]*)/i)?.[1] ?? null;

export interface AdvisoryDevice {
  id: string;
  name: string;
  status: string;
  vendor: string | null;
  model: string | null;
  os: string | null;
  firmware: string | null;
}

/** What on the device the advisory's product matched, or null. "vendor" = a vendor-wide advisory. */
export function productMatch(
  a: Pick<Advisory, 'product'>,
  d: AdvisoryDevice,
): 'model' | 'os' | 'vendor' | null {
  if (isGenericProduct(a.product)) return 'vendor';
  const model = compact(d.model ?? '');
  const os = compact(osName(d.os ?? ''));
  for (const alt of productAlternatives(a.product)) {
    // Short names ("U6", "AX3") only count when they're the whole model or OS name.
    if (alt.length < 4) {
      if (alt === model) return 'model';
      if (alt === os) return 'os';
      continue;
    }
    if (model && (model.includes(alt) || (model.length >= 4 && alt.includes(model)))) return 'model';
    if (os && (os === alt || os.startsWith(alt) || (os.length >= 4 && alt.includes(os)))) return 'os';
  }
  return null;
}

// ---------------------------------------------------------------- versions

type Cmp = '<' | '<=' | '>' | '>=' | '=';
type Clause = { op: Cmp; v: string } | { prefix: string };

/**
 * Parse an affected-versions expression. Alternatives are separated by "||", ";" or ","; inside
 * one, space-separated comparators all have to hold. "A - B" is an inclusive range, "7.14.x" (or
 * "7.14.*") any 7.14 release, and a bare version means exactly that version. Null if unreadable.
 */
export function parseAffected(expr: string | null | undefined): Clause[][] | null {
  if (!expr?.trim()) return null;
  const out: Clause[][] = [];
  for (const alt of expr.split(/\s*(?:\|\||;|,)\s*/).filter(Boolean)) {
    const range = alt.match(/^v?([\w.-]+?)\s+(?:-|to|through)\s+v?([\w.-]+)$/i);
    if (range) {
      out.push([
        { op: '>=', v: range[1]! },
        { op: '<=', v: range[2]! },
      ]);
      continue;
    }
    const clauses: Clause[] = [];
    const re = /(<=|>=|<|>|=)?\s*v?([0-9][\w.*-]*)/gi;
    let m: RegExpExecArray | null;
    let consumed = '';
    while ((m = re.exec(alt))) {
      consumed += m[0];
      const v = m[2]!;
      if (/[.](x|\*)$/i.test(v) && !m[1]) clauses.push({ prefix: v.replace(/[.](x|\*)$/i, '') });
      else clauses.push({ op: (m[1] as Cmp | undefined) ?? '=', v });
    }
    if (!clauses.length || consumed.replace(/\s/g, '').length < alt.replace(/\s/g, '').length) return null;
    out.push(clauses);
  }
  return out.length ? out : null;
}

function holds(version: string, c: Clause): boolean | null {
  if ('prefix' in c) {
    const r = compareVersions(version.slice(0, c.prefix.length), c.prefix);
    return r === null
      ? null
      : r === 0 && (version.length === c.prefix.length || /[.-]/.test(version[c.prefix.length]!));
  }
  const r = compareVersions(version, c.v);
  if (r === null) return null;
  return { '<': r < 0, '<=': r <= 0, '>': r > 0, '>=': r >= 0, '=': r === 0 }[c.op];
}

/** Whether a version is in the affected range: true, false, or null when it can't be told. */
export function versionAffected(
  version: string | null | undefined,
  affected: string | null | undefined,
): boolean | null {
  if (!version?.trim()) return null;
  const parsed = parseAffected(affected);
  if (!parsed) return null;
  let unknown = false;
  for (const alt of parsed) {
    const r = alt.map((c) => holds(version, c));
    if (r.every((x) => x === true)) return true;
    if (r.some((x) => x === null)) unknown = true;
  }
  return unknown ? null : false;
}

// ---------------------------------------------------------------- matching

export interface AdvisoryDismissal {
  id: string;
  advisoryId: string;
  deviceId: string;
  reason: DismissReason;
  note: string | null;
}

export interface AdvisoryMatch {
  advisoryId: string;
  deviceId: string;
  status: AdvisoryStatus;
  on: 'model' | 'os' | 'vendor';
  /** The installed version compared, if one was known. */
  version: string | null;
  /** Why it's listed, in words. */
  why: string;
  dismissal: AdvisoryDismissal | null;
}

/** Devices that can be affected: in use, about to be bought, or on the shelf to swap in. */
const MATCH_STATUSES = new Set(['active', 'planned', 'spare']);

export function matchAdvisories(
  devices: readonly AdvisoryDevice[],
  advisories: readonly Advisory[],
  dismissals: readonly AdvisoryDismissal[] = [],
): AdvisoryMatch[] {
  const byVendor = new Map<string, Advisory[]>();
  for (const a of advisories) {
    const k = vendorKey(a.vendor);
    if (k) byVendor.set(k, [...(byVendor.get(k) ?? []), a]);
  }
  const dismissed = new Map(dismissals.map((d) => [`${d.advisoryId}:${d.deviceId}`, d]));
  const out: AdvisoryMatch[] = [];
  for (const d of devices) {
    if (!MATCH_STATUSES.has(d.status)) continue;
    const list = byVendor.get(vendorKey(d.vendor));
    if (!list) continue;
    const version = d.firmware?.trim() || osVersion(d.os);
    for (const a of list) {
      const on = productMatch(a, d);
      if (!on) continue;
      let status: AdvisoryStatus = 'check';
      let why: string;
      if (on === 'vendor') {
        why = `Covers ${a.vendor} ${a.product.toLowerCase()}: check whether the ${d.model ?? 'device'} is one of them.`;
      } else {
        const inRange = versionAffected(version, a.affected);
        const belowFix = version && a.fixed ? compareVersions(version, a.fixed) : null;
        if (inRange === false || (inRange === null && belowFix !== null && belowFix >= 0)) continue;
        if (inRange === true || (inRange === null && belowFix === -1)) {
          status = 'affected';
          why = `${version} is ${inRange ? `in the affected range (${a.affected})` : `older than the fix (${a.fixed})`}.`;
        } else if (!version) {
          why = 'No installed version recorded: add it to check.';
        } else {
          why = a.affected
            ? `Can't compare ${version} with "${a.affected}": check the vendor's notice.`
            : `The advisory doesn't list affected versions: check ${version} against the vendor's notice.`;
        }
      }
      const dismissal = dismissed.get(`${a.id}:${d.id}`) ?? null;
      out.push({
        advisoryId: a.id,
        deviceId: d.id,
        status: dismissal ? 'dismissed' : status,
        on,
        version: version || null,
        why,
        dismissal,
      });
    }
  }
  return out;
}

const SEVERITY_RANK: Record<AdvisorySeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  unknown: 0,
};

/** Most urgent first: affected before check, exploited first, then severity, then newest. */
export function sortMatches(
  matches: AdvisoryMatch[],
  advisories: ReadonlyMap<string, Advisory>,
): AdvisoryMatch[] {
  const st: Record<AdvisoryStatus, number> = { affected: 0, check: 1, dismissed: 2 };
  return [...matches].sort((x, y) => {
    const a = advisories.get(x.advisoryId)!;
    const b = advisories.get(y.advisoryId)!;
    return (
      st[x.status] - st[y.status] ||
      Number(b.exploited) - Number(a.exploited) ||
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      (b.published ?? '').localeCompare(a.published ?? '')
    );
  });
}

/**
 * Whether a match should be under the bell: in-use devices only, and only what someone should act
 * on: affected, or a "check" for an exploited advisory that names this product. Vendor-wide KEV
 * entries would be noise; they stay on the page.
 */
export function alertWorthy(m: AdvisoryMatch, a: Advisory, d: AdvisoryDevice): boolean {
  if (d.status !== 'active' || m.status === 'dismissed') return false;
  return m.status === 'affected' || (a.exploited && m.on !== 'vendor');
}

/** One alert per device: its message and severity. */
export function deviceAdvisoryAlert(
  deviceName: string,
  items: ReadonlyArray<{ match: AdvisoryMatch; advisory: Advisory }>,
): { message: string; severity: 'error' | 'warning' } {
  const affected = items.filter((i) => i.match.status === 'affected');
  const exploited = items.filter((i) => i.advisory.exploited);
  const first = [...items].sort((x, y) => Number(y.advisory.exploited) - Number(x.advisory.exploited))[0]!;
  const n = items.length;
  const what =
    affected.length === n
      ? `${n === 1 ? 'is affected by a security advisory' : `is affected by ${n} security advisories`}`
      : affected.length
        ? `is affected by ${affected.length} security ${affected.length === 1 ? 'advisory' : 'advisories'} (${n - affected.length} more to check)`
        : `may be affected by ${n === 1 ? 'a security advisory' : `${n} security advisories`}`;
  return {
    message: `${deviceName} ${what}${exploited.length ? ', exploited in the wild' : ''}: ${first.advisory.ref}${
      n > 1 ? ' and others' : ''
    }.`,
    severity: affected.some((i) => i.advisory.exploited || i.advisory.severity === 'critical')
      ? 'error'
      : 'warning',
  };
}

// ---------------------------------------------------------------- import

export interface AdvisoryParseResult {
  format: 'kev' | 'csv';
  advisories: AdvisoryInput[];
  errors: Array<{ line: number; message: string }>;
  /** The catalog's own version, for KEV. */
  catalogVersion: string | null;
}

const kevEntry = z.object({
  cveID: z.string().min(1),
  vendorProject: z.string().min(1),
  product: z.string().min(1),
  vulnerabilityName: z.string().optional().default(''),
  dateAdded: z.string().optional(),
  shortDescription: z.string().optional(),
  requiredAction: z.string().optional(),
  dueDate: z.string().optional(),
  knownRansomwareCampaignUse: z.string().optional(),
});
const kevFile = z.object({
  catalogVersion: z.string().optional(),
  vulnerabilities: z.array(z.unknown()),
});

const date = (s: string | undefined | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const text = (s: string | undefined | null, max = 2000) => {
  const t = s?.trim();
  return t ? t.slice(0, max) : null;
};

export function parseKev(json: unknown): AdvisoryParseResult {
  const file = kevFile.safeParse(json);
  if (!file.success) throw new Error('Not a KEV catalog: expected a "vulnerabilities" list.');
  const advisories: AdvisoryInput[] = [];
  const errors: AdvisoryParseResult['errors'] = [];
  file.data.vulnerabilities.forEach((raw, i) => {
    const v = kevEntry.safeParse(raw);
    if (!v.success) {
      errors.push({ line: i + 1, message: 'Missing cveID, vendorProject or product' });
      return;
    }
    const e = v.data;
    advisories.push({
      source: 'kev',
      ref: e.cveID.trim(),
      vendor: e.vendorProject.trim(),
      product: e.product.trim(),
      title: text(e.vulnerabilityName, 300) ?? e.cveID,
      summary: text(e.shortDescription),
      severity: 'unknown',
      affected: null,
      fixed: null,
      exploited: true,
      ransomware: e.knownRansomwareCampaignUse?.toLowerCase() === 'known',
      published: date(e.dateAdded),
      dueDate: date(e.dueDate),
      action: text(e.requiredAction, 1000),
      url: /^CVE-\d{4}-\d+$/i.test(e.cveID.trim())
        ? `https://nvd.nist.gov/vuln/detail/${e.cveID.trim()}`
        : null,
    });
  });
  return { format: 'kev', advisories, errors, catalogVersion: file.data.catalogVersion ?? null };
}

/** Column names the CSV import understands (case and spacing ignored), first one listed is canonical. */
export const ADVISORY_CSV_COLUMNS: Record<string, string[]> = {
  ref: ['id', 'cve', 'ref', 'advisory', 'advisory_id'],
  vendor: ['vendor', 'vendorproject', 'manufacturer'],
  product: ['product', 'model', 'products'],
  affected: ['affected', 'affected_versions', 'versions', 'affectedversions'],
  fixed: ['fixed', 'fixed_version', 'fixedin', 'fixed_in', 'patched'],
  severity: ['severity', 'cvss_severity', 'rating'],
  title: ['title', 'name', 'vulnerabilityname'],
  summary: ['summary', 'description', 'shortdescription'],
  exploited: ['exploited', 'known_exploited', 'kev'],
  published: ['published', 'date', 'dateadded', 'released'],
  action: ['action', 'requiredaction', 'remediation', 'solution'],
  url: ['url', 'link', 'reference'],
};

export const ADVISORY_CSV_TEMPLATE =
  'id,vendor,product,affected,fixed,severity,exploited,title,url\n' +
  'VENDOR-2026-001,MikroTik,RouterOS,">= 7.0 < 7.16.2",7.16.2,high,no,Example: web interface flaw,https://example.com/advisory\n';

const norm = (h: string) =>
  h
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_');
const truthy = (s: string | undefined) => /^(y|yes|true|1|known|exploited)$/i.test(s?.trim() ?? '');

function severityOf(s: string | undefined): AdvisorySeverity {
  const v = s?.trim().toLowerCase() ?? '';
  if ((ADVISORY_SEVERITIES as readonly string[]).includes(v)) return v as AdvisorySeverity;
  if (v === 'moderate' || v === 'important') return v === 'moderate' ? 'medium' : 'high';
  const score = Number(v);
  if (v && Number.isFinite(score))
    return score >= 9 ? 'critical' : score >= 7 ? 'high' : score >= 4 ? 'medium' : 'low';
  return 'unknown';
}

export function parseAdvisoryCsv(csv: string): AdvisoryParseResult {
  const rows = parseCsv(csv).filter((r) => r.some((c) => c.trim()));
  const header = (rows.shift() ?? []).map(norm);
  const col = (field: string) =>
    header.findIndex((h) => ADVISORY_CSV_COLUMNS[field]!.some((n) => norm(n) === h));
  const idx = Object.fromEntries(Object.keys(ADVISORY_CSV_COLUMNS).map((f) => [f, col(f)])) as Record<
    string,
    number
  >;
  if (idx.vendor! < 0 || idx.product! < 0)
    throw new Error('The CSV needs at least "vendor" and "product" columns (see the template).');
  const advisories: AdvisoryInput[] = [];
  const errors: AdvisoryParseResult['errors'] = [];
  rows.forEach((r, i) => {
    const get = (f: string) => (idx[f]! >= 0 ? r[idx[f]!]?.trim() || undefined : undefined);
    const vendor = get('vendor');
    const product = get('product');
    const ref = get('ref') ?? get('title');
    const line = i + 2;
    if (!vendor || !product || !ref) {
      errors.push({ line, message: 'Needs a vendor, a product and an id or title' });
      return;
    }
    const affected = get('affected') ?? null;
    if (affected && !parseAffected(affected)) {
      errors.push({ line, message: `Can't read the affected versions "${affected}"` });
      return;
    }
    const url = get('url');
    advisories.push({
      source: 'csv',
      ref: ref.slice(0, 100),
      vendor,
      product,
      title: (get('title') ?? ref).slice(0, 300),
      summary: text(get('summary')),
      severity: severityOf(get('severity')),
      affected,
      fixed: get('fixed') ?? null,
      exploited: truthy(get('exploited')),
      ransomware: false,
      published: date(get('published')),
      dueDate: null,
      action: text(get('action'), 1000),
      url: url && /^https?:\/\//i.test(url) ? url : null,
    });
  });
  return { format: 'csv', advisories, errors, catalogVersion: null };
}

/** A KEV JSON file or an advisory CSV, told apart by its first character. */
export function parseAdvisories(text: string): AdvisoryParseResult {
  const t = text.replace(/^\uFEFF/, '').trimStart();
  if (t.startsWith('{')) {
    let json: unknown;
    try {
      json = JSON.parse(t);
    } catch {
      throw new Error("That file isn't valid JSON.");
    }
    return parseKev(json);
  }
  return parseAdvisoryCsv(t);
}
