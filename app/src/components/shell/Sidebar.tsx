import { Link, useRouterState } from '@tanstack/react-router';
import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { pagePath, registries, useRegistry } from '@/lib/registry';
import { cn } from '@/lib/utils';

/** Workspace navigation, rendered entirely from the registries. */
export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const workspaces = useRegistry(registries.workspaces);
  const pages = useRegistry(registries.pages);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const activeWs = pathname.split('/')[1] ?? '';
  const [open, setOpen] = useState<Record<string, boolean>>({});

  return (
    <nav aria-label="Workspaces" className="flex flex-1 flex-col gap-0.5 p-2 text-sm">
      {workspaces.map((ws) => {
        const wsPages = pages.filter((p) => p.workspace === ws.id);
        const isActive = activeWs === ws.id;
        const expanded = open[ws.id] ?? isActive;
        const single = wsPages.length <= 1;
        const Icon = ws.icon;
        return (
          <div key={ws.id} className={cn(ws.id === 'settings' && 'mt-auto border-t border-border pt-2')}>
            <div className="flex items-center">
              <Link
                to={single ? `/${ws.id}` : pagePath(wsPages[0]!)}
                onClick={onNavigate}
                className={cn(
                  'flex flex-1 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-muted hover:bg-panel-2 hover:text-fg',
                  isActive && 'bg-panel-2 text-fg',
                )}
                title={ws.description}
              >
                <Icon className={cn('size-4', isActive && 'text-accent')} />
                <span className="font-medium">{ws.label}</span>
              </Link>
              {!single ? (
                <button
                  type="button"
                  aria-label={`${expanded ? 'Collapse' : 'Expand'} ${ws.label}`}
                  aria-expanded={expanded}
                  onClick={() => setOpen((o) => ({ ...o, [ws.id]: !expanded }))}
                  className="rounded p-1 text-muted hover:bg-panel-2 hover:text-fg"
                >
                  <ChevronRight className={cn('size-3.5 transition-transform', expanded && 'rotate-90')} />
                </button>
              ) : null}
            </div>
            {!single && expanded ? (
              <div className="mt-0.5 mb-1 ml-[1.15rem] flex flex-col border-l border-border pl-2">
                {wsPages.map((p) => {
                  const href = pagePath(p);
                  const active = pathname === href || pathname.startsWith(`${href}/`);
                  return (
                    <Link
                      key={p.id}
                      to={href}
                      onClick={onNavigate}
                      className={cn(
                        'flex items-center justify-between rounded px-2 py-1 text-[13px] text-muted hover:text-fg',
                        active && 'bg-accent/10 text-fg',
                      )}
                    >
                      <span>{p.label}</span>
                      {!p.component && p.phase ? (
                        <span className="text-[10px] text-muted/60">P{p.phase}</span>
                      ) : null}
                    </Link>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}
