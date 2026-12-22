/**
 * Build → Catalog: the local component catalog (§6.1). Category sidebar, search, typed specs,
 * manual price history, side-by-side compare (up to 4), and catalog packs (JSON import/export).
 */
import { useMemo, useRef, useState } from 'react';
import { Columns3, Download, Package, Plus, Search, Trash2, Upload } from 'lucide-react';
import { catalogCategories, categoryLabel, formatMoney } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useCatalog, usePacks } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox, Input } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, PageHeader } from '@/components/common/common';
import { CatalogItemDialog, CompareDialog, ItemBadges, Stars, useCatalogMutation } from './CatalogDialogs';
import { specSummary } from './specs';
import { withBase } from '@/lib/base';

const MAX_COMPARE = 4;

export default function CatalogPage() {
  const { units, display, can } = useApp();
  const [url, setUrl] = useUrlState();
  const category = String(url.cat ?? '');
  const [q, setQ] = useState(String(url.q ?? ''));
  const compare = String(url.compare ?? '')
    .split(',')
    .filter(Boolean);
  const all = useCatalog({ q: q.trim() || undefined });
  const items = useMemo(
    () => (all.data ?? []).filter((i) => !category || i.category === category),
    [all.data, category],
  );
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of all.data ?? []) m.set(i.category, (m.get(i.category) ?? 0) + 1);
    return m;
  }, [all.data]);
  const groups = useMemo(() => {
    const m = new Map<string, Array<{ id: string; label: string }>>();
    for (const c of catalogCategories.list()) m.set(c.group, [...(m.get(c.group) ?? []), c]);
    return [...m];
  }, []);
  const toggleCompare = (id: string) => {
    const next = compare.includes(id)
      ? compare.filter((x) => x !== id)
      : [...compare, id].slice(-MAX_COMPARE);
    setUrl({ compare: next.join(',') || undefined });
  };

  return (
    <div>
      <PageHeader
        title="Catalog"
        icon={Package}
        description="Parts you might buy, with the specs the Part Picker checks. Generic items carry typical prices; named models from packs are marked “verify specs”."
        actions={
          <>
            <Button
              variant="secondary"
              disabled={compare.length < 2}
              onClick={() => setUrl({ comparing: 1 })}
              title="Tick 2–4 items to compare"
            >
              <Columns3 /> Compare{compare.length ? ` (${compare.length})` : ''}
            </Button>
            {can('editor') ? (
              <Button onClick={() => setUrl({ item: 'new' })}>
                <Plus /> New item
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid gap-5 lg:grid-cols-[220px_1fr]">
        <aside className="space-y-4">
          <nav aria-label="Categories" className="space-y-3 text-sm">
            <button
              className={cn(
                'flex w-full items-center justify-between rounded px-2 py-1 text-left hover:bg-panel-2',
                !category && 'bg-panel-2 font-medium text-fg',
              )}
              onClick={() => setUrl({ cat: undefined })}
            >
              All parts <span className="text-xs text-muted">{all.data?.length ?? ''}</span>
            </button>
            {groups.map(([g, list]) => (
              <div key={g}>
                <div className="px-2 pb-1 text-[11px] font-medium tracking-wide text-muted uppercase">
                  {g}
                </div>
                {list.map((c) => (
                  <button
                    key={c.id}
                    className={cn(
                      'flex w-full items-center justify-between rounded px-2 py-1 text-left text-muted hover:bg-panel-2 hover:text-fg',
                      category === c.id && 'bg-panel-2 font-medium text-fg',
                    )}
                    onClick={() => setUrl({ cat: c.id })}
                  >
                    {c.label}
                    <span className="text-xs">{counts.get(c.id) ?? 0}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <PacksCard />
        </aside>
        <div className="min-w-0">
          <div className="relative mb-3 max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" />
            <Input
              aria-label="Search the catalog"
              placeholder="Search name, vendor, model"
              className="pl-8"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setUrl({ q: e.target.value || undefined });
              }}
            />
          </div>
          {all.isLoading ? (
            <Spinner />
          ) : all.error ? (
            <ErrorBox error={all.error} />
          ) : !items.length ? (
            <EmptyState title="No parts here yet" icon={Package}>
              {can('editor') ? 'Add one with “New item”, or import a catalog pack.' : 'Nothing matches.'}
            </EmptyState>
          ) : (
            <Card className="overflow-x-auto">
              <Table>
                <thead>
                  <tr>
                    <Th className="w-8">
                      <span className="sr-only">Compare</span>
                    </Th>
                    <Th>Part</Th>
                    {!category ? <Th>Category</Th> : null}
                    <Th>Specs</Th>
                    <Th className="text-right">Price</Th>
                    <Th>Rating</Th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.id} className="hover:bg-panel-2/50">
                      <Td>
                        <Checkbox
                          aria-label={`Compare ${i.name}`}
                          checked={compare.includes(i.id)}
                          onChange={() => toggleCompare(i.id)}
                        />
                      </Td>
                      <Td>
                        <button
                          className="text-left font-medium hover:text-accent"
                          onClick={() => setUrl({ item: i.id })}
                        >
                          {i.name}
                        </button>
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          <ItemBadges item={i} />
                          {i.packId ? <Badge>{i.packId}</Badge> : null}
                        </div>
                      </Td>
                      {!category ? (
                        <Td className="whitespace-nowrap text-muted">{categoryLabel(i.category)}</Td>
                      ) : null}
                      <Td className="text-xs text-muted">{specSummary(i.category, i.specs, units) || '—'}</Td>
                      <Td className="text-right whitespace-nowrap tabular-nums">
                        {formatMoney(i.latestPriceCents, i.latestCurrency ?? display?.currency)}
                      </Td>
                      <Td>
                        <Stars value={i.rating} />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
        </div>
      </div>
      {url.item ? (
        <CatalogItemDialog
          itemId={url.item === 'new' ? null : String(url.item)}
          defaultCategory={category || undefined}
          onClose={() => setUrl({ item: undefined })}
          onSaved={(id) => setUrl({ item: id })}
        />
      ) : null}
      {url.comparing ? (
        <CompareDialog ids={compare} onClose={() => setUrl({ comparing: undefined })} />
      ) : null}
    </div>
  );
}

function PacksCard() {
  const { can } = useApp();
  const packs = usePacks();
  const file = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<string | null>(null);
  const importPack = useCatalogMutation((json: unknown) =>
    api.post<{ packId: string; created: number; updated: number; unchanged: number; errors: string[] }>(
      '/catalog/packs/import',
      json,
    ),
  );
  const remove = useCatalogMutation((id: string) => api.del(`/catalog/packs/${id}`));
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setResult(null);
    let json: unknown;
    try {
      json = JSON.parse(await f.text());
    } catch {
      setResult('That file is not JSON.');
      return;
    }
    importPack.mutate(json, {
      onSuccess: (r) =>
        setResult(
          `${r.packId}: ${r.created} added, ${r.updated} updated, ${r.unchanged} unchanged${r.errors.length ? `; ${r.errors.length} skipped (${r.errors[0]})` : ''}.`,
        ),
    });
  };
  return (
    <Card>
      <CardHeader
        title="Packs"
        action={
          can('editor') ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => file.current?.click()}
              disabled={importPack.isPending}
            >
              <Upload /> Import
            </Button>
          ) : null
        }
      />
      <input
        ref={file}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-label="Catalog pack file"
        onChange={(e) => {
          void onFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <ul className="divide-y divide-border/60 text-sm">
        {packs.data?.packs.map((p) => (
          <li key={p.id} className="flex items-center gap-1 px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{p.name}</div>
              <div className="text-xs text-muted">
                {p.itemCount} items{p.version ? ` · v${p.version}` : ''}
                {p.source === 'builtin' ? ' · built-in' : ''}
              </div>
            </div>
            <Button variant="ghost" size="icon-sm" asChild aria-label={`Export ${p.name}`}>
              <a href={withBase(`/api/v1/catalog/packs/${encodeURIComponent(p.id)}/export`)} download>
                <Download />
              </a>
            </Button>
            {can('editor') ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${p.name}`}
                title="Remove the pack. Items a build uses are kept as your own."
                onClick={() => remove.mutate(p.id)}
              >
                <Trash2 />
              </Button>
            ) : null}
          </li>
        ))}
        <li className="flex items-center gap-1 px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="font-medium">Your own items</div>
            <div className="text-xs text-muted">{packs.data?.localItems ?? 0} items</div>
          </div>
          <Button variant="ghost" size="icon-sm" asChild aria-label="Export your own items">
            <a href={withBase('/api/v1/catalog/packs/local/export')} download>
              <Download />
            </a>
          </Button>
        </li>
      </ul>
      {result || importPack.error || remove.error ? (
        <div className="border-t border-border px-3 py-2 text-xs">
          {result ? <p className="text-muted">{result}</p> : null}
          <ErrorBox
            error={
              importPack.error
                ? errorMessage(importPack.error)
                : remove.error
                  ? errorMessage(remove.error)
                  : null
            }
          />
        </div>
      ) : null}
    </Card>
  );
}
