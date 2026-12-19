/**
 * Operations › Backups (§11, Phase 15). 3-2-1 coverage: for each device or service that holds
 * data, how many copies exist, on how many kinds of media, whether one is off-site, and whether
 * the newest is fresh. Evidence comes from an agent's backup watch, a date entered by hand, or
 * (for device configs) the config backups on this server. Also the device page's Backups tab.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Archive, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import {
  BACKUP_MEDIA,
  BACKUP_MEDIA_LABELS,
  type BackupCopy,
  type CoverageRow,
  type DeviceDetail,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useAgents } from '@/lib/monitor';
import {
  BACKUP_KEYS,
  fromLocalInput,
  toLocalInput,
  useBackupPlans,
  useCoverage,
  type BackupPlan,
} from '@/lib/ops';
import { useApiMutation, useDevices, useServices } from '@/lib/queries';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';
import { ConfigTargetsPanel } from './ConfigBackupsPage';

const STATUS_TONE = { ok: 'ok', partial: 'warn', stale: 'danger', none: 'danger' } as const;
const STATUS_LABEL = { ok: '3-2-1', partial: 'partial', stale: 'stale', none: 'none' } as const;

// ------------------------------------------------------------------------------- plan editor

function PlanDialog({
  plan,
  subject,
  onClose,
}: {
  plan: BackupPlan | null;
  subject?: { type: 'device' | 'service'; id: string };
  onClose: () => void;
}) {
  const siteId = useSiteId();
  const devices = useDevices(siteId).data ?? [];
  const services = useServices(siteId).data ?? [];
  const agents = useAgents(siteId).data ?? [];
  const [name, setName] = useState(plan?.name ?? '');
  const [subjectType, setSubjectType] = useState(plan?.subjectType ?? subject?.type ?? 'device');
  const [subjectId, setSubjectId] = useState(plan?.subjectId ?? subject?.id ?? '');
  const [copies, setCopies] = useState<BackupCopy[]>(
    plan?.copies ?? [{ location: '', media: 'nas', offsite: false }],
  );
  const [schedule, setSchedule] = useState(plan?.schedule ?? '');
  const [maxAgeHours, setMaxAge] = useState(String(plan?.maxAgeHours ?? 26));
  const [watch, setWatch] = useState(plan?.watchAgentId ? `${plan.watchAgentId}:${plan.watchName}` : '');
  const [lastRunAt, setLastRun] = useState(toLocalInput(plan?.lastRunAt));
  const [restoreTestedAt, setRestore] = useState(toLocalInput(plan?.restoreTestedAt));
  const [notes, setNotes] = useState(plan?.notes ?? '');
  const save = useApiMutation(
    (body: object) =>
      plan ? api.patch(`/ops/backup-plans/${plan.id}`, body) : api.post('/ops/backup-plans', body),
    BACKUP_KEYS,
  );
  const watches = agents.flatMap((a) => a.config.backups.map((b) => ({ key: `${a.id}:${b.name}`, a, b })));
  const setCopy = (i: number, patch: Partial<BackupCopy>) =>
    setCopies((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const submit = () => {
    const [watchAgentId, ...rest] = watch ? watch.split(':') : [null];
    save.mutate(
      {
        ...(plan ? {} : { siteId }),
        name: name.trim(),
        subjectType,
        subjectId,
        copies: copies.filter((c) => c.location.trim()),
        schedule: schedule.trim(),
        maxAgeHours: Number(maxAgeHours) || 26,
        watchAgentId: watchAgentId ?? null,
        watchName: watch ? rest.join(':') : null,
        lastRunAt: fromLocalInput(lastRunAt),
        restoreTestedAt: fromLocalInput(restoreTestedAt),
        notes: notes.trim() || null,
      },
      { onSuccess: onClose },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="w-[min(760px,calc(100vw-2rem))]"
        title={plan ? `Edit ${plan.name}` : 'Add a backup'}
        description="Where a device's or service's data is copied to. The live data counts as the first of the three copies, so list only the backups."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              data-testid="save-backup-plan"
              disabled={
                save.isPending || !name.trim() || !subjectId || !copies.some((c) => c.location.trim())
              }
              onClick={submit}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Name">
            <Input
              aria-label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nightly NAS snapshot"
            />
          </Field>
          <Field label="What's backed up">
            <div className="flex gap-2">
              <Select
                aria-label="Subject type"
                className="w-28"
                value={subjectType}
                disabled={!!subject}
                onChange={(e) => {
                  setSubjectType(e.target.value as 'device' | 'service');
                  setSubjectId('');
                }}
              >
                <option value="device">Device</option>
                <option value="service">Service</option>
              </Select>
              <Select
                aria-label="Subject"
                value={subjectId}
                disabled={!!subject}
                onChange={(e) => setSubjectId(e.target.value)}
              >
                <option value="">Choose…</option>
                {(subjectType === 'device' ? devices : services).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </div>
          </Field>
          <div className="md:col-span-2">
            <div className="mb-1 text-xs font-medium text-muted">Copies</div>
            <div className="space-y-2">
              {copies.map((c, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2" data-testid="backup-copy">
                  <Input
                    aria-label={`Copy ${i + 1} location`}
                    className="min-w-56 flex-1"
                    placeholder="Synology /backups/nas"
                    value={c.location}
                    onChange={(e) => setCopy(i, { location: e.target.value })}
                  />
                  <Select
                    aria-label={`Copy ${i + 1} media`}
                    className="w-36"
                    value={c.media}
                    onChange={(e) => setCopy(i, { media: e.target.value as BackupCopy['media'] })}
                  >
                    {BACKUP_MEDIA.map((m) => (
                      <option key={m} value={m}>
                        {BACKUP_MEDIA_LABELS[m]}
                      </option>
                    ))}
                  </Select>
                  <label className="flex items-center gap-1 text-sm">
                    <Checkbox
                      aria-label={`Copy ${i + 1} off-site`}
                      checked={c.offsite}
                      onChange={(e) => setCopy(i, { offsite: e.target.checked })}
                    />
                    off-site
                  </label>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Remove copy"
                    disabled={copies.length === 1}
                    onClick={() => setCopies((x) => x.filter((_, j) => j !== i))}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setCopies((x) => [...x, { location: '', media: 'usb', offsite: false }])}
              >
                <Plus /> Add copy
              </Button>
            </div>
          </div>
          <Field label="Schedule">
            <Input
              aria-label="Schedule"
              value={schedule}
              onChange={(e) => setSchedule(e.target.value)}
              placeholder="nightly 02:00"
            />
          </Field>
          <Field label="Stale after (hours)">
            <Input
              aria-label="Stale after"
              type="number"
              value={maxAgeHours}
              onChange={(e) => setMaxAge(e.target.value)}
            />
          </Field>
          <Field
            label="Evidence: agent backup watch"
            hint="An agent watching the backup's file or folder proves when it last ran."
          >
            <Select aria-label="Backup watch" value={watch} onChange={(e) => setWatch(e.target.value)}>
              <option value="">None</option>
              {watches.map((w) => (
                <option key={w.key} value={w.key}>
                  {w.a.name}: {w.b.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="…or last run (by hand)">
            <Input
              aria-label="Last run"
              type="datetime-local"
              value={lastRunAt}
              onChange={(e) => setLastRun(e.target.value)}
            />
          </Field>
          <Field label="Restore last tested" hint="Test a restore at least every 6 months.">
            <Input
              aria-label="Restore tested"
              type="datetime-local"
              value={restoreTestedAt}
              onChange={(e) => setRestore(e.target.value)}
            />
          </Field>
          <Field label="Notes">
            <Textarea aria-label="Notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <div className="mt-3">
          <ErrorBox error={save.error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------ plans table

function PlansCard({
  plans,
  subject,
}: {
  plans: BackupPlan[];
  subject?: { type: 'device' | 'service'; id: string };
}) {
  const app = useApp();
  const siteId = useSiteId();
  const coverage = useCoverage(siteId);
  const [editing, setEditing] = useState<BackupPlan | 'new' | null>(null);
  const remove = useApiMutation((id: string) => api.del(`/ops/backup-plans/${id}`), BACKUP_KEYS);
  const tested = useApiMutation(
    (id: string) => api.patch(`/ops/backup-plans/${id}`, { restoreTestedAt: new Date().toISOString() }),
    BACKUP_KEYS,
  );
  const canEdit = app.can('editor');
  const lastAt = (id: string) => coverage.data?.plans.find((p) => p.id === id)?.lastAt ?? null;
  return (
    <Card>
      <CardHeader
        title={`Backup plans (${plans.length})`}
        action={
          canEdit ? (
            <Button size="sm" data-testid="add-backup-plan" onClick={() => setEditing('new')}>
              <Plus /> Add backup
            </Button>
          ) : null
        }
      />
      <ErrorBox error={remove.error ?? tested.error} />
      {plans.length ? (
        <Table data-testid="backup-plans">
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Copies</Th>
              <Th>Schedule</Th>
              <Th>Last run</Th>
              <Th>Restore tested</Th>
              {canEdit ? <Th /> : null}
            </tr>
          </thead>
          <tbody>
            {plans.map((p) => {
              const last = lastAt(p.id);
              return (
                <tr key={p.id}>
                  <Td className="font-medium">{p.name}</Td>
                  <Td className="text-xs">
                    {p.copies.map((c, i) => (
                      <div key={i}>
                        {c.location} <span className="text-muted">({BACKUP_MEDIA_LABELS[c.media]})</span>
                        {c.offsite ? (
                          <Badge tone="info" className="ml-1">
                            off-site
                          </Badge>
                        ) : null}
                      </div>
                    ))}
                  </Td>
                  <Td className="text-xs">{p.schedule || '—'}</Td>
                  <Td className="text-xs">
                    {last ? relativeTime(last) : <span className="text-muted">unknown</span>}
                    {p.watchName ? <div className="text-muted">watched: {p.watchName}</div> : null}
                  </Td>
                  <Td className="text-xs">
                    {p.restoreTestedAt ? (
                      relativeTime(p.restoreTestedAt)
                    ) : (
                      <span className="text-warn">never</span>
                    )}
                  </Td>
                  {canEdit ? (
                    <Td className="text-right whitespace-nowrap">
                      <Button size="sm" variant="ghost" onClick={() => tested.mutate(p.id)}>
                        <ShieldCheck /> Restore tested
                      </Button>
                      <Button size="icon-sm" variant="ghost" aria-label="Edit" onClick={() => setEditing(p)}>
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Delete"
                        onClick={() => remove.mutate(p.id)}
                      >
                        <Trash2 />
                      </Button>
                    </Td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </Table>
      ) : (
        <p className="p-4 text-sm text-muted">No backup plans yet.</p>
      )}
      {editing ? (
        <PlanDialog
          plan={editing === 'new' ? null : editing}
          subject={subject}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  );
}

function CoverageBadge({ row }: { row: CoverageRow }) {
  return <Badge tone={STATUS_TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge>;
}

// ------------------------------------------------------------------------------------- page

export default function BackupsPage() {
  const siteId = useSiteId();
  const coverage = useCoverage(siteId);
  const plans = useBackupPlans(siteId);
  const [filter, setFilter] = useState<'all' | 'gaps'>('gaps');
  if (coverage.isLoading) return <Spinner />;
  const c = coverage.data;
  const rows = (c?.rows ?? []).filter((r) => filter === 'all' || r.status !== 'ok');
  return (
    <div>
      <PageHeader
        title="Backups"
        icon={Archive}
        description="3-2-1: three copies of your data, on two kinds of media, one of them off-site, and recent. Config backups count as a copy on this server."
        actions={
          <Link to="/operations/config-backups" className="text-sm text-accent">
            Config backups
          </Link>
        }
      />
      <ErrorBox error={coverage.error ?? plans.error} />
      {c ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5" data-testid="coverage-summary">
            <Card className="px-4 py-3">
              <div className="text-xs text-muted">Coverage</div>
              <div
                className={`mt-1 text-2xl font-semibold tabular-nums ${
                  c.summary.score >= 80 ? 'text-ok' : c.summary.score >= 50 ? 'text-warn' : 'text-danger'
                }`}
              >
                {c.summary.score}%
              </div>
            </Card>
            {(['ok', 'partial', 'stale', 'none'] as const).map((k) => (
              <Card key={k} className="px-4 py-3">
                <div className="text-xs text-muted">{k === 'ok' ? 'Meet 3-2-1' : STATUS_LABEL[k]}</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums">{c.summary[k]}</div>
              </Card>
            ))}
          </div>
          <Card>
            <CardHeader
              title="Coverage"
              action={
                <Select
                  aria-label="Show"
                  className="h-8 w-36 text-xs"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value as typeof filter)}
                >
                  <option value="gaps">Gaps only</option>
                  <option value="all">Everything</option>
                </Select>
              }
            />
            {rows.length ? (
              <Table data-testid="coverage">
                <thead>
                  <tr>
                    <Th>What</Th>
                    <Th>Status</Th>
                    <Th>Copies</Th>
                    <Th>Off-site</Th>
                    <Th>Newest</Th>
                    <Th>Gaps</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.subject.type}:${r.subject.id}`} data-testid="coverage-row">
                      <Td className="font-medium">
                        {r.subject.type === 'device' ? (
                          <Link
                            to="/inventory/devices/$deviceId"
                            params={{ deviceId: r.subject.id }}
                            search={{ tab: 'backups' }}
                            className="hover:text-accent"
                          >
                            {r.subject.name}
                          </Link>
                        ) : (
                          r.subject.name
                        )}
                        <span className="ml-1 text-xs font-normal text-muted">{r.subject.kind}</span>
                      </Td>
                      <Td>
                        <CoverageBadge row={r} />
                      </Td>
                      <Td>
                        {r.copies}
                        {r.media.length ? (
                          <span className="ml-1 text-xs text-muted">
                            ({r.media.map((m) => BACKUP_MEDIA_LABELS[m]).join(', ')})
                          </span>
                        ) : null}
                      </Td>
                      <Td>{r.offsite ? 'yes' : <span className="text-muted">no</span>}</Td>
                      <Td className="text-xs">{r.lastAt ? relativeTime(r.lastAt) : '—'}</Td>
                      <Td className="text-xs text-warn">{r.gaps.join(' · ')}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <EmptyState title={filter === 'gaps' ? 'No gaps' : 'Nothing to back up yet'} icon={Archive}>
                {filter === 'gaps'
                  ? 'Everything that holds data meets 3-2-1.'
                  : 'Add NAS, servers and network gear to the inventory.'}
              </EmptyState>
            )}
          </Card>
          <PlansCard plans={plans.data ?? []} />
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------- device tab

export function DeviceBackupsTab({ detail }: { detail: DeviceDetail }) {
  const siteId = useSiteId();
  const d = detail.device;
  const coverage = useCoverage(siteId);
  const plans = useBackupPlans(siteId);
  const row = coverage.data?.rows.find((r) => r.subject.type === 'device' && r.subject.id === d.id);
  const mine = (plans.data ?? []).filter((p) => p.subjectType === 'device' && p.subjectId === d.id);
  return (
    <div className="space-y-4" data-testid="device-backups">
      {row ? (
        <Card className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
          <CoverageBadge row={row} />
          <span>
            {row.copies} cop{row.copies === 1 ? 'y' : 'ies'}, {row.media.length} kind(s) of media,{' '}
            {row.offsite ? 'one off-site' : 'none off-site'}
          </span>
          {row.gaps.length ? <span className="text-warn">{row.gaps.join(' · ')}</span> : null}
        </Card>
      ) : null}
      <PlansCard plans={mine} subject={{ type: 'device', id: d.id }} />
      <ConfigTargetsPanel deviceId={d.id} />
    </div>
  );
}
