/**
 * Settings › Monitoring & Alerts: alert thresholds, how long metrics are kept, the optional
 * Prometheus endpoint, and where alerts are sent (ntfy, Gotify, webhook, email). Tokens and
 * passwords are never stored: each channel names an environment variable that holds it (§1).
 */
import { useState } from 'react';
import { BellRing, Send } from 'lucide-react';
import type { AlertThresholds, MonitoringSettings, NotifySettings } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useMonitoringSettings, useNotifySettings, type NotifySettingsView } from '@/lib/monitor';
import { useApiMutation } from '@/lib/queries';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';

const THRESHOLDS: Array<{ key: keyof AlertThresholds; label: string; unit: string; hint?: string }> = [
  { key: 'cpuPct', label: 'CPU', unit: '%' },
  { key: 'cpuSustainMin', label: 'CPU high for at least', unit: 'min' },
  { key: 'memPct', label: 'Memory', unit: '%' },
  { key: 'diskPct', label: 'Disk', unit: '%' },
  { key: 'tempC', label: 'Temperature', unit: '°C' },
  { key: 'upsChargePct', label: 'UPS charge below', unit: '%' },
  { key: 'wanLossPct', label: 'WAN packet loss', unit: '%' },
  { key: 'wanLatencyMs', label: 'WAN latency', unit: 'ms' },
  {
    key: 'offlineIntervals',
    label: 'Offline after missing',
    unit: 'reports',
    hint: 'At least 3 minutes either way.',
  },
];

function MonitoringCard({ s, canEdit }: { s: MonitoringSettings; canEdit: boolean }) {
  const [d, setD] = useState(s);
  const save = useApiMutation((b: MonitoringSettings) => api.put('/settings/monitoring', b), [['monitor']]);
  const num = (v: string) => (v === '' ? 0 : Number(v));
  return (
    <Card>
      <CardHeader title="Thresholds and retention" />
      <div className="space-y-4 p-4">
        <ErrorBox error={save.error} />
        <div className="grid gap-3 sm:grid-cols-3">
          {THRESHOLDS.map((t) => (
            <Field key={t.key} label={`${t.label} (${t.unit})`} hint={t.hint}>
              <Input
                type="number"
                disabled={!canEdit}
                value={d.thresholds[t.key]}
                aria-label={t.label}
                onChange={(e) =>
                  setD({ ...d, thresholds: { ...d.thresholds, [t.key]: num(e.target.value) } })
                }
              />
            </Field>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Keep raw samples (days)">
            <Input
              type="number"
              disabled={!canEdit}
              value={d.retentionDays}
              onChange={(e) => setD({ ...d, retentionDays: num(e.target.value) })}
            />
          </Field>
          <Field label="Keep hourly averages (days)">
            <Input
              type="number"
              disabled={!canEdit}
              value={d.rollupDays}
              onChange={(e) => setD({ ...d, rollupDays: num(e.target.value) })}
            />
          </Field>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            disabled={!canEdit}
            checked={d.prometheus}
            onChange={(e) => setD({ ...d, prometheus: e.target.checked })}
            aria-label="Prometheus endpoint"
          />
          <span>
            Serve <Mono>/metrics</Mono> for Prometheus
            <span className="block text-xs text-muted">
              Latest agent metrics in Prometheus text format. It has no login (scrapers don't log in), so turn
              it on only if your LAN is trusted, or put it behind your reverse proxy.
            </span>
          </span>
        </label>
        {canEdit ? (
          <Button
            data-testid="monitoring-save"
            disabled={save.isPending}
            onClick={() => save.mutate(d, { onSuccess: () => toast('Saved') })}
          >
            Save
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

type Channel = 'ntfy' | 'gotify' | 'webhook';
const CHANNELS: Array<{ id: Channel; label: string; url: string; token: string }> = [
  {
    id: 'ntfy',
    label: 'ntfy',
    url: 'Topic URL, e.g. http://ntfy.lan/homenet',
    token: 'Access token (optional)',
  },
  { id: 'gotify', label: 'Gotify', url: 'Server URL, e.g. http://gotify.lan', token: 'App token' },
  {
    id: 'webhook',
    label: 'Webhook',
    url: 'URL that receives a JSON POST',
    token: 'Bearer token (optional)',
  },
];

function EnvState({ name, env }: { name: string; env: Record<string, boolean> }) {
  if (!name) return null;
  return env[name] ? (
    <Badge tone="ok">{name} is set</Badge>
  ) : (
    <Badge tone="warn">{name} isn't set on the server</Badge>
  );
}

function NotifyCard({ s }: { s: NotifySettingsView }) {
  const { envSet, ...init } = s;
  const [d, setD] = useState<NotifySettings>(init);
  const save = useApiMutation((b: NotifySettings) => api.put('/settings/notifications', b), [['monitor']]);
  const test = useApiMutation(
    () => api.post<{ channels: string[]; errors: Record<string, string> }>('/settings/notifications/test'),
    [],
  );
  const setCh = (id: Channel, patch: Partial<NotifySettings[Channel]>) =>
    setD({ ...d, [id]: { ...d[id], ...patch } });
  const errors = test.data ? Object.entries(test.data.errors ?? {}) : [];
  return (
    <Card>
      <CardHeader title="Where alerts go" />
      <div className="space-y-5 p-4">
        <p className="text-xs text-muted">
          Alerts always show in the bell. Each channel below is off until you turn it on. Tokens and passwords
          aren't stored here: put them in an environment variable of the HomeNet container and enter its{' '}
          <em>name</em>.
        </p>
        <ErrorBox error={save.error ?? test.error} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Send alerts of at least">
            <Select
              value={d.minSeverity}
              onChange={(e) => setD({ ...d, minSeverity: e.target.value as NotifySettings['minSeverity'] })}
            >
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="error">Error</option>
            </Select>
          </Field>
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <Checkbox checked={d.resolved} onChange={(e) => setD({ ...d, resolved: e.target.checked })} />
            Also when an alert clears
          </label>
        </div>
        {CHANNELS.map((c) => (
          <div
            key={c.id}
            className="space-y-2 rounded-md border border-border p-3"
            data-testid={`notify-${c.id}`}
          >
            <label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox
                checked={d[c.id].enabled}
                onChange={(e) => setCh(c.id, { enabled: e.target.checked })}
                aria-label={`Enable ${c.label}`}
              />
              {c.label}
            </label>
            {d[c.id].enabled ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label={c.url}>
                  <Input
                    aria-label={`${c.label} URL`}
                    value={d[c.id].url}
                    onChange={(e) => setCh(c.id, { url: e.target.value })}
                  />
                </Field>
                <Field label={`${c.token}: environment variable name`}>
                  <Input
                    value={d[c.id].tokenEnv}
                    placeholder="e.g. NTFY_TOKEN"
                    onChange={(e) => setCh(c.id, { tokenEnv: e.target.value })}
                  />
                  <EnvState name={d[c.id].tokenEnv} env={envSet} />
                </Field>
              </div>
            ) : null}
          </div>
        ))}
        <div className="space-y-2 rounded-md border border-border p-3" data-testid="notify-smtp">
          <label className="flex items-center gap-2 text-sm font-medium">
            <Checkbox
              checked={d.smtp.enabled}
              onChange={(e) => setD({ ...d, smtp: { ...d.smtp, enabled: e.target.checked } })}
              aria-label="Enable email"
            />
            Email (SMTP)
          </label>
          {d.smtp.enabled ? (
            <div className="grid gap-2 sm:grid-cols-3">
              <Field label="Server">
                <Input
                  value={d.smtp.host}
                  onChange={(e) => setD({ ...d, smtp: { ...d.smtp, host: e.target.value } })}
                />
              </Field>
              <Field label="Port">
                <Input
                  type="number"
                  value={d.smtp.port}
                  onChange={(e) => setD({ ...d, smtp: { ...d.smtp, port: Number(e.target.value) } })}
                />
              </Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <Checkbox
                  checked={d.smtp.secure}
                  onChange={(e) => setD({ ...d, smtp: { ...d.smtp, secure: e.target.checked } })}
                />
                TLS from the start (port 465)
              </label>
              <Field label="Username">
                <Input
                  value={d.smtp.username}
                  onChange={(e) => setD({ ...d, smtp: { ...d.smtp, username: e.target.value } })}
                />
              </Field>
              <Field label="Password: environment variable name">
                <Input
                  value={d.smtp.passwordEnv}
                  placeholder="e.g. SMTP_PASSWORD"
                  onChange={(e) => setD({ ...d, smtp: { ...d.smtp, passwordEnv: e.target.value } })}
                />
                <EnvState name={d.smtp.passwordEnv} env={envSet} />
              </Field>
              <div />
              <Field label="From">
                <Input
                  value={d.smtp.from}
                  onChange={(e) => setD({ ...d, smtp: { ...d.smtp, from: e.target.value } })}
                />
              </Field>
              <Field label="To (comma-separated)">
                <Input
                  value={d.smtp.to}
                  onChange={(e) => setD({ ...d, smtp: { ...d.smtp, to: e.target.value } })}
                />
              </Field>
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            data-testid="notify-save"
            disabled={save.isPending}
            onClick={() => save.mutate(d, { onSuccess: () => toast('Saved') })}
          >
            Save
          </Button>
          <Button variant="secondary" disabled={test.isPending} onClick={() => test.mutate(undefined)}>
            <Send /> Send a test
          </Button>
          {test.data ? (
            errors.length ? (
              <span className="text-sm text-danger">{errors.map(([ch, e]) => `${ch}: ${e}`).join('; ')}</span>
            ) : (
              <span className="text-sm text-ok">Sent to {test.data.channels.join(', ')}.</span>
            )
          ) : null}
        </div>
      </div>
    </Card>
  );
}

export default function MonitoringSettingsPage() {
  const app = useApp();
  const owner = app.can('owner');
  const mon = useMonitoringSettings();
  const notify = useNotifySettings(owner);
  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader
        title="Monitoring & Alerts"
        icon={BellRing}
        description="When agents raise alerts, how long their data is kept, and where alerts are sent."
      />
      <ErrorBox error={mon.error ?? notify.error} />
      {mon.data ? <MonitoringCard s={mon.data} canEdit={owner} /> : <Spinner />}
      {owner ? (
        notify.data ? (
          <NotifyCard s={notify.data} />
        ) : (
          <Spinner />
        )
      ) : (
        <p className="text-sm text-muted">Only an owner can change where alerts are sent.</p>
      )}
    </div>
  );
}
