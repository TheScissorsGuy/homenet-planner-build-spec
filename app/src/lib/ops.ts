/**
 * Queries for operations (Phase 15): config backups, the discovery queue, incidents, maintenance
 * windows, backup plans and coverage, and the power-loss playbook. Each key starts with a name
 * that live.ts maps from the entity type, so other users' changes refresh these views.
 */
import { useQuery } from '@tanstack/react-query';
import type {
  BackupCopy,
  ConfigPreset,
  CoverageRow,
  CoverageSummary,
  CoveragePlan,
  DiffHunk,
  PlaybookPlan,
  PlaybookRunState,
  PlaybookSettings,
} from '@homenet/shared';
import { api } from './api';

// ------------------------------------------------------------------------------- view types

export interface ConfigTargetView {
  id: string;
  siteId: string;
  deviceId: string;
  name: string;
  preset: string;
  method: 'ssh' | 'https' | 'file';
  agentId: string | null;
  host: string;
  port: number;
  command: string;
  path: string;
  credentialRef: string;
  everyHours: number;
  ignore: string[];
  mask: string[];
  enabled: boolean;
  fingerprint: string | null;
  notes: string | null;
  deviceName: string | null;
  agentName: string | null;
  agentOnline: boolean;
  state: {
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastChangeAt: string | null;
    lastStatus: string | null;
    lastError: string | null;
  } | null;
  versions: number;
  latestVersionId: string | null;
}

export interface ConfigVersionMeta {
  id: string;
  targetId: string;
  pulledAt: string;
  hash: string;
  bytes: number;
  lines: number;
  added: number;
  removed: number;
  expected: boolean;
  windowId: string | null;
}

export interface ConfigDiff {
  from: ConfigVersionMeta | null;
  to: ConfigVersionMeta;
  hunks: DiffHunk[];
  added: number;
  removed: number;
}

export interface DiscoveredHostView {
  id: string;
  siteId: string;
  key: string;
  mac: string | null;
  ip: string | null;
  hostname: string | null;
  services: string[];
  typeHint: string | null;
  agentId: string | null;
  firstSeen: string;
  lastSeen: string;
  seenCount: number;
  status: 'new' | 'approved' | 'ignored';
  deviceId: string | null;
  proposedName: string;
}

export interface Incident {
  id: string;
  siteId: string;
  title: string;
  startedAt: string;
  endedAt: string | null;
  cause: string | null;
  fix: string | null;
  deviceIds: string[];
  journalEntryId: string | null;
}

export interface MaintenanceWindow {
  id: string;
  siteId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  muteAlerts: boolean;
  deviceIds: string[];
  notes: string | null;
}

export interface BackupPlan {
  id: string;
  siteId: string;
  name: string;
  subjectType: 'device' | 'service';
  subjectId: string;
  copies: BackupCopy[];
  schedule: string;
  maxAgeHours: number;
  watchAgentId: string | null;
  watchName: string | null;
  lastRunAt: string | null;
  restoreTestedAt: string | null;
  notes: string | null;
}

export interface CoverageView {
  rows: CoverageRow[];
  summary: CoverageSummary;
  plans: CoveragePlan[];
  /** `agentId:watchName` for every backup watch the site's agents have. */
  watches: string[];
}

export interface UpsReadingView {
  agentId: string;
  agentName: string;
  deviceId: string | null;
  name: string;
  status: string;
  chargePct: number | null;
  runtimeSec: number | null;
  shouldShutdown: boolean;
}

export interface PlaybookRun {
  id: string;
  siteId: string;
  kind: 'shutdown' | 'boot';
  mode: 'auto' | 'checklist';
  status: 'running' | 'done' | 'cancelled';
  trigger: 'manual' | 'ups';
  state: PlaybookRunState;
  startedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface PlaybookView {
  plan: PlaybookPlan;
  settings: PlaybookSettings;
  ups: UpsReadingView[];
  wolAgents: string[];
  runs: PlaybookRun[];
  /** The internet during a power cut, from the backup internet planner. */
  internet: {
    status: 'online' | 'slow' | 'manual' | 'offline';
    summary: string;
    lastsMin: number | null;
    limitedBy: string | null;
  } | null;
}

// ------------------------------------------------------------------------------------ hooks

/** What a write here should refresh. */
export const CONFIG_KEYS = [['config-targets'], ['backups'], ['alerts']];
export const BACKUP_KEYS = [['backup-plans'], ['backups']];

export const useConfigPresets = () =>
  useQuery({
    queryKey: ['config-targets', 'presets'],
    queryFn: () => api.get<ConfigPreset[]>('/ops/config-presets'),
    staleTime: Infinity,
  });

export const useConfigTargets = (siteId?: string, deviceId?: string) =>
  useQuery({
    queryKey: ['config-targets', 'list', siteId ?? '', deviceId ?? ''],
    queryFn: () => api.get<ConfigTargetView[]>('/ops/config-targets', { siteId, deviceId }),
    enabled: !!siteId,
    // A pull finishes on the agent's next poll; refresh while one is waiting.
    refetchInterval: (q) => (q.state.data?.some((t) => t.state?.lastStatus === 'pending') ? 3_000 : false),
  });

export const useConfigVersions = (targetId?: string) =>
  useQuery({
    queryKey: ['config-targets', 'versions', targetId ?? ''],
    queryFn: () => api.get<ConfigVersionMeta[]>(`/ops/config-targets/${targetId}/versions`),
    enabled: !!targetId,
  });

export const useConfigDiff = (toId?: string, fromId?: string) =>
  useQuery({
    queryKey: ['config-targets', 'diff', toId ?? '', fromId ?? ''],
    queryFn: () => api.get<ConfigDiff>(`/ops/config-versions/${toId}/diff`, { from: fromId }),
    enabled: !!toId,
    staleTime: Infinity,
  });

export const useConfigVersion = (id?: string, enabled = true) =>
  useQuery({
    queryKey: ['config-targets', 'version', id ?? ''],
    queryFn: () => api.get<ConfigVersionMeta & { content: string }>(`/ops/config-versions/${id}`),
    enabled: !!id && enabled,
    staleTime: Infinity,
  });

export const useDiscoveryQueue = (siteId?: string, status = 'new') =>
  useQuery({
    queryKey: ['discovery', siteId ?? '', status],
    queryFn: () => api.get<DiscoveredHostView[]>('/ops/discovery', { siteId, status }),
    enabled: !!siteId,
  });

export const useIncidents = (siteId?: string) =>
  useQuery({
    queryKey: ['incidents', siteId ?? ''],
    queryFn: () => api.get<Incident[]>('/ops/incidents', { siteId }),
    enabled: !!siteId,
  });

export const useMaintenance = (siteId?: string) =>
  useQuery({
    queryKey: ['maintenance', siteId ?? ''],
    queryFn: () => api.get<MaintenanceWindow[]>('/ops/maintenance', { siteId }),
    enabled: !!siteId,
  });

export const useBackupPlans = (siteId?: string) =>
  useQuery({
    queryKey: ['backup-plans', siteId ?? ''],
    queryFn: () => api.get<BackupPlan[]>('/ops/backup-plans', { siteId }),
    enabled: !!siteId,
  });

export const useCoverage = (siteId?: string) =>
  useQuery({
    queryKey: ['backups', 'coverage', siteId ?? ''],
    queryFn: () => api.get<CoverageView>('/ops/backups/coverage', { siteId }),
    enabled: !!siteId,
  });

export const usePlaybook = (siteId?: string) =>
  useQuery({
    queryKey: ['playbook', siteId ?? ''],
    queryFn: () => api.get<PlaybookView>('/ops/playbook', { siteId }),
    enabled: !!siteId,
    // UPS readings and a running playbook change without a plan edit.
    refetchInterval: (q) => (q.state.data?.runs.some((r) => r.status === 'running') ? 3_000 : 30_000),
  });

/** `2026-12-18T15:00` for <input type="datetime-local">, in local time. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** Back to ISO (UTC), or null when empty. */
export const fromLocalInput = (v: string): string | null => (v ? new Date(v).toISOString() : null);

export function formatMs(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}
