/** TanStack Query hooks. Query keys start with the entity's collection name so live.ts can invalidate them. */
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type {
  ChannelChange,
  WifiSettings,
  WifiView,
  AuditEvent,
  Device,
  DeviceDetail,
  DisplaySettings,
  Floor,
  ImpactReport,
  MeResponse,
  ShareMe,
  OverviewStats,
  Rack,
  Room,
  SavedView,
  SearchHit,
  Service,
  ServiceDep,
  Site,
  User,
  EffectiveAccess,
  Faceplate,
  IpRow,
  Ipv6Readiness,
  LintReport,
  MapGraph,
  MapLayout,
  MapView,
  PolicyMatrix,
  SubnetDetail,
  SubnetSummary,
  VlanSummary,
  BuildListItem,
  BuildReport,
  CatalogListItem,
  CatalogPackRow,
  CatalogPrice,
  Attachment,
  ProjectDetail,
  ProjectListItem,
  UserDirectoryEntry,
  Link,
  CablingSettings,
  FloorPlan,
  Takeoff,
  CableRow,
  LifecycleRow,
  PatchMap,
  PowerSettings,
  PowerSummary,
  RackElevation,
  SpareView,
  AccessPathsView,
  CertificateView,
  ComplianceReport,
  DeviceSecurity,
  ExposureReport,
  FirmwareRow,
  MacSightingView,
  SecuritySettings,
  SecuritySummary,
  BranchDiff,
  BranchView,
  MigrationStep,
  TemplateView,
} from '@homenet/shared';
import { shareToken } from './share';
import { api } from './api';
import { inHomeAssistant } from './base';

export const qk = {
  branches: (siteId: string) => ['branches', siteId] as const,
  // Not under 'branches': a closed branch's diff must not be refetched when the list changes.
  branchDiff: (id: string) => ['branch-diff', id] as const,
  migration: (id: string) => ['branch-plan', id] as const,
  timeline: (siteId: string) => ['branches', 'timeline', siteId] as const,
  templates: ['templates'] as const,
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
  // Phase 2 (network). The first element matches live.ts so remote edits refresh these.
  vlans: (siteId: string) => ['vlans', siteId] as const,
  subnets: (siteId: string) => ['subnets', siteId] as const,
  subnet: (id: string) => ['subnet', id] as const,
  ips: (siteId: string) => ['ips', siteId] as const,
  policy: (siteId: string) => ['policy', siteId] as const,
  access: (siteId: string) => ['access', siteId] as const,
  deviceAccess: (deviceId: string) => ['access', 'device', deviceId] as const,
  faceplate: (deviceId: string) => ['faceplate', deviceId] as const,
  ipv6: (siteId: string) => ['ipv6', siteId] as const,
  lint: (siteId: string, all = false) => ['lint', siteId, all] as const,
  // Phase 3 (map)
  map: (siteId: string, view: MapView) => ['map', siteId, view] as const,
  mapLayout: (siteId: string, view: MapView) => ['map-layout', siteId, view] as const,
  // Phase 4 (catalog & part picker)
  catalog: (q: object) => ['catalog', 'items', q] as const,
  catalogItem: (id: string) => ['catalog', 'item', id] as const,
  prices: (itemId: string) => ['catalog', 'prices', itemId] as const,
  packs: ['catalog', 'packs'] as const,
  builds: (siteId: string) => ['builds', siteId] as const,
  buildReport: (id: string) => ['build-report', id] as const,
  // Phase 5 (projects)
  projects: (siteId: string) => ['projects', siteId] as const,
  projectSpend: (siteId: string) => ['projects', 'spend', siteId] as const,
  project: (id: string) => ['project', id] as const,
  attachments: (ownerType: string, ownerId: string) => ['attachments', ownerType, ownerId] as const,
  userDirectory: ['users', 'directory'] as const,
  links: (siteId: string) => ['links', siteId] as const,
  // Phase 6 (floor planner). Everything sits under 'floorplan' so one live key refreshes it all.
  floorplan: (siteId: string) => ['floorplan', siteId] as const,
  takeoff: (q: object) => ['floorplan', 'takeoff', q] as const,
  cabling: ['floorplan', 'cabling'] as const,
  // Phase 7 (racks, cabling, power, spares, lifecycle). All under 'ops' so one live key refreshes them.
  elevation: (rackId: string) => ['ops', 'elevation', rackId] as const,
  patchMap: (deviceId: string) => ['ops', 'patch-map', deviceId] as const,
  cableTable: (siteId: string) => ['ops', 'cables', siteId] as const,
  power: (siteId: string) => ['ops', 'power', siteId] as const,
  powerSettings: ['ops', 'power-settings'] as const,
  spares: (siteId: string) => ['ops', 'spares', siteId] as const,
  lifecycle: (siteId: string) => ['ops', 'lifecycle', siteId] as const,
  // Phase 8 (Wi-Fi). All under 'wifi'.
  wifi: (siteId: string) => ['wifi', siteId] as const,
  wifiPlan: (siteId: string, band: string) => ['wifi', 'plan', siteId, band] as const,
  wifiSettings: ['wifi', 'settings'] as const,
  // Phase 9 (security). All under 'security'.
  exposures: (siteId: string) => ['security', 'exposures', siteId] as const,
  accessPaths: (q: object) => ['security', 'access-paths', q] as const,
  securitySummary: (siteId: string) => ['security', 'summary', siteId] as const,
  deviceSecurity: (id: string) => ['security', 'device', id] as const,
  certificates: (siteId: string) => ['security', 'certificates', siteId] as const,
  firmware: (siteId: string) => ['security', 'firmware', siteId] as const,
  compliance: (siteId: string) => ['security', 'compliance', siteId] as const,
  macs: (siteId: string) => ['security', 'macs', siteId] as const,
  securitySettings: ['security', 'settings'] as const,
};

/** What a security write should refresh in this tab (scores feed the Overview; findings feed alerts). */
export const SECURITY_KEYS = [['security'], ['lint'], ['alerts'], ['overview'], ['device'], ['devices']];

/** What a Wi-Fi write (SSID, radio, settings, channel plan) should refresh in this tab. */
export const WIFI_KEYS = [['wifi'], ['lint'], ['device']];

/** What a rack, cabling, power, spares or lifecycle write should refresh in this tab. */
export const OPS_KEYS = [['ops'], ['device'], ['devices'], ['links'], ['lint'], ['floorplan'], ['racks']];

/** What a floor plan write should refresh in this tab (lengths feed links, lint and device pages). */
export const FLOORPLAN_KEYS = [
  ['floorplan'],
  ['wifi'],
  ['links'],
  ['device'],
  ['devices'],
  ['rooms'],
  ['racks'],
  ['lint'],
];

/** What a project, BOM, task, journal or attachment write should refresh in this tab. */
export const PROJECT_KEYS = [['projects'], ['project'], ['attachments'], ['build-report'], ['insurance']];

/** What a catalog or build write should refresh in this tab. */
export const BUILD_KEYS = [['catalog'], ['builds'], ['build-report']];

/** Every network key prefix: what a network write should refresh in this tab. */
export const NET_KEYS = [
  ['vlans'],
  ['subnets'],
  ['subnet'],
  ['ips'],
  ['policy'],
  ['access'],
  ['faceplate'],
  ['ipv6'],
  ['device'],
  ['lint'],
  ['map'],
];

/** The signed-in user; in share mode, a read-only stand-in plus what the share link covers. */
export type AppMe = MeResponse & { share?: ShareMe };
async function fetchMe(): Promise<AppMe> {
  if (!shareToken()) return api.get<MeResponse>('/auth/me');
  const share = await api.get<ShareMe>('/share/me');
  return {
    user: {
      id: 'share',
      username: share.name,
      displayName: share.name,
      role: 'viewer',
      disabled: false,
      createdAt: '',
    },
    authDisabled: false,
    needsSetup: false,
    share,
  };
}
export const useMe = () => useQuery({ queryKey: qk.me, queryFn: fetchMe, staleTime: 60_000, retry: false });
/**
 * How phones, agents, kiosks and share links reach this server directly. In Home Assistant's sidebar
 * the page's origin is Home Assistant's, so it's PUBLIC_URL, else a guess at the add-on's own port.
 */
export function usePublicOrigin(): string {
  const me = useMe();
  if (me.data?.publicUrl) return me.data.publicUrl;
  return inHomeAssistant ? `http://${location.hostname}:8080` : location.origin;
}
export const useDisplay = (enabled = true) =>
  useQuery({
    queryKey: qk.display,
    queryFn: () => api.get<DisplaySettings>('/settings/display'),
    staleTime: Infinity,
    enabled,
  });
export const useSites = (enabled = true) =>
  useQuery({ queryKey: qk.sites, queryFn: () => api.get<Site[]>('/sites'), enabled });

export const siteQuery = <T>(key: QueryKey, path: string, siteId: string | undefined) =>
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
export interface AlertRow {
  id: string;
  severity: string;
  source: string;
  entityType: string | null;
  entityId: string | null;
  message: string;
  status: 'open' | 'acknowledged' | 'resolved';
  createdAt: string;
}
/** Open and acknowledged (not yet resolved) alerts. */
export const useAlerts = (siteId?: string) =>
  useQuery({
    queryKey: qk.alerts(siteId ?? ''),
    queryFn: () => api.get<AlertRow[]>('/alerts', { siteId, status: 'active' }),
    enabled: !!siteId,
  });

export const useVlans = (siteId?: string) =>
  useQuery(siteQuery<VlanSummary[]>(qk.vlans(siteId ?? ''), '/vlans/summary', siteId));
export const useSubnets = (siteId?: string) =>
  useQuery(siteQuery<SubnetSummary[]>(qk.subnets(siteId ?? ''), '/subnets/summary', siteId));
export const useSubnetDetail = (id?: string) =>
  useQuery({
    queryKey: qk.subnet(id ?? ''),
    queryFn: () => api.get<SubnetDetail>(`/subnets/${id}/detail`),
    enabled: !!id,
  });
export const useIps = (siteId?: string) => useQuery(siteQuery<IpRow[]>(qk.ips(siteId ?? ''), '/ips', siteId));
export const usePolicy = (siteId?: string) =>
  useQuery(siteQuery<PolicyMatrix>(qk.policy(siteId ?? ''), '/policy', siteId));
export const useAccessList = (siteId?: string, enabled = true) =>
  useQuery({
    ...siteQuery<EffectiveAccess[]>(qk.access(siteId ?? ''), '/access', siteId),
    enabled: !!siteId && enabled,
  });
export const useDeviceAccess = (deviceId: string) =>
  useQuery({
    queryKey: qk.deviceAccess(deviceId),
    queryFn: () => api.get<EffectiveAccess>(`/devices/${deviceId}/access`),
  });
export const useFaceplate = (deviceId?: string) =>
  useQuery({
    queryKey: qk.faceplate(deviceId ?? ''),
    queryFn: () => api.get<Faceplate>(`/devices/${deviceId}/faceplate`),
    enabled: !!deviceId,
  });
export const useIpv6 = (siteId?: string, enabled = true) =>
  useQuery({
    ...siteQuery<Ipv6Readiness>(qk.ipv6(siteId ?? ''), '/ipv6-readiness', siteId),
    enabled: !!siteId && enabled,
  });
export const useLint = (siteId?: string, includeSuppressed = false) =>
  useQuery({
    queryKey: qk.lint(siteId ?? '', includeSuppressed),
    queryFn: () =>
      api.get<LintReport>('/lint', { siteId, includeSuppressed: includeSuppressed ? 'true' : undefined }),
    enabled: !!siteId,
  });

export const useMapGraph = (siteId: string | undefined, view: MapView) =>
  useQuery({
    queryKey: qk.map(siteId ?? '', view),
    queryFn: () => api.get<MapGraph>('/map', { siteId, view }),
    enabled: !!siteId,
    placeholderData: (prev) => (prev?.view === view && prev.siteId === siteId ? prev : undefined),
  });
export const useMapLayout = (siteId: string | undefined, view: MapView) =>
  useQuery({
    queryKey: qk.mapLayout(siteId ?? '', view),
    queryFn: () => api.get<MapLayout>('/map/layout', { siteId, view }),
    enabled: !!siteId,
    staleTime: Infinity,
  });

export interface CatalogFilter {
  category?: string;
  q?: string;
  packId?: string;
  ids?: string;
}
export const useCatalog = (f: CatalogFilter, enabled = true) =>
  useQuery({
    queryKey: qk.catalog(f),
    queryFn: () => api.get<CatalogListItem[]>('/catalog/items', { ...f }),
    enabled,
    placeholderData: (prev) => prev,
  });
export const useCatalogItem = (id?: string) =>
  useQuery({
    queryKey: qk.catalogItem(id ?? ''),
    queryFn: () =>
      api.get<
        CatalogListItem & {
          usedInBuilds: Array<{ id: string; name: string }>;
          devices: Array<{ id: string; name: string }>;
        }
      >(`/catalog/items/${id}`),
    enabled: !!id,
  });
export const usePrices = (itemId?: string) =>
  useQuery({
    queryKey: qk.prices(itemId ?? ''),
    queryFn: () => api.get<CatalogPrice[]>('/catalog/prices', { itemId }),
    enabled: !!itemId,
  });
export const usePacks = () =>
  useQuery({
    queryKey: qk.packs,
    queryFn: () => api.get<{ packs: CatalogPackRow[]; localItems: number }>('/catalog/packs'),
  });
export const useBuilds = (siteId?: string) =>
  useQuery(siteQuery<BuildListItem[]>(qk.builds(siteId ?? ''), '/builds', siteId));
export const useBuildReport = (id?: string) =>
  useQuery({
    queryKey: qk.buildReport(id ?? ''),
    queryFn: () => api.get<BuildReport>(`/builds/${id}/report`),
    enabled: !!id,
    placeholderData: (prev) => (prev?.build.id === id ? prev : undefined),
  });

export const useProjects = (siteId?: string) =>
  useQuery(siteQuery<ProjectListItem[]>(qk.projects(siteId ?? ''), '/projects', siteId));
export const useProjectSpend = (siteId?: string) =>
  useQuery(
    siteQuery<Array<{ year: number; actualCents: number }>>(
      qk.projectSpend(siteId ?? ''),
      '/projects/spend',
      siteId,
    ),
  );
export const useProject = (id?: string) =>
  useQuery({
    queryKey: qk.project(id ?? ''),
    queryFn: () => api.get<ProjectDetail>(`/projects/${id}`),
    enabled: !!id,
    placeholderData: (prev) => (prev?.project.id === id ? prev : undefined),
  });
export const useAttachments = (ownerType: string, ownerId?: string) =>
  useQuery({
    queryKey: qk.attachments(ownerType, ownerId ?? ''),
    queryFn: () => api.get<Attachment[]>('/attachments', { ownerType, ownerId }),
    enabled: !!ownerId,
  });
export const useLinks = (siteId?: string) =>
  useQuery(siteQuery<Link[]>(qk.links(siteId ?? ''), '/links', siteId));
export const useFloorPlan = (siteId?: string) =>
  useQuery({
    ...siteQuery<FloorPlan>(qk.floorplan(siteId ?? ''), '/floorplan', siteId),
    placeholderData: (prev) => prev,
  });
export const useTakeoff = (q: { siteId?: string; floorId?: string; includeInstalled?: boolean }) =>
  useQuery({
    queryKey: qk.takeoff(q),
    queryFn: () =>
      api.get<Takeoff>('/floorplan/takeoff', {
        siteId: q.siteId,
        floorId: q.floorId,
        includeInstalled: q.includeInstalled ? 'true' : undefined,
      }),
    enabled: !!q.siteId,
    placeholderData: (prev) => prev,
  });
export const useCablingSettings = () =>
  useQuery({ queryKey: qk.cabling, queryFn: () => api.get<CablingSettings>('/settings/cabling') });
export const elevationQuery = (rackId: string) =>
  ({
    queryKey: qk.elevation(rackId),
    queryFn: () => api.get<RackElevation>(`/racks/${rackId}/elevation`),
  }) as const;
export const patchMapQuery = (deviceId: string) =>
  ({
    queryKey: qk.patchMap(deviceId),
    queryFn: () => api.get<PatchMap>(`/patch-panels/${deviceId}/map`),
  }) as const;
export const useRackElevation = (rackId?: string) =>
  useQuery({
    ...elevationQuery(rackId ?? ''),
    enabled: !!rackId,
    placeholderData: (prev) => (prev?.rack.id === rackId ? prev : undefined),
  });
export const usePatchMap = (deviceId?: string) =>
  useQuery({
    ...patchMapQuery(deviceId ?? ''),
    enabled: !!deviceId,
  });
export const useCableTable = (siteId?: string) =>
  useQuery(siteQuery<CableRow[]>(qk.cableTable(siteId ?? ''), '/cabling', siteId));
export const usePower = (siteId?: string) =>
  useQuery({
    ...siteQuery<PowerSummary>(qk.power(siteId ?? ''), '/power', siteId),
    placeholderData: (p) => p,
  });
export const usePowerSettings = () =>
  useQuery({ queryKey: qk.powerSettings, queryFn: () => api.get<PowerSettings>('/settings/power') });
export const useSpares = (siteId?: string) =>
  useQuery(siteQuery<SpareView[]>(qk.spares(siteId ?? ''), '/spares/view', siteId));
export const useLifecycle = (siteId?: string) =>
  useQuery(siteQuery<LifecycleRow[]>(qk.lifecycle(siteId ?? ''), '/lifecycle', siteId));
export const useUserDirectory = () =>
  useQuery({
    queryKey: qk.userDirectory,
    queryFn: () => api.get<UserDirectoryEntry[]>('/users/directory'),
    staleTime: 60_000,
  });

export const deviceQuery = (id: string) =>
  ({
    queryKey: qk.device(id),
    queryFn: () => api.get<DeviceDetail>(`/devices/${id}`),
    enabled: !!id,
  }) as const;
export const useDevice = (id: string) => useQuery(deviceQuery(id));

export const useAudit = (q: { siteId?: string; entityType?: string; entityId?: string; limit?: number }) =>
  useQuery({ queryKey: qk.audit(q), queryFn: () => api.get<AuditEvent[]>('/audit', q) });

export const useUsers = (enabled: boolean) =>
  useQuery({ queryKey: qk.users, queryFn: () => api.get<User[]>('/users'), enabled });

export const useViews = (page: string, enabled = true) =>
  useQuery({ queryKey: qk.views(page), queryFn: () => api.get<SavedView[]>('/views', { page }), enabled });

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

export const useWifi = (siteId?: string) =>
  useQuery({ ...siteQuery<WifiView>(qk.wifi(siteId ?? ''), '/wifi', siteId), placeholderData: (p) => p });
export const useWifiSettings = () =>
  useQuery({ queryKey: qk.wifiSettings, queryFn: () => api.get<WifiSettings>('/settings/wifi') });
export const useChannelPlan = (siteId: string | undefined, band: string, enabled: boolean) =>
  useQuery({
    queryKey: qk.wifiPlan(siteId ?? '', band),
    queryFn: () => api.get<ChannelChange[]>(`/wifi/channel-plan?siteId=${siteId}&band=${band}`),
    enabled: enabled && !!siteId,
  });

export const useExposures = (siteId?: string) =>
  useQuery(siteQuery<ExposureReport>(qk.exposures(siteId ?? ''), '/security/exposures', siteId));
export const useAccessPaths = (deviceId: string | undefined, port?: number, protocol = 'tcp') =>
  useQuery({
    queryKey: qk.accessPaths({ deviceId, port, protocol }),
    queryFn: () =>
      api.get<AccessPathsView>('/security/access-paths', {
        deviceId,
        ...(port ? { port, protocol } : {}),
      }),
    enabled: !!deviceId,
    placeholderData: (p) => p,
  });
export const useSecuritySummary = (siteId?: string) =>
  useQuery(siteQuery<SecuritySummary>(qk.securitySummary(siteId ?? ''), '/security/summary', siteId));
export const useDeviceSecurity = (deviceId?: string) =>
  useQuery({
    queryKey: qk.deviceSecurity(deviceId ?? ''),
    queryFn: () => api.get<DeviceSecurity>(`/security/devices/${deviceId}`),
    enabled: !!deviceId,
  });
export const useCertificates = (siteId?: string) =>
  useQuery(siteQuery<CertificateView[]>(qk.certificates(siteId ?? ''), '/security/certificates', siteId));
export const useFirmware = (siteId?: string) =>
  useQuery(siteQuery<FirmwareRow[]>(qk.firmware(siteId ?? ''), '/security/firmware', siteId));
export const useCompliance = (siteId?: string) =>
  useQuery(siteQuery<ComplianceReport>(qk.compliance(siteId ?? ''), '/security/compliance', siteId));
export const useMacs = (siteId?: string) =>
  useQuery(siteQuery<MacSightingView[]>(qk.macs(siteId ?? ''), '/security/macs', siteId));
export const useSecuritySettings = () =>
  useQuery({ queryKey: qk.securitySettings, queryFn: () => api.get<SecuritySettings>('/settings/security') });

// ---- branches, timeline, templates (Phase 10) ----
export const useBranches = (siteId?: string) =>
  useQuery({
    queryKey: qk.branches(siteId ?? ''),
    queryFn: () => api.get<BranchView[]>('/branches', { siteId }),
    enabled: !!siteId,
  });
export const useBranchDiff = (id?: string) =>
  useQuery({
    queryKey: qk.branchDiff(id ?? ''),
    queryFn: () => api.get<BranchDiff>(`/branches/${id}/diff`),
    enabled: !!id,
  });
export const useMigration = (id?: string) =>
  useQuery({
    queryKey: qk.migration(id ?? ''),
    queryFn: () => api.get<MigrationStep[]>(`/branches/${id}/migration`),
    enabled: !!id,
  });
export const useTimeline = (siteId?: string) =>
  useQuery({
    queryKey: qk.timeline(siteId ?? ''),
    queryFn: () =>
      api.get<{ first: string | null; days: Array<{ day: string; n: number }> }>('/timeline', { siteId }),
    enabled: !!siteId,
  });
export const useTemplates = () =>
  useQuery({ queryKey: qk.templates, queryFn: () => api.get<TemplateView[]>('/templates') });

/** A branch write changes what every page shows on it, so refresh the lot. */
export const BRANCH_KEYS: QueryKey[] = [['branches'], ['projects'], ['project']];
