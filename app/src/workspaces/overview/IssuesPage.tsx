/**
 * Overview → Issues: the lint engine's report for this site. Findings refresh live (the server
 * re-runs lint after every change and pushes a `lint` event). A finding can be suppressed with a
 * reason; it keeps its stable key, so it stays suppressed until the problem itself changes.
 */
import { useMemo, useState } from 'react';
import { ListChecks, ShieldCheck } from 'lucide-react';
import { LINT_SEVERITIES, type LintFinding, type LintSeverity } from '@homenet/shared';
import { useApp, useSiteId } from '@/lib/app-state';
import { useLint } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, PageHeader } from '@/components/common/common';
import { FindingRow, SEVERITY_TONE, SeverityIcon, useSuppress } from '@/workspaces/network/common';

export default function IssuesPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const [url, setUrl] = useUrlState();
  const showSuppressed = url.suppressed === 1 || url.suppressed === '1';
  const severity = (url.severity as LintSeverity | undefined) ?? '';
  const category = String(url.category ?? '');
  const q = useLint(siteId, showSuppressed);
  const { suppress, restore } = useSuppress(siteId);
  const [showRules, setShowRules] = useState(false);

  const findings = useMemo(
    () =>
      (q.data?.findings ?? []).filter(
        (f) => (!severity || f.severity === severity) && (!category || f.category === category),
      ),
    [q.data, severity, category],
  );
  const categories = useMemo(
    () => [...new Set((q.data?.findings ?? []).map((f) => f.category))].sort(),
    [q.data],
  );

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const r = q.data;

  const action = (f: LintFinding) =>
    !can('editor') ? null : f.suppressed ? (
      <Button size="sm" variant="ghost" onClick={() => restore.mutate(f.key)}>
        Restore
      </Button>
    ) : (
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          const reason = prompt('Why is this OK? (optional)');
          if (reason !== null) suppress.mutate({ key: f.key, reason: reason.trim() || null });
        }}
      >
        Suppress
      </Button>
    );

  return (
    <div>
      <PageHeader
        title="Issues"
        icon={ListChecks}
        description="Conflicts and risky settings found by the plan linter. It re-checks after every change."
        actions={
          <span className="text-xs text-muted">
            {r.rules.length} rules · checked {relativeTime(r.ranAt)} in {r.durationMs} ms
          </span>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {LINT_SEVERITIES.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setUrl({ severity: severity === s ? undefined : s })}
            className="cursor-pointer"
            aria-pressed={severity === s}
          >
            <Badge tone={severity === s ? SEVERITY_TONE[s] : 'neutral'} className="px-2 py-1 text-xs">
              <SeverityIcon severity={s} className="size-3.5" /> {r.counts[s]} {s}
              {r.counts[s] === 1 ? '' : 's'}
            </Badge>
          </button>
        ))}
        <Select
          aria-label="Category"
          value={category}
          onChange={(e) => setUrl({ category: e.target.value || undefined })}
          className="h-8 w-44 text-xs"
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-xs text-muted">
          <Checkbox
            checked={showSuppressed}
            onChange={(e) => setUrl({ suppressed: e.target.checked ? 1 : undefined })}
          />
          Show suppressed ({r.counts.suppressed})
        </label>
      </div>

      {findings.length ? (
        <Card>
          <ul className="divide-y divide-border/60" data-testid="lint-findings">
            {findings.map((f) => (
              <FindingRow key={f.key} f={f} action={action(f)} />
            ))}
          </ul>
        </Card>
      ) : (
        <EmptyState title="No issues" icon={ShieldCheck}>
          {severity || category ? 'Nothing matches these filters.' : 'The plan passes every rule.'}
        </EmptyState>
      )}
      <ErrorBox error={suppress.error ?? restore.error} />

      <Card className="mt-6">
        <CardHeader
          title={`Rules (${r.rules.length})`}
          action={
            <Button size="sm" variant="ghost" onClick={() => setShowRules(!showRules)}>
              {showRules ? 'Hide' : 'Show'}
            </Button>
          }
        />
        {showRules ? (
          <ul className="divide-y divide-border/60">
            {r.rules.map((rule) => (
              <li key={rule.id} className="px-4 py-2 text-sm">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{rule.title}</span>
                  <Badge>{rule.category}</Badge>
                  <span className="font-mono text-xs text-muted">{rule.id}</span>
                </div>
                <p className="text-xs text-muted">{rule.description}</p>
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
    </div>
  );
}
