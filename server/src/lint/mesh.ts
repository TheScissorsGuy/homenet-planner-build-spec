/**
 * Mesh health rules: what the reported Zigbee, Z-Wave and Thread links say about the IoT plan
 * (see shared/src/mesh-health.ts). They read the integrations' last sync, so unlike the other
 * rules they need the database as well as the snapshot. No integration data, no findings.
 */
import { meshHealth, type LintRef, type MeshHealth, type MeshProtocol } from '@homenet/shared';
import { siteMesh, worseningLinks } from '../core/integration-data.js';
import type { LintContext, LintFindingInput, LintRule } from '../core/registry.js';
import type { SiteSnapshot } from '../core/snapshot.js';

const MESH: Record<MeshProtocol, string> = { zigbee: 'Zigbee', zwave: 'Z-Wave', thread: 'Thread' };

/** One analysis per lint run, shared by the four rules. */
const cache = new WeakMap<SiteSnapshot, MeshHealth>();
function health(ctx: LintContext): MeshHealth {
  let h = cache.get(ctx.snap);
  if (!h) {
    const { snap } = ctx;
    const { links, facts } = siteMesh(ctx.db, ctx.siteId, snap);
    const live = new Set(snap.devices.filter((d) => d.status !== 'retired').map((d) => d.id));
    h = meshHealth({
      links: links.filter((l) => live.has(l.aDeviceId) && live.has(l.bDeviceId)),
      plan: snap.iot
        .filter((i) => live.has(i.deviceId))
        .map((i) => ({ deviceId: i.deviceId, protocol: i.protocol, parentDeviceId: i.parentDeviceId })),
      hubDevices: new Set(
        snap.devices.filter((d) => d.type === 'iot_hub' && live.has(d.id)).map((d) => d.id),
      ),
      facts: new Map(
        [...facts].map(([id, f]) => [
          id,
          { ...f, battery: f.battery || snap.iotByDevice.get(id)?.batteryPct != null },
        ]),
      ),
    });
    cache.set(snap, h);
  }
  return h;
}

const ref = (snap: SiteSnapshot, id: string): LintRef => ({
  type: 'device',
  id,
  label: snap.device.get(id)?.name ?? id,
});
const names = (snap: SiteSnapshot, ids: string[]) => {
  const n = ids.map((id) => snap.device.get(id)?.name ?? id);
  return n.length > 4 ? `${n.slice(0, 4).join(', ')} and ${n.length - 4} more` : n.join(', ');
};

export const MESH_RULES: LintRule[] = [
  {
    id: 'iot.mesh-weak-link',
    category: 'iot',
    title: 'Weak mesh link',
    description:
      'A reported radio link is weak (Zigbee LQI under 80, Z-Wave under −85 dBm, Thread link quality 1). It matters most when it is a device’s only way out.',
    run: (ctx) =>
      health(ctx).weak.map((w): LintFindingInput => {
        const { snap } = ctx;
        const a = snap.device.get(w.aDeviceId)?.name ?? w.aDeviceId;
        const b = snap.device.get(w.bDeviceId)?.name ?? w.bDeviceId;
        const q = w.quality ? ` (${w.quality})` : '';
        // The device stuck behind the link is the one to look at; else either end.
        const who = w.onlyPathFor.find((x) => x === w.aDeviceId || x === w.bDeviceId) ?? w.aDeviceId;
        const other = who === w.aDeviceId ? w.bDeviceId : w.aDeviceId;
        return w.onlyPathFor.length
          ? {
              severity: 'warning',
              message: `${names(snap, w.onlyPathFor)} reach${w.onlyPathFor.length === 1 ? 'es' : ''} the ${MESH[w.protocol]} mesh only over a weak link: ${a} ↔ ${b}${q}`,
              entity: ref(snap, who),
              related: [ref(snap, other), ...w.onlyPathFor.filter((x) => x !== who).map((x) => ref(snap, x))],
              fixHint: 'Add a mains-powered router (a plug or repeater) between them, or move one of them.',
              keyParts: [w.protocol, other],
            }
          : {
              severity: 'info',
              message: `Weak ${MESH[w.protocol]} link ${a} ↔ ${b}${q}; other paths exist`,
              entity: ref(snap, who),
              related: [ref(snap, other)],
              keyParts: [w.protocol, other],
            };
      }),
  },
  {
    id: 'iot.mesh-chokepoint',
    category: 'iot',
    title: 'Mesh chokepoint',
    description:
      'Devices reach the hub only through one router: if it loses power or fails, they drop off together.',
    run: (ctx) =>
      health(ctx).chokepoints.map((c): LintFindingInput => ({
        severity: c.cutOff.length >= 3 ? 'warning' : 'info',
        message: `${c.cutOff.length} device${c.cutOff.length === 1 ? '' : 's'} reach the ${MESH[c.protocol]} hub only through ${ctx.snap.device.get(c.deviceId)?.name ?? c.deviceId}: ${names(ctx.snap, c.cutOff)}`,
        entity: ref(ctx.snap, c.deviceId),
        related: c.cutOff.map((x) => ref(ctx.snap, x)),
        fixHint: 'Add a second mains-powered router nearby so they have another path.',
        keyParts: [c.protocol],
      })),
  },
  {
    id: 'iot.mesh-battery-path',
    category: 'iot',
    title: 'Battery device behind a router that can go dark',
    description:
      'A battery device reaches the hub only through a bulb (a wall switch cuts its power) or a router that is unavailable right now. Smart plugs keep routing with their relay off, so they are not flagged.',
    run: (ctx) =>
      health(ctx).battery.map((b): LintFindingInput => {
        const dev = ctx.snap.device.get(b.deviceId)?.name ?? b.deviceId;
        const via = ctx.snap.device.get(b.viaDeviceId)?.name ?? b.viaDeviceId;
        return {
          severity: 'warning',
          message:
            b.reason === 'light'
              ? `${dev} (battery) reaches the ${MESH[b.protocol]} hub only through ${via}, a bulb: switching it off at the wall cuts ${dev} off`
              : `${dev} (battery) reaches the ${MESH[b.protocol]} hub only through ${via}, which is unavailable right now`,
          entity: ref(ctx.snap, b.deviceId),
          related: [ref(ctx.snap, b.viaDeviceId)],
          fixHint:
            b.reason === 'light'
              ? 'Add an always-on router (a smart plug) nearby, or put a cover on the wall switch.'
              : 'Bring the router back, or add another always-on router nearby.',
          keyParts: [b.protocol, b.viaDeviceId],
        };
      }),
  },
  {
    id: 'iot.mesh-plan-mismatch',
    category: 'iot',
    title: 'Reported mesh differs from the plan',
    description:
      'A device is reported on a different radio than planned, is on a mesh with no IoT details in the plan, or can’t reach its planned hub over the reported links.',
    run: (ctx) =>
      health(ctx).mismatches.map((m): LintFindingInput => {
        const { snap } = ctx;
        const dev = snap.device.get(m.deviceId)?.name ?? m.deviceId;
        if (m.kind === 'unplanned')
          return {
            severity: 'info',
            message: `${dev} is reported on the ${MESH[m.protocol]} mesh but has no IoT details in the plan`,
            entity: ref(snap, m.deviceId),
            fixHint:
              'Add its protocol and hub on the device’s IoT tab (or apply the integration’s proposal).',
            keyParts: [m.kind],
          };
        if (m.kind === 'protocol')
          return {
            severity: 'warning',
            message: `${dev} is planned as ${m.plannedProtocol} but reported on ${MESH[m.protocol]}`,
            entity: ref(snap, m.deviceId),
            fixHint: 'Correct the protocol on the device’s IoT tab.',
            keyParts: [m.kind],
          };
        return {
          severity: 'warning',
          message: `${dev} can’t reach its planned hub ${snap.device.get(m.parentDeviceId!)?.name ?? m.parentDeviceId} over the reported ${MESH[m.protocol]} links`,
          entity: ref(snap, m.deviceId),
          related: m.parentDeviceId ? [ref(snap, m.parentDeviceId)] : [],
          fixHint: 'It may be paired to another hub, or out of range: re-pair it or fix the plan.',
          keyParts: [m.kind],
        };
      }),
  },
  {
    id: 'iot.mesh-link-worsening',
    category: 'iot',
    title: 'Mesh link getting worse',
    description:
      'A radio link’s quality fell clearly over the last week (medians of the first and last day): something moved, a battery is low, or interference grew.',
    run: (ctx) =>
      worseningLinks(ctx.db, ctx.siteId).flatMap((w): LintFindingInput[] => {
        const a = ctx.snap.device.get(w.aDeviceId);
        const b = ctx.snap.device.get(w.bDeviceId);
        if (!a || !b || a.status === 'retired' || b.status === 'retired') return [];
        const fmt = (v: number) =>
          w.protocol === 'zigbee'
            ? `LQI ${Math.round(v)}`
            : w.protocol === 'zwave'
              ? `${Math.round(v)} dBm`
              : `LQ ${Math.round(v)}/3`;
        return [
          {
            severity: 'info',
            message: `${MESH[w.protocol]} link ${a.name} ↔ ${b.name} fell from ${fmt(w.trend.before!)} to ${fmt(w.trend.now!)} this week`,
            entity: ref(ctx.snap, a.id),
            related: [ref(ctx.snap, b.id)],
            fixHint:
              'Check whether either device moved, its battery, or new interference (a Wi-Fi channel, a USB 3 port near the coordinator).',
            keyParts: [w.protocol, b.id],
          },
        ];
      }),
  },
];
