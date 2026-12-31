/**
 * Family problem reports: "Something not working?" on the family status page. Anyone in the house
 * picks what's wrong (no internet, slow, Wi-Fi, one device, something else), optionally says where
 * and who they are, and it lands as an incident for whoever runs the network, with what the status
 * page showed at that moment. Several people reporting the same thing join one incident.
 */
import { z } from 'zod';
import type { FamilyStatus } from './connect.js';

export const FAMILY_PROBLEMS = ['no_internet', 'slow', 'wifi', 'device', 'other'] as const;
export type FamilyProblem = (typeof FAMILY_PROBLEMS)[number];

/** What the family page offers, in the family's words. */
export const FAMILY_PROBLEM_LABELS: Record<FamilyProblem, string> = {
  no_internet: "The internet isn't working",
  slow: "It's really slow",
  wifi: 'Wi-Fi is weak or keeps dropping',
  device: "One thing isn't working",
  other: 'Something else',
};

/** How the incident is titled, in the planner's words. */
export const FAMILY_PROBLEM_TITLES: Record<FamilyProblem, string> = {
  no_internet: 'no internet',
  slow: 'slow internet',
  wifi: 'Wi-Fi weak or dropping',
  device: 'a device not working',
  other: 'something not working',
};

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => v || null);

export const zFamilyReport = z.object({
  problem: z.enum(FAMILY_PROBLEMS),
  /** Who's reporting ("Sam"); optional, and only ever a name. */
  who: optText(40),
  /** Where in the house ("Kitchen", "Upstairs"). */
  where: optText(60),
  /** What's going on, in their words. */
  note: optText(300),
});
export type FamilyReportInput = z.infer<typeof zFamilyReport>;

export interface FamilyReport {
  id: string;
  siteId: string;
  incidentId: string | null;
  problem: FamilyProblem;
  who: string | null;
  where: string | null;
  note: string | null;
  /** The device the report came from, matched by its address, if the plan knows it. */
  deviceId: string | null;
  deviceName: string | null;
  /** What the family page said when the report was sent. */
  status: Pick<FamilyStatus, 'overall' | 'headline' | 'lines'> | null;
  createdAt: string;
}

/** A report joins an open incident for the same problem that started this recently. */
export const JOIN_WINDOW_MS = 2 * 3_600_000;

export interface OpenFamilyIncident {
  id: string;
  problem: FamilyProblem;
  startedAt: string;
}

/** The open family incident this report belongs with, if any (the newest that fits). */
export function incidentToJoin(
  open: OpenFamilyIncident[],
  problem: FamilyProblem,
  now: number,
): OpenFamilyIncident | null {
  return (
    open
      .filter((i) => i.problem === problem && now - Date.parse(i.startedAt) <= JOIN_WINDOW_MS)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null
  );
}

export function familyIncidentTitle(r: Pick<FamilyReportInput, 'problem' | 'where'>): string {
  return `Family report: ${FAMILY_PROBLEM_TITLES[r.problem]}${r.where ? ` (${r.where})` : ''}`;
}

/** One line for the alert under the bell and the notifiers. */
export function familyAlertMessage(
  r: Pick<FamilyReportInput, 'problem' | 'who' | 'where'>,
  deviceName: string | null,
): string {
  const from = [r.who, deviceName ? `on ${deviceName}` : null].filter(Boolean).join(' ');
  return `${from ? `${from} reports` : 'Someone reports'} ${FAMILY_PROBLEM_TITLES[r.problem]}${
    r.where ? ` in ${r.where}` : ''
  }.`;
}

/**
 * A first look for the incident: does the status page agree with what was reported? "The
 * internet is up" next to "no internet" points at the device or the Wi-Fi, not the ISP.
 */
export function familyTriage(problem: FamilyProblem, status: FamilyReport['status']): string | null {
  if (!status) return null;
  const line = (k: string) => status.lines.find((l) => l.key === k);
  const internet = line('internet');
  const wifi = line('wifi');
  if ((problem === 'no_internet' || problem === 'slow') && internet?.state === 'problem')
    return `The monitor agrees: ${internet.text}`;
  if (problem === 'no_internet' && internet?.state === 'ok')
    return wifi?.state === 'problem'
      ? `The internet line is up, but ${wifi.text.charAt(0).toLowerCase()}${wifi.text.slice(1)}`
      : 'The internet line was up at the time: look at their device or its Wi-Fi first.';
  if (problem === 'wifi' && wifi?.state === 'problem') return `The monitor agrees: ${wifi.text}`;
  if (problem === 'wifi' && wifi?.state === 'ok')
    return 'Every access point was up at the time: likely coverage where they are (see the Wi-Fi heatmap).';
  return null;
}

/** Per-address and whole-house limits, so the public form can't flood the incident list. */
export const FAMILY_REPORT_LIMITS = { perClient: 3, perClientWindowMs: 15 * 60_000, perHour: 20 } as const;

/** In-memory sliding-window limiter; `now` is injectable for tests. */
export class ReportLimiter {
  private readonly byClient = new Map<string, number[]>();
  private all: number[] = [];

  constructor(
    private readonly limits: {
      perClient: number;
      perClientWindowMs: number;
      perHour: number;
    } = FAMILY_REPORT_LIMITS,
  ) {}

  /** Records the attempt and says whether it's allowed. */
  take(client: string, now = Date.now()): boolean {
    const { perClient, perClientWindowMs, perHour } = this.limits;
    this.all = this.all.filter((t) => now - t < 3_600_000);
    const mine = (this.byClient.get(client) ?? []).filter((t) => now - t < perClientWindowMs);
    if (mine.length >= perClient || this.all.length >= perHour) {
      this.byClient.set(client, mine);
      return false;
    }
    mine.push(now);
    this.all.push(now);
    this.byClient.set(client, mine);
    if (this.byClient.size > 1000)
      for (const [k, v] of this.byClient)
        if (!v.some((t) => now - t < perClientWindowMs)) this.byClient.delete(k);
    return true;
  }
}
