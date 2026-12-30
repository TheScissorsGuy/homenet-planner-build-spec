/**
 * Demo deals. Two price watches on homelab parts with a few months of history, as if typed in from
 * receipts (price checks are off in the demo, as everywhere by default, and the shops are on
 * example.com/example.net, which never answer). And four offers for the bill check: a cheaper
 * phone plan, the ISP's loyalty price, a slower cable promo with an install fee, and one expired.
 */
import { and, eq } from 'drizzle-orm';
import { addDays, todayIso } from '@homenet/shared';
import type { Mutator } from '../../core/mutate.js';
import * as s from '../schema/index.js';

export function seedDemoDeals(m: Mutator, ctx: { siteId: string }): void {
  const today = todayIso();
  const item = (key: string) =>
    m.tx
      .select({ id: s.catalogItems.id })
      .from(s.catalogItems)
      .where(and(eq(s.catalogItems.packId, 'core.homelab'), eq(s.catalogItems.packItemKey, key)))
      .get()?.id;

  const watch = (
    key: string,
    store: string,
    url: string,
    targetCents: number | null,
    history: Array<[number, number]>,
  ) => {
    const itemId = item(key);
    if (!itemId) return;
    for (const [daysAgo, priceCents] of history)
      m.create('catalog_price', {
        itemId,
        store,
        priceCents,
        currency: 'USD',
        observedAt: addDays(today, -daysAgo),
        url,
      });
    m.create('price_watch', { itemId, store, url, targetCents, enabled: true });
  };
  // More camera storage for the NAS: a drive that dips now and then.
  watch('wd-red-plus-8tb', 'Example Electronics', 'https://shop.example.com/p/wd-red-plus-8tb', 15000, [
    [80, 17999],
    [45, 16999],
    [20, 18999],
    [3, 15999],
  ]);
  // The Wi-Fi 7 upgrade on the wish list.
  watch('ui-u7-pro', 'Example Networks', 'https://store.example.net/unifi/u7-pro', null, [
    [60, 18900],
    [10, 17900],
  ]);

  const offer = (fields: Record<string, unknown>) =>
    m.create('offer', {
      siteId: ctx.siteId,
      provider: null,
      upfrontCents: null,
      termMonths: null,
      downMbps: null,
      subscriptionId: null,
      url: null,
      validUntil: null,
      notes: null,
      ...fields,
    });
  offer({
    name: '4 lines, unlimited data',
    provider: 'Example Wireless',
    category: 'mobile',
    monthlyCents: 10000,
    validUntil: addDays(today, 40),
    notes: 'Seen in a flyer. Needs autopay; keeps our numbers.',
  });
  offer({
    name: 'Loyalty price, 1 Gig',
    provider: 'FiberNet',
    category: 'internet',
    monthlyCents: 5500,
    termMonths: 12,
    downMbps: 1000,
    notes: 'Offered on the phone when asking to cancel. Call back before the contract renews.',
  });
  offer({
    name: 'Cable 300 intro deal',
    provider: 'Example Cable',
    category: 'internet',
    monthlyCents: 3000,
    upfrontCents: 10000,
    termMonths: 6,
    downMbps: 300,
  });
  offer({
    name: 'Music duo plan',
    provider: null,
    category: 'music',
    monthlyCents: 1499,
    validUntil: addDays(today, -5),
  });
}
