/**
 * A device's hardening checklist. Checks marked "auto" are answered from the plan (firmware,
 * VLAN placement, policy, UPnP exposures); a stored manual answer only counts when the plan can't
 * decide, and "N/A" always wins. Shared by the Hardening page and the device Security tab.
 */
import { useState } from 'react';
import {
  CHECK_STATUSES,
  CHECK_STATUS_LABELS,
  type CheckResult,
  type CheckStatus,
  type DeviceSecurity,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { SECURITY_KEYS, useApiMutation } from '@/lib/queries';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { ErrorBox } from '@/components/common/common';
import { cn } from '@/lib/utils';
import { CHECK_TONE } from './common';

const ACTIVE: Record<CheckStatus, string> = {
  todo: 'bg-panel-2 text-fg',
  pass: 'bg-ok/20 text-ok',
  fail: 'bg-danger/20 text-danger',
  na: 'bg-info/20 text-info',
};

export function Checklist({ sec }: { sec: DeviceSecurity }) {
  const { can } = useApp();
  const put = useApiMutation(
    (v: { checkKey: string; status: CheckStatus; notes: string | null }) =>
      api.put(`/security/devices/${sec.deviceId}/checks`, v),
    SECURITY_KEYS,
  );
  if (!sec.checks.length)
    return <p className="text-sm text-muted">No hardening checks for this kind of device.</p>;
  return (
    <div>
      <ErrorBox error={put.error} />
      <ul className="divide-y divide-border/60" data-testid="checklist">
        {sec.checks.map((c) => (
          <CheckRow
            key={c.key}
            c={c}
            editable={can('editor')}
            busy={put.isPending}
            onSet={(status, notes) => put.mutate({ checkKey: c.key, status, notes })}
          />
        ))}
      </ul>
    </div>
  );
}

function CheckRow({
  c,
  editable,
  busy,
  onSet,
}: {
  c: CheckResult;
  editable: boolean;
  busy: boolean;
  onSet: (status: CheckStatus, notes: string | null) => void;
}) {
  const [notes, setNotes] = useState(c.notes ?? '');
  return (
    <li className="flex flex-wrap items-start gap-3 py-2.5" data-check={c.key}>
      <div className="min-w-56 flex-1">
        <div className="flex items-center gap-2 text-sm font-medium">
          {c.title}
          <span className="text-[11px] font-normal text-muted" title="Weight in the score">
            ×{c.weight}
          </span>
          {c.auto ? (
            <Badge
              tone="info"
              title="Answered from the plan. Your answer only counts when the plan can't tell; N/A always applies."
            >
              auto
            </Badge>
          ) : null}
        </div>
        <p className="text-xs text-muted">{c.help}</p>
        {c.evidence ? <p className="mt-0.5 text-xs text-fg/80">{c.evidence}</p> : null}
        {editable ? (
          <Input
            className="mt-1 h-7 max-w-md text-xs"
            placeholder="Notes"
            aria-label={`Notes for ${c.title}`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => {
              if (notes !== (c.notes ?? '')) onSet(c.status, notes.trim() || null);
            }}
          />
        ) : c.notes ? (
          <p className="mt-0.5 text-xs italic text-muted">{c.notes}</p>
        ) : null}
      </div>
      {editable ? (
        <div
          role="radiogroup"
          aria-label={c.title}
          className="flex overflow-hidden rounded-md border border-border"
        >
          {CHECK_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={c.status === s}
              disabled={busy}
              onClick={() => onSet(s, notes.trim() || null)}
              className={cn(
                'px-2 py-1 text-xs whitespace-nowrap',
                c.status === s ? ACTIVE[s] : 'text-muted hover:bg-panel-2',
              )}
            >
              {CHECK_STATUS_LABELS[s]}
            </button>
          ))}
        </div>
      ) : (
        <Badge tone={CHECK_TONE[c.status]}>{CHECK_STATUS_LABELS[c.status]}</Badge>
      )}
    </li>
  );
}
