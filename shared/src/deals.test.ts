import { describe, expect, it } from 'vitest';
import {
  OFFER_DEFAULTS,
  billCheck,
  extractPrice,
  priceStats,
  watchDue,
  zDealSettings,
  zPriceWatchCreate,
  type CurrentBill,
  type OfferInput,
} from './deals.js';

const ld = (o: unknown) =>
  `<html><head><script type="application/ld+json">${JSON.stringify(o)}</script></head></html>`;

describe('extractPrice', () => {
  it('reads a JSON-LD Product offer', () => {
    const html = ld({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'WD Red Plus 8 TB',
      offers: {
        '@type': 'Offer',
        price: '159.99',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
      },
    });
    expect(extractPrice(html)).toEqual({ ok: true, priceCents: 15999, currency: 'USD', source: 'json-ld' });
  });

  it('finds offers inside @graph, arrays, AggregateOffer and priceSpecification', () => {
    expect(
      extractPrice(
        ld({
          '@graph': [
            { '@type': 'WebPage' },
            {
              '@type': ['Product'],
              offers: [{ '@type': 'AggregateOffer', lowPrice: 1299, priceCurrency: 'usd' }],
            },
          ],
        }),
      ),
    ).toMatchObject({ ok: true, priceCents: 129900 });
    expect(
      extractPrice(
        ld({
          '@type': 'Product',
          offers: { '@type': 'Offer', priceSpecification: { price: '1,049.00', priceCurrency: 'USD' } },
        }),
      ),
    ).toMatchObject({ ok: true, priceCents: 104900 });
  });

  it('skips a broken JSON-LD block and uses the next one', () => {
    const html = `<script type="application/ld+json">{oops</script>${ld({ '@type': 'Offer', price: 20, priceCurrency: 'USD' })}`;
    expect(extractPrice(html)).toMatchObject({ ok: true, priceCents: 2000 });
  });

  it('prefers USD, takes a price without a currency as USD, and refuses other currencies', () => {
    const both = ld({
      '@type': 'Product',
      offers: [
        { '@type': 'Offer', price: 150, priceCurrency: 'EUR' },
        { '@type': 'Offer', price: 170, priceCurrency: 'USD' },
      ],
    });
    expect(extractPrice(both)).toMatchObject({ ok: true, priceCents: 17000 });
    expect(extractPrice(ld({ '@type': 'Offer', price: '9.5' }))).toMatchObject({ ok: true, priceCents: 950 });
    expect(extractPrice(ld({ '@type': 'Offer', price: 150, priceCurrency: 'GBP' }))).toEqual({
      ok: false,
      error: 'not_usd',
      currencies: ['GBP'],
    });
  });

  it('falls back to microdata, then to Open Graph product tags', () => {
    const micro = `<div itemscope itemtype="https://schema.org/Product"><span itemprop="price" content="89.00">$89</span><meta itemprop="priceCurrency" content="USD"></div>`;
    expect(extractPrice(micro)).toEqual({ ok: true, priceCents: 8900, currency: 'USD', source: 'microdata' });
    const og = `<meta property="product:price:amount" content="199.99"><meta property='product:price:currency' content='USD'>`;
    expect(extractPrice(og)).toMatchObject({ ok: true, priceCents: 19999, source: 'meta' });
  });

  it('says so when a page has no product price', () => {
    expect(extractPrice('<html><body>$19.99 on sale!</body></html>')).toEqual({
      ok: false,
      error: 'no_price',
    });
    expect(extractPrice(ld({ '@type': 'Offer', price: 'Call for price' }))).toEqual({
      ok: false,
      error: 'no_price',
    });
    expect(extractPrice(ld({ '@type': 'Offer', price: 0 }))).toEqual({ ok: false, error: 'no_price' });
  });
});

describe('price history', () => {
  const h = [
    { priceCents: 17999, observedAt: '2026-01-01' },
    { priceCents: 16999, observedAt: '2026-02-15' },
    { priceCents: 18999, observedAt: '2026-03-10' },
    { priceCents: 15999, observedAt: '2026-03-28' },
  ];

  it('gives the latest price, the change, the lows and highs, and the typical price', () => {
    expect(priceStats(h, '2026-03-31', 15000)).toEqual({
      latestCents: 15999,
      latestAt: '2026-03-28',
      changeCents: -3000,
      lowestCents: 15999,
      high90Cents: 18999,
      typicalCents: 17499,
      belowHighPct: 16,
      lowestSeen: true,
      atTarget: false,
    });
    expect(priceStats(h, '2026-03-31', 16000).atTarget).toBe(true);
  });

  it('copes with one price or none', () => {
    expect(priceStats([h[0]!], '2026-01-02')).toMatchObject({
      latestCents: 17999,
      changeCents: null,
      lowestSeen: false,
    });
    expect(priceStats([], '2026-01-02').latestCents).toBeNull();
  });

  it('knows when a watch is due', () => {
    const now = new Date('2026-03-02T12:00:00Z');
    expect(watchDue(null, 24, now)).toBe(true);
    expect(watchDue('2026-03-01T13:00:00Z', 24, now)).toBe(false);
    expect(watchDue('2026-03-01T11:00:00Z', 24, now)).toBe(true);
  });

  it('keeps price checks off by default and only takes web addresses', () => {
    expect(zDealSettings.parse({})).toEqual({ priceChecks: false, everyHours: 24 });
    expect(
      zPriceWatchCreate.safeParse({ itemId: 'i', store: 's', url: 'https://shop.example.com/x' }).success,
    ).toBe(true);
    expect(zPriceWatchCreate.safeParse({ itemId: 'i', store: 's', url: 'file:///etc/passwd' }).success).toBe(
      false,
    );
  });
});

describe('bill check', () => {
  const TODAY = '2026-03-10';
  const bills: CurrentBill[] = [
    { id: 'phone', name: 'Phone plan', category: 'mobile', monthlyCents: 14000 },
    { id: 'fiber', name: 'Fiber', category: 'internet', monthlyCents: 7000, downMbps: 1000 },
    { id: 'm1', name: 'Music', category: 'music', monthlyCents: 1999 },
  ];
  let n = 0;
  const offer = (o: Partial<OfferInput>): OfferInput => ({
    ...OFFER_DEFAULTS,
    id: `o${++n}`,
    name: `Offer ${n}`,
    category: 'mobile',
    monthlyCents: 10000,
    ...o,
  });

  it('works out the saving a month and over the first year', () => {
    const r = billCheck(bills, [offer({ monthlyCents: 10000 })], TODAY);
    expect(r.results[0]).toMatchObject({
      against: { id: 'phone' },
      monthlySavingsCents: 4000,
      firstYearSavingsCents: 48000,
      breakEvenMonths: null,
    });
    expect(r.bestMonthlySavingsCents).toBe(4000);
    expect(r.bestYearlySavingsCents).toBe(48000);
  });

  it('takes off the upfront cost, counts a short promo, and flags a slower plan', () => {
    const r = billCheck(
      bills,
      [
        offer({
          category: 'internet',
          monthlyCents: 3000,
          upfrontCents: 10000,
          termMonths: 6,
          downMbps: 300,
        }),
      ],
      TODAY,
    );
    const x = r.results[0]!;
    expect(x).toMatchObject({
      monthlySavingsCents: 4000,
      firstYearSavingsCents: 4000 * 6 - 10000,
      breakEvenMonths: 3,
    });
    expect(x.notes.join(' ')).toMatch(/lasts 6 months/);
    expect(x.notes.join(' ')).toMatch(/Slower: 300 Mbps against 1000 Mbps/);
  });

  it('compares with the named bill, or else the dearest in the category', () => {
    const two = [
      ...bills,
      { id: 'phone2', name: 'Work phone', category: 'mobile' as const, monthlyCents: 5000 },
    ];
    expect(billCheck(two, [offer({})], TODAY).results[0]!.against!.id).toBe('phone');
    expect(
      billCheck(two, [offer({ subscriptionId: 'phone2', monthlyCents: 4000 })], TODAY).results[0]!.against!
        .id,
    ).toBe('phone2');
  });

  it('shows expired and dearer offers without counting them, best offer per bill only', () => {
    const r = billCheck(
      bills,
      [
        offer({ name: 'old', category: 'music', monthlyCents: 999, validUntil: '2026-03-01' }),
        offer({ name: 'dearer', monthlyCents: 15000 }),
        offer({ name: 'a', monthlyCents: 12000 }),
        offer({ name: 'b', monthlyCents: 9000, validUntil: '2026-03-15' }),
      ],
      TODAY,
    );
    expect(r.results.map((x) => x.offer.name)).toEqual(['b', 'a', 'dearer', 'old']);
    expect(r.results[0]!.notes).toContain('Ends on 2026-03-15.');
    expect(r.results.find((x) => x.offer.name === 'dearer')!.notes.join(' ')).toMatch(
      /\$10\.00 a month more/,
    );
    expect(r.results.at(-1)!.expired).toBe(true);
    expect(r.bestMonthlySavingsCents).toBe(5000);
  });

  it('says when nothing paid now compares', () => {
    const r = billCheck(bills, [offer({ category: 'vpn' })], TODAY);
    expect(r.results[0]).toMatchObject({ against: null, monthlySavingsCents: null });
    expect(r.results[0]!.notes[0]).toMatch(/Nothing in vpn is paid now/);
  });
});
