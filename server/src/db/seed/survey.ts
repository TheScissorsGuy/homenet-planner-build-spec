/**
 * A demo Wi-Fi walkthrough: one reading per band in the middle of each room, as a phone would have
 * measured them if this house's walls blocked more than the published table says (plaster on lath
 * inside, a thicker garage wall). Fitting them on Network › Wi-Fi learns that and tightens the heatmap.
 */
import { polygonCentroid, radioOn, rssiAt, type WifiCalibration, type WifiScene } from '@homenet/shared';
import type { Db } from '../client.js';
import { mutate } from '../../core/mutate.js';
import { loadSnapshot } from '../../core/snapshot.js';
import { wifiScene } from '../../core/wifi.js';

const SEED_ACTOR = { id: null, name: 'Seed data', role: 'owner' as const };

const REALITY: WifiCalibration = {
  wallFactor: { drywall: 0.4, concrete: 0.3 },
  offsetDb: { '5': -3, '2.4': -1.5 },
  fittedAt: '',
  readings: 0,
  rmsBefore: 0,
  rmsAfter: 0,
};

export function seedDemoSurvey(db: Db, siteId: string): void {
  const snap = loadSnapshot(db, siteId);
  const scene: WifiScene = { ...wifiScene(snap), calibration: REALITY };
  if (!scene.aps.length) return;
  const height = snap.wifi.clientHeightMm;
  mutate(db, { actor: SEED_ACTOR }, (m) => {
    let i = 0;
    for (const room of scene.rooms) {
      const at = polygonCentroid(room.polygon).map(Math.round) as [number, number];
      for (const band of ['5', '2.4'] as const) {
        let best = -Infinity;
        let apId: string | null = null;
        for (const ap of scene.aps) {
          const radio = radioOn(ap, band);
          if (!radio) continue;
          const v = rssiAt(scene, ap, radio, room.floorId, at, height);
          if (v > best) [best, apId] = [v, ap.id];
        }
        if (!apId || best < -95) continue;
        const noise = ((i++ * 7) % 5) - 2; // −2 … +2 dB, the same every run
        m.create('wifi_reading', {
          siteId,
          floorId: room.floorId,
          roomId: room.id,
          x: at[0],
          y: at[1],
          band,
          dbm: Math.round(best + noise),
          apId,
          ssid: 'Home',
          label: 'Walkthrough 2026-12-14',
          takenAt: '2026-12-14T16:00:00Z',
          source: 'csv',
        });
      }
    }
  });
}
