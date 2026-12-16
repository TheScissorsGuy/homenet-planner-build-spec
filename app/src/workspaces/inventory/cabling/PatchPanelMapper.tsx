/**
 * Patch panel mapper (§6.5): one row per panel port showing the punch-down side (the in-wall run
 * to a wall jack placed on the floor plan, and what's plugged into that jack) next to the patch
 * cord side (the switch port). The front side can be patched or unpatched here.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Cable, Unplug } from 'lucide-react';
import {
  PASSIVE_DEVICE_TYPES,
  formatLength,
  type DeviceType,
  type Interface,
  type PatchPort,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { OPS_KEYS, useApiMutation, useDevices, useLinks, usePatchMap } from '@/lib/queries';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Badge, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field } from '@/components/common/common';

export function PatchPanelMapper({ panelId }: { panelId: string }) {
  const { units, can } = useApp();
  const q = usePatchMap(panelId);
  const [patching, setPatching] = useState<PatchPort | null>(null);
  const clear = useApiMutation(
    (panelInterfaceId: string) =>
      api.post('/patch-panels/assign', { panelInterfaceId, targetInterfaceId: null }),
    OPS_KEYS,
  );
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const { capacity: c } = q.data;
  return (
    <div className="space-y-2" data-testid="patch-map">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{q.data.panel.name}</span>
        <Badge>{c.ports} ports</Badge>
        <Badge tone="info">{c.rearUsed} runs</Badge>
        <Badge tone="accent">{c.frontUsed} patched</Badge>
        <Badge tone={c.free ? 'ok' : 'warn'}>{c.free} free</Badge>
      </div>
      <ErrorBox error={clear.error} />
      <div className="overflow-x-auto">
        <Table>
          <thead>
            <tr>
              <Th>Port</Th>
              <Th>Rear: run to</Th>
              <Th>Room</Th>
              <Th>At the jack</Th>
              <Th>Front: patched to</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {q.data.ports.map((p) => (
              <tr key={p.interfaceId} data-port={p.name}>
                <Td className="font-mono">{p.name}</Td>
                <Td>
                  {p.rear ? (
                    <span>
                      {p.rear.label ? <Badge className="mr-1">{p.rear.label}</Badge> : null}
                      {p.rear.deviceName} {p.rear.interfaceName}
                      {p.rear.lengthMm ? (
                        <span className="ml-1 text-xs text-muted">
                          {formatLength(p.rear.lengthMm, units)}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </Td>
                <Td className="text-muted">{p.rear?.roomName ?? ''}</Td>
                <Td>{p.beyond ? `${p.beyond.deviceName} ${p.beyond.interfaceName}` : ''}</Td>
                <Td>
                  {p.front ? (
                    <span>
                      {p.front.deviceName} <span className="font-mono">{p.front.interfaceName}</span>
                      {p.front.label ? <Badge className="ml-1">{p.front.label}</Badge> : null}
                    </span>
                  ) : p.rear ? (
                    <Badge tone="warn">not patched</Badge>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </Td>
                <Td className="text-right whitespace-nowrap">
                  {can('editor') ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setPatching(p)}
                        aria-label={`Patch ${p.name}`}
                      >
                        <Cable /> {p.front ? 'Re-patch' : 'Patch'}
                      </Button>
                      {p.front ? (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Unpatch ${p.name}`}
                          onClick={() => clear.mutate(p.interfaceId)}
                        >
                          <Unplug />
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      {patching ? (
        <PatchDialog panel={q.data.panel.name} port={patching} onClose={() => setPatching(null)} />
      ) : null}
    </div>
  );
}

function PatchDialog({ panel, port, onClose }: { panel: string; port: PatchPort; onClose: () => void }) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const links = useLinks(siteId);
  const [deviceId, setDeviceId] = useState('');
  const [ifaceId, setIfaceId] = useState('');
  const [label, setLabel] = useState(port.front?.label ?? '');
  const ports = useQuery({
    queryKey: ['device', 'interfaces', deviceId],
    queryFn: () => api.get<Interface[]>('/interfaces', { deviceId }),
    enabled: !!deviceId,
  });
  const used = new Set((links.data ?? []).flatMap((l) => [l.aInterfaceId, l.bInterfaceId]));
  const save = useApiMutation(
    () =>
      api.post('/patch-panels/assign', {
        panelInterfaceId: port.interfaceId,
        targetInterfaceId: ifaceId,
        label: label.trim() || null,
      }),
    OPS_KEYS,
  );
  const active = (devices.data ?? []).filter(
    (d) => d.status !== 'retired' && !PASSIVE_DEVICE_TYPES.includes(d.type as DeviceType),
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Patch ${panel} ${port.name}`}
        description={
          port.rear
            ? `This port's run goes to ${port.rear.deviceName} ${port.rear.interfaceName}${port.rear.roomName ? ` in ${port.rear.roomName}` : ''}.`
            : 'This port has no run behind it yet.'
        }
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!ifaceId || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              Patch
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Device" htmlFor="patch-device">
            <Select
              id="patch-device"
              value={deviceId}
              onChange={(e) => {
                setDeviceId(e.target.value);
                setIfaceId('');
              }}
            >
              <option value="">Choose…</option>
              {active.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Port" htmlFor="patch-port">
            <Select
              id="patch-port"
              value={ifaceId}
              onChange={(e) => setIfaceId(e.target.value)}
              disabled={!deviceId}
            >
              <option value="">Choose…</option>
              {(ports.data ?? []).map((i) => (
                <option key={i.id} value={i.id} disabled={used.has(i.id)}>
                  {i.name}
                  {used.has(i.id) ? ' (in use)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Patch cord label" htmlFor="patch-label" className="sm:col-span-2">
            <Input
              id="patch-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Optional"
            />
          </Field>
        </div>
        {save.error ? <p className="mt-2 text-sm text-danger">{errorMessage(save.error)}</p> : null}
        {port.front ? (
          <p className="mt-2 text-xs text-muted">
            Replaces the cord to {port.front.deviceName} {port.front.interfaceName}.{' '}
            <Link to="/build/floor-planner" className="text-accent">
              Floor planner
            </Link>
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
