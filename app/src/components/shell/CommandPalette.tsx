import { Command } from 'cmdk';
import { Dialog as D } from 'radix-ui';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ArrowRight, FileText, Search } from 'lucide-react';
import { useApp } from '@/lib/app-state';
import { searchApi } from '@/lib/queries';
import { pagePath, registries, useRegistry, type CommandContext } from '@/lib/registry';
import { Spinner } from '@/components/ui/misc';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const itemCls =
  'flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm data-[selected=true]:bg-panel-2 [&_svg]:size-4 [&_svg]:text-muted';
const groupCls =
  '[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted';

/** Ctrl/⌘+K palette: server search results, every registered page, and registered commands. */
export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const app = useApp();
  const navigate = useNavigate();
  const pages = useRegistry(registries.pages);
  const workspaces = useRegistry(registries.workspaces);
  const commands = useRegistry(registries.commands);
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 150);
  const siteId = app.site?.id ?? '';

  const results = useQuery({
    queryKey: ['search', siteId, dq],
    queryFn: () => searchApi(siteId, dq),
    enabled: open && dq.length >= 2 && !!siteId,
    staleTime: 5_000,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) setQ('');
  }, [open]);

  const go = (to: string) => {
    onOpenChange(false);
    // Targets may carry a query string (e.g. /build/part-picker?build=…); pass it as search params.
    const u = new URL(to, location.origin);
    void navigate({ to: u.pathname, search: Object.fromEntries(u.searchParams) as never });
  };
  const ctx: CommandContext = {
    navigate: go,
    siteId,
    toggleUnits: () => app.setUnits(app.units === 'metric' ? 'imperial' : 'metric'),
    toggleCloset: () => app.setCloset(!app.closet),
  };
  const wsLabel = (id: string) => workspaces.find((w) => w.id === id)?.label ?? id;
  const groups = [...new Set(commands.map((c) => c.group))];

  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <D.Content
          aria-label="Command palette"
          className="fixed top-[12vh] left-1/2 z-50 w-[min(640px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-panel shadow-2xl"
        >
          <D.Title className="sr-only">Command palette</D.Title>
          <D.Description className="sr-only">Search the plan, jump to a page or run a command</D.Description>
          <Command label="Command palette" loop>
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search className="size-4 text-muted" />
              <Command.Input
                value={q}
                onValueChange={setQ}
                placeholder="Search devices, services, rooms… or type a page or command"
                className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
              />
              {results.isFetching ? <Spinner /> : null}
            </div>
            <Command.List className="max-h-[60vh] overflow-y-auto p-1.5">
              <Command.Empty className="px-3 py-6 text-center text-sm text-muted">No matches.</Command.Empty>

              {results.data?.length ? (
                <Command.Group heading="In this site" className={groupCls}>
                  {results.data.map((h) => (
                    <Command.Item
                      key={`${h.entityType}:${h.entityId}`}
                      value={`hit ${h.title} ${h.snippet} ${h.entityId}`}
                      onSelect={() => go(h.url)}
                      className={itemCls}
                    >
                      <FileText />
                      <span className="font-medium">{h.title}</span>
                      <span
                        className="truncate text-xs text-muted"
                        // snippet() marks matches with [ ]; render them as <mark> safely
                        dangerouslySetInnerHTML={{
                          __html: h.snippet
                            .replace(/&/g, '&amp;')
                            .replace(/</g, '&lt;')
                            .replace(/\[/g, '<mark>')
                            .replace(/\]/g, '</mark>'),
                        }}
                      />
                      <span className="ml-auto text-[11px] text-muted">{h.entityType.replace('_', ' ')}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              {groups.map((g) => (
                <Command.Group key={g} heading={g} className={groupCls}>
                  {commands
                    .filter((c) => c.group === g)
                    .map((c) => {
                      const Icon = c.icon ?? ArrowRight;
                      return (
                        <Command.Item
                          key={c.id}
                          value={`cmd ${c.label} ${(c.keywords ?? []).join(' ')}`}
                          onSelect={() => {
                            onOpenChange(false);
                            c.run(ctx);
                          }}
                          className={itemCls}
                        >
                          <Icon />
                          {c.label}
                        </Command.Item>
                      );
                    })}
                </Command.Group>
              ))}

              <Command.Group heading="Go to" className={groupCls}>
                {pages.map((p) => {
                  const Icon = p.icon ?? ArrowRight;
                  return (
                    <Command.Item
                      key={p.id}
                      value={`page ${wsLabel(p.workspace)} ${p.label} ${(p.keywords ?? []).join(' ')}`}
                      onSelect={() => go(pagePath(p))}
                      className={itemCls}
                    >
                      <Icon />
                      <span className="text-muted">{wsLabel(p.workspace)} ›</span> {p.label}
                      {!p.component && p.phase ? (
                        <span className="ml-auto text-[11px] text-muted">Phase {p.phase}</span>
                      ) : null}
                    </Command.Item>
                  );
                })}
              </Command.Group>
            </Command.List>
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
