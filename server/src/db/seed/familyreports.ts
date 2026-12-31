/**
 * Demo family reports: last week two people said the Wi-Fi kept dropping upstairs, one report each,
 * joined into one incident that's since been fixed. Closed, so it raises nothing under the bell.
 */
import { and, eq } from 'drizzle-orm';
import { familyIncidentTitle, uuidv7, type FamilyReport } from '@homenet/shared';
import type { Mutator } from '../../core/mutate.js';
import * as s from '../schema/index.js';

const STATUS: NonNullable<FamilyReport['status']> = {
  overall: 'ok',
  headline: 'Everything looks OK',
  lines: [
    { key: 'internet', state: 'ok', text: 'The internet is working.' },
    { key: 'wifi', state: 'ok', text: 'All 2 Wi-Fi access points are on.' },
  ],
};

export function seedDemoFamilyReports(m: Mutator, ctx: { siteId: string }): void {
  const at = (daysAgo: number, h: number, min = 0) => {
    const d = new Date(Date.now() - daysAgo * 86_400_000);
    d.setUTCHours(h, min, 0, 0);
    return d.toISOString();
  };
  const ap = m.tx
    .select({ id: s.devices.id })
    .from(s.devices)
    .where(and(eq(s.devices.siteId, ctx.siteId), eq(s.devices.name, 'ap-upstairs')))
    .get();
  const incidentId = uuidv7();
  m.tx
    .insert(s.incidents)
    .values({
      id: incidentId,
      siteId: ctx.siteId,
      title: familyIncidentTitle({ problem: 'wifi', where: 'Upstairs bedroom' }),
      startedAt: at(6, 20, 5),
      endedAt: at(6, 21, 40),
      cause:
        'Every access point was up at the time: likely coverage where they are. The upstairs AP was on the same channel as a neighbour.',
      fix: 'Moved ap-upstairs from channel 6 to channel 1 and lowered the 2.4 GHz power.',
      deviceIds: ap ? [ap.id] : [],
      createdAt: at(6, 20, 5),
      updatedAt: at(6, 21, 40),
    })
    .run();
  const report = (sentAt: string, fields: { who: string; place: string; note: string | null }) =>
    m.tx
      .insert(s.familyReports)
      .values({
        id: uuidv7(),
        siteId: ctx.siteId,
        incidentId,
        problem: 'wifi',
        deviceId: null,
        status: STATUS,
        ...fields,
        createdAt: sentAt,
        updatedAt: sentAt,
      })
      .run();
  report(at(6, 20, 5), { who: 'Sam', place: 'Upstairs bedroom', note: 'Video calls keep freezing.' });
  report(at(6, 20, 25), { who: 'Alex', place: 'Upstairs bedroom', note: null });
}
