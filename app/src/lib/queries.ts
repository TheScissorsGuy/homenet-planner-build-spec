/** TanStack Query hooks. Query keys start with the entity's collection name so live.ts can invalidate them. */
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type {
  AuditEvent,
  Device,
  DeviceDetail,
  DisplaySettings,
  Floor,
  ImpactReport,
  MeResponse,
  OverviewStats,
  Rack,
  Room,
  SavedView,
  SearchHit,
  Service,
  ServiceDep,
  Site,
  User,
} from '@homenet/shared';
import { api } from './api';

export const qk = {
  me: ['me'] as const,
  display: ['display'] as const,
  sites: ['sites'] as const,
  floors: (siteId: string) => ['floors', siteId] as const,
  rooms: (siteId: string) => ['rooms', siteId] as const,
  racks: (siteId: string) => ['racks', siteId] as const,
  devices: (siteId: string) => ['devices', siteId] as const,
  device: (id: string) => ['device', id] as const,
  services: (siteId: string) => ['services', siteId] as const,
  serviceDeps: (siteId: string) => ['service-deps', siteId] as const,
  overview: (siteId: string) => ['overview', siteId] as const,
  audit: (q: object) => ['audit', q] as const,
  users: ['users'] as const,
  views: (page: string) => ['views', page] as const,
  alerts: (siteId: string) => ['alerts', siteId] as const,
};

export const useMe = () =>
  useQuery({ queryKey: qk.me, queryFn: () => api.get<MeResponse>('/auth/me'), staleTime: 60_000 });
export const useDisplay = (enabled = true) =>
  useQuery({
    queryKey: qk.display,
    queryFn: () => api.get<DisplaySettings>('/settings/display'),
    staleTime: Infinity,
    enabled,
  });
export const useSites = (enabled = true) =>
  useQuery({ queryKey: qk.sites, queryFn: () => api.get<Site[]>('/sites'), enabled });

const siteQuery = <T>(key: QueryKey, path: string, siteId: string | undefined) =>
  ({ queryKey: key, queryFn: () => api.get<T>(path, { siteId }), enabled: !!siteId }) as const;

export const useFloors = (siteId?: string) =>
  useQuery(siteQuery<Floor[]>(qk.floors(siteId ?? ''), '/floors', siteId));
export const useRooms = (siteId?: string) =>
  useQuery(siteQuery<Room[]>(qk.rooms(siteId ?? ''), '/rooms', siteId));
export const useRacks = (siteId?: string) =>
  useQuery(siteQuery<Rack[]>(qk.racks(siteId ?? ''), '/racks', siteId));
export const useDevices = (siteId?: string) =>
  useQuery(siteQuery<Device[]>(qk.devices(siteId ?? ''), '/devices', siteId));
export const useServices = (siteId?: string) =>
  useQuery(siteQuery<Service[]>(qk.services(siteId ?? ''), '/services', siteId));
export const useServiceDeps = (siteId?: string) =>
  useQuery(siteQuery<ServiceDep[]>(qk.serviceDeps(siteId ?? ''), '/service-deps', siteId));
export const useOverview = (siteId?: string) =>
  useQuery(siteQuery<OverviewStats>(qk.overview(siteId ?? ''), '/overview', siteId));
export const useAlerts = (siteId?: string) =>
  useQuery(
    siteQuery<Array<{ id: string; message: string; severity: string }>>(
      qk.alerts(siteId ?? ''),
      '/alerts',
      siteId,
    ),
  );

export const useDevice = (id: string) =>
  useQuery({ queryKey: qk.device(id), queryFn: () => api.get<DeviceDetail>(`/devices/${id}`) });

export const useAudit = (q: { siteId?: string; entityType?: string; entityId?: string; limit?: number }) =>
  useQuery({ queryKey: qk.audit(q), queryFn: () => api.get<AuditEvent[]>('/audit', q) });

export const useUsers = (enabled: boolean) =>
  useQuery({ queryKey: qk.users, queryFn: () => api.get<User[]>('/users'), enabled });

export const useViews = (page: string) =>
  useQuery({ queryKey: qk.views(page), queryFn: () => api.get<SavedView[]>('/views', { page }) });

export const useImpact = (
  deviceId: string,
  q: { action: 'move' | 'decommission'; roomId?: string; rackId?: string; rackU?: number },
  enabled = true,
) =>
  useQuery({
    queryKey: ['device', deviceId, 'impact', q],
    queryFn: () => api.get<ImpactReport>(`/devices/${deviceId}/impact`, q),
    enabled,
  });

export const searchApi = (siteId: string, q: string) =>
  api.get<SearchHit[]>('/search', { siteId, q, limit: 12 });

/** Mutation helper that invalidates the given key prefixes on success. */
export function useApiMutation<TVars, TResult = unknown>(
  fn: (vars: TVars) => Promise<TResult>,
  invalidate: QueryKey[] = [],
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all(invalidate.map((key) => qc.invalidateQueries({ queryKey: key })));
    },
  });
}
