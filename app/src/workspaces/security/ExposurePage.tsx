/**
 * Exposure audit (§9): every way in from the internet (port forwards, tunnels, UPnP, DMZ hosts,
 * public services), each with an owner, a reason and a review date. "Mark reviewed" pushes the
 * next review out by the interval in the security settings. Services marked public that no
 * exposure covers are listed underneath so nothing reachable goes unrecorded.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { CalendarCheck, Globe, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  EXPOSURE_KINDS,
  EXPOSURE_KIND_LABELS,
  EXPOSURE_PROTOCOLS,
  EXPOSURE_STATE_LABELS,
  type ExposureKind,
  type ExposureProtocol,
  type ExposureView,
  type UnlistedService,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { SECURITY_KEYS, useApiMutation, useDevices, useExposures, useServices } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { EXPOSURE_TONE } from './common';

export default function ExposurePage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const q = useExposures(siteId);
  const [editing, setEditing] = useState<ExposureView | 'new' | null>(null);
  const [prefill, setPrefill] = useState<UnlistedService | null>(null);
  const review = useApiMutation((id: string) => api.post(`/exposures/${id}/review`), SECURITY_KEYS);
  const remove = useApiMutation((id: string) => api.del(`/exposures/${id}`), SECURITY_KEYS);
  const editor = can('editor');
  const live = (q.data?.exposures ?? []).filter((e) => e.enabled);
  const attention = live.filter((e) => e.state !== 'ok').length;
  return (
    <div>
      <PageHeader
        title="Exposure"
        icon={Globe}
        description="Everything reachable from the internet. Each entry needs an owner, a reason and a review date; review it again before the date passes."
        actions={
          editor ? (
            <Button onClick={() => setEditing('new')}>
              <Plus /> Add exposure
            </Button>
          ) : null
        }
      />
      <ErrorBox error={q.error ?? review.error ?? remove.error} />
      {!q.data ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted" data-testid="exposure-summary">
            {live.length} way{live.length === 1 ? '' : 's'} in
            {attention ? `, ${attention} need${attention === 1 ? 's' : ''} attention` : ', all reviewed'}.
            Reviews repeat every {q.data.reviewIntervalDays} days.
          </p>
          {!q.data.exposures.length ? (
            <EmptyState title="Nothing exposed" icon={Globe}>
              Add port forwards, tunnels, UPnP and anything else the internet can reach.
            </EmptyState>
          ) : (
            <Card className="overflow-x-auto">
              <Table data-testid="exposure-table">
                <thead>
                  <tr>
                    <Th>Kind</Th>
                    <Th>What</Th>
                    <Th>Owner</Th>
                    <Th>Reason</Th>
                    <Th>Review by</Th>
                    <Th>State</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {q.data.exposures.map((e) => (
                    <tr key={e.id} data-exposure={e.label} className={e.enabled ? '' : 'opacity-60'}>
                      <Td className="whitespace-nowrap">{EXPOSURE_KIND_LABELS[e.kind]}</Td>
                      <Td>
                        <Mono>{e.label}</Mono>
                        {e.targetDeviceId ? (
                          <div className="text-xs">
                            <Link
                              to="/inventory/devices/$deviceId"
                              params={{ deviceId: e.targetDeviceId }}
                              search={{ tab: 'security' }}
                              className="text-muted hover:text-accent"
                            >
                              {e.targetDeviceName}
                            </Link>
                          </div>
                        ) : null}
                      </Td>
                      <Td>{e.owner ?? <span className="text-muted">—</span>}</Td>
                      <Td className="max-w-72 text-xs">
                        {e.reason ?? <span className="text-muted">—</span>}
                      </Td>
                      <Td className="whitespace-nowrap">
                        {e.reviewDate ?? <span className="text-muted">—</span>}
                      </Td>
                      <Td>
                        <Badge tone={EXPOSURE_TONE[e.state]}>{EXPOSURE_STATE_LABELS[e.state]}</Badge>
                        {e.missing.length ? (
                          <div className="mt-1 text-[11px] text-muted">
                            Missing:{' '}
                            {e.missing.map((m) => (m === 'reviewDate' ? 'review date' : m)).join(', ')}
                          </div>
                        ) : null}
                      </Td>
                      <Td className="whitespace-nowrap text-right">
                        {editor ? (
                          <>
                            {e.enabled ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={review.isPending}
                                onClick={() => review.mutate(e.id)}
                                aria-label={`Mark ${e.label} reviewed`}
                              >
                                <CalendarCheck /> Reviewed
                              </Button>
                            ) : null}
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Edit ${e.label}`}
                              onClick={() => setEditing(e)}
                            >
                              <Pencil />
                            </Button>
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Delete ${e.label}`}
                              onClick={() => {
                                if (confirm(`Delete "${e.label}"?`)) remove.mutate(e.id);
                              }}
                            >
                              <Trash2 />
                            </Button>
                          </>
                        ) : null}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
          {q.data.unlisted.length ? (
            <Card data-testid="unlisted-services">
              <CardHeader title="Public services with no exposure recorded" />
              <div className="p-4">
                <p className="mb-2 text-sm text-muted">
                  These services are marked public but nothing above says how the internet reaches them.
                </p>
                <ul className="space-y-1 text-sm">
                  {q.data.unlisted.map((u) => (
                    <li key={u.id} className="flex items-center gap-2">
                      <span className="font-medium">{u.name}</span>
                      {u.hostName ? <span className="text-muted">on {u.hostName}</span> : null}
                      {u.ports.length ? <Mono className="text-xs">{u.ports.join(', ')}</Mono> : null}
                      {editor ? (
                        <Button
                          size="sm"
                          variant="link"
                          onClick={() => {
                            setPrefill(u);
                            setEditing('new');
                          }}
                        >
                          Record it
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            </Card>
          ) : null}
        </div>
      )}
      {editing ? (
        <ExposureDialog
          exposure={editing === 'new' ? null : editing}
          prefill={editing === 'new' ? prefill : null}
          onClose={() => {
            setEditing(null);
            setPrefill(null);
          }}
        />
      ) : null}
    </div>
  );
}

function firstPort(ports: string[]): string {
  const m = /\d{1,5}(-\d{1,5})?/.exec(ports[0] ?? '');
  return m?.[0] ?? '';
}

function ExposureDialog({
  exposure: e,
  prefill,
  onClose,
}: {
  exposure: ExposureView | null;
  prefill: UnlistedService | null;
  onClose: () => void;
}) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const services = useServices(siteId);
  const [v, setV] = useState({
    kind: (e?.kind ?? (prefill ? 'public_service' : 'port_forward')) as ExposureKind,
    protocol: (e?.protocol ?? 'tcp') as ExposureProtocol,
    externalPort: e?.externalPort ?? (prefill ? firstPort(prefill.ports) : ''),
    targetDeviceId: e?.targetDeviceId ?? prefill?.hostDeviceId ?? '',
    targetAddress: e?.targetAddress ?? '',
    targetPort: e?.targetPort ?? '',
    serviceId: e?.serviceId ?? prefill?.id ?? '',
    owner: e?.owner ?? '',
    reason: e?.reason ?? '',
    reviewDate: e?.reviewDate ?? '',
    enabled: e?.enabled ?? true,
  });
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setV((p) => ({ ...p, [k]: x }));
  const body = {
    ...v,
    externalPort: v.externalPort.trim() || null,
    targetDeviceId: v.targetDeviceId || null,
    targetAddress: v.targetAddress.trim() || null,
    targetPort: v.targetPort.trim() || null,
    serviceId: v.serviceId || null,
    owner: v.owner.trim() || null,
    reason: v.reason.trim() || null,
    reviewDate: v.reviewDate || null,
  };
  const save = useApiMutation(
    () => (e ? api.patch(`/exposures/${e.id}`, body) : api.post('/exposures', { siteId, ...body })),
    SECURITY_KEYS,
  );
  const upnp = v.kind === 'upnp';
  const hostServices = (services.data ?? []).filter(
    (s) => !v.targetDeviceId || s.hostDeviceId === v.targetDeviceId,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={e ? `Edit ${e.label}` : 'Add exposure'}
        description={
          upnp
            ? 'UPnP lets anything inside open ports on its own. Record which router has it on, and why.'
            : 'How the internet reaches something inside. Ports are a number (443) or a range (8000-8010).'
        }
        footer={
          <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
            Save
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Kind" htmlFor="ex-kind">
            <Select id="ex-kind" value={v.kind} onChange={(x) => set('kind', x.target.value as ExposureKind)}>
              {EXPOSURE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {EXPOSURE_KIND_LABELS[k]}
                </option>
              ))}
            </Select>
          </Field>
          {!upnp ? (
            <Field label="Protocol" htmlFor="ex-proto">
              <Select
                id="ex-proto"
                value={v.protocol}
                onChange={(x) => set('protocol', x.target.value as ExposureProtocol)}
              >
                {EXPOSURE_PROTOCOLS.map((p) => (
                  <option key={p} value={p}>
                    {p === 'both' ? 'TCP + UDP' : p.toUpperCase()}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {!upnp ? (
            <Field label="Outside port" htmlFor="ex-ext">
              <Input
                id="ex-ext"
                value={v.externalPort}
                placeholder="443"
                onChange={(x) => set('externalPort', x.target.value)}
              />
            </Field>
          ) : null}
          {!upnp ? (
            <Field label="Inside port" htmlFor="ex-int" hint="Leave empty when it's the same.">
              <Input id="ex-int" value={v.targetPort} onChange={(x) => set('targetPort', x.target.value)} />
            </Field>
          ) : null}
          <Field label={upnp ? 'Router' : 'Target device'} htmlFor="ex-dev">
            <Select
              id="ex-dev"
              value={v.targetDeviceId}
              onChange={(x) => set('targetDeviceId', x.target.value)}
            >
              <option value="">{upnp ? 'Choose…' : 'None'}</option>
              {(devices.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
          {!upnp ? (
            <Field label="Service" htmlFor="ex-svc">
              <Select id="ex-svc" value={v.serviceId} onChange={(x) => set('serviceId', x.target.value)}>
                <option value="">None</option>
                {hostServices.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {!upnp ? (
            <Field label="Or an address" htmlFor="ex-addr" hint="For targets not in the inventory.">
              <Input
                id="ex-addr"
                value={v.targetAddress}
                onChange={(x) => set('targetAddress', x.target.value)}
              />
            </Field>
          ) : null}
          <Field label="Owner" htmlFor="ex-owner">
            <Input id="ex-owner" value={v.owner} onChange={(x) => set('owner', x.target.value)} />
          </Field>
          <Field label="Review by" htmlFor="ex-review">
            <Input
              id="ex-review"
              type="date"
              value={v.reviewDate}
              onChange={(x) => set('reviewDate', x.target.value)}
            />
          </Field>
          <Field label="Reason" htmlFor="ex-reason" className="sm:col-span-2">
            <Textarea
              id="ex-reason"
              rows={2}
              value={v.reason}
              onChange={(x) => set('reason', x.target.value)}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={v.enabled} onChange={(x) => set('enabled', x.target.checked)} /> In use
          </label>
        </div>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}
