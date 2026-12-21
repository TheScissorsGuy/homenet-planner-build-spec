/**
 * Queries for integrations (Phase 16) and the blast radius. Keys start with `integrations` or
 * `blast`, which live.ts maps from the `integration` entity, so syncs elsewhere refresh views.
 */
import { useQuery } from '@tanstack/react-query';
import type {
  BlastResult,
  DeviceIntegrationFacts,
  DeviceMatch,
  DriftItem,
  IntegrationData,
  IntegrationDef,
  IntegrationTransport,
  MeshLinkHistory,
  Proposal,
} from '@homenet/shared';
import { api } from './api';

export interface IntegrationKindInfo {
  kind: string;
  label: string;
  description: string;
  requests: IntegrationDef['requests'];
  features: IntegrationDef['features'];
  transports: IntegrationTransport[];
  defaultTransport: IntegrationTransport | null;
  defaultPort: number;
  credential: IntegrationDef['credential'];
  credentialHint: string;
  everyMin: number;
  options: IntegrationDef['options'];
  extension: { id: string; name: string } | null;
  fetchable: boolean;
}

export interface IntegrationView {
  id: string;
  siteId: string;
  kind: string;
  name: string;
  deviceId: string | null;
  agentId: string | null;
  transport: string;
  host: string;
  port: number;
  credentialRef: string;
  options: Record<string, string>;
  everyMin: number;
  enabled: boolean;
  fingerprint: string | null;
  ignored: string[];
  notes: string | null;
  label: string;
  known: boolean;
  fetchable: boolean;
  deviceName: string | null;
  agentName: string | null;
  agentOnline: boolean;
  state: {
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastStatus: string | null;
    lastError: string | null;
    dataAt: string | null;
    dataSource: string | null;
  } | null;
  summary: {
    devices: number;
    services: number;
    clients: number;
    networks: number;
    proposals: number;
    drift: number;
  } | null;
}

export interface IntegrationDetail {
  integration: IntegrationView;
  data: IntegrationData | null;
  matches: Record<string, DeviceMatch>;
  proposals: Array<Proposal & { ignored: boolean }>;
  drift: DriftItem[];
}

export interface ApplyResult {
  applied: Array<{ id: string; title: string; entityType: string; entityId: string }>;
  skipped: Array<{ id: string; title: string; reason: string }>;
}

/** What a write here should refresh (applying proposals changes the plan too). */
export const INTEGRATION_KEYS = [['integrations'], ['blast']];

export const useIntegrationKinds = () =>
  useQuery({
    queryKey: ['integrations', 'kinds'],
    queryFn: () => api.get<IntegrationKindInfo[]>('/integrations/kinds'),
    staleTime: 60_000,
  });

export const useIntegrations = (siteId?: string) =>
  useQuery({
    queryKey: ['integrations', 'list', siteId ?? ''],
    queryFn: () => api.get<IntegrationView[]>('/integrations', { siteId }),
    enabled: !!siteId,
    // A sync finishes on the agent's next poll; refresh while one is waiting.
    refetchInterval: (q) => (q.state.data?.some((t) => t.state?.lastStatus === 'pending') ? 3_000 : false),
  });

export const useIntegration = (id?: string) =>
  useQuery({
    queryKey: ['integrations', 'detail', id ?? ''],
    queryFn: () => api.get<IntegrationDetail>(`/integrations/${id}`),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data?.integration.state?.lastStatus === 'pending' ? 3_000 : false),
  });

export const useDeviceFacts = (deviceId?: string) =>
  useQuery({
    queryKey: ['integrations', 'facts', deviceId ?? ''],
    queryFn: () => api.get<DeviceIntegrationFacts[]>(`/integrations/devices/${deviceId}/facts`),
    enabled: !!deviceId,
  });

/** A device's radio links with their recent quality (link history). */
export const useMeshHistory = (deviceId?: string, days = 7) =>
  useQuery({
    queryKey: ['integrations', 'mesh-history', deviceId ?? '', days],
    queryFn: () => api.get<MeshLinkHistory[]>(`/integrations/devices/${deviceId}/mesh-history?days=${days}`),
    enabled: !!deviceId,
  });

export const useBlastRadius = (deviceId?: string | null) =>
  useQuery({
    queryKey: ['blast', deviceId ?? ''],
    queryFn: () => api.get<BlastResult>(`/devices/${deviceId}/blast-radius`),
    enabled: !!deviceId,
  });
