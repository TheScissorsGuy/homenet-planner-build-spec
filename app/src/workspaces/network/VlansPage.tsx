/**
 * Network → VLANs & Policy. Tabs: the VLAN list, the VLAN×VLAN policy matrix (plus each VLAN's
 * internet access), per-device exceptions, everyone's effective access, schedules, and switch
 * port faceplates. Policy precedence (shown on every access row): exception > device override >
 * matrix cell > default (allow inside a VLAN, deny between VLANs).
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { LayoutTemplate, Pencil, Plus, Shield, Trash2 } from 'lucide-react';
import {
  POLICY_ACTIONS,
  VLAN_ROLE_LABELS,
  VLAN_ROLES,
  vlanColor,
  type PolicyAction,
  type PolicyCell,
  type PolicyException,
  type Schedule,
  type Vlan,
  type VlanRole,
  type VlanSummary,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useAccessList, useDevices, usePolicy, useVlans } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { ExceptionDialog } from './ExceptionDialog';
import { Faceplate } from './Faceplate';
import { SaveTemplateButton } from '@/components/common/SaveTemplateButton';
import { ActionBadge, parsePorts, useNetMutation, VlanChip } from './common';

const TABS = [
  ['vlans', 'VLANs'],
  ['matrix', 'Policy matrix'],
  ['exceptions', 'Exceptions'],
  ['access', 'Access profiles'],
  ['schedules', 'Schedules'],
  ['ports', 'Switch ports'],
] as const;

/** Save this site's VLANs and the policy between them as a reusable set. */
function VlanSetTemplate() {
  const app = useApp();
  if (!app.site) return null;
  return (
    <SaveTemplateButton
      kind="vlan_set"
      sourceId={app.site.id}
      defaultName={`${app.site.name} VLANs`}
      size="default"
    />
  );
}

export default function VlansPage() {
  const [url, setUrl] = useUrlState();
  const tab = String(url.tab ?? 'vlans');
  return (
    <div>
      <PageHeader
        title="VLANs & Policy"
        icon={Shield}
        description="Segments, who may talk to whom, and which switch ports carry what. Every change is re-checked by the lint engine."
        actions={<VlanSetTemplate />}
      />
      <Tabs value={tab} onValueChange={(v) => setUrl({ tab: v === 'vlans' ? undefined : v })}>
        <TabsList className="mb-4">
          {TABS.map(([id, label]) => (
            <TabsTrigger key={id} value={id}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="vlans">
          <VlanTab />
        </TabsContent>
        <TabsContent value="matrix">
          <MatrixTab />
        </TabsContent>
        <TabsContent value="exceptions">
          <ExceptionsTab />
        </TabsContent>
        <TabsContent value="access">
          <AccessTab active={tab === 'access'} />
        </TabsContent>
        <TabsContent value="schedules">
          <SchedulesTab />
        </TabsContent>
        <TabsContent value="ports">
          <PortsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ------------------------------------------------------------------------------------ VLANs

function VlanTab() {
  const siteId = useSiteId();
  const { can } = useApp();
  const q = useVlans(siteId);
  const [url, setUrl] = useUrlState();
  const [editing, setEditing] = useState<VlanSummary | 'new' | null>(null);
  const del = useNetMutation((id: string) => api.del(`/vlans/${id}`));
  const template = useNetMutation(() =>
    api.post<{ createdVlans: number; createdCells: number }>('/vlans/template', { siteId, withPolicy: true }),
  );
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const list = q.data ?? [];
  const confirmTemplate = url.template === 1 || url.template === '1';

  return (
    <div className="space-y-4">
      {can('editor') ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus /> Add VLAN
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setUrl({ template: 1 })}>
            <LayoutTemplate /> Apply starter template
          </Button>
          {template.data ? (
            <span className="self-center text-sm text-ok">
              Added {template.data.createdVlans} VLAN(s) and {template.data.createdCells} policy cell(s).
            </span>
          ) : null}
        </div>
      ) : null}
      <ErrorBox
        error={template.error ? errorMessage(template.error) : del.error ? errorMessage(del.error) : null}
      />
      {list.length ? (
        <Card className="overflow-x-auto">
          <Table>
            <thead>
              <tr>
                <Th>VLAN</Th>
                <Th>Role</Th>
                <Th>Purpose</Th>
                <Th>Internet</Th>
                <Th>Subnets</Th>
                <Th>Ports</Th>
                <Th>Devices</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.id}>
                  <Td>
                    <VlanChip vlan={v} />
                  </Td>
                  <Td className="text-muted">{v.role ? VLAN_ROLE_LABELS[v.role] : '—'}</Td>
                  <Td className="max-w-64 truncate text-muted">{v.purpose ?? '—'}</Td>
                  <Td>
                    <ActionBadge action={v.internet} />
                  </Td>
                  <Td className="font-mono text-xs">{v.subnets.join(', ') || '—'}</Td>
                  <Td className="text-xs text-muted tabular-nums">
                    {v.accessPorts} access · {v.trunkPorts} trunk
                  </Td>
                  <Td className="tabular-nums">{v.devices}</Td>
                  <Td className="text-right whitespace-nowrap">
                    {can('editor') ? (
                      <>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Edit VLAN ${v.vid}`}
                          onClick={() => setEditing(v)}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Delete VLAN ${v.vid}`}
                          onClick={() => {
                            if (
                              confirm(
                                `Delete VLAN ${v.vid} ${v.name}? Ports and subnets using it are detached, and its policy cells and exceptions removed.`,
                              )
                            )
                              del.mutate(v.id);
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
      ) : (
        <EmptyState title="No VLANs yet">
          Start from the template: Management, Trusted, Servers, IoT, IoT-NoInternet, Cameras, Guest and DMZ,
          with a sensible policy between them.
        </EmptyState>
      )}
      {editing ? (
        <VlanDialog vlan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
      {confirmTemplate ? (
        <Dialog open onOpenChange={(o) => !o && setUrl({ template: undefined })}>
          <DialogContent
            title="Apply the starter VLAN template?"
            description="Adds any of the eight starter VLANs whose VLAN ID isn't used yet, plus the starter policy between them. Existing VLANs and policy cells are left alone."
            footer={
              <>
                <Button variant="ghost" onClick={() => setUrl({ template: undefined })}>
                  Cancel
                </Button>
                <Button
                  disabled={template.isPending}
                  onClick={() =>
                    template.mutate(undefined, { onSettled: () => setUrl({ template: undefined }) })
                  }
                >
                  Apply template
                </Button>
              </>
            }
          >
            <p className="text-sm text-muted">You can rename, recolor or delete any of them afterwards.</p>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

function VlanDialog({ vlan, onClose }: { vlan: Vlan | null; onClose: () => void }) {
  const siteId = useSiteId();
  const [vid, setVid] = useState(String(vlan?.vid ?? ''));
  const [name, setName] = useState(vlan?.name ?? '');
  const [role, setRole] = useState<VlanRole | ''>(vlan?.role ?? '');
  const [purpose, setPurpose] = useState(vlan?.purpose ?? '');
  const [color, setColor] = useState(vlan?.color ?? vlanColor(Number(vid) || 1));
  const [internet, setInternet] = useState<PolicyAction>(vlan?.internet ?? 'allow');
  const [notes, setNotes] = useState(vlan?.notes ?? '');
  const save = useNetMutation(() => {
    const body = {
      vid: Number(vid),
      name: name.trim(),
      role: role || null,
      purpose: purpose.trim() || null,
      color,
      internet,
      notes: notes.trim() || null,
    };
    return vlan ? api.patch(`/vlans/${vlan.id}`, body) : api.post('/vlans', { siteId, ...body });
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={vlan ? `Edit VLAN ${vlan.vid}` : 'Add a VLAN'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!vid || !name.trim() || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-[100px_1fr_80px]">
          <Field label="VLAN ID" htmlFor="vl-vid">
            <Input
              id="vl-vid"
              type="number"
              min={1}
              max={4094}
              value={vid}
              onChange={(e) => setVid(e.target.value)}
            />
          </Field>
          <Field label="Name" htmlFor="vl-name">
            <Input id="vl-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Color" htmlFor="vl-color">
            <Input
              id="vl-color"
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              className="p-1"
            />
          </Field>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Role" htmlFor="vl-role" hint="Drives the template policy and the isolation checks.">
            <Select id="vl-role" value={role} onChange={(e) => setRole(e.target.value as VlanRole | '')}>
              <option value="">— none —</option>
              {VLAN_ROLES.map((r) => (
                <option key={r} value={r}>
                  {VLAN_ROLE_LABELS[r]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Internet access" htmlFor="vl-inet">
            <Select
              id="vl-inet"
              value={internet}
              onChange={(e) => setInternet(e.target.value as PolicyAction)}
            >
              {POLICY_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Purpose" htmlFor="vl-purpose" className="sm:col-span-2">
            <Input id="vl-purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          </Field>
          <Field label="Notes" htmlFor="vl-notes" className="sm:col-span-2">
            <Textarea id="vl-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <div className="mt-3">
          <ErrorBox error={save.error ? errorMessage(save.error) : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------- matrix

const CELL_TONE: Record<PolicyAction, string> = {
  allow: 'bg-ok/20 text-ok',
  limited: 'bg-warn/20 text-warn',
  deny: 'bg-danger/15 text-danger',
};

function MatrixTab() {
  const siteId = useSiteId();
  const { can } = useApp();
  const q = usePolicy(siteId);
  const [cell, setCell] = useState<{ src: Vlan; dst: Vlan; current?: PolicyCell } | null>(null);
  const setInternet = useNetMutation((v: { id: string; internet: PolicyAction }) =>
    api.patch(`/vlans/${v.id}`, { internet: v.internet }),
  );
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const { vlans, cells } = q.data;
  if (!vlans.length)
    return <EmptyState title="No VLANs yet">Add VLANs first, or apply the starter template.</EmptyState>;
  const find = (s: string, d: string) => cells.find((c) => c.srcVlanId === s && c.dstVlanId === d);

  return (
    <div className="space-y-3">
      <Card className="overflow-x-auto">
        <table className="border-collapse text-sm" data-testid="policy-matrix">
          <thead>
            <tr>
              <th className="sticky left-0 bg-panel px-3 py-2 text-left text-xs font-medium text-muted">
                From ↓ / To →
              </th>
              {vlans.map((v) => (
                <th key={v.id} className="px-1 py-2 text-xs font-medium" title={v.name}>
                  <span className="flex flex-col items-center gap-1">
                    <span className="size-2.5 rounded-sm" style={{ background: vlanColor(v.vid, v.color) }} />
                    {v.vid}
                  </span>
                </th>
              ))}
              <th className="px-2 py-2 text-xs font-medium">Internet</th>
            </tr>
          </thead>
          <tbody>
            {vlans.map((src) => (
              <tr key={src.id}>
                <th className="sticky left-0 bg-panel px-3 py-1 text-left font-normal">
                  <VlanChip vlan={src} />
                </th>
                {vlans.map((dst) => {
                  const c = find(src.id, dst.id);
                  const action: PolicyAction = c?.action ?? (src.id === dst.id ? 'allow' : 'deny');
                  const label = `${src.vid} ${src.name} → ${dst.vid} ${dst.name}: ${action}${c ? '' : ' (default)'}${c?.ports.length ? ` ${c.ports.join(' ')}` : ''}`;
                  return (
                    <td key={dst.id} className="p-0.5">
                      <button
                        type="button"
                        disabled={!can('editor')}
                        onClick={() => setCell({ src, dst, current: c })}
                        title={label + (c?.notes ? `\n${c.notes}` : '')}
                        aria-label={label}
                        className={cn(
                          'flex h-9 w-16 cursor-pointer flex-col items-center justify-center rounded text-[11px] leading-tight font-medium disabled:cursor-default',
                          CELL_TONE[action],
                          !c && 'opacity-45',
                          src.id === dst.id && 'ring-1 ring-border',
                        )}
                      >
                        {action}
                        {c?.ports.length ? (
                          <span className="max-w-full truncate px-1 font-mono text-[9px] opacity-80">
                            {c.ports.join(' ')}
                          </span>
                        ) : null}
                      </button>
                    </td>
                  );
                })}
                <td className="px-1">
                  <Select
                    aria-label={`Internet access for VLAN ${src.vid}`}
                    value={src.internet}
                    disabled={!can('editor')}
                    onChange={(e) =>
                      setInternet.mutate({ id: src.id, internet: e.target.value as PolicyAction })
                    }
                    className={cn('h-8 w-28 text-xs', CELL_TONE[src.internet])}
                  >
                    {POLICY_ACTIONS.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </Select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="text-xs text-muted">
        Faded cells are defaults (allow within a VLAN, deny between). Click a cell to set it. Rows start the
        connection; replies to allowed traffic are implied. Device exceptions override the matrix.
      </p>
      <ErrorBox error={setInternet.error ? errorMessage(setInternet.error) : null} />
      {cell ? <CellDialog {...cell} onClose={() => setCell(null)} /> : null}
    </div>
  );
}

function CellDialog({
  src,
  dst,
  current,
  onClose,
}: {
  src: Vlan;
  dst: Vlan;
  current?: PolicyCell;
  onClose: () => void;
}) {
  const siteId = useSiteId();
  const [action, setAction] = useState<PolicyAction | ''>(current?.action ?? '');
  const [ports, setPorts] = useState(current?.ports.join(', ') ?? '');
  const [notes, setNotes] = useState(current?.notes ?? '');
  const save = useNetMutation(() =>
    api.put('/policy/cells', {
      siteId,
      srcVlanId: src.id,
      dstVlanId: dst.id,
      action: action || null,
      ports: action === 'limited' ? parsePorts(ports) : [],
      notes: notes.trim() || null,
    }),
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={
          <span className="flex items-center gap-2">
            <VlanChip vlan={src} /> → <VlanChip vlan={dst} />
          </span>
        }
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3">
          <Field label="Action" htmlFor="cell-action">
            <Select
              id="cell-action"
              value={action}
              onChange={(e) => setAction(e.target.value as PolicyAction | '')}
            >
              <option value="">Default ({src.id === dst.id ? 'allow' : 'deny'})</option>
              {POLICY_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </Field>
          {action === 'limited' ? (
            <Field
              label="Allowed ports"
              htmlFor="cell-ports"
              hint="e.g. 443/tcp, 53/udp, 8000-8100/tcp, icmp"
            >
              <Input
                id="cell-ports"
                value={ports}
                onChange={(e) => setPorts(e.target.value)}
                className="font-mono"
              />
            </Field>
          ) : null}
          <Field label="Why" htmlFor="cell-notes">
            <Input id="cell-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <ErrorBox error={save.error ? errorMessage(save.error) : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------- exceptions

function ExceptionsTab() {
  const siteId = useSiteId();
  const { can } = useApp();
  const q = usePolicy(siteId);
  const devices = useDevices(siteId);
  const [editing, setEditing] = useState<PolicyException | 'new' | null>(null);
  const del = useNetMutation((id: string) => api.del(`/policy-exceptions/${id}`));
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const devName = (id: string) => devices.data?.find((d) => d.id === id)?.name ?? id;
  const targetLabel = (e: PolicyException) =>
    e.targetType === 'internet'
      ? 'Internet'
      : e.targetType === 'vlan'
        ? (() => {
            const v = q.data.vlans.find((x) => x.id === e.target);
            return v ? `VLAN ${v.vid} ${v.name}` : e.target;
          })()
        : e.targetType === 'device'
          ? devName(e.target)
          : e.target;

  return (
    <div className="space-y-3">
      {can('editor') ? (
        <Button size="sm" onClick={() => setEditing('new')}>
          <Plus /> Add exception
        </Button>
      ) : null}
      {q.data.exceptions.length ? (
        <Card className="overflow-x-auto">
          <Table>
            <thead>
              <tr>
                <Th>Device</Th>
                <Th>Direction</Th>
                <Th>Peer</Th>
                <Th>Ports</Th>
                <Th>Action</Th>
                <Th>Why</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {q.data.exceptions.map((e) => (
                <tr key={e.id}>
                  <Td>
                    <Link
                      to="/inventory/devices/$deviceId"
                      params={{ deviceId: e.deviceId }}
                      search={{ tab: 'access' }}
                      className="hover:text-accent"
                    >
                      {devName(e.deviceId)}
                    </Link>
                  </Td>
                  <Td className="text-muted">{e.direction}</Td>
                  <Td>{targetLabel(e)}</Td>
                  <Td className="font-mono text-xs">{e.ports.join(' ') || 'any'}</Td>
                  <Td>
                    <ActionBadge action={e.action} />
                  </Td>
                  <Td className="max-w-64 truncate text-muted">{e.notes ?? '—'}</Td>
                  <Td className="text-right whitespace-nowrap">
                    {can('editor') ? (
                      <>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Edit exception"
                          onClick={() => setEditing(e)}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Delete exception"
                          onClick={() => del.mutate(e.id)}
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
      ) : (
        <EmptyState title="No exceptions">
          Exceptions punch a hole for one device (e.g. Home Assistant → cameras on 554/tcp) or block it,
          without opening the whole VLAN.
        </EmptyState>
      )}
      {editing ? (
        <ExceptionDialog
          exception={editing === 'new' ? null : editing}
          vlans={q.data.vlans}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------ access profiles

function AccessTab({ active }: { active: boolean }) {
  const siteId = useSiteId();
  const q = useAccessList(siteId, active);
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  return (
    <Card className="overflow-x-auto">
      <Table>
        <thead>
          <tr>
            <Th>Device</Th>
            <Th>VLANs</Th>
            <Th>Internet</Th>
            <Th>Reaches</Th>
            <Th>Reachable from</Th>
            <Th>Overrides</Th>
          </tr>
        </thead>
        <tbody>
          {(q.data ?? []).map((a) => {
            const reach = a.outbound.filter((r) => r.action !== 'deny').length;
            const from = a.inbound.filter((r) => r.action !== 'deny').length;
            return (
              <tr key={a.deviceId}>
                <Td>
                  <Link
                    to="/inventory/devices/$deviceId"
                    params={{ deviceId: a.deviceId }}
                    search={{ tab: 'access' }}
                    className="hover:text-accent"
                  >
                    {a.deviceName}
                  </Link>
                </Td>
                <Td>
                  <span className="flex flex-wrap gap-2">
                    {a.vlans.length ? (
                      a.vlans.map((v) => <VlanChip key={v.id} vlan={v} />)
                    ) : (
                      <span className="text-muted">unknown</span>
                    )}
                  </span>
                </Td>
                <Td>
                  <ActionBadge action={a.internet.action}>
                    {a.internet.action}
                    {a.internet.scheduleName ? ` · ${a.internet.scheduleName}` : ''}
                  </ActionBadge>{' '}
                  <span className="text-[11px] text-muted">{a.internet.source}</span>
                </Td>
                <Td className="text-xs text-muted tabular-nums">{reach} peer(s)</Td>
                <Td className="text-xs text-muted tabular-nums">{from} peer(s)</Td>
                <Td className="text-xs">
                  {a.exceptions.length ? (
                    <Badge tone="accent">{a.exceptions.length} exception(s)</Badge>
                  ) : null}{' '}
                  {a.overrides.remoteAccess !== 'none' ? (
                    <Badge tone="warn">{a.overrides.remoteAccess}</Badge>
                  ) : null}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Card>
  );
}

// ------------------------------------------------------------------------------ schedules

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function SchedulesTab() {
  const siteId = useSiteId();
  const { can } = useApp();
  const q = usePolicy(siteId);
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const del = useNetMutation((id: string) => api.del(`/schedules/${id}`));
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  return (
    <div className="space-y-3">
      {can('editor') ? (
        <Button size="sm" onClick={() => setEditing('new')}>
          <Plus /> Add schedule
        </Button>
      ) : null}
      {q.data.schedules.length ? (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.schedules.map((s) => (
            <Card key={s.id}>
              <CardHeader
                title={
                  <span className="flex items-center gap-2">
                    {s.name} {s.enabled ? null : <Badge>disabled</Badge>}
                  </span>
                }
                action={
                  can('editor') ? (
                    <span>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Edit ${s.name}`}
                        onClick={() => setEditing(s)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Delete ${s.name}`}
                        onClick={() => {
                          if (
                            confirm(
                              `Delete "${s.name}"? Devices using it go back to their VLAN's internet setting.`,
                            )
                          )
                            del.mutate(s.id);
                        }}
                      >
                        <Trash2 />
                      </Button>
                    </span>
                  ) : null
                }
              />
              <ul className="space-y-1 p-4 text-sm">
                {s.windows.map((w, i) => (
                  <li key={i}>
                    <span className="text-muted">{w.days.map((d) => DAYS[d]).join(' ')}</span>{' '}
                    <Mono>
                      {w.start}–{w.end}
                    </Mono>
                  </li>
                ))}
                {!s.windows.length ? <li className="text-muted">No windows: never allowed.</li> : null}
              </ul>
            </Card>
          ))}
        </div>
      ) : (
        <EmptyState title="No schedules">
          A schedule says when a device may use the internet (e.g. school nights). Pick it in a device's
          Access tab.
        </EmptyState>
      )}
      <ErrorBox error={del.error ? errorMessage(del.error) : null} />
      {editing ? (
        <ScheduleDialog schedule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

function ScheduleDialog({ schedule, onClose }: { schedule: Schedule | null; onClose: () => void }) {
  const siteId = useSiteId();
  const [name, setName] = useState(schedule?.name ?? '');
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [windows, setWindows] = useState(
    schedule?.windows ?? [{ days: [1, 2, 3, 4, 5], start: '07:00', end: '21:00' }],
  );
  const save = useNetMutation(() => {
    const body = { name: name.trim(), enabled, windows };
    return schedule
      ? api.patch(`/schedules/${schedule.id}`, body)
      : api.post('/schedules', { siteId, ...body });
  });
  const patch = (i: number, w: Partial<(typeof windows)[number]>) =>
    setWindows(windows.map((x, j) => (j === i ? { ...x, ...w } : x)));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={schedule ? `Edit ${schedule.name}` : 'Add a schedule'}
        description="Internet is allowed inside these windows and blocked outside them."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!name.trim() || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="flex items-end gap-4">
          <Field label="Name" htmlFor="sch-name" className="flex-1">
            <Input id="sch-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <label className="flex h-9 items-center gap-2 text-sm">
            <Checkbox checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled
          </label>
        </div>
        <div className="mt-4 space-y-3">
          {windows.map((w, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
              {DAYS.map((d, di) => (
                <label key={d} className="flex items-center gap-1 text-xs">
                  <Checkbox
                    checked={w.days.includes(di)}
                    onChange={(e) =>
                      patch(i, {
                        days: e.target.checked ? [...w.days, di].sort() : w.days.filter((x) => x !== di),
                      })
                    }
                  />
                  {d}
                </label>
              ))}
              <Input
                aria-label="Start"
                type="time"
                value={w.start}
                onChange={(e) => patch(i, { start: e.target.value })}
                className="w-28"
              />
              <span className="text-muted">–</span>
              <Input
                aria-label="End"
                type="time"
                value={w.end}
                onChange={(e) => patch(i, { end: e.target.value })}
                className="w-28"
              />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Remove window"
                onClick={() => setWindows(windows.filter((_, j) => j !== i))}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setWindows([...windows, { days: [0, 6], start: '08:00', end: '22:00' }])}
          >
            <Plus /> Add window
          </Button>
        </div>
        <div className="mt-3">
          <ErrorBox error={save.error ? errorMessage(save.error) : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------- switch ports

const PORT_DEVICE_TYPES = ['switch', 'router', 'firewall', 'access_point'];

function PortsTab() {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [url, setUrl] = useUrlState();
  if (devices.isLoading) return <Spinner />;
  const list = (devices.data ?? []).filter(
    (d) => PORT_DEVICE_TYPES.includes(d.type) && d.status !== 'retired',
  );
  if (!list.length) return <EmptyState title="No switches, routers or APs yet" />;
  const deviceId = String(url.device ?? list.find((d) => d.type === 'switch')?.id ?? list[0]!.id);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="Device">
        {list.map((d) => (
          <Button
            key={d.id}
            size="sm"
            variant={d.id === deviceId ? 'default' : 'secondary'}
            onClick={() => setUrl({ device: d.id })}
          >
            {d.name}
          </Button>
        ))}
      </div>
      <Faceplate key={deviceId} deviceId={deviceId} siteId={siteId} />
    </div>
  );
}
