/** Small building blocks shared by the network pages, the device tabs and the Issues page. */
import { Link } from '@tanstack/react-router';
import { AlertOctagon, AlertTriangle, Info } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  vlanColor,
  type LintFinding,
  type LintSeverity,
  type PolicyAction,
  type Vlan,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { NET_KEYS, useApiMutation, useLint } from '@/lib/queries';
import { Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

/** A mutation that refreshes every network view (and lint) in this tab when it succeeds. */
export const useNetMutation = <TVars, TResult = unknown>(fn: (vars: TVars) => Promise<TResult>) =>
  useApiMutation(fn, NET_KEYS);

/** Colored VLAN label. Accepts any object with vid/name/color, so summaries and access rows work. */
export function VlanChip({
  vlan,
  className,
}: {
  vlan: Pick<Vlan, 'vid' | 'name' | 'color'> | null | undefined;
  className?: string;
}) {
  if (!vlan) return <span className="text-muted">—</span>;
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm whitespace-nowrap', className)}>
      <span
        className="size-2.5 shrink-0 rounded-sm"
        style={{ background: vlanColor(vlan.vid, vlan.color) }}
        aria-hidden
      />
      <span className="font-mono text-xs text-muted">{vlan.vid}</span>
      {vlan.name}
    </span>
  );
}

const ACTION_TONE = { allow: 'ok', limited: 'warn', deny: 'danger', scheduled: 'info' } as const;

export function ActionBadge({
  action,
  className,
  children,
}: {
  action: PolicyAction | 'scheduled';
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Badge tone={ACTION_TONE[action]} className={className}>
      {children ?? action}
    </Badge>
  );
}

export const SEVERITY_TONE = { error: 'danger', warning: 'warn', info: 'info' } as const;

export function SeverityIcon({ severity, className }: { severity: LintSeverity; className?: string }) {
  const Icon = severity === 'error' ? AlertOctagon : severity === 'warning' ? AlertTriangle : Info;
  const tone = severity === 'error' ? 'text-danger' : severity === 'warning' ? 'text-warn' : 'text-info';
  return <Icon className={cn('size-4 shrink-0', tone, className)} aria-label={severity} />;
}

/** One finding: severity, message, linked objects and the fix hint. `action` renders on the right. */
export function FindingRow({ f, action }: { f: LintFinding; action?: ReactNode }) {
  return (
    <li className={cn('flex items-start gap-3 px-4 py-2.5 text-sm', f.suppressed && 'opacity-55')}>
      <SeverityIcon severity={f.severity} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <p className={cn(f.suppressed && 'line-through')}>{f.message}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
          <Badge>{f.category}</Badge>
          <span className="font-mono">{f.ruleId}</span>
          {f.entity ? <RefLink url={f.url}>{f.entity.label}</RefLink> : null}
          {f.related.map((r) => (
            <span key={`${r.type}:${r.id}`}>· {r.label}</span>
          ))}
        </div>
        {f.fixHint ? <p className="mt-1 text-xs text-muted">Fix: {f.fixHint}</p> : null}
      </div>
      {action}
    </li>
  );
}

export function RefLink({
  url,
  children,
  className = 'text-accent hover:underline',
}: {
  url: string | null;
  children: ReactNode;
  className?: string;
}) {
  if (!url) return <span>{children}</span>;
  // Finding URLs are app routes with an optional query string (e.g. /network/ip-plan?subnet=…).
  const [path, query] = url.split('?');
  const search = Object.fromEntries(new URLSearchParams(query ?? ''));
  return (
    <Link to={path as '/'} search={search as never} className={className}>
      {children}
    </Link>
  );
}

/** Suppress or restore a finding by its stable key. */
export function useSuppress(siteId: string) {
  const suppress = useApiMutation(
    (v: { key: string; reason: string | null }) => api.post('/lint/suppress', { siteId, ...v }),
    [['lint']],
  );
  const restore = useApiMutation(
    (key: string) =>
      api.del(`/lint/suppress?siteId=${encodeURIComponent(siteId)}&key=${encodeURIComponent(key)}`),
    [['lint']],
  );
  return { suppress, restore };
}

/** Parse "443/tcp, 53/udp" into a list; the server validates each entry. */
export const parsePorts = (s: string): string[] =>
  s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Findings that mention one object (as the subject or a related party), shown on its page. */
export function IssuesBanner({ siteId, entityId }: { siteId: string; entityId: string }) {
  const q = useLint(siteId);
  const mine = (q.data?.findings ?? []).filter(
    (f) => f.entity?.id === entityId || f.related.some((r) => r.id === entityId),
  );
  if (!mine.length) return null;
  const worst = mine.some((f) => f.severity === 'error') ? 'border-danger/40' : 'border-warn/40';
  return (
    <div className={cn('mb-4 rounded-lg border bg-panel', worst)} role="status" aria-label="Issues">
      <ul className="divide-y divide-border/60">
        {mine.map((f) => (
          <FindingRow key={f.key} f={f} />
        ))}
      </ul>
    </div>
  );
}
