import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { Device } from '@homenet/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useApiMutation, useImpact, useRacks, useRooms } from '@/lib/queries';
import { useApp } from '@/lib/app-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ErrorBox, Field, ImpactList } from '@/components/common/common';
import {
  IdentityFields,
  LocationFields,
  PowerFields,
  YesNo,
  fromDevice,
  toPayload,
  type DeviceFormState,
} from './deviceForm';

type DialogProps = { device: Device; open: boolean; onOpenChange: (v: boolean) => void };
const INVALIDATE = [['devices'], ['device'], ['overview'], ['services']];

export function EditDeviceDialog({ device, open, onOpenChange }: DialogProps) {
  const [f, setF] = useState<DeviceFormState>(fromDevice(device));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setF(fromDevice(device));
      setErr(null);
    }
  }, [open, device]);
  const save = useApiMutation(() => api.patch<Device>(`/devices/${device.id}`, toPayload(f)), INVALIDATE);
  const set = (p: Partial<DeviceFormState>) => setF((x) => ({ ...x, ...p }));
  const submit = async () => {
    try {
      await save.mutateAsync(undefined);
      onOpenChange(false);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Edit ${device.name}`}
        className="w-[min(760px,calc(100vw-2rem))]"
        description="To change rooms or racks with an impact check, use Move instead."
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={save.isPending || !f.name.trim()}>
              Save
            </Button>
          </>
        }
      >
        <Tabs defaultValue="identity">
          <TabsList className="mb-4">
            <TabsTrigger value="identity">Identity</TabsTrigger>
            <TabsTrigger value="location">Location</TabsTrigger>
            <TabsTrigger value="power">Power & lifecycle</TabsTrigger>
          </TabsList>
          <TabsContent value="identity">
            <IdentityFields f={f} set={set} />
          </TabsContent>
          <TabsContent value="location">
            <LocationFields f={f} set={set} />
          </TabsContent>
          <TabsContent value="power">
            <PowerFields f={f} set={set} />
          </TabsContent>
        </Tabs>
        {err ? (
          <div className="mt-4">
            <ErrorBox error={err} />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function CloneDeviceDialog({ device, open, onOpenChange }: DialogProps) {
  const navigate = useNavigate();
  const [name, setName] = useState(`${device.name}-copy`);
  const [withPorts, setWithPorts] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const clone = useApiMutation(
    () => api.post<Device>(`/devices/${device.id}/clone`, { name, includeInterfaces: withPorts }),
    INVALIDATE,
  );
  const submit = async () => {
    try {
      const d = await clone.mutateAsync(undefined);
      onOpenChange(false);
      void navigate({ to: '/inventory/devices/$deviceId', params: { deviceId: d.id } });
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Clone ${device.name}`}
        description="The copy starts as “planned”, without serial, MACs, hostname or rack slot."
        footer={
          <Button onClick={() => void submit()} disabled={clone.isPending || !name.trim()}>
            Clone
          </Button>
        }
      >
        <div className="space-y-3">
          <Field label="New name" htmlFor="clone-name">
            <Input id="clone-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <YesNo checked={withPorts} onChange={setWithPorts} label="Copy ports (without MACs)" />
          {err ? <ErrorBox error={err} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function MoveDeviceDialog({ device, open, onOpenChange }: DialogProps) {
  const siteId = useApp().site?.id;
  const rooms = useRooms(siteId);
  const racks = useRacks(siteId);
  const [roomId, setRoomId] = useState(device.roomId ?? '');
  const [rackId, setRackId] = useState(device.rackId ?? '');
  const [rackU, setRackU] = useState(device.rackU ? String(device.rackU) : '');
  const [flagLinks, setFlagLinks] = useState(true);
  const [unplug, setUnplug] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setRoomId(device.roomId ?? '');
      setRackId(device.rackId ?? '');
      setRackU(device.rackU ? String(device.rackU) : '');
      setErr(null);
    }
  }, [open, device]);

  const target = {
    action: 'move' as const,
    roomId: roomId || undefined,
    rackId: rackId || undefined,
    rackU: rackU ? Number(rackU) : undefined,
  };
  const impact = useImpact(device.id, target, open);
  const move = useApiMutation(
    () =>
      api.post(`/devices/${device.id}/move`, {
        roomId: roomId || null,
        rackId: rackId || null,
        rackU: rackId && rackU ? Number(rackU) : null,
        flagLinksForRecheck: flagLinks,
        unplugRemoteOutlets: unplug,
      }),
    INVALIDATE,
  );
  const submit = async () => {
    try {
      await move.mutateAsync(undefined);
      onOpenChange(false);
    } catch (e) {
      setErr(e instanceof ApiError && e.code === 'conflict' ? e.message : errorMessage(e));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Move ${device.name}`}
        description="Pick a new room or rack slot. The impact below updates as you choose."
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={move.isPending || impact.data?.blocking}>
              Move device
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Room">
            <Select
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              disabled={!!rackId}
              aria-label="Destination room"
            >
              <option value="">— none —</option>
              {rooms.data?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Rack">
            <Select value={rackId} onChange={(e) => setRackId(e.target.value)} aria-label="Destination rack">
              <option value="">— not racked —</option>
              {racks.data?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Bottom U">
            <Input
              type="number"
              min={1}
              value={rackU}
              onChange={(e) => setRackU(e.target.value)}
              disabled={!rackId}
              aria-label="Destination U"
            />
          </Field>
        </div>
        <div className="mt-3 flex flex-col gap-1.5">
          <YesNo
            checked={flagLinks}
            onChange={setFlagLinks}
            label="Mark cables that need re-running as “planned”"
          />
          <YesNo checked={unplug} onChange={setUnplug} label="Unplug from outlets in other rooms" />
        </div>
        <h4 className="mt-5 mb-2 text-sm font-semibold">What this affects</h4>
        {impact.isLoading ? (
          <Spinner />
        ) : impact.data ? (
          <ImpactList items={impact.data.items} />
        ) : (
          <ErrorBox error={impact.error} />
        )}
        {err ? (
          <div className="mt-3">
            <ErrorBox error={err} />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function DecommissionDialog({ device, open, onOpenChange }: DialogProps) {
  const [to, setTo] = useState<'retired' | 'spare'>('retired');
  const [releaseIps, setReleaseIps] = useState(true);
  const [unlink, setUnlink] = useState(true);
  const [unrack, setUnrack] = useState(true);
  const [unplug, setUnplug] = useState(true);
  const [services, setServices] = useState<'keep' | 'delete'>('keep');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const impact = useImpact(device.id, { action: 'decommission' }, open);
  const run = useApiMutation(
    () =>
      api.post(`/devices/${device.id}/decommission`, {
        to,
        releaseIps,
        unlinkCables: unlink,
        removeFromRack: unrack,
        unplugOutlets: unplug,
        services,
        note: note || null,
      }),
    INVALIDATE,
  );
  const submit = async () => {
    try {
      await run.mutateAsync(undefined);
      onOpenChange(false);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Decommission ${device.name}`}
        description="Review what depends on it, choose what to clean up, and keep its history."
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void submit()} disabled={run.isPending}>
              Decommission
            </Button>
          </>
        }
      >
        <h4 className="mb-2 text-sm font-semibold">What this affects</h4>
        {impact.isLoading ? (
          <Spinner />
        ) : impact.data ? (
          <ImpactList items={impact.data.items} />
        ) : (
          <ErrorBox error={impact.error} />
        )}
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <Field label="Move it to">
            <Select
              value={to}
              onChange={(e) => setTo(e.target.value as 'retired' | 'spare')}
              aria-label="Decommission to"
            >
              <option value="retired">Retired (keep history)</option>
              <option value="spare">Spares (can be reused)</option>
            </Select>
          </Field>
          <Field label="Hosted services">
            <Select
              value={services}
              onChange={(e) => setServices(e.target.value as 'keep' | 'delete')}
              aria-label="Hosted services"
            >
              <option value="keep">Keep (re-home them later)</option>
              <option value="delete">Delete them and their nested services</option>
            </Select>
          </Field>
        </div>
        <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
          <YesNo checked={unlink} onChange={setUnlink} label="Disconnect cables" />
          <YesNo checked={releaseIps} onChange={setReleaseIps} label="Release IP assignments" />
          <YesNo checked={unrack} onChange={setUnrack} label="Remove from rack" />
          <YesNo checked={unplug} onChange={setUnplug} label="Unplug from outlets" />
        </div>
        <Field label="Note (added to the device notes)" className="mt-3">
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Why, and what replaced it"
            aria-label="Decommission note"
          />
        </Field>
        {err ? (
          <div className="mt-3">
            <ErrorBox error={err} />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function DeleteDeviceDialog({ device, open, onOpenChange }: DialogProps) {
  const navigate = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const del = useApiMutation(() => api.del(`/devices/${device.id}`), INVALIDATE);
  const submit = async () => {
    try {
      await del.mutateAsync(undefined);
      onOpenChange(false);
      void navigate({ to: '/inventory/devices' });
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Delete ${device.name}?`}
        description="Deleting removes it with its ports, cables and IPs. Its history stays in the audit log. To keep the record, decommission it instead."
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void submit()} disabled={del.isPending}>
              Delete permanently
            </Button>
          </>
        }
      >
        {err ? (
          <ErrorBox error={err} />
        ) : (
          <p className="text-sm text-muted">This can’t be undone from the app.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
