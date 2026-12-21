/**
 * Wi-Fi (§7.4): SSIDs, AP radios (channel, width, power), the site's Wi-Fi settings, channel conflicts
 * and the channel planner. Coverage is simulated in the browser from the scene this returns (the same
 * shared model the linter uses).
 */
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  BAND_WIDTHS,
  CHANNELS,
  WIFI_BANDS,
  channelConflicts,
  planChannels,
  toPatch,
  zChannelPlanApply,
  zId,
  zIdParams,
  zRadiosPut,
  zSsidCreate,
  zSsidUpdate,
  zWifiSettings,
  type ApView,
  type ChannelChange,
  type SsidSecurity,
  type SsidView,
  type WifiBand,
  type WifiSettings,
  type WifiView,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { registerCrud } from '../core/crud.js';
import { badRequest } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { loadSnapshot, type DeviceRow } from '../core/snapshot.js';
import { apBands, apPlacement, apRadios, vlanMissingOn, wifiScene } from '../core/wifi.js';
import { getSetting, putSetting } from './misc.js';
import { assertInSite } from './place.js';

const tags = ['Wi-Fi'];

export const wifiSettings = (db: Db): WifiSettings =>
  zWifiSettings.parse(getSetting(db, 'global', 'wifi') ?? {});

export function wifiView(db: Db, siteId: string): WifiView {
  const snap = loadSnapshot(db, siteId);
  const scene = wifiScene(snap);
  const aps = snap.devices.filter((d) => d.type === 'access_point' && d.status !== 'retired');
  const ssids: SsidView[] = snap.ssids
    .map((x) => {
      const v = x.vlanId ? snap.vlan.get(x.vlanId) : undefined;
      return {
        id: x.id,
        siteId: x.siteId,
        name: x.name,
        bands: x.bands as WifiBand[],
        security: x.security as SsidSecurity,
        vlanId: x.vlanId,
        vlan: v ? { vid: v.vid, name: v.name } : null,
        clientIsolation: x.clientIsolation,
        hidden: x.hidden,
        apIds: x.apIds.filter((id) => snap.device.has(id)),
        notes: x.notes,
        vlanMissingOn: vlanMissingOn(snap, x).map((d) => d.id),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    settings: snap.wifi,
    ssids,
    aps: aps
      .map((d): ApView => {
        const at = apPlacement(snap, d);
        const room = d.roomId ? snap.room.get(d.roomId) : undefined;
        const cat = d.catalogItemId ? snap.catalog.get(d.catalogItemId) : undefined;
        return {
          id: d.id,
          name: d.name,
          status: d.status,
          model: cat?.name ?? ([d.vendor, d.model].filter(Boolean).join(' ') || null),
          bands: apBands(snap, d),
          radios: apRadios(snap, d),
          floorId: at?.floorId ?? null,
          roomName: room?.name ?? null,
          ssidIds: ssids.filter((x) => x.apIds.includes(d.id)).map((x) => x.id),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    conflicts: channelConflicts(scene, snap.wifi.hearDbm),
    scene,
    readings: snap.wifiReadings.map((r) => ({
      id: r.id,
      floorId: r.floorId,
      at: [r.x, r.y] as [number, number],
      band: r.band as WifiBand,
      dbm: r.dbm,
      apId: r.apId,
    })),
  };
}

export function checkSsid(m: Mutator, siteId: string, d: { vlanId?: string | null; apIds?: string[] }) {
  if (d.vlanId) {
    const v = m.require<{ siteId: string }>('vlan', d.vlanId);
    if (v.siteId !== siteId) throw badRequest('That VLAN belongs to a different site');
  }
  for (const id of d.apIds ?? []) {
    const ap = assertInSite(m, 'device', id, siteId) as { type?: string; name?: string };
    if (ap.type !== 'access_point') throw badRequest(`${ap.name ?? id} isn't an access point`);
  }
}

/** Check a radio against the band, regulatory domain and width; channel null = automatic. */
function checkRadio(
  settings: WifiSettings,
  r: { band: WifiBand; channel?: number | null; widthMhz: number },
) {
  if (!BAND_WIDTHS[r.band].includes(r.widthMhz))
    throw badRequest(`${r.widthMhz} MHz isn't a width ${r.band} GHz uses`);
  if (r.channel != null && !CHANNELS[settings.regDomain][r.band].includes(r.channel))
    throw badRequest(
      `Channel ${r.channel} isn't a ${r.band} GHz channel (${settings.regDomain.toUpperCase()})`,
    );
}

function requireAp(m: Mutator, id: string): DeviceRow {
  const d = m.require<DeviceRow>('device', id);
  if (d.type !== 'access_point') throw badRequest(`${d.name} isn't an access point`);
  return d;
}

/** Create or update one radio row (unique per device and band). */
function upsertRadio(
  m: Mutator,
  d: DeviceRow,
  r: {
    band: WifiBand;
    enabled?: boolean;
    channel?: number | null;
    widthMhz?: number;
    txPowerDbm?: number | null;
  },
) {
  const row = m.tx
    .select()
    .from(s.wifiRadios)
    .where(eq(s.wifiRadios.deviceId, d.id))
    .all()
    .find((x) => x.band === r.band);
  return row
    ? m.update('wifi_radio', row.id, r)
    : m.create('wifi_radio', { siteId: d.siteId, deviceId: d.id, ...r });
}

export async function wifiRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const siteQuery = z.object({ siteId: zId });

  r.get('/wifi', { schema: { tags, querystring: siteQuery } }, async (req) =>
    wifiView(app.db, req.query.siteId),
  );

  registerCrud(app, {
    entity: 'ssid',
    path: '/ssids',
    tag: tags[0]!,
    create: zSsidCreate,
    update: zSsidUpdate,
    listQuery: siteQuery,
    listWhere: (q) => eq(s.ssids.siteId, q.siteId),
    orderBy: asc(s.ssids.name),
    beforeCreate: (m, d) => {
      checkSsid(m, d.siteId, d);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      checkSsid(m, m.require<{ siteId: string }>('ssid', id).siteId, d);
      return d;
    },
  });

  /** Replace an AP's radios: bands not listed are removed (back to automatic defaults if none). */
  r.put('/wifi/aps/:id/radios', { schema: { tags, params: zIdParams, body: zRadiosPut } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const d = requireAp(m, req.params.id);
      const settings = wifiSettings(app.db);
      const bands = req.body.radios.map((x) => x.band);
      if (new Set(bands).size !== bands.length) throw badRequest('One radio per band');
      for (const x of req.body.radios) checkRadio(settings, x);
      for (const row of m.tx.select().from(s.wifiRadios).where(eq(s.wifiRadios.deviceId, d.id)).all())
        if (!bands.includes(row.band as WifiBand)) m.delete('wifi_radio', row.id);
      return req.body.radios.map((x) => upsertRadio(m, d, x));
    }),
  );

  /** Proposed channels for one band (nothing is saved). */
  r.get(
    '/wifi/channel-plan',
    { schema: { tags, querystring: siteQuery.extend({ band: z.enum(WIFI_BANDS) }) } },
    async (req): Promise<ChannelChange[]> => {
      const snap = loadSnapshot(app.db, req.query.siteId);
      return planChannels(wifiScene(snap), req.query.band, snap.wifi);
    },
  );

  r.post('/wifi/channel-plan/apply', { schema: { tags, body: zChannelPlanApply } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const settings = wifiSettings(app.db);
      const siteId = requireAp(m, req.body.changes[0]!.deviceId).siteId;
      const snap = loadSnapshot(m.tx, siteId);
      return req.body.changes.map((c) => {
        const d = requireAp(m, c.deviceId);
        if (d.siteId !== siteId) throw badRequest('All changes must be on one site');
        // Keep the radio's other settings; a radio that was automatic becomes a saved one.
        const cur = apRadios(snap, d).find((x) => x.band === c.band);
        const next = {
          band: c.band,
          enabled: cur?.enabled ?? true,
          channel: c.channel,
          widthMhz: c.widthMhz ?? cur?.widthMhz ?? 20,
          txPowerDbm: cur?.txPowerDbm ?? null,
        };
        checkRadio(settings, next);
        return upsertRadio(m, d, next);
      });
    }),
  );

  r.get('/settings/wifi', { schema: { tags: ['Settings'] } }, async () => wifiSettings(app.db));
  r.put(
    '/settings/wifi',
    { config: { role: 'owner' }, schema: { tags: ['Settings'], body: toPatch(zWifiSettings) } },
    async (req) => {
      const next = zWifiSettings.parse({ ...wifiSettings(app.db), ...req.body });
      putSetting(app.db, 'global', 'wifi', next);
      app.lint.refreshAll();
      return next;
    },
  );
}
