/**
 * Price lookup helpers, as plain functions (tested without the app).
 *
 * extractPrice reads, in order: schema.org JSON-LD (Product/Offer price), microdata
 * (itemprop="price"), and Open Graph / product meta tags. It returns cents, or null.
 */

/** "item | url" lines → [{ ref, url }]; lines without a URL are skipped. */
export function parseLines(lines) {
  const out = [];
  for (const raw of lines ?? []) {
    const line = String(raw).trim();
    if (!line || line.startsWith('#')) continue;
    const bar = line.indexOf('|');
    if (bar < 0) continue;
    const ref = line.slice(0, bar).trim();
    const url = line.slice(bar + 1).trim();
    if (ref && /^https?:\/\//i.test(url)) out.push({ ref, url });
  }
  return out;
}

/** "1,299.00", "1.299,00", "19.99", 19.99 → cents (integer), or null. */
export function toCents(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;
  let s = String(value ?? '').replace(/[^\d.,]/g, '');
  if (!s) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) {
    // Comma decimal ("1.299,00") unless it's a thousands comma ("1,299").
    s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else {
    s = s.replace(/,/g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? (m[2] ?? m[3]) : null;
};

function fromJsonLd(html) {
  const blocks =
    html.match(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  for (const block of blocks) {
    const body = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '');
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      continue;
    }
    const stack = [data];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) {
        stack.push(...node);
        continue;
      }
      if (!node || typeof node !== 'object') continue;
      const price = node.price ?? node.lowPrice;
      if (
        price != null &&
        (node['@type'] === 'Offer' || node['@type'] === 'AggregateOffer' || node.priceCurrency)
      ) {
        const cents = toCents(price);
        if (cents != null) return { cents, currency: node.priceCurrency ?? null };
      }
      for (const v of Object.values(node)) if (v && typeof v === 'object') stack.push(v);
    }
  }
  return null;
}

function fromMeta(html) {
  const tags = html.match(/<(meta|span|div)\b[^>]*>/gi) ?? [];
  let price = null;
  let currency = null;
  for (const t of tags) {
    const key = (attr(t, 'itemprop') ?? attr(t, 'property') ?? attr(t, 'name') ?? '').toLowerCase();
    const content = attr(t, 'content');
    if (content == null) continue;
    if (price == null && ['price', 'product:price:amount', 'og:price:amount'].includes(key))
      price = toCents(content);
    if (currency == null && ['pricecurrency', 'product:price:currency', 'og:price:currency'].includes(key))
      currency = content;
  }
  return price == null ? null : { cents: price, currency };
}

export function extractPrice(html) {
  if (typeof html !== 'string' || !html) return null;
  const found = fromJsonLd(html) ?? fromMeta(html);
  if (!found) return null;
  const currency =
    typeof found.currency === 'string' && /^[A-Za-z]{3}$/.test(found.currency)
      ? found.currency.toUpperCase()
      : null;
  return { cents: found.cents, currency };
}

/** The catalog item a line refers to: by id, then model, then name (case-insensitive, exact). */
export function matchItem(items, ref) {
  const r = ref.toLowerCase();
  return (
    items.find((i) => i.id === ref) ??
    items.find((i) => (i.model ?? '').toLowerCase() === r) ??
    items.find((i) => i.name.toLowerCase() === r) ??
    null
  );
}
