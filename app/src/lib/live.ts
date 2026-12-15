/**
 * Live updates: one WebSocket to /ws. Each committed change from any user/tab arrives as
 * {entityType, entityId, op}; we invalidate the matching query keys so views refresh in place.
 */
import type { QueryClient } from '@tanstack/react-query';
import type { LiveEvent } from '@homenet/shared';

const KEYS_BY_ENTITY: Record<string, string[]> = {
  site: ['sites'],
  floor: ['floors'],
  room: ['rooms'],
  rack: ['racks', 'device'],
  device: ['devices', 'device', 'services'],
  interface: ['device'],
  link: ['device'],
  ip_assignment: ['device'],
  outlet: ['device'],
  iot_details: ['device'],
  service: ['services', 'device'],
  service_dep: ['service-deps', 'device'],
  user: ['users'],
  saved_view: ['views'],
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
      for (const e of events) for (const k of KEYS_BY_ENTITY[e.entityType] ?? []) keys.add(k);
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
