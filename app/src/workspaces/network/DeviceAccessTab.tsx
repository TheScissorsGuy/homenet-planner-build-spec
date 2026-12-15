/**
 * Device → Access: what this device can reach and what can reach it, worked out from its VLAN,
 * the policy matrix, its overrides (internet, schedule, remote access) and its exceptions.
 * Each row says where the decision came from, so "why can't the TV reach the internet?" has an answer.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import {
  INTERNET_OVERRIDES,
  REMOTE_ACCESS,
  type AccessRule,
  type DeviceDetail,
  type InternetOverride,
  type PolicyException,
  type RemoteAccess,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useDeviceAccess, usePolicy } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field } from '@/components/common/common';
import { ActionBadge, useNetMutation, VlanChip } from './common';
import { ExceptionDialog } from './ExceptionDialog';

const SOURCE_LABEL: Record<string, string> = {
  exception: 'exception',
  override: 'device override',
  matrix: 'policy matrix',
  default: 'default',
  vlan: 'VLAN setting',
};

export function DeviceAccessTab({ detail }: { detail: DeviceDetail }) {
  const { device } = detail;
  const { can } = useApp();
  const q = useDeviceAccess(device.id);
  const policy = usePolicy(device.siteId);
  const [exDialog, setExDialog] = useState<PolicyException | 'new' | null>(null);
  const delEx = useNetMutation((id: string) => api.del(`/policy-exceptions/${id}`));
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const a = q.data;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Summary" />
          <div className="space-y-3 p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-20 text-muted">VLAN</span>
              {a.vlans.length ? (
                a.vlans.map((v) => (
                  <span key={v.id} className="flex items-center gap-1">
                    <VlanChip vlan={v} /> <span className="text-[11px] text-muted">via {v.via}</span>
                  </span>
                ))
              ) : (
                <span className="text-muted">unknown</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2" data-testid="access-internet">
              <span className="w-20 text-muted">Internet</span>
              <ActionBadge action={a.internet.action} />
              <span className="text-xs text-muted">
                from {SOURCE_LABEL[a.internet.source]}
                {a.internet.scheduleName ? ` · ${a.internet.scheduleName}` : ''}
              </span>
            </div>
            {a.notes.map((n) => (
              <p key={n} className="text-xs text-warn">
                {n}
              </p>
            ))}
          </div>
        </Card>
        <OverridesCard
          key={JSON.stringify(a.overrides)}
          deviceId={device.id}
          siteId={device.siteId}
          current={a.overrides}
          editable={can('editor')}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <RulesCard title="Can reach" rules={a.outbound} />
        <RulesCard title="Reachable from" rules={a.inbound} />
      </div>

      <Card>
        <CardHeader
          title={`Exceptions (${a.exceptions.length})`}
          action={
            can('editor') ? (
              <Button size="sm" variant="secondary" onClick={() => setExDialog('new')}>
                <Plus /> Add exception
              </Button>
            ) : null
          }
        />
        {a.exceptions.length ? (
          <ul className="divide-y divide-border/60">
            {a.exceptions.map((e) => (
              <li key={e.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                <ActionBadge action={e.action} />
                <span>
                  {e.direction} · {e.targetType}
                  {e.targetType === 'cidr' ? ` ${e.target}` : ''} · {e.ports.join(' ') || 'any port'}
                </span>
                <span className="flex-1 truncate text-muted">{e.notes}</span>
                {can('editor') ? (
                  <>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Edit exception"
                      onClick={() => setExDialog(e)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Delete exception"
                      onClick={() => delEx.mutate(e.id)}
                    >
                      <Trash2 />
                    </Button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-3 text-sm text-muted">None: this device follows its VLAN's policy.</p>
        )}
      </Card>
      {exDialog && policy.data ? (
        <ExceptionDialog
          exception={exDialog === 'new' ? null : exDialog}
          vlans={policy.data.vlans}
          deviceId={device.id}
          onClose={() => setExDialog(null)}
        />
      ) : null}
    </div>
  );
}

function RulesCard({ title, rules }: { title: string; rules: AccessRule[] }) {
  return (
    <Card className="overflow-x-auto">
      <CardHeader title={title} />
      <Table>
        <thead>
          <tr>
            <Th>Peer</Th>
            <Th>Action</Th>
            <Th>Ports</Th>
            <Th>Because of</Th>
          </tr>
        </thead>
        <tbody>
          {rules.map((r) => (
            <tr key={`${r.peer.type}:${r.peer.id}`}>
              <Td>
                {r.peer.type === 'device' ? (
                  <Link
                    to="/inventory/devices/$deviceId"
                    params={{ deviceId: r.peer.id }}
                    className="hover:text-accent"
                  >
                    {r.peer.label}
                  </Link>
                ) : (
                  r.peer.label
                )}
              </Td>
              <Td>
                <ActionBadge action={r.action} />
              </Td>
              <Td className="font-mono text-xs">
                {r.ports.join(' ') || (r.action === 'deny' ? '—' : 'any')}
              </Td>
              <Td className="text-xs text-muted" title={r.note ?? undefined}>
                {SOURCE_LABEL[r.source]}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function OverridesCard({
  deviceId,
  siteId,
  current,
  editable,
}: {
  deviceId: string;
  siteId: string;
  current: {
    internet: InternetOverride;
    scheduleId: string | null;
    remoteAccess: RemoteAccess;
    notes: string | null;
  };
  editable: boolean;
}) {
  const policy = usePolicy(siteId);
  const [internet, setInternet] = useState(current.internet);
  const [scheduleId, setScheduleId] = useState(current.scheduleId ?? '');
  const [remote, setRemote] = useState(current.remoteAccess);
  const [notes, setNotes] = useState(current.notes ?? '');
  const save = useNetMutation(() =>
    api.put(`/devices/${deviceId}/access`, {
      internet,
      scheduleId: internet === 'scheduled' ? scheduleId || null : null,
      remoteAccess: remote,
      notes: notes.trim() || null,
    }),
  );
  const dirty =
    internet !== current.internet ||
    (scheduleId || null) !== current.scheduleId ||
    remote !== current.remoteAccess ||
    (notes.trim() || null) !== current.notes;
  return (
    <Card>
      <CardHeader title="Overrides" action={dirty ? <Badge tone="warn">unsaved</Badge> : null} />
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <Field label="Internet" htmlFor="ov-inet">
          <Select
            id="ov-inet"
            disabled={!editable}
            value={internet}
            onChange={(e) => setInternet(e.target.value as InternetOverride)}
          >
            {INTERNET_OVERRIDES.map((o) => (
              <option key={o} value={o}>
                {o === 'inherit' ? 'inherit from VLAN' : o}
              </option>
            ))}
          </Select>
        </Field>
        {internet === 'scheduled' ? (
          <Field label="Schedule" htmlFor="ov-sched">
            <Select
              id="ov-sched"
              disabled={!editable}
              value={scheduleId}
              onChange={(e) => setScheduleId(e.target.value)}
            >
              <option value="">— pick —</option>
              {(policy.data?.schedules ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field
          label="Remote access"
          htmlFor="ov-remote"
          hint="How you reach it from outside (documented, not enforced)."
        >
          <Select
            id="ov-remote"
            disabled={!editable}
            value={remote}
            onChange={(e) => setRemote(e.target.value as RemoteAccess)}
          >
            {REMOTE_ACCESS.map((r) => (
              <option key={r} value={r}>
                {r.replace('_', ' ')}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Notes" htmlFor="ov-notes" className="sm:col-span-2">
          <Input
            id="ov-notes"
            disabled={!editable}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
        {editable ? (
          <div className="flex items-center gap-2 sm:col-span-2">
            <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate(undefined)}>
              Save overrides
            </Button>
            <ErrorBox error={save.error ? errorMessage(save.error) : null} />
          </div>
        ) : null}
      </div>
    </Card>
  );
}
