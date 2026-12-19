/**
 * Full-screen status pages (§14), outside the app shell:
 *  - /kiosk   read-only dashboard for a wall display (kiosk share link or a signed-in session).
 *             Add ?eink=1 for a black-and-white, no-animation layout for e-ink panels.
 *  - /status  the family page: "Internet OK / ISP down / Wi-Fi issue / your device", no login,
 *             on the LAN, only when an owner turned it on.
 */
import { useQuery } from '@tanstack/react-query';
import {
  CircleCheck,
  CircleHelp,
  CircleX,
  Globe,
  Server,
  ShieldCheck,
  Smartphone,
  Wifi,
  Zap,
} from 'lucide-react';
import type { FamilyLine, FamilyStatus, KioskStatus } from '@homenet/shared';
import { api, ApiError } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { cn } from '@/lib/utils';
import { Spinner } from '@/components/ui/misc';

const eink = () => new URLSearchParams(window.location.search).get('eink') === '1';

const TONE: Record<FamilyStatus['overall'], string> = {
  ok: 'text-ok',
  internet_down: 'text-danger',
  internet_slow: 'text-warn',
  wifi_issue: 'text-warn',
  device_issue: 'text-warn',
  unknown: 'text-muted',
};

function StateIcon({ state, className }: { state: FamilyLine['state']; className?: string }) {
  if (state === 'ok') return <CircleCheck className={cn('text-ok', className)} />;
  if (state === 'problem') return <CircleX className={cn('text-danger', className)} />;
  return <CircleHelp className={cn('text-muted', className)} />;
}

const LINE_ICON = { internet: Globe, wifi: Wifi, device: Smartphone } as const;

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">{children}</div>
  );
}

// ------------------------------------------------------------------------------------- kiosk

function Tile({
  icon: Icon,
  label,
  children,
}: {
  icon: typeof Globe;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-panel p-5">
      <div className="mb-2 flex items-center gap-2 text-sm text-muted">
        <Icon className="size-4" /> {label}
      </div>
      <div className="text-2xl font-semibold">{children}</div>
    </div>
  );
}

export function KioskView() {
  const app = useApp();
  const mono = eink();
  const siteId = app.share?.siteId ?? app.site?.id;
  const q = useQuery({
    queryKey: ['kiosk', siteId],
    queryFn: () => api.get<KioskStatus>('/kiosk/status', { siteId }),
    enabled: !!siteId,
    refetchInterval: 60_000,
  });
  if (!app.user)
    return (
      <Centered>
        <h1 className="text-xl font-semibold">Kiosk</h1>
        <p className="text-muted">Open this page with a kiosk share link, or sign in first.</p>
      </Centered>
    );
  if (q.isError) return <Centered>Can't load the status: {(q.error as Error).message}</Centered>;
  if (!q.data)
    return (
      <Centered>
        <Spinner className="size-6" />
      </Centered>
    );
  const k = q.data;
  return (
    <div className={cn('min-h-full p-6 md:p-10', mono && 'kiosk-eink')} data-testid="kiosk">
      <div className="mb-8 flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <div className="text-sm text-muted">{k.siteName}</div>
          <h1 className={cn('text-4xl font-bold', !mono && TONE[k.family.overall])}>{k.family.headline}</h1>
        </div>
        <div className="text-right text-sm text-muted">
          Updated {new Date(k.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile icon={Globe} label="Internet">
          {k.wan ? (
            <>
              {k.wan.state}
              <div className="mt-1 text-sm font-normal text-muted">
                {k.wan.latencyMs != null ? `${Math.round(k.wan.latencyMs)} ms` : '—'} ·{' '}
                {k.wan.lossPct != null ? `${k.wan.lossPct.toFixed(1)}% loss` : '—'}
                {k.wan.uptimePct24h != null ? ` · ${k.wan.uptimePct24h.toFixed(1)}% up today` : ''}
              </div>
            </>
          ) : (
            <span className="text-muted">no probe</span>
          )}
        </Tile>
        <Tile icon={Server} label="Devices">
          {k.devices.online} up
          <div className="mt-1 text-sm font-normal text-muted">
            {k.devices.offline} down · {k.devices.unknown} not monitored
          </div>
        </Tile>
        <Tile icon={ShieldCheck} label="Health">
          {k.health.grade ?? '—'}
          {k.health.score != null ? (
            <span className="ml-2 text-sm font-normal text-muted">{k.health.score}/100</span>
          ) : null}
        </Tile>
        <Tile icon={Zap} label="Power">
          {k.ups.length ? (
            k.ups.map((u) => (
              <div key={u.name} className="text-base">
                {u.name}: {u.status}
                {u.chargePct != null ? ` · ${Math.round(u.chargePct)}%` : ''}
                {u.runtimeMin != null ? ` · ${Math.round(u.runtimeMin)} min` : ''}
              </div>
            ))
          ) : (
            <span className="text-muted">no UPS data</span>
          )}
        </Tile>
      </div>
      <div className="mt-6 rounded-xl border border-border bg-panel p-5">
        <div className="mb-2 text-sm text-muted">Open alerts</div>
        {k.alerts.length ? (
          <ul className="space-y-1">
            {k.alerts.slice(0, 8).map((a, i) => (
              <li key={i} className="flex gap-3 text-lg">
                <span
                  className={cn(
                    'uppercase',
                    !mono && (a.severity === 'critical' ? 'text-danger' : 'text-warn'),
                  )}
                >
                  {a.severity}
                </span>
                <span className="flex-1">{a.title}</span>
                <span className="text-sm text-muted">{new Date(a.since).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="text-lg">None</div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------- family

type Family = FamilyStatus & { contact: string; refreshSec: number; at: string };

export function FamilyView() {
  const q = useQuery({
    queryKey: ['public-status'],
    queryFn: () => api.get<Family>('/public/status'),
    refetchInterval: (query) => (query.state.data?.refreshSec ?? 60) * 1000,
    retry: false,
  });
  if (q.error instanceof ApiError && q.error.status === 404)
    return (
      <Centered>
        <h1 className="text-xl font-semibold">Network status</h1>
        <p className="text-muted">This page is turned off. Ask whoever runs the network.</p>
      </Centered>
    );
  if (q.isError) return <Centered>Can't reach the network planner right now.</Centered>;
  if (!q.data)
    return (
      <Centered>
        <Spinner className="size-6" />
      </Centered>
    );
  const f = q.data;
  return (
    <div
      className="mx-auto flex min-h-full max-w-xl flex-col justify-center gap-6 p-6"
      data-testid="family-status"
    >
      <h1 className={cn('text-center text-4xl font-bold', TONE[f.overall])}>{f.headline}</h1>
      <ul className="space-y-3">
        {f.lines.map((l) => {
          const Icon = LINE_ICON[l.key];
          return (
            <li
              key={l.key}
              className="flex items-center gap-3 rounded-xl border border-border bg-panel p-4 text-lg"
            >
              <Icon className="size-6 shrink-0 text-muted" />
              <span className="flex-1">{l.text}</span>
              <StateIcon state={l.state} className="size-6 shrink-0" />
            </li>
          );
        })}
      </ul>
      <div className="text-center text-sm text-muted">
        {f.contact ? <div>Still stuck? Ask {f.contact}.</div> : null}
        <div>Checked at {new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
      </div>
    </div>
  );
}
