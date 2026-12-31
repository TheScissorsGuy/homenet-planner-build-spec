/**
 * Operations › Incidents & Maintenance (§11, Phase 15). The outage log (what broke, why, how it
 * was fixed; downtime and time-to-resolve stats) and maintenance windows. A window can mute
 * alerts for the whole site or for chosen devices, and config changes made inside one are
 * recorded as planned instead of raising an alert.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CalendarClock,
  CheckCircle2,
  LifeBuoy,
  MessageSquareWarning,
  Pencil,
  Plus,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  FAMILY_PROBLEM_LABELS,
  incidentStats,
  windowState,
  type Device,
  type FamilyReport,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import {
  formatMs,
  fromLocalInput,
  toLocalInput,
  useIncidents,
  useMaintenance,
  type Incident,
  type MaintenanceWindow,
} from '@/lib/ops';
import { useApiMutation, useDevices } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';

const INCIDENT_KEYS = [['incidents'], ['audit'], ['alerts']];
const WINDOW_KEYS = [['maintenance'], ['alerts'], ['config-targets']];
const DAY = 86_400_000;

/** Pick devices from a scrolling checklist. */
export function DevicePicker({
  devices,
  value,
  onChange,
  emptyLabel,
}: {
  devices: Device[];
  value: string[];
  onChange: (ids: string[]) => void;
  emptyLabel: string;
}) {
  const [q, setQ] = useState('');
  const shown = devices.filter((d) => d.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="rounded-md border border-border">
      <div className="flex items-center gap-2 border-b border-border p-1.5">
        <Input
          aria-label="Filter devices"
          className="h-7 text-xs"
          placeholder="Filter…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <span className="shrink-0 text-xs text-muted">
          {value.length ? `${value.length} chosen` : emptyLabel}
        </span>
      </div>
      <div className="max-h-40 overflow-y-auto p-1.5">
        {shown.map((d) => (
          <label key={d.id} className="flex items-center gap-2 px-1 py-0.5 text-sm">
            <Checkbox
              checked={value.includes(d.id)}
              onChange={(e) =>
                onChange(e.target.checked ? [...value, d.id] : value.filter((x) => x !== d.id))
              }
            />
            {d.name}
          </label>
        ))}
      </div>
    </div>
  );
}

const names = (ids: string[], devices: Device[]) =>
  ids.map((id) => devices.find((d) => d.id === id)?.name ?? '?').join(', ');

// ---------------------------------------------------------------------------------- incidents

function IncidentDialog({ incident, onClose }: { incident: Incident | null; onClose: () => void }) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [title, setTitle] = useState(incident?.title ?? '');
  const [startedAt, setStartedAt] = useState(toLocalInput(incident?.startedAt ?? new Date().toISOString()));
  const [endedAt, setEndedAt] = useState(toLocalInput(incident?.endedAt));
  const [cause, setCause] = useState(incident?.cause ?? '');
  const [fix, setFix] = useState(incident?.fix ?? '');
  const [deviceIds, setDeviceIds] = useState(incident?.deviceIds ?? []);
  const save = useApiMutation(
    (body: object) =>
      incident ? api.patch(`/ops/incidents/${incident.id}`, body) : api.post('/ops/incidents', body),
    INCIDENT_KEYS,
  );
  const submit = () =>
    save.mutate(
      {
        ...(incident ? {} : { siteId }),
        title: title.trim(),
        startedAt: fromLocalInput(startedAt),
        endedAt: fromLocalInput(endedAt),
        cause: cause.trim() || null,
        fix: fix.trim() || null,
        deviceIds,
      },
      { onSuccess: onClose },
    );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={incident ? 'Edit incident' : 'Log an incident'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              data-testid="save-incident"
              disabled={save.isPending || !title.trim() || !startedAt}
              onClick={submit}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="What happened" className="md:col-span-2">
            <Input
              aria-label="Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Internet down after ISP maintenance"
            />
          </Field>
          <Field label="Started">
            <Input
              aria-label="Started"
              type="datetime-local"
              value={startedAt}
              onChange={(e) => setStartedAt(e.target.value)}
            />
          </Field>
          <Field label="Resolved" hint="Leave empty while it's ongoing.">
            <Input
              aria-label="Resolved"
              type="datetime-local"
              value={endedAt}
              onChange={(e) => setEndedAt(e.target.value)}
            />
          </Field>
          <Field label="Cause">
            <Textarea aria-label="Cause" rows={3} value={cause} onChange={(e) => setCause(e.target.value)} />
          </Field>
          <Field label="Fix">
            <Textarea aria-label="Fix" rows={3} value={fix} onChange={(e) => setFix(e.target.value)} />
          </Field>
          <Field label="Devices affected" className="md:col-span-2">
            <DevicePicker
              devices={devices.data ?? []}
              value={deviceIds}
              onChange={setDeviceIds}
              emptyLabel="none"
            />
          </Field>
        </div>
        <div className="mt-3">
          <ErrorBox error={save.error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <Card className="px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
    </Card>
  );
}

/** What the family said, under the incident their reports opened. */
function FamilyReports({ reports }: { reports: FamilyReport[] }) {
  if (!reports.length) return null;
  return (
    <ul className="mt-1.5 space-y-1 text-xs font-normal" data-testid="family-reports">
      {reports.map((r) => (
        <li key={r.id} className="flex gap-1.5 text-muted">
          <MessageSquareWarning className="mt-0.5 size-3 shrink-0" />
          <span>
            <span className="text-fg">{r.who ?? 'Someone'}</span>
            {r.deviceName ? ` on ${r.deviceName}` : ''}
            {r.where ? `, ${r.where}` : ''} ·{' '}
            {new Date(r.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
            {' · '}
            {r.note ? `“${r.note}”` : FAMILY_PROBLEM_LABELS[r.problem]}
          </span>
        </li>
      ))}
    </ul>
  );
}

function IncidentsCard() {
  const app = useApp();
  const siteId = useSiteId();
  const incidents = useIncidents(siteId);
  const devices = useDevices(siteId).data ?? [];
  const family = useQuery({
    queryKey: ['incidents', 'family-reports', siteId],
    queryFn: () => api.get<FamilyReport[]>(`/ops/family-reports?siteId=${siteId}`),
    enabled: !!siteId,
  });
  const byIncident = useMemo(() => {
    const m = new Map<string, FamilyReport[]>();
    for (const r of family.data ?? [])
      if (r.incidentId) m.set(r.incidentId, [...(m.get(r.incidentId) ?? []), r]);
    for (const list of m.values()) list.reverse(); // oldest first under each incident
    return m;
  }, [family.data]);
  const [editing, setEditing] = useState<Incident | 'new' | null>(null);
  const close = useApiMutation(
    (id: string) => api.patch(`/ops/incidents/${id}`, { endedAt: new Date().toISOString() }),
    INCIDENT_KEYS,
  );
  const remove = useApiMutation((id: string) => api.del(`/ops/incidents/${id}`), INCIDENT_KEYS);
  const list = useMemo(() => incidents.data ?? [], [incidents.data]);
  const now = Date.now();
  const stats = incidentStats(list, now, now - 90 * DAY);
  const canEdit = app.can('editor');

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="incident-stats">
        <Stat label="Incidents (90 days)" value={stats.count} />
        <Stat label="Ongoing" value={stats.open} />
        <Stat label="Downtime (90 days)" value={formatMs(stats.totalDowntimeMs)} />
        <Stat label="Mean time to resolve" value={stats.mttrMs == null ? '—' : formatMs(stats.mttrMs)} />
      </div>
      <Card>
        <CardHeader
          title={`Incidents (${list.length})`}
          action={
            canEdit ? (
              <Button size="sm" data-testid="add-incident" onClick={() => setEditing('new')}>
                <Plus /> Log incident
              </Button>
            ) : null
          }
        />
        <ErrorBox error={incidents.error ?? close.error ?? remove.error} />
        {incidents.isLoading ? (
          <Spinner />
        ) : list.length ? (
          <Table data-testid="incidents">
            <thead>
              <tr>
                <Th>What</Th>
                <Th>Started</Th>
                <Th>Lasted</Th>
                <Th>Devices</Th>
                <Th>Cause / fix</Th>
                {canEdit ? <Th /> : null}
              </tr>
            </thead>
            <tbody>
              {list.map((i) => (
                <tr key={i.id} data-testid="incident-row">
                  <Td className="font-medium">
                    {i.title}
                    <FamilyReports reports={byIncident.get(i.id) ?? []} />
                  </Td>
                  <Td className="text-xs">{new Date(i.startedAt).toLocaleString()}</Td>
                  <Td>
                    {i.endedAt ? (
                      formatMs(Date.parse(i.endedAt) - Date.parse(i.startedAt))
                    ) : (
                      <Badge tone="danger">ongoing · {formatMs(now - Date.parse(i.startedAt))}</Badge>
                    )}
                  </Td>
                  <Td className="text-xs">{names(i.deviceIds, devices) || '—'}</Td>
                  <Td className="max-w-md text-xs">
                    {i.cause ? <div>{i.cause}</div> : null}
                    {i.fix ? <div className="text-muted">Fix: {i.fix}</div> : null}
                  </Td>
                  {canEdit ? (
                    <Td className="text-right whitespace-nowrap">
                      {!i.endedAt ? (
                        <Button size="sm" variant="ghost" onClick={() => close.mutate(i.id)}>
                          <CheckCircle2 /> Resolved now
                        </Button>
                      ) : null}
                      <Button size="icon-sm" variant="ghost" aria-label="Edit" onClick={() => setEditing(i)}>
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Delete"
                        onClick={() => remove.mutate(i.id)}
                      >
                        <Trash2 />
                      </Button>
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <p className="p-4 text-sm text-muted">Nothing logged. Here's hoping it stays that way.</p>
        )}
      </Card>
      {editing ? (
        <IncidentDialog incident={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------- maintenance windows

function WindowDialog({ win, onClose }: { win: MaintenanceWindow | null; onClose: () => void }) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const start = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000);
  const [title, setTitle] = useState(win?.title ?? '');
  const [startsAt, setStartsAt] = useState(toLocalInput(win?.startsAt ?? start.toISOString()));
  const [endsAt, setEndsAt] = useState(
    toLocalInput(win?.endsAt ?? new Date(start.getTime() + 2 * 3_600_000).toISOString()),
  );
  const [muteAlerts, setMute] = useState(win?.muteAlerts ?? true);
  const [deviceIds, setDeviceIds] = useState(win?.deviceIds ?? []);
  const [notes, setNotes] = useState(win?.notes ?? '');
  const save = useApiMutation(
    (body: object) =>
      win ? api.patch(`/ops/maintenance/${win.id}`, body) : api.post('/ops/maintenance', body),
    WINDOW_KEYS,
  );
  const submit = () =>
    save.mutate(
      {
        ...(win ? {} : { siteId }),
        title: title.trim(),
        startsAt: fromLocalInput(startsAt),
        endsAt: fromLocalInput(endsAt),
        muteAlerts,
        deviceIds,
        notes: notes.trim() || null,
      },
      { onSuccess: onClose },
    );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={win ? 'Edit maintenance window' : 'Plan maintenance'}
        description="Config changes inside the window count as planned. With muting on, alerts for the chosen devices (or the whole site) don't notify."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              data-testid="save-window"
              disabled={save.isPending || !title.trim() || !startsAt || !endsAt}
              onClick={submit}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Title" className="md:col-span-2">
            <Input
              aria-label="Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Firmware upgrade on the core switch"
            />
          </Field>
          <Field label="Starts">
            <Input
              aria-label="Starts"
              type="datetime-local"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </Field>
          <Field label="Ends">
            <Input
              aria-label="Ends"
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </Field>
          <Field label="Devices" className="md:col-span-2" hint="None chosen: the whole site.">
            <DevicePicker
              devices={devices.data ?? []}
              value={deviceIds}
              onChange={setDeviceIds}
              emptyLabel="whole site"
            />
          </Field>
          <label className="flex items-center gap-2 text-sm md:col-span-2">
            <Checkbox checked={muteAlerts} onChange={(e) => setMute(e.target.checked)} /> Mute alerts during
            the window
          </label>
          <Field label="Notes" className="md:col-span-2">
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

const STATE_TONE = { active: 'warn', upcoming: 'info', past: 'neutral' } as const;

function MaintenanceCard() {
  const app = useApp();
  const siteId = useSiteId();
  const windows = useMaintenance(siteId);
  const devices = useDevices(siteId).data ?? [];
  const [editing, setEditing] = useState<MaintenanceWindow | 'new' | null>(null);
  const remove = useApiMutation((id: string) => api.del(`/ops/maintenance/${id}`), WINDOW_KEYS);
  const end = useApiMutation(
    (id: string) => api.patch(`/ops/maintenance/${id}`, { endsAt: new Date().toISOString() }),
    WINDOW_KEYS,
  );
  const now = Date.now();
  const list = windows.data ?? [];
  const canEdit = app.can('editor');
  return (
    <Card>
      <CardHeader
        title={`Maintenance windows (${list.length})`}
        action={
          canEdit ? (
            <Button size="sm" data-testid="add-window" onClick={() => setEditing('new')}>
              <CalendarClock /> Plan maintenance
            </Button>
          ) : null
        }
      />
      <ErrorBox error={windows.error ?? remove.error ?? end.error} />
      {windows.isLoading ? (
        <Spinner />
      ) : list.length ? (
        <Table data-testid="maintenance-windows">
          <thead>
            <tr>
              <Th>Title</Th>
              <Th>When</Th>
              <Th>Covers</Th>
              <Th>Alerts</Th>
              <Th>State</Th>
              {canEdit ? <Th /> : null}
            </tr>
          </thead>
          <tbody>
            {list.map((w) => {
              const st = windowState(w, now);
              return (
                <tr key={w.id} data-testid="window-row">
                  <Td className="font-medium">
                    {w.title}
                    {w.notes ? <div className="text-xs font-normal text-muted">{w.notes}</div> : null}
                  </Td>
                  <Td className="text-xs">
                    {new Date(w.startsAt).toLocaleString()} → {new Date(w.endsAt).toLocaleString()}
                  </Td>
                  <Td className="text-xs">
                    {w.deviceIds.length ? names(w.deviceIds, devices) : 'Whole site'}
                  </Td>
                  <Td>
                    {w.muteAlerts ? <Badge>muted</Badge> : <span className="text-xs text-muted">on</span>}
                  </Td>
                  <Td>
                    <Badge tone={STATE_TONE[st]}>{st}</Badge>
                  </Td>
                  {canEdit ? (
                    <Td className="text-right whitespace-nowrap">
                      {st === 'active' ? (
                        <Button size="sm" variant="ghost" onClick={() => end.mutate(w.id)}>
                          End now
                        </Button>
                      ) : null}
                      <Button size="icon-sm" variant="ghost" aria-label="Edit" onClick={() => setEditing(w)}>
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Delete"
                        onClick={() => remove.mutate(w.id)}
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
        <EmptyState title="No maintenance planned" icon={Wrench}>
          Plan a window before you change things, so alerts stay quiet and config changes are expected.
        </EmptyState>
      )}
      {editing ? (
        <WindowDialog win={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </Card>
  );
}

export default function IncidentsPage() {
  return (
    <div>
      <PageHeader
        title="Incidents & Maintenance"
        icon={LifeBuoy}
        description="Log what went wrong and how it was fixed, and plan maintenance so alerts stay quiet and config changes are expected."
      />
      <div className="space-y-6">
        <MaintenanceCard />
        <IncidentsCard />
      </div>
    </div>
  );
}
