/**
 * Connect › Discovered hosts (Phase 15). Hosts that agents' discovery sweeps found and the plan
 * doesn't know (matched by MAC, then IP, then name). Approve one to add it as a device with its
 * MAC and IP, or ignore it. Known hosts only update "last seen" and are never queued.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, EyeOff, Radar, Undo2 } from 'lucide-react';
import { DEVICE_TYPES, DEVICE_TYPE_LABELS, type DeviceType } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useAgents } from '@/lib/monitor';
import { useDiscoveryQueue, type DiscoveredHostView } from '@/lib/ops';
import { useApiMutation, useRooms } from '@/lib/queries';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Badge, Card, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';

const KEYS = [['discovery'], ['devices'], ['device'], ['ips'], ['security']];

function ApproveDialog({ host, onClose }: { host: DiscoveredHostView; onClose: () => void }) {
  const siteId = useSiteId();
  const rooms = useRooms(siteId);
  const [name, setName] = useState(host.proposedName);
  const [type, setType] = useState<string>(host.typeHint ?? 'other');
  const [roomId, setRoomId] = useState('');
  const approve = useApiMutation(
    () => api.post(`/ops/discovery/${host.id}/approve`, { name: name.trim(), type, roomId: roomId || null }),
    KEYS,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Add as a device"
        description={
          <>
            Creates the device with MAC <Mono>{host.mac ?? '—'}</Mono> and IP <Mono>{host.ip ?? '—'}</Mono>.
          </>
        }
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              data-testid="confirm-approve"
              disabled={approve.isPending || !name.trim()}
              onClick={() => approve.mutate(undefined, { onSuccess: onClose })}
            >
              Add device
            </Button>
          </>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Name">
            <Input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Type">
            <Select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}>
              {DEVICE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {DEVICE_TYPE_LABELS[t as DeviceType]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Room">
            <Select aria-label="Room" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              <option value="">Not placed</option>
              {(rooms.data ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="mt-3">
          <ErrorBox error={approve.error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function DiscoveryQueuePage() {
  const app = useApp();
  const siteId = useSiteId();
  const [status, setStatus] = useState<'new' | 'approved' | 'ignored'>('new');
  const queue = useDiscoveryQueue(siteId, status);
  const agents = useAgents(siteId).data ?? [];
  const [approving, setApproving] = useState<DiscoveredHostView | null>(null);
  const setHost = useApiMutation(
    ({ id, op }: { id: string; op: 'ignore' | 'restore' }) => api.post(`/ops/discovery/${id}/${op}`),
    KEYS,
  );
  const canEdit = app.can('editor');
  const list = queue.data ?? [];
  const agentName = (id: string | null) => agents.find((a) => a.id === id)?.name ?? '—';

  return (
    <div>
      <PageHeader
        title="Discovered hosts"
        icon={Radar}
        description="Hosts that agents' discovery sweeps found on your LAN and the plan doesn't know yet. Start a sweep from an agent's Actions tab."
        actions={
          <Link to="/connect/agents" className="text-sm text-accent">
            Agents
          </Link>
        }
      />
      <Tabs value={status} onValueChange={(v) => setStatus(v as typeof status)} className="mb-3">
        <TabsList>
          <TabsTrigger value="new">New</TabsTrigger>
          <TabsTrigger value="approved">Approved</TabsTrigger>
          <TabsTrigger value="ignored">Ignored</TabsTrigger>
        </TabsList>
      </Tabs>
      <ErrorBox error={queue.error ?? setHost.error} />
      {queue.isLoading ? (
        <Spinner />
      ) : list.length ? (
        <Card>
          <Table data-testid="discovery-queue">
            <thead>
              <tr>
                <Th>Host</Th>
                <Th>IP</Th>
                <Th>MAC</Th>
                <Th>Services</Th>
                <Th>Found by</Th>
                <Th>Last seen</Th>
                {canEdit ? <Th /> : null}
              </tr>
            </thead>
            <tbody>
              {list.map((h) => (
                <tr key={h.id} data-testid="discovered-host">
                  <Td className="font-medium">
                    {h.hostname ?? <span className="text-muted">{h.proposedName}</span>}
                    {h.typeHint ? (
                      <Badge className="ml-2">
                        {DEVICE_TYPE_LABELS[h.typeHint as DeviceType] ?? h.typeHint}
                      </Badge>
                    ) : null}
                  </Td>
                  <Td>
                    <Mono>{h.ip ?? '—'}</Mono>
                  </Td>
                  <Td>
                    <Mono>{h.mac ?? '—'}</Mono>
                  </Td>
                  <Td className="text-xs">{h.services.join(', ') || '—'}</Td>
                  <Td className="text-xs">{agentName(h.agentId)}</Td>
                  <Td className="text-xs">
                    {relativeTime(h.lastSeen)}
                    {h.seenCount > 1 ? <span className="text-muted"> · {h.seenCount}×</span> : null}
                  </Td>
                  {canEdit ? (
                    <Td className="text-right whitespace-nowrap">
                      {h.status === 'new' ? (
                        <>
                          <Button size="sm" data-testid="approve-host" onClick={() => setApproving(h)}>
                            <Check /> Add
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setHost.mutate({ id: h.id, op: 'ignore' })}
                          >
                            <EyeOff /> Ignore
                          </Button>
                        </>
                      ) : h.status === 'ignored' ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setHost.mutate({ id: h.id, op: 'restore' })}
                        >
                          <Undo2 /> Back to queue
                        </Button>
                      ) : h.deviceId ? (
                        <Link
                          to="/inventory/devices/$deviceId"
                          params={{ deviceId: h.deviceId }}
                          className="text-sm text-accent"
                        >
                          Open device
                        </Link>
                      ) : null}
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : (
        <EmptyState title={status === 'new' ? 'Nothing new' : `No ${status} hosts`} icon={Radar}>
          {status === 'new'
            ? 'Every host the sweeps found is already in the plan.'
            : 'Hosts you approve or ignore show here.'}
        </EmptyState>
      )}
      {approving ? <ApproveDialog host={approving} onClose={() => setApproving(null)} /> : null}
    </div>
  );
}
