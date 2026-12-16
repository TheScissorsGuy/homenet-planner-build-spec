/**
 * Live updates: one WebSocket to /ws. Each committed change from any user/tab arrives as
 * {entityType, entityId, op}; we invalidate the matching query keys so views refresh in place.
 * The lint engine re-runs after each change and sends a `lint` event when its report is ready.
 */
import type { QueryClient } from '@tanstack/react-query';
import type { LiveEvent } from '@homenet/shared';

const NET = ['vlans', 'subnets', 'subnet', 'ips', 'policy', 'access', 'faceplate', 'ipv6', 'map'];
// Build reports read racks, VLANs and (for upgrade builds) owned devices, so those refresh them too.
const BUILD = ['builds', 'build-report'];
// Cable lengths depend on floors, rooms, racks and device positions, so those refresh the plan.
const PLAN = 'floorplan';
const KEYS_BY_ENTITY: Record<string, string[]> = {
  site: ['sites'],
  floor: ['floors', 'map', PLAN],
  room: ['rooms', 'map', PLAN],
  rack: ['racks', 'device', 'map', 'build-report', PLAN],
  device: ['devices', 'device', 'services', ...NET, 'build-report', PLAN],
  interface: ['device', ...NET, 'build-report', PLAN],
  link: ['device', 'links', ...NET, PLAN],
  ip_assignment: ['device', ...NET],
  outlet: ['device', PLAN],
  iot_details: ['device', 'access', 'map', 'build-report', PLAN],
  service: ['services', 'device'],
  service_dep: ['service-deps', 'device'],
  vlan: [...NET, 'build-report'],
  subnet: NET,
  dhcp_range: NET,
  firewall_policy: ['policy', 'access', 'map'],
  policy_exception: ['policy', 'access', 'map'],
  access_profile: ['access', 'policy'],
  schedule: ['policy', 'access'],
  user: ['users'],
  saved_view: ['views'],
  catalog_item: ['catalog', ...BUILD, PLAN],
  catalog_price: ['catalog', ...BUILD],
  catalog_pack: ['catalog'],
  build: [...BUILD, 'project'],
  build_item: BUILD,
  project: ['projects', 'project'],
  bom_line: ['projects', 'project', 'build-report'],
  project_task: ['projects', 'project'],
  task_dep: ['project'],
  project_build: ['project'],
  journal_entry: ['project'],
  attachment: ['project', 'attachments'],
  spare: ['project'],
  wall: [PLAN],
  opening: [PLAN],
  riser: [PLAN],
  plan_path: [PLAN],
  conduit: [PLAN],
  cable_route: [PLAN, 'links', 'device'],
};
const ALWAYS = ['audit', 'overview'];

export function connectLive(qc: QueryClient, onStatus?: (up: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let retry = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      retry = 0;
      onStatus?.(true);
    };
    ws.onmessage = (msg) => {
      let events: LiveEvent[];
      try {
        events = JSON.parse(String(msg.data));
      } catch {
        return;
      }
      const keys = new Set(ALWAYS);
      for (const e of events) {
        if (e.type === 'lint') keys.add('lint');
        else for (const k of KEYS_BY_ENTITY[e.entityType] ?? []) keys.add(k);
      }
      for (const k of keys) void qc.invalidateQueries({ queryKey: [k] });
    };
    ws.onclose = () => {
      onStatus?.(false);
      if (stopped) return;
      retry = Math.min(retry + 1, 6);
      timer = setTimeout(open, 500 * 2 ** retry); // backoff up to ~32 s
    };
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    ws?.close();
  };
}
