/**
 * Price lookup: reads the product pages in its settings and records prices on catalog items.
 * It can reach only the hosts of those pages (host.fetch checks); nothing runs until you add some.
 */
import { extractPrice, matchItem, parseLines } from './price.mjs';

async function check(host) {
  const s = host.settings();
  const lines = parseLines(s.pages);
  const today = new Date().toISOString().slice(0, 10);
  const results = [];
  for (const { ref, url } of lines) {
    const r = { ref, url, ok: false, message: '' };
    results.push(r);
    try {
      const items = await host.catalog.list({ q: ref, limit: 50 });
      const item = matchItem(items, ref);
      if (!item) {
        r.message = 'No catalog item with that model, name or id';
        continue;
      }
      const res = await host.fetch(url);
      if (!res.ok) {
        r.message = `The page answered ${res.status}`;
        continue;
      }
      const price = extractPrice(res.text);
      if (!price) {
        r.message = 'No price found on the page';
        continue;
      }
      await host.catalog.addPrice({
        itemId: item.id,
        store: String(s.store || new URL(url).hostname).slice(0, 80),
        priceCents: price.cents,
        currency: price.currency ?? String(s.currency || 'USD'),
        observedAt: today,
        url,
      });
      Object.assign(r, {
        ok: true,
        item: item.name,
        cents: price.cents,
        currency: price.currency ?? s.currency,
      });
    } catch (e) {
      r.message = e.message;
    }
  }
  const status = { at: new Date().toISOString(), results };
  await host.storage.set('last', status);
  host.log.info(`Checked ${results.length} page(s): ${results.filter((x) => x.ok).length} price(s) recorded`);
  return status;
}

export default {
  jobs: { daily: (host) => check(host) },
  commands: {
    check: async (ctx, host) => {
      const st = await check(host);
      if (!st.results.length)
        return { message: 'Add product pages in its settings first (Connect › Extensions)' };
      return { message: `Recorded ${st.results.filter((r) => r.ok).length} of ${st.results.length} prices` };
    },
  },
  rpc: {
    status: async (params, ctx, host) => ({
      pages: parseLines(host.settings().pages),
      last: await host.storage.get('last'),
    }),
    check: (params, ctx, host) => check(host),
  },
};
