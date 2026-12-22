/**
 * Settings › App Backup (§14): the whole app (database + uploads) as one ZIP, on a schedule or now,
 * into a folder (mount a NAS share there), with retention and a restore test that checks a backup
 * really restores, without touching the live data.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  Download,
  FlaskConical,
  HardDriveDownload,
  Lock,
  Play,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { AppBackupSettings, AppBackupView } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation } from '@/lib/queries';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { withBase } from '@/lib/base';

type SettingsView = AppBackupSettings & { effectiveDir: string; passphraseSet: boolean };

const size = (n: number | null) =>
  n == null
    ? '—'
    : n > 1e9
      ? `${(n / 1e9).toFixed(2)} GB`
      : n > 1e6
        ? `${(n / 1e6).toFixed(1)} MB`
        : `${Math.ceil(n / 1e3)} kB`;

function SettingsCard({ s }: { s: SettingsView }) {
  const [d, setD] = useState(s);
  useEffect(() => setD(s), [s]);
  const save = useApiMutation(
    (b: Partial<AppBackupSettings>) => api.put('/app-backups/settings', b),
    [['app-backups']],
  );
  return (
    <Card className="mb-4">
      <CardHeader title="Schedule and folder" />
      <div className="space-y-3 p-4">
        <ErrorBox error={save.error} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field
            label="Folder"
            hint={
              <>
                Now: <Mono>{s.effectiveDir}</Mono>. Leave empty for the data volume; mount a NAS share into
                the container and give its path for off-box copies.
              </>
            }
          >
            <Input
              aria-label="Folder"
              value={d.dir}
              placeholder="/backups"
              onChange={(e) => setD({ ...d, dir: e.target.value })}
            />
          </Field>
          <Field label="How often">
            <Select
              value={d.schedule}
              aria-label="How often"
              onChange={(e) => setD({ ...d, schedule: e.target.value as AppBackupSettings['schedule'] })}
            >
              <option value="daily">Every day</option>
              <option value="weekly">Every Sunday</option>
            </Select>
          </Field>
          <Field label="At (hour, server time)">
            <Input
              aria-label="At (hour, server time)"
              type="number"
              min={0}
              max={23}
              value={d.hour}
              onChange={(e) => setD({ ...d, hour: Number(e.target.value) })}
            />
          </Field>
          <Field label="Keep the newest">
            <Input
              aria-label="Keep the newest"
              type="number"
              min={1}
              value={d.keep}
              onChange={(e) => setD({ ...d, keep: Number(e.target.value) || 1 })}
            />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-1.5">
            <Checkbox checked={d.enabled} onChange={(e) => setD({ ...d, enabled: e.target.checked })} />
            Scheduled backups on
          </label>
          <label className="flex items-center gap-1.5">
            <Checkbox
              checked={d.includeUploads}
              onChange={(e) => setD({ ...d, includeUploads: e.target.checked })}
            />
            Include uploads (photos, PDFs)
          </label>
          <label className="flex items-center gap-1.5">
            <Checkbox
              checked={d.testAfterBackup}
              onChange={(e) => setD({ ...d, testAfterBackup: e.target.checked })}
            />
            Restore-test each scheduled backup
          </label>
          <label
            className="flex items-center gap-1.5"
            title={
              s.passphraseSet
                ? 'AES-256-GCM with a key from BACKUP_PASSPHRASE. Without the passphrase a backup can’t be restored.'
                : 'Set BACKUP_PASSPHRASE in the compose file and restart to turn this on.'
            }
          >
            <Checkbox
              checked={d.encrypt}
              disabled={!s.passphraseSet && !d.encrypt}
              onChange={(e) => setD({ ...d, encrypt: e.target.checked })}
            />
            Encrypt with <Mono>BACKUP_PASSPHRASE</Mono>
            {s.passphraseSet ? null : <span className="text-muted">(not set)</span>}
          </label>
          <Button
            disabled={save.isPending}
            onClick={() => {
              const { effectiveDir: _e, passphraseSet: _p, ...body } = d;
              save.mutate(body, { onSuccess: () => toast('Backup settings saved') });
            }}
          >
            Save
          </Button>
        </div>
      </div>
    </Card>
  );
}

function TestResult({ b }: { b: AppBackupView }) {
  const t = b.test;
  if (!t) return <span className="text-muted">not tested</span>;
  return (
    <span className="inline-flex items-center gap-1" title={t.problems.join('\n') || undefined}>
      {t.ok ? <CheckCircle2 className="size-4 text-ok" /> : <XCircle className="size-4 text-danger" />}
      {t.ok ? 'restores' : (t.problems[0] ?? 'failed')}
      <span className="text-xs text-muted">({new Date(t.at).toLocaleDateString()})</span>
    </span>
  );
}

export default function AppBackupPage() {
  const app = useApp();
  const owner = app.can('owner');
  const s = useQuery({
    queryKey: ['app-backups', 'settings'],
    queryFn: () => api.get<SettingsView>('/app-backups/settings'),
    enabled: owner,
  });
  const list = useQuery({
    queryKey: ['app-backups', 'list'],
    queryFn: () => api.get<AppBackupView[]>('/app-backups'),
    enabled: owner,
  });
  const run = useApiMutation(() => api.post<AppBackupView>('/app-backups'), [['app-backups']]);
  const test = useApiMutation(
    (id: string) => api.post<AppBackupView>(`/app-backups/${id}/test`),
    [['app-backups']],
  );
  const del = useApiMutation((id: string) => api.del(`/app-backups/${id}`), [['app-backups']]);

  return (
    <div>
      <PageHeader
        title="App Backup"
        icon={HardDriveDownload}
        description="Back up the whole app (database and uploads) and prove the backups restore."
        actions={
          owner ? (
            <Button
              disabled={run.isPending}
              onClick={() =>
                run.mutate(undefined, {
                  onSuccess: (b) => toast(b.status === 'ok' ? 'Backup written' : `Backup failed: ${b.error}`),
                })
              }
            >
              <Play className="size-4" /> {run.isPending ? 'Backing up…' : 'Back up now'}
            </Button>
          ) : null
        }
      />
      {!owner ? (
        <EmptyState title="Owners only">
          Backups hold the whole database, so only owners can manage them.
        </EmptyState>
      ) : (
        <>
          <ErrorBox error={s.error ?? list.error ?? run.error ?? test.error ?? del.error} />
          {s.data ? <SettingsCard s={s.data} /> : null}
          <Card className="mb-4">
            <CardHeader title="Backups" />
            {list.data?.length ? (
              <Table>
                <thead>
                  <tr>
                    <Th>Started</Th>
                    <Th>How</Th>
                    <Th>Status</Th>
                    <Th>Size</Th>
                    <Th>Restore test</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {list.data.map((b) => (
                    <tr key={b.id} className={b.present ? '' : 'opacity-60'}>
                      <Td>{new Date(b.startedAt).toLocaleString()}</Td>
                      <Td>{b.trigger}</Td>
                      <Td>
                        <Badge
                          tone={b.status === 'ok' ? 'ok' : b.status === 'failed' ? 'danger' : 'info'}
                          title={b.error ?? undefined}
                        >
                          {b.present || b.status !== 'ok' ? b.status : 'pruned'}
                        </Badge>
                        {b.encrypted ? (
                          <Lock className="ml-1.5 inline size-3.5 text-muted" aria-label="Encrypted" />
                        ) : null}
                      </Td>
                      <Td>{size(b.bytes)}</Td>
                      <Td>
                        <TestResult b={b} />
                      </Td>
                      <Td className="text-right whitespace-nowrap">
                        {b.status === 'ok' && b.present ? (
                          <>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={test.isPending}
                              onClick={() =>
                                test.mutate(b.id, {
                                  onSuccess: (r) =>
                                    toast(
                                      r.test?.ok ? 'Restore test passed' : 'Restore test failed',
                                      r.test?.ok ? 'info' : 'error',
                                    ),
                                })
                              }
                            >
                              <FlaskConical className="size-4" /> Restore test
                            </Button>
                            <a
                              className="ml-1 inline-flex h-8 items-center rounded-md px-2 hover:bg-panel-2"
                              href={withBase(`/api/v1/app-backups/${b.id}/download`)}
                              aria-label="Download"
                            >
                              <Download className="size-4" />
                            </a>
                          </>
                        ) : null}
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label="Delete backup"
                          onClick={() => {
                            if (confirm('Delete this backup and its file?')) del.mutate(b.id);
                          }}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <div className="px-4 pb-4 text-sm text-muted">No backups yet.</div>
            )}
          </Card>
          <Card>
            <CardHeader title="Restoring for real" />
            <div className="space-y-2 p-4 text-sm text-muted">
              <p>
                The restore test unzips a backup into a scratch folder, checks every file, runs SQLite's
                integrity check, applies the migrations and compares row counts. It never touches the live
                data.
              </p>
              <p>
                To restore: stop the container, unzip the backup, put <Mono>homenet.db</Mono> and{' '}
                <Mono>uploads/</Mono> into the data volume (replacing what's there), then start it again.
                Migrations run on start. See the README for the exact commands.
              </p>
              <p>
                Encrypted backups (<Mono>.zip.enc</Mono>) download encrypted. Decrypt one with{' '}
                <Mono>node server/dist/decrypt-backup.js</Mono> and the same <Mono>BACKUP_PASSPHRASE</Mono>{' '}
                first; keep the passphrase somewhere other than the server, or the backups are lost with it.
              </p>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
