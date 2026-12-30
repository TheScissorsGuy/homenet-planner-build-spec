/**
 * Deals: price watches on catalog parts (history, how the price compares, an alert at the target
 * price) and the bill check of offers against what the household pays now. Price checks are the
 * one feature that has the server fetch pages on the internet, so they're off until the owner
 * turns them on here, and the page says plainly what that does.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BadgePercent,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import {
  OFFER_CATEGORIES,
  OFFER_CATEGORY_LABELS,
  OFFER_DEFAULTS,
  formatMoney,
  type BillCheck,
  type DealSettings,
  type OfferFields,
  type PriceWatchFields,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useCatalog } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn, relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';

interface WatchView {
  id: string;
  itemId: string;
  itemName: string;
  category: string;
  store: string;
  url: string;
  targetCents: number | null;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastStatus: 'ok' | 'error' | null;
  lastError: string | null;
  history: Array<{ priceCents: number; observedAt: string }>;
  stats: {
    latestCents: number | null;
    latestAt: string | null;
    changeCents: number | null;
    lowestCents: number | null;
    high90Cents: number | null;
    typicalCents: number | null;
    belowHighPct: number | null;
    lowestSeen: boolean;
    atTarget: boolean;
  };
}
type OfferRow = OfferFields & { id: string };
type Bills = BillCheck & { offerCount: number };

const WATCH_KEYS = [['deals'], ['alerts'], ['catalog']];
const INTERVALS = [6, 12, 24, 48, 168];
const money = (c: number | null | undefined) => (c == null ? '—' : formatMoney(c));
const dollarsToCents = (v: string) => (v === '' ? null : Math.round((Number(v) || 0) * 100));

// ------------------------------------------------------------------------------- price watch

/**
 * One watch's price history as a sparkline: a single series in the accent colour, 2px line, the
 * latest price marked. Hovering a point (a larger invisible target) shows its date and price; the
 * same numbers are listed under "History" for anyone who can't see the line.
 */
function Sparkline({ history }: { history: WatchView['history'] }) {
  if (history.length < 2) return <span className="text-xs text-muted">Not enough history</span>;
  const W = 140;
  const H = 36;
  const P = 5;
  const t0 = Date.parse(history[0]!.observedAt);
  const t1 = Date.parse(history.at(-1)!.observedAt);
  const lo = Math.min(...history.map((h) => h.priceCents));
  const hi = Math.max(...history.map((h) => h.priceCents));
  const x = (d: string) => P + ((Date.parse(d) - t0) / Math.max(1, t1 - t0)) * (W - 2 * P);
  const y = (c: number) => (hi === lo ? H / 2 : P + ((hi - c) / (hi - lo)) * (H - 2 * P));
  const pts = history.map((h) => [x(h.observedAt), y(h.priceCents)] as const);
  const last = pts.at(-1)!;
  return (
    <svg
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Price history: ${history.map((h) => `${h.observedAt} ${formatMoney(h.priceCents)}`).join(', ')}`}
      className="text-accent"
    >
      <polyline
        points={pts.map(([a, b]) => `${a},${b}`).join(' ')}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle
        cx={last[0]}
        cy={last[1]}
        r={4}
        fill="currentColor"
        stroke="var(--color-panel, #111827)"
        strokeWidth={2}
      />
      {history.map((h, i) => (
        <circle
          key={`${h.observedAt}-${i}`}
          cx={pts[i]![0]}
          cy={pts[i]![1]}
          r={9}
          fill="transparent"
          className="cursor-default"
        >
          <title>{`${h.observedAt}: ${formatMoney(h.priceCents)}`}</title>
        </circle>
      ))}
    </svg>
  );
}

function CheckSettings({ s, owner }: { s: DealSettings; owner: boolean }) {
  const save = useApiMutation((body: Partial<DealSettings>) => api.put('/deals/settings', body), [['deals']]);
  return (
    <Card className="p-4 text-sm" data-testid="deal-settings">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-3xl items-start gap-2">
          <ShieldCheck className={cn('mt-0.5 size-4 shrink-0', s.priceChecks ? 'text-warn' : 'text-ok')} />
          <div>
            <div className="font-medium">
              {s.priceChecks
                ? `Price checks are on: each page below is checked every ${s.everyHours} hours.`
                : 'Price checks are off. Nothing is fetched.'}
            </div>
            <p className="mt-1 text-xs text-muted">
              When on, the server fetches only the shop pages listed here, one at a time, and reads the price
              the shop publishes for search engines. Pages on your own network are refused. Some shops block
              automated checks; their prices can still be added by hand on the catalog item.
            </p>
          </div>
        </div>
        {owner ? (
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2">
              <Checkbox
                aria-label="Check watched shop pages"
                checked={s.priceChecks}
                onChange={(e) => save.mutate({ priceChecks: e.target.checked })}
              />
              Check watched pages
            </label>
            <Select
              aria-label="How often"
              className="h-8 w-40"
              value={s.everyHours}
              onChange={(e) => save.mutate({ everyHours: Number(e.target.value) })}
            >
              {INTERVALS.map((h) => (
                <option key={h} value={h}>
                  Every {h < 48 ? `${h} hours` : h === 48 ? '2 days' : 'week'}
                </option>
              ))}
            </Select>
          </div>
        ) : (
          <span className="text-xs text-muted">Only the owner can change this.</span>
        )}
      </div>
      {save.error ? <ErrorBox error={save.error} /> : null}
    </Card>
  );
}

function WatchDialog({ watch, onClose }: { watch: WatchView | null; onClose: () => void }) {
  const [v, setV] = useState<PriceWatchFields>(
    watch
      ? {
          itemId: watch.itemId,
          store: watch.store,
          url: watch.url,
          targetCents: watch.targetCents,
          enabled: watch.enabled,
        }
      : { itemId: '', store: '', url: '', targetCents: null, enabled: true },
  );
  const items = useCatalog({}).data ?? [];
  const save = useApiMutation(
    (body: PriceWatchFields) =>
      watch
        ? api.patch(`/deals/price-watches/${watch.id}`, {
            store: body.store,
            url: body.url,
            targetCents: body.targetCents,
            enabled: body.enabled,
          })
        : api.post('/deals/price-watches', body),
    WATCH_KEYS,
  );
  const set = <K extends keyof PriceWatchFields>(k: K, val: PriceWatchFields[K]) =>
    setV((x) => ({ ...x, [k]: val }));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={watch ? `Edit the ${watch.itemName} watch` : 'Watch a price'}
        className="w-[min(600px,calc(100vw-2rem))]"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Catalog item" htmlFor="pw-item" className="sm:col-span-2">
            <Select
              id="pw-item"
              value={v.itemId}
              disabled={!!watch}
              onChange={(e) => set('itemId', e.target.value)}
            >
              <option value="">Pick an item</option>
              {[...items]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Shop" htmlFor="pw-store">
            <Input
              id="pw-store"
              value={v.store}
              onChange={(e) => set('store', e.target.value)}
              placeholder="Shop name"
            />
          </Field>
          <Field label="Target price (USD)" hint="Alert at or below this" htmlFor="pw-target">
            <Input
              id="pw-target"
              type="number"
              min={0}
              step="0.01"
              value={v.targetCents == null ? '' : v.targetCents / 100}
              onChange={(e) => set('targetCents', dollarsToCents(e.target.value))}
            />
          </Field>
          <Field label="Product page" htmlFor="pw-url" className="sm:col-span-2">
            <Input
              id="pw-url"
              type="url"
              placeholder="https://"
              value={v.url}
              onChange={(e) => set('url', e.target.value)}
            />
          </Field>
          <Field label="Checking" htmlFor="pw-enabled">
            <label className="flex h-9 items-center gap-2 text-sm">
              <Checkbox
                id="pw-enabled"
                checked={v.enabled}
                onChange={(e) => set('enabled', e.target.checked)}
              />
              Include this page in price checks
            </label>
          </Field>
        </div>
        {save.error ? <ErrorBox error={save.error} /> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!v.itemId || !v.store.trim() || !v.url.trim() || save.isPending}
            onClick={() => save.mutate(v, { onSuccess: onClose })}
          >
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function WatchCard({
  w,
  settings,
  editable,
  onEdit,
}: {
  w: WatchView;
  settings: DealSettings;
  editable: boolean;
  onEdit: () => void;
}) {
  const check = useApiMutation(() => api.post(`/deals/watches/${w.id}/check`), WATCH_KEYS);
  const del = useApiMutation(() => api.del(`/deals/price-watches/${w.id}`), WATCH_KEYS);
  const st = w.stats;
  return (
    <Card className="space-y-3 p-4 text-sm" data-watch={w.itemName}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-1.5 font-semibold">
            {w.itemName}
            {st.atTarget ? <Badge tone="ok">At target</Badge> : null}
            {st.lowestSeen && !st.atTarget ? <Badge tone="info">Lowest seen</Badge> : null}
            {!w.enabled ? <Badge tone="neutral">Not checked</Badge> : null}
          </div>
          <a
            href={w.url}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 text-xs text-muted underline"
          >
            {w.store} <ExternalLink className="size-3" />
          </a>
        </div>
        <div className="flex items-center gap-1">
          {editable ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={!settings.priceChecks || check.isPending}
                title={settings.priceChecks ? undefined : 'Turn price checks on first'}
                onClick={() => check.mutate(undefined)}
              >
                <RefreshCw className={cn(check.isPending && 'animate-spin')} /> Check now
              </Button>
              <Button size="sm" variant="ghost" aria-label={`Edit ${w.itemName} watch`} onClick={onEdit}>
                <Pencil />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Delete ${w.itemName} watch`}
                onClick={() =>
                  confirm(
                    `Stop watching ${w.itemName} at ${w.store}? Its price history stays on the item.`,
                  ) && del.mutate(undefined)
                }
              >
                <Trash2 />
              </Button>
            </>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div>
          <div className="text-xs text-muted">Now</div>
          <div className="text-xl font-semibold tabular-nums">{money(st.latestCents)}</div>
          {st.changeCents ? (
            <div className={cn('text-xs tabular-nums', st.changeCents < 0 ? 'text-ok' : 'text-danger')}>
              {st.changeCents < 0 ? '▼' : '▲'} {money(Math.abs(st.changeCents))} since the last price
            </div>
          ) : null}
        </div>
        <Sparkline history={w.history} />
        <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs">
          <dt className="text-muted">Usually</dt>
          <dd className="tabular-nums">{money(st.typicalCents)}</dd>
          <dt className="text-muted">Lowest seen</dt>
          <dd className="tabular-nums">{money(st.lowestCents)}</dd>
          <dt className="text-muted">90-day high</dt>
          <dd className="tabular-nums">
            {money(st.high90Cents)}
            {st.belowHighPct ? <span className="text-muted"> ({st.belowHighPct}% off)</span> : null}
          </dd>
          <dt className="text-muted">Target</dt>
          <dd className="tabular-nums">{money(w.targetCents)}</dd>
        </dl>
      </div>
      <div className="text-xs text-muted">
        {w.lastCheckedAt ? (
          w.lastStatus === 'error' ? (
            <span className="inline-flex items-start gap-1 text-warn">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> Last check{' '}
              {relativeTime(w.lastCheckedAt)}: {w.lastError}
            </span>
          ) : (
            `Last checked ${relativeTime(w.lastCheckedAt)}.`
          )
        ) : (
          'Not checked yet; the prices so far were added by hand.'
        )}
      </div>
      {check.error ? <ErrorBox error={check.error} /> : null}
      {del.error ? <ErrorBox error={del.error} /> : null}
      <details className="text-xs">
        <summary className="cursor-pointer text-muted">History ({w.history.length})</summary>
        <ul className="mt-1 space-y-0.5 tabular-nums">
          {[...w.history].reverse().map((h, i) => (
            <li key={`${h.observedAt}-${i}`} className="flex max-w-56 justify-between">
              <span className="font-mono">{h.observedAt}</span> {formatMoney(h.priceCents)}
            </li>
          ))}
        </ul>
      </details>
    </Card>
  );
}

function PriceWatchTab({ editable, owner }: { editable: boolean; owner: boolean }) {
  const settings = useQuery({
    queryKey: ['deals', 'settings'],
    queryFn: () => api.get<DealSettings>('/deals/settings'),
  });
  const watches = useQuery({
    queryKey: ['deals', 'watches'],
    queryFn: () => api.get<WatchView[]>('/deals/watches'),
  });
  const [editing, setEditing] = useState<WatchView | 'new' | null>(null);
  if (settings.error || watches.error) return <ErrorBox error={settings.error ?? watches.error} />;
  if (!settings.data || !watches.data) return <Spinner />;
  return (
    <div className="space-y-4">
      <CheckSettings s={settings.data} owner={owner} />
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Watched parts</h2>
        {editable ? (
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus /> Watch a price
          </Button>
        ) : null}
      </div>
      {watches.data.length ? (
        <div className="grid gap-3 xl:grid-cols-2" data-testid="watches">
          {watches.data.map((w) => (
            <WatchCard
              key={w.id}
              w={w}
              settings={settings.data}
              editable={editable}
              onEdit={() => setEditing(w)}
            />
          ))}
        </div>
      ) : (
        <EmptyState icon={BadgePercent} title="Nothing watched yet">
          Watch a part from the catalog at a shop, with the price you'd buy at.
        </EmptyState>
      )}
      {editing ? (
        <WatchDialog watch={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------- bill check

function OfferDialog({
  siteId,
  offer,
  onClose,
}: {
  siteId: string;
  offer: OfferRow | null;
  onClose: () => void;
}) {
  const [v, setV] = useState<OfferFields>(
    offer
      ? (Object.fromEntries(
          Object.keys({ ...OFFER_DEFAULTS, name: '', category: '', monthlyCents: 0 }).map((k) => [
            k,
            offer[k as keyof OfferFields],
          ]),
        ) as OfferFields)
      : { ...OFFER_DEFAULTS, name: '', category: 'mobile', monthlyCents: 0 },
  );
  const save = useApiMutation(
    (body: OfferFields) =>
      offer ? api.patch(`/deals/offers/${offer.id}`, body) : api.post('/deals/offers', { ...body, siteId }),
    [['deals']],
  );
  const set = <K extends keyof OfferFields>(k: K, val: OfferFields[K]) => setV((x) => ({ ...x, [k]: val }));
  const int = (s: string) => (s === '' ? null : Math.max(1, Math.round(Number(s) || 1)));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={offer ? `Edit ${offer.name}` : 'Add an offer'}
        className="w-[min(640px,calc(100vw-2rem))]"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Offer" htmlFor="of-name">
            <Input
              id="of-name"
              value={v.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="4 lines, unlimited"
            />
          </Field>
          <Field label="From" htmlFor="of-provider">
            <Input
              id="of-provider"
              value={v.provider ?? ''}
              onChange={(e) => set('provider', e.target.value || null)}
            />
          </Field>
          <Field label="Replaces" htmlFor="of-category">
            <Select
              id="of-category"
              value={v.category}
              onChange={(e) => set('category', e.target.value as OfferFields['category'])}
            >
              {OFFER_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {OFFER_CATEGORY_LABELS[c]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Price a month (USD)" htmlFor="of-monthly">
            <Input
              id="of-monthly"
              type="number"
              min={0}
              step="0.01"
              value={v.monthlyCents / 100}
              onChange={(e) => set('monthlyCents', dollarsToCents(e.target.value) ?? 0)}
            />
          </Field>
          <Field label="Upfront cost (USD)" hint="Activation, install, equipment" htmlFor="of-upfront">
            <Input
              id="of-upfront"
              type="number"
              min={0}
              step="0.01"
              value={v.upfrontCents == null ? '' : v.upfrontCents / 100}
              onChange={(e) => set('upfrontCents', dollarsToCents(e.target.value))}
            />
          </Field>
          <Field label="Price lasts (months)" hint="Empty = ongoing" htmlFor="of-term">
            <Input
              id="of-term"
              type="number"
              min={1}
              value={v.termMonths ?? ''}
              onChange={(e) => set('termMonths', int(e.target.value))}
            />
          </Field>
          {v.category === 'internet' ? (
            <Field label="Download speed (Mbps)" htmlFor="of-down">
              <Input
                id="of-down"
                type="number"
                min={0}
                value={v.downMbps ?? ''}
                onChange={(e) =>
                  set('downMbps', e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0))
                }
              />
            </Field>
          ) : null}
          <Field label="Good until" htmlFor="of-until">
            <Input
              id="of-until"
              type="date"
              value={v.validUntil ?? ''}
              onChange={(e) => set('validUntil', e.target.value || null)}
            />
          </Field>
          <Field label="Link" htmlFor="of-url">
            <Input
              id="of-url"
              type="url"
              placeholder="https://"
              value={v.url ?? ''}
              onChange={(e) => set('url', e.target.value || null)}
            />
          </Field>
          <Field label="Notes" htmlFor="of-notes" className="sm:col-span-2">
            <Textarea
              id="of-notes"
              rows={2}
              value={v.notes ?? ''}
              onChange={(e) => set('notes', e.target.value || null)}
            />
          </Field>
        </div>
        {save.error ? <ErrorBox error={save.error} /> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!v.name.trim() || save.isPending}
            onClick={() => save.mutate(v, { onSuccess: onClose })}
          >
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BillCheckTab({ siteId, editable }: { siteId: string; editable: boolean }) {
  const q = useQuery({
    queryKey: ['deals', 'bills', siteId],
    queryFn: () => api.get<Bills>('/deals/bill-check', { siteId }),
    enabled: !!siteId,
  });
  const offers = useQuery({
    queryKey: ['deals', 'offers', siteId],
    queryFn: () => api.get<OfferRow[]>('/deals/offers', { siteId }),
    enabled: !!siteId && editable,
  });
  const del = useApiMutation((id: string) => api.del(`/deals/offers/${id}`), [['deals']]);
  const [editing, setEditing] = useState<OfferRow | 'new' | null>(null);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const b = q.data;
  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4" data-testid="bill-summary">
        <div>
          <div className="text-xs text-muted">Taking the best offer for each bill would save</div>
          <div className="text-2xl font-semibold tabular-nums">
            {formatMoney(b.bestMonthlySavingsCents)}{' '}
            <span className="text-base font-normal text-muted">a month</span>
          </div>
          <div className="text-xs text-muted">
            {formatMoney(b.bestYearlySavingsCents)} a year. Compared with Docs › Subscriptions and the
            internet connections.
          </div>
        </div>
        {editable ? (
          <Button onClick={() => setEditing('new')}>
            <Plus /> Add an offer
          </Button>
        ) : null}
      </Card>
      {del.error ? <ErrorBox error={del.error} /> : null}
      {b.results.length ? (
        <Card>
          <CardHeader title="Offers" />
          <Table data-testid="offers">
            <thead>
              <tr>
                <Th>Offer</Th>
                <Th>Instead of</Th>
                <Th className="text-right">A month</Th>
                <Th className="text-right">Saves a month</Th>
                <Th className="text-right">First year</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {b.results.map((r) => {
                const row = offers.data?.find((o) => o.id === r.offer.id);
                return (
                  <tr key={r.offer.id} data-offer={r.offer.name} className={cn(r.expired && 'opacity-60')}>
                    <Td>
                      <div className="flex flex-wrap items-center gap-1.5 font-medium">
                        {r.offer.name}
                        {r.expired ? <Badge tone="neutral">Expired</Badge> : null}
                      </div>
                      <div className="text-xs text-muted">
                        {[r.offer.provider, OFFER_CATEGORY_LABELS[r.offer.category]]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                      {r.notes.length ? (
                        <ul className="mt-1 list-disc pl-4 text-xs text-muted">
                          {r.notes.map((n) => (
                            <li key={n}>{n}</li>
                          ))}
                        </ul>
                      ) : null}
                    </Td>
                    <Td className="text-sm">
                      {r.against ? (
                        <>
                          {r.against.name}
                          <div className="text-xs text-muted tabular-nums">
                            {formatMoney(r.against.monthlyCents)}/mo
                          </div>
                        </>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </Td>
                    <Td className="text-right tabular-nums">
                      {formatMoney(r.offer.monthlyCents)}
                      {r.offer.upfrontCents ? (
                        <div className="text-xs text-muted">+{formatMoney(r.offer.upfrontCents)} upfront</div>
                      ) : null}
                    </Td>
                    <Td
                      className={cn(
                        'text-right tabular-nums',
                        (r.monthlySavingsCents ?? 0) > 0
                          ? 'text-ok'
                          : (r.monthlySavingsCents ?? 0) < 0
                            ? 'text-danger'
                            : '',
                      )}
                    >
                      {r.monthlySavingsCents == null ? '—' : formatMoney(r.monthlySavingsCents)}
                    </Td>
                    <Td className="text-right tabular-nums">
                      {r.firstYearSavingsCents == null ? '—' : formatMoney(r.firstYearSavingsCents)}
                      {r.breakEvenMonths ? (
                        <div className="text-xs text-muted">pays back in {r.breakEvenMonths} mo</div>
                      ) : null}
                    </Td>
                    <Td className="whitespace-nowrap text-right">
                      {r.offer.url ? (
                        <Button size="sm" variant="ghost" asChild>
                          <a
                            href={r.offer.url}
                            target="_blank"
                            rel="noreferrer noopener"
                            aria-label={`Open ${r.offer.name}`}
                          >
                            <ExternalLink />
                          </a>
                        </Button>
                      ) : null}
                      {editable && row ? (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Edit ${r.offer.name}`}
                            onClick={() => setEditing(row)}
                          >
                            <Pencil />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Delete ${r.offer.name}`}
                            onClick={() =>
                              confirm(`Delete the offer "${r.offer.name}"?`) && del.mutate(r.offer.id)
                            }
                          >
                            <Trash2 />
                          </Button>
                        </>
                      ) : null}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      ) : (
        <EmptyState icon={BadgePercent} title="No offers yet">
          Add an offer you've seen (a flyer, a call with the provider, a website) to compare it with what you
          pay.
        </EmptyState>
      )}
      {editing ? (
        <OfferDialog
          siteId={siteId}
          offer={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

export default function DealsPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const [url, setUrl] = useUrlState();
  const tab = url.tab === 'bills' ? 'bills' : 'prices';
  return (
    <div className="space-y-5">
      <PageHeader
        icon={BadgePercent}
        title="Deals"
        description="Watch part prices for a good moment to buy, and check offers against the bills you pay."
      />
      <Tabs value={tab} onValueChange={(t) => setUrl({ tab: t === 'bills' ? 'bills' : undefined })}>
        <TabsList>
          <TabsTrigger value="prices">Price watch</TabsTrigger>
          <TabsTrigger value="bills">Bill check</TabsTrigger>
        </TabsList>
        <TabsContent value="prices" className="mt-4">
          <PriceWatchTab editable={can('editor')} owner={can('owner')} />
        </TabsContent>
        <TabsContent value="bills" className="mt-4">
          {siteId ? <BillCheckTab siteId={siteId} editable={can('editor')} /> : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
