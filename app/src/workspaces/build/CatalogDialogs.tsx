/** Catalog dialogs: item editor (typed specs + price history), side-by-side compare, and the picker. */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Copy, Plus, Search, Star, Trash2 } from 'lucide-react';
import {
  catalogCategories,
  categoryLabel,
  formatMoney,
  type CatalogListItem,
  type CatalogSpecs,
  type SpecField,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { BUILD_KEYS, useApiMutation, useCatalog, useCatalogItem, usePrices } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field } from '@/components/common/common';
import { formatSpecValue, SpecForm, specSummary } from './specs';

export const useCatalogMutation = <TVars, TResult = unknown>(fn: (vars: TVars) => Promise<TResult>) =>
  useApiMutation(fn, BUILD_KEYS);

export function CategorySelect({
  value,
  onChange,
  id,
  allLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
  allLabel?: string;
}) {
  const groups = useMemo(() => {
    const m = new Map<string, Array<{ id: string; label: string }>>();
    for (const c of catalogCategories.list()) m.set(c.group, [...(m.get(c.group) ?? []), c]);
    return [...m];
  }, []);
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      {allLabel != null ? <option value="">{allLabel}</option> : null}
      {groups.map(([g, list]) => (
        <optgroup key={g} label={g}>
          {list.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  );
}

export function Stars({ value }: { value: number | null }) {
  if (!value) return <span className="text-muted">—</span>;
  return (
    <span className="inline-flex text-warn" aria-label={`${value} of 5`}>
      {Array.from({ length: value }, (_, i) => (
        <Star key={i} className="size-3 fill-current" />
      ))}
    </span>
  );
}

export function ItemBadges({ item }: { item: Pick<CatalogListItem, 'isGeneric' | 'verifySpecs'> }) {
  return (
    <>
      {item.isGeneric ? <Badge>generic</Badge> : null}
      {item.verifySpecs ? (
        <Badge
          tone="warn"
          title="Specs came from a pack and haven't been checked against the vendor's datasheet"
        >
          verify specs
        </Badge>
      ) : null}
    </>
  );
}

/** Create (item = null) or edit a catalog item. */
export function CatalogItemDialog({
  itemId,
  defaultCategory,
  onClose,
  onSaved,
}: {
  itemId: string | null;
  defaultCategory?: string;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const detail = useCatalogItem(itemId ?? undefined);
  if (itemId && !detail.data)
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent title="Catalog item">
          {detail.error ? <ErrorBox error={detail.error} /> : <Spinner />}
        </DialogContent>
      </Dialog>
    );
  return (
    <ItemForm
      key={itemId ?? 'new'}
      item={detail.data ?? null}
      defaultCategory={defaultCategory}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function ItemForm({
  item,
  defaultCategory,
  onClose,
  onSaved,
}: {
  item:
    | (CatalogListItem & {
        usedInBuilds: Array<{ id: string; name: string }>;
        devices: Array<{ id: string; name: string }>;
      })
    | null;
  defaultCategory?: string;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const { units, can } = useApp();
  const editable = can('editor');
  const [category, setCategory] = useState(item?.category ?? defaultCategory ?? 'switch');
  const [name, setName] = useState(item?.name ?? '');
  const [vendor, setVendor] = useState(item?.vendor ?? '');
  const [model, setModel] = useState(item?.model ?? '');
  const [isGeneric, setGeneric] = useState(item?.isGeneric ?? false);
  const [verifySpecs, setVerify] = useState(item?.verifySpecs ?? false);
  const [rating, setRating] = useState(item?.rating ?? 0);
  const [tags, setTags] = useState((item?.tags ?? []).join(', '));
  const [notes, setNotes] = useState(item?.notes ?? '');
  const [specs, setSpecs] = useState<CatalogSpecs>(item?.specs ?? {});

  const save = useCatalogMutation(() => {
    const body = {
      category,
      name: name.trim(),
      vendor: vendor.trim() || null,
      model: model.trim() || null,
      isGeneric,
      verifySpecs,
      rating: rating || null,
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      notes: notes.trim() || null,
      specs,
    };
    return item
      ? api.patch<{ id: string }>(`/catalog/items/${item.id}`, body)
      : api.post<{ id: string }>('/catalog/items', body);
  });
  const remove = useCatalogMutation(() => api.del(`/catalog/items/${item!.id}`));
  const duplicate = useCatalogMutation(() =>
    api.post<{ id: string }>(`/catalog/items/${item!.id}/duplicate`),
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="w-[min(860px,calc(100vw-2rem))]"
        title={item ? item.name : 'New catalog item'}
        description={
          item?.packId
            ? `From the ${item.packId} pack. A newer version of the pack can overwrite edits here; duplicate it to keep your own copy.`
            : 'Specs drive the compatibility checks, so fill in what you know.'
        }
        footer={
          <>
            {item && editable ? (
              <>
                <Button
                  variant="ghost"
                  className="mr-auto text-danger"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(undefined, { onSuccess: onClose })}
                >
                  <Trash2 /> Delete
                </Button>
                <Button
                  variant="secondary"
                  disabled={duplicate.isPending}
                  onClick={() => duplicate.mutate(undefined, { onSuccess: (r) => onSaved?.(r.id) })}
                >
                  <Copy /> Duplicate
                </Button>
              </>
            ) : null}
            <Button variant="ghost" onClick={onClose}>
              {editable ? 'Cancel' : 'Close'}
            </Button>
            {editable ? (
              <Button
                disabled={!name.trim() || save.isPending}
                onClick={() =>
                  save.mutate(undefined, {
                    // Close first so a parent that reopens the saved item (the catalog page) wins.
                    onSuccess: (r) => {
                      onClose();
                      onSaved?.(r.id);
                    },
                  })
                }
              >
                Save
              </Button>
            ) : null}
          </>
        }
      >
        <fieldset disabled={!editable} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
            <Field label="Name" htmlFor="ci-name">
              <Input id="ci-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Category" htmlFor="ci-cat">
              <CategorySelect id="ci-cat" value={category} onChange={setCategory} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_140px]">
            <Field label="Vendor" htmlFor="ci-vendor">
              <Input id="ci-vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} />
            </Field>
            <Field label="Model" htmlFor="ci-model">
              <Input id="ci-model" value={model} onChange={(e) => setModel(e.target.value)} />
            </Field>
            <Field label="Rating" htmlFor="ci-rating">
              <Select id="ci-rating" value={rating} onChange={(e) => setRating(Number(e.target.value))}>
                <option value={0}>—</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {'★'.repeat(n)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="flex flex-wrap gap-5 text-sm">
            <label className="flex items-center gap-2">
              <Checkbox checked={isGeneric} onChange={(e) => setGeneric(e.target.checked)} /> Generic (not a
              specific model)
            </label>
            <label className="flex items-center gap-2">
              <Checkbox checked={verifySpecs} onChange={(e) => setVerify(e.target.checked)} /> Specs need
              verifying
            </label>
          </div>
          <section aria-label="Specs">
            <h4 className="mb-2 text-sm font-semibold">Specs</h4>
            <SpecForm category={category} value={specs} onChange={setSpecs} units={units} />
          </section>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Tags" htmlFor="ci-tags" hint="Comma-separated">
              <Input id="ci-tags" value={tags} onChange={(e) => setTags(e.target.value)} />
            </Field>
            <Field label="Notes" htmlFor="ci-notes">
              <Textarea
                id="ci-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="min-h-9"
              />
            </Field>
          </div>
        </fieldset>
        {item ? <PriceHistory itemId={item.id} editable={editable} /> : null}
        {item && (item.usedInBuilds.length || item.devices.length) ? (
          <p className="mt-4 text-sm text-muted">
            Used in{' '}
            {item.usedInBuilds.map((b, i) => (
              <span key={b.id}>
                {i ? ', ' : ''}
                <Link
                  to="/build/part-picker"
                  search={{ build: b.id }}
                  className="text-accent hover:underline"
                >
                  {b.name}
                </Link>
              </span>
            ))}
            {item.usedInBuilds.length && item.devices.length ? '; ' : ''}
            {item.devices.length ? `${item.devices.length} device(s) in inventory` : ''}.
          </p>
        ) : null}
        <ErrorBox
          error={save.error ? errorMessage(save.error) : remove.error ? errorMessage(remove.error) : null}
        />
      </DialogContent>
    </Dialog>
  );
}

function PriceHistory({ itemId, editable }: { itemId: string; editable: boolean }) {
  const { display } = useApp();
  const prices = usePrices(itemId);
  const [store, setStore] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const add = useCatalogMutation(() =>
    api.post('/catalog/prices', {
      itemId,
      store: store.trim(),
      priceCents: Math.round(Number(amount) * 100),
      currency: display?.currency ?? 'USD',
      observedAt: date,
    }),
  );
  const del = useCatalogMutation((id: string) => api.del(`/catalog/prices/${id}`));
  return (
    <section aria-label="Price history" className="mt-5">
      <h4 className="mb-2 text-sm font-semibold">Price history</h4>
      <p className="mb-2 text-xs text-muted">
        Entered by hand. The newest observation is the item&apos;s price in builds. (Automatic price lookup is
        an opt-in extension, off by default.)
      </p>
      {prices.data?.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>Store</Th>
              <Th className="text-right">Price</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {prices.data.map((p) => (
              <tr key={p.id}>
                <Td>{p.observedAt}</Td>
                <Td>{p.store}</Td>
                <Td className="text-right tabular-nums">{formatMoney(p.priceCents, p.currency)}</Td>
                <Td className="w-8">
                  {editable ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Delete price"
                      onClick={() => del.mutate(p.id)}
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <p className="text-sm text-muted">No prices yet.</p>
      )}
      {editable ? (
        <div className="mt-2 grid grid-cols-[1fr_110px_150px_auto] items-end gap-2">
          <Field label="Store" htmlFor="pr-store">
            <Input id="pr-store" value={store} onChange={(e) => setStore(e.target.value)} />
          </Field>
          <Field label={`Price (${display?.currency ?? 'USD'})`} htmlFor="pr-amount">
            <Input
              id="pr-amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
          <Field label="Seen on" htmlFor="pr-date">
            <Input id="pr-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Button
            variant="secondary"
            disabled={!store.trim() || !(Number(amount) >= 0) || amount === '' || add.isPending}
            onClick={() =>
              add.mutate(undefined, {
                onSuccess: () => {
                  setStore('');
                  setAmount('');
                },
              })
            }
          >
            <Plus /> Add price
          </Button>
        </div>
      ) : null}
      <ErrorBox error={add.error ? errorMessage(add.error) : null} />
    </section>
  );
}

/** Side by side: every spec field of the items' categories, differences highlighted. */
export function CompareDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { units, display } = useApp();
  const q = useCatalog({ ids: ids.join(',') }, ids.length > 0);
  const items = ids.map((id) => q.data?.find((i) => i.id === id)).filter((i): i is CatalogListItem => !!i);
  const fields: SpecField[] = [];
  for (const it of items)
    for (const f of catalogCategories.get(it.category)?.fields ?? [])
      if (!fields.some((x) => x.key === f.key)) fields.push(f);
  const rows: Array<[string, string[]]> = [
    ['Category', items.map((i) => categoryLabel(i.category))],
    ['Vendor / model', items.map((i) => [i.vendor, i.model].filter(Boolean).join(' ') || '—')],
    ['Price', items.map((i) => formatMoney(i.latestPriceCents, i.latestCurrency ?? display?.currency))],
    ...fields
      .map((f): [string, string[]] => [
        f.label,
        items.map((i) => formatSpecValue(f, (i.specs as Record<string, unknown>)[f.key], units)),
      ])
      .filter(([, vals]) => vals.some((v) => v !== '—')),
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Compare"
        className="w-[min(1100px,calc(100vw-2rem))]"
        description="Rows where the items differ are highlighted."
      >
        {q.isLoading ? (
          <Spinner />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <thead>
                <tr>
                  <Th />
                  {items.map((i) => (
                    <Th key={i.id} className="min-w-44 align-bottom text-fg">
                      <div className="text-sm font-semibold">{i.name}</div>
                      <div className="mt-1 flex gap-1">
                        <ItemBadges item={i} />
                      </div>
                    </Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(([label, vals]) => {
                  const differs = new Set(vals).size > 1;
                  return (
                    <tr key={label} className={cn(differs && 'bg-accent/5')}>
                      <Td className="text-xs whitespace-nowrap text-muted">{label}</Td>
                      {vals.map((v, j) => (
                        <Td key={j} className={cn(differs && 'font-medium')}>
                          {v}
                        </Td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Pick a catalog item (optionally limited to one category) to add to a build. */
export function CatalogPicker({
  category: initial,
  title,
  onPick,
  onClose,
}: {
  category?: string;
  title?: string;
  onPick: (item: CatalogListItem) => void;
  onClose: () => void;
}) {
  const { units, display, can } = useApp();
  const [category, setCategory] = useState(initial ?? '');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const list = useCatalog({ category: category || undefined, q: q.trim() || undefined });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title ?? 'Add a part'} className="w-[min(900px,calc(100vw-2rem))]">
        <div className="mb-3 grid gap-2 sm:grid-cols-[1fr_240px_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" />
            <Input
              autoFocus
              aria-label="Search the catalog"
              placeholder="Search name, vendor, model"
              className="pl-8"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <CategorySelect value={category} onChange={setCategory} allLabel="All categories" />
          {can('editor') ? (
            <Button variant="secondary" onClick={() => setCreating(true)}>
              <Plus /> New item
            </Button>
          ) : null}
        </div>
        {list.isLoading ? (
          <Spinner />
        ) : !list.data?.length ? (
          <EmptyState title="Nothing matches">Try another search, or add the part to the catalog.</EmptyState>
        ) : (
          <ul
            className="divide-y divide-border/60 rounded-md border border-border"
            aria-label="Catalog items"
          >
            {list.data.map((i) => (
              <li key={i.id} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                    {i.name} <ItemBadges item={i} />
                  </div>
                  <div className="truncate text-xs text-muted">
                    {categoryLabel(i.category)} · {specSummary(i.category, i.specs, units) || 'no specs yet'}
                  </div>
                </div>
                <span className="text-sm tabular-nums">
                  {formatMoney(i.latestPriceCents, i.latestCurrency ?? display?.currency)}
                </span>
                <Button size="sm" onClick={() => onPick(i)} aria-label={`Add ${i.name}`}>
                  Add
                </Button>
              </li>
            ))}
          </ul>
        )}
        {creating ? (
          <CatalogItemDialog
            itemId={null}
            defaultCategory={category || undefined}
            onClose={() => setCreating(false)}
            onSaved={() => setQ('')}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
