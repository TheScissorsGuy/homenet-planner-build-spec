/**
 * Live updates: one WebSocket to /ws. Each committed change from any user/tab arrives as
 * {entityType, entityId, op}; we invalidate the matching query keys so views refresh in place.
 * The lint engine re-runs after each change and sends a `lint` event when its report is ready.
 */
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { MAIN_BRANCH, type LiveEvent } from '@homenet/shared';
import { planContext } from './api';
import { BASE_PATH } from './base';

// Core Services reads devices, services, subnets, addresses, policy and power (UPS outlets).
const CORE = 'core-services';
const NET = ['vlans', 'subnets', 'subnet', 'ips', 'policy', 'access', 'faceplate', 'ipv6', 'map', CORE];
// Build reports read racks, VLANs and (for upgrade builds) owned devices, so those refresh them too.
const BUILD = ['builds', 'build-report'];
// Cable lengths depend on floors, rooms, racks and device positions, so those refresh the plan.
const PLAN = 'floorplan';
// Rack elevations, the cable table, power, spares and lifecycle all read devices, ports and links.
const OPS = 'ops';
// The Wi-Fi view simulates from floors, rooms, walls, AP positions, uplink VLANs, SSIDs and radios.
const WIFI = 'wifi';
// Security scores read devices, VLANs, policy, services, exposures, certificates and firmware.
const SEC = 'security';
const KEYS_BY_ENTITY: Record<string, string[]> = {
  site: ['sites', CORE],
  floor: ['floors', 'map', PLAN, WIFI],
  room: ['rooms', 'map', PLAN, WIFI],
  rack: ['racks', 'device', 'map', 'build-report', PLAN, OPS],
  device: ['devices', 'device', 'services', ...NET, 'build-report', PLAN, OPS, WIFI, SEC, 'bible', 'journal'],
  interface: ['device', ...NET, 'build-report', PLAN, OPS, WIFI, SEC],
  link: ['device', 'links', ...NET, PLAN, OPS],
  ip_assignment: ['device', ...NET, OPS],
  outlet: ['device', PLAN, OPS, CORE],
  iot_details: ['device', 'access', 'map', 'build-report', PLAN, SEC],
  service: ['services', 'device', SEC, CORE],
  service_dep: ['service-deps', 'device', CORE],
  vlan: [...NET, 'build-report', OPS, WIFI, SEC],
  subnet: [...NET, OPS],
  dhcp_range: NET,
  firewall_policy: ['policy', 'access', 'map', SEC, CORE],
  policy_exception: ['policy', 'access', 'map', SEC, CORE],
  access_profile: ['access', 'policy'],
  schedule: ['policy', 'access'],
  user: ['users'],
  saved_view: ['views'],
  catalog_item: ['catalog', ...BUILD, PLAN, OPS, WIFI],
  catalog_price: ['catalog', ...BUILD],
  catalog_pack: ['catalog'],
  build: [...BUILD, 'project'],
  build_item: BUILD,
  project: ['projects', 'project', OPS],
  bom_line: ['projects', 'project', 'build-report', OPS],
  project_task: ['projects', 'project'],
  task_dep: ['project'],
  project_build: ['project'],
  journal_entry: ['project', 'journal'],
  wiki_page: ['wiki', 'bible'],
  contact: ['contacts', 'bible', 'lint'],
  attachment: ['project', 'attachments'],
  spare: ['project', OPS],
  rack_item: [OPS, 'racks'],
  ups: [OPS, CORE],
  pdu: [OPS],
  wall: [PLAN, WIFI],
  opening: [PLAN, WIFI],
  riser: [PLAN],
  plan_path: [PLAN],
  conduit: [PLAN],
  cable_route: [PLAN, 'links', 'device'],
  ssid: [WIFI, 'bible'],
  wifi_radio: [WIFI, 'device'],
  wifi_reading: [WIFI],
  exposure: [SEC, 'lint'],
  certificate: [SEC],
  firmware_record: [SEC, 'device'],
  hardening_check: [SEC],
  compliance_control: [SEC],
  mac_sighting: [SEC],
  alert: ['alerts'],
  plan_branch: ['branches', 'project', 'projects'],
  template: ['templates'],
  extension: ['extensions', 'lint'],
  // Agents report the real network, outside any plan branch.
  agent: ['agents', 'monitor', 'device'],
  agent_report: ['agents', 'monitor'],
  agent_job: ['agent-jobs', 'monitor'],
  // Operations (Phase 15): on main only, like agents.
  discovered_host: ['discovery'],
  config_target: ['config-targets', 'backups'],
  config_version: ['config-targets', 'backups', 'alerts'],
  incident: ['incidents'],
  maintenance_window: ['maintenance', 'config-targets'],
  backup_plan: ['backup-plans', 'backups'],
  playbook_run: ['playbook'],
  // Integrations (Phase 16): on main; their facts show on device pages and the blast radius.
  integration: ['integrations', 'device', 'blast'],
};
const ALWAYS = ['audit', 'overview'];
const QUIET = new Set(['agent_report', 'agent_job']);
/** Kept on main only: their changes show whichever branch or moment is on screen. */
const GLOBAL = new Set([
  'alert',
  'plan_branch',
  'template',
  'user',
  'saved_view',
  'extension',
  'agent',
  'agent_report',
  'agent_job',
  'discovered_host',
  'config_target',
  'config_version',
  'incident',
  'maintenance_window',
  'backup_plan',
  'playbook_run',
  'integration',
]);

/** Extension frames re-read the plan when it changes. */
const planListeners = new Set<() => void>();
export function onPlanChange(fn: () => void): () => void {
  planListeners.add(fn);
  return () => planListeners.delete(fn);
}

export function connectLive(qc: QueryClient, onStatus?: (up: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let retry = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: (() => void) | undefined;

  const open = () => {
    // With no connection, wait for one rather than failing (and logging) every retry.
    if (!onlineManager.isOnline()) {
      waiting = onlineManager.subscribe((online) => {
        if (!online || stopped) return;
        waiting?.();
        waiting = undefined;
        open();
      });
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}${BASE_PATH}/ws`);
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
      // Only changes to the version of the plan on screen matter (the past doesn't change), plus
      // the things that live outside any branch.
      const { branch, asOf } = planContext();
      const here = branch ?? MAIN_BRANCH;
      events = events.filter(
        (e) =>
          (e.type !== 'lint' && GLOBAL.has(e.entityType)) || (!asOf && (e.branch ?? MAIN_BRANCH) === here),
      );
      if (!events.length) return;
      // Agent reports and jobs arrive every minute and touch neither the audit log nor the overview.
      const keys = new Set(events.every((e) => e.type === 'entity' && QUIET.has(e.entityType)) ? [] : ALWAYS);
      for (const e of events) {
        if (e.type === 'lint') keys.add('lint');
        else for (const k of KEYS_BY_ENTITY[e.entityType] ?? []) keys.add(k);
      }
      for (const k of keys) void qc.invalidateQueries({ queryKey: [k] });
      if (events.some((e) => e.type === 'entity' && !GLOBAL.has(e.entityType)))
        for (const fn of planListeners) fn();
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
    waiting?.();
    ws?.close();
  };
}
