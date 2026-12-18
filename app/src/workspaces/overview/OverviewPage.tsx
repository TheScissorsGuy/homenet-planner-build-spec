import { Link } from '@tanstack/react-router';
import {
  Activity,
  AlertTriangle,
  Cable,
  Globe,
  LayoutDashboard,
  Plus,
  Search,
  Server,
  Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { formatMoney, round } from '@homenet/shared';
import { useApp, useSiteId } from '@/lib/app-state';
import { registries, useRegistry } from '@/lib/registry';
import { useLint, useOverview, useSecuritySummary } from '@/lib/queries';
import { GradeBadge, ScoreReasons } from '@/workspaces/security/common';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, Spinner } from '@/components/ui/misc';
import { ErrorBox, PageHeader, typeLabel } from '@/components/common/common';
import { FindingRow, SeverityIcon } from '@/workspaces/network/common';

/** Top lint findings with counts; the full list is on Overview → Issues. */
function IssuesCard({ siteId }: { siteId: string }) {
  const q = useLint(siteId);
  const r = q.data;
  return (
    <Card className="mt-4">
      <CardHeader
        title={
          <span className="flex items-center gap-3">
            Issues
            {r ? (
              <span className="flex gap-2 text-xs font-normal text-muted">
                <span className="flex items-center gap-1">
                  <SeverityIcon severity="error" className="size-3.5" /> {r.counts.error}
                </span>
                <span className="flex items-center gap-1">
                  <SeverityIcon severity="warning" className="size-3.5" /> {r.counts.warning}
                </span>
                <span className="flex items-center gap-1">
                  <SeverityIcon severity="info" className="size-3.5" /> {r.counts.info}
                </span>
              </span>
            ) : null}
          </span>
        }
        action={
          <Link to="/overview/issues" className="text-xs text-accent hover:underline">
            All issues
          </Link>
        }
      />
      {q.isLoading ? (
        <div className="p-4">
          <Spinner />
        </div>
      ) : r && r.findings.length ? (
        <ul className="divide-y divide-border/60">
          {r.findings.slice(0, 5).map((f) => (
            <FindingRow key={f.key} f={f} />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-sm text-muted">No issues: the plan passes every lint rule.</p>
      )}
    </Card>
  );
}

function Tile({
  label,
  value,
  sub,
  icon: Icon,
  tone,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  icon: typeof Server;
  tone?: string;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between text-xs text-muted">
        {label}
        <Icon className={`size-4 ${tone ?? 'text-muted'}`} />
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums">{value}</div>
      {sub ? <div className="mt-1 text-xs text-muted">{sub}</div> : null}
    </Card>
  );
}

/** The site's security grade, what costs the most points and the weakest devices. */
function SecurityCard({ siteId }: { siteId: string }) {
  const q = useSecuritySummary(siteId);
  if (!q.data?.site) return null;
  const worst = q.data.devices
    .filter((d) => d.score && d.score.score < 90)
    .sort((a, b) => a.score!.score - b.score!.score)
    .slice(0, 4);
  return (
    <Card className="mt-4" data-testid="security-card">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            Security <GradeBadge score={q.data.site} />
          </span>
        }
        action={
          <Link to="/security/hardening" className="text-xs text-accent">
            Hardening
          </Link>
        }
      />
      <div className="grid gap-4 p-4 md:grid-cols-2">
        <ScoreReasons score={q.data.site} limit={5} />
        {worst.length ? (
          <ul className="space-y-1 text-sm">
            {worst.map((d) => (
              <li key={d.deviceId} className="flex items-center justify-between gap-2">
                <Link
                  to="/security/hardening"
                  search={{ device: d.deviceId }}
                  className="truncate hover:text-accent"
                >
                  {d.name}
                </Link>
                <GradeBadge score={d.score} />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Card>
  );
}

function Bars({ data, total }: { data: Array<[string, number]>; total: number }) {
  return (
    <ul className="space-y-2">
      {data.map(([k, n]) => (
        <li key={k} className="grid grid-cols-[120px_1fr_32px] items-center gap-2 text-sm">
          <span className="truncate text-muted">{k}</span>
          <span className="h-2 rounded bg-panel-2">
            <span
              className="block h-2 rounded bg-accent/80"
              style={{ width: `${(n / Math.max(total, 1)) * 100}%` }}
            />
          </span>
          <span className="text-right tabular-nums">{n}</span>
        </li>
      ))}
    </ul>
  );
}

const SPAN = { 1: 'lg:col-span-1', 2: 'lg:col-span-2', 3: 'lg:col-span-3' } as const;

/** Dashboard widgets from the registry (extensions add theirs here). */
function Widgets() {
  const widgets = useRegistry(registries.widgets);
  if (!widgets.length) return null;
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-3" data-testid="widgets">
      {widgets.map((w) => (
        <Card key={w.id} className={SPAN[w.span ?? 1]}>
          <CardHeader title={w.title} />
          <div className="p-2">
            <w.component />
          </div>
        </Card>
      ))}
    </div>
  );
}

export default function OverviewPage() {
  const siteId = useSiteId();
  const app = useApp();
  const q = useOverview(siteId);
  const price = app.display?.energyPricePerKwh ?? 0.15;

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const o = q.data;
  const monthlyKwh = (o.powerIdleW * 24 * 30) / 1000;
  const byType = Object.entries(o.devices.byType)
    .map(([k, v]) => [typeLabel(k), v] as [string, number])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);

  return (
    <div>
      <PageHeader
        title={app.site?.name ?? 'Overview'}
        icon={LayoutDashboard}
        description="Inventory, issues and recent changes. Live status and capacity forecasts arrive with agents and integrations."
        actions={
          <>
            <Button asChild variant="secondary" size="sm">
              <Link to="/inventory/devices" search={{ new: 1 }}>
                <Plus /> Add device
              </Link>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link to="/settings/audit">
                <Activity /> Activity
              </Link>
            </Button>
          </>
        }
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile
          label="Devices"
          value={o.devices.total}
          icon={Server}
          sub={`${o.devices.byStatus.active ?? 0} active · ${o.devices.byStatus.planned ?? 0} planned · ${o.devices.byStatus.spare ?? 0} spare`}
        />
        <Tile
          label="Services"
          value={o.services.total}
          icon={Globe}
          tone={o.services.byExposure.internet ? 'text-danger' : undefined}
          sub={`${o.services.byExposure.internet ?? 0} exposed to the internet`}
        />
        <Tile
          label="Power (active devices)"
          value={`${round(o.powerIdleW, 0)} W`}
          icon={Zap}
          sub={`idle · up to ${round(o.powerMaxW, 0)} W · ≈ ${formatMoney(Math.round(monthlyKwh * price * 100), app.display?.currency)}/mo`}
        />
        <Tile
          label="Open alerts"
          value={o.openAlerts}
          icon={AlertTriangle}
          tone={o.openAlerts ? 'text-warn' : undefined}
          sub={`${o.rooms} rooms · ${o.racks} racks · ${o.links} cables`}
        />
      </div>

      <IssuesCard siteId={siteId} />
      <SecurityCard siteId={siteId} />
      <Widgets />

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title="Devices by type" />
          <div className="p-4">
            <Bars data={byType} total={byType[0]?.[1] ?? 1} />
          </div>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader
            title="Recent changes"
            action={
              <Link to="/settings/audit" className="text-xs text-accent hover:underline">
                Full audit log
              </Link>
            }
          />
          <ul className="divide-y divide-border/60">
            {o.recent.map((e) => (
              <li key={e.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                <span className="w-24 shrink-0 text-xs text-muted">{relativeTime(e.ts)}</span>
                <span className="min-w-0 flex-1 truncate">{e.summary}</span>
                <span className="shrink-0 text-xs text-muted">{e.actorName}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader title="Quick actions" />
        <div className="flex flex-wrap gap-2 p-4">
          <Button asChild variant="secondary" size="sm">
            <Link to="/inventory/devices" search={{ new: 1 }}>
              <Plus /> Add a device
            </Link>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <Link to="/inventory/services" search={{ new: 1 }}>
              <Plus /> Add a service
            </Link>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))}
          >
            <Search /> Search (Ctrl K)
          </Button>
          <Button variant="secondary" size="sm" disabled title="Phase 5">
            <Plus /> Start a project
          </Button>
          <Button variant="secondary" size="sm" disabled title="Phase 15">
            <Activity /> Run a scan
          </Button>
          <Button variant="secondary" size="sm" disabled title="Phase 6">
            <Cable /> Open floor planner
          </Button>
        </div>
      </Card>
    </div>
  );
}
