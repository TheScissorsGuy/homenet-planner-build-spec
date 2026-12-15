import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { AuditEvent } from '@homenet/shared';
import { cn, relativeTime } from '@/lib/utils';
import { Badge } from '@/components/ui/misc';

const fmt = (v: unknown): string => {
  if (v == null || v === '') return '∅';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

function Diff({ e }: { e: AuditEvent }) {
  const keys =
    e.op === 'update'
      ? e.changedKeys
      : Object.keys(e.after ?? e.before ?? {}).filter((k) => !['createdAt', 'updatedAt'].includes(k));
  return (
    <table className="mt-2 w-full text-xs">
      <thead>
        <tr className="text-muted">
          <th className="w-40 py-1 text-left font-medium">Field</th>
          {e.op !== 'create' ? <th className="py-1 text-left font-medium">Before</th> : null}
          {e.op !== 'delete' ? <th className="py-1 text-left font-medium">After</th> : null}
        </tr>
      </thead>
      <tbody className="font-mono">
        {keys.map((k) => (
          <tr key={k} className="align-top">
            <td className="py-0.5 pr-2 text-muted">{k}</td>
            {e.op !== 'create' ? (
              <td className="py-0.5 pr-2 break-all text-danger/90">{fmt(e.before?.[k])}</td>
            ) : null}
            {e.op !== 'delete' ? <td className="py-0.5 break-all text-ok">{fmt(e.after?.[k])}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const OP_TONE = { create: 'ok', update: 'info', delete: 'danger' } as const;

/** Expandable list of audit events with before/after diffs. */
export function AuditTrail({ events, showEntity = false }: { events: AuditEvent[]; showEntity?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!events.length) return <p className="text-sm text-muted">No changes recorded.</p>;
  return (
    <ul className="divide-y divide-border/60 rounded-lg border border-border">
      {events.map((e) => (
        <li key={e.id} className="px-3 py-2">
          <button
            type="button"
            className="flex w-full items-center gap-3 text-left text-sm"
            aria-expanded={open === e.id}
            onClick={() => setOpen(open === e.id ? null : e.id)}
          >
            <ChevronRight
              className={cn(
                'size-3.5 shrink-0 text-muted transition-transform',
                open === e.id && 'rotate-90',
              )}
            />
            <span className="w-28 shrink-0 text-xs text-muted" title={new Date(e.ts).toLocaleString()}>
              {relativeTime(e.ts)}
            </span>
            <Badge tone={OP_TONE[e.op]}>{e.op}</Badge>
            {showEntity ? (
              <span className="shrink-0 text-xs text-muted">{e.entityType.replace('_', ' ')}</span>
            ) : null}
            <span className="min-w-0 flex-1 truncate">{e.summary}</span>
            <span className="shrink-0 text-xs text-muted">{e.actorName}</span>
          </button>
          {open === e.id ? <Diff e={e} /> : null}
        </li>
      ))}
    </ul>
  );
}
