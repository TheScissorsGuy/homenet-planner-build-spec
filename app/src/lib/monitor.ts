/**
 * Queries for the monitoring agent (Phase 14). Keys start with 'agents', 'agent-jobs' or 'monitor'
 * so live.ts refreshes them when an agent reports or a job finishes.
 */
import { useQuery } from '@tanstack/react-query';
import type {
  AgentDetail,
  AgentDownloads,
  AgentJobView,
  AgentPairing,
  AgentView,
  MetricSeriesResponse,
  MonitorLive,
  MonitoringSettings,
  NotifySettings,
  WanView,
} from '@homenet/shared';
import { api } from './api';

export const AGENT_KEYS = [['agents'], ['agent-jobs'], ['monitor'], ['device']];

export const useAgents = (siteId?: string) =>
  useQuery({
    queryKey: ['agents', 'list', siteId ?? ''],
    queryFn: () => api.get<AgentView[]>('/agents', { siteId }),
    enabled: !!siteId,
    // Online/offline flips with time even when nothing is reported.
    refetchInterval: 60_000,
  });

export const useAgent = (id?: string) =>
  useQuery({
    queryKey: ['agents', 'detail', id ?? ''],
    queryFn: () => api.get<AgentDetail>(`/agents/${id}`),
    enabled: !!id,
  });

export const usePairings = (siteId: string | undefined, enabled: boolean) =>
  useQuery({
    queryKey: ['agents', 'pairings', siteId ?? ''],
    queryFn: () => api.get<AgentPairing[]>('/agents/pairings', { siteId }),
    enabled: enabled && !!siteId,
  });

export const useAgentDownloads = () =>
  useQuery({
    queryKey: ['agents', 'downloads'],
    queryFn: () => api.get<AgentDownloads>('/agents/downloads'),
  });

export const useAgentJobs = (siteId: string | undefined, kind?: string, limit = 50) =>
  useQuery({
    queryKey: ['agent-jobs', siteId ?? '', kind ?? '', limit],
    queryFn: () => api.get<AgentJobView[]>('/agents/jobs', { siteId, kind, limit }),
    enabled: !!siteId,
  });

export const useMonitorLive = (siteId?: string, enabled = true) =>
  useQuery({
    queryKey: ['monitor', 'live', siteId ?? ''],
    queryFn: () => api.get<MonitorLive>('/monitor/live', { siteId }),
    enabled: enabled && !!siteId,
    refetchInterval: 60_000,
    placeholderData: (p) => p,
  });

export const useSeries = (
  q: { agentId?: string; deviceId?: string; metrics: string[]; hours: number },
  enabled = true,
) =>
  useQuery({
    queryKey: ['monitor', 'series', q.agentId ?? '', q.deviceId ?? '', q.metrics.join(','), q.hours],
    queryFn: () =>
      api.get<MetricSeriesResponse>('/monitor/series', {
        agentId: q.agentId,
        deviceId: q.deviceId,
        metrics: q.metrics.join(','),
        hours: q.hours,
      }),
    enabled: enabled && !!(q.agentId || q.deviceId) && q.metrics.length > 0,
    placeholderData: (p) => p,
  });

export const useWan = (siteId: string | undefined, hours: number) =>
  useQuery({
    queryKey: ['monitor', 'wan', siteId ?? '', hours],
    queryFn: () => api.get<WanView>('/monitor/wan', { siteId, hours }),
    enabled: !!siteId,
    refetchInterval: 60_000,
    placeholderData: (p) => p,
  });

export const useMonitoringSettings = () =>
  useQuery({
    queryKey: ['monitor', 'settings'],
    queryFn: () => api.get<MonitoringSettings>('/settings/monitoring'),
  });

export type NotifySettingsView = NotifySettings & { envSet: Record<string, boolean> };
export const useNotifySettings = (enabled: boolean) =>
  useQuery({
    queryKey: ['monitor', 'notify'],
    queryFn: () => api.get<NotifySettingsView>('/settings/notifications'),
    enabled,
  });

// ---- formatting ----

export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export const formatPct = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n)}%`);

export function formatDuration(sec: number): string {
  if (sec < 90) return `${Math.round(sec)} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 172_800) return `${(sec / 3600).toFixed(1)} h`;
  return `${Math.round(sec / 86_400)} d`;
}

/** Badge tone for a percentage against a warning threshold. */
export const pctTone = (n: number | null | undefined, warn: number) =>
  n == null ? 'neutral' : n >= warn ? 'danger' : n >= warn * 0.8 ? 'warn' : 'ok';
