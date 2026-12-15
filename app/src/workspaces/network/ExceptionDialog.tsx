/** Add or edit a per-device policy exception. Used on VLANs & Policy and the device Access tab. */
import { useState } from 'react';
import {
  EXCEPTION_DIRECTIONS,
  EXCEPTION_TARGETS,
  type ExceptionTarget,
  type PolicyException,
  type Vlan,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useSiteId } from '@/lib/app-state';
import { useDevices } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { ErrorBox, Field } from '@/components/common/common';
import { parsePorts, useNetMutation } from './common';

export function ExceptionDialog({
  exception,
  vlans,
  deviceId: fixedDevice,
  onClose,
}: {
  exception: PolicyException | null;
  vlans: Vlan[];
  deviceId?: string;
  onClose: () => void;
}) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [deviceId, setDeviceId] = useState(exception?.deviceId ?? fixedDevice ?? '');
  const [direction, setDirection] = useState(exception?.direction ?? 'outbound');
  const [targetType, setTargetType] = useState<ExceptionTarget>(exception?.targetType ?? 'vlan');
  const [target, setTarget] = useState(exception?.target ?? '');
  const [ports, setPorts] = useState(exception?.ports.join(', ') ?? '');
  const [action, setAction] = useState<'allow' | 'deny'>(exception?.action ?? 'allow');
  const [notes, setNotes] = useState(exception?.notes ?? '');
  const save = useNetMutation(() => {
    const body = {
      direction,
      targetType,
      target: targetType === 'internet' ? 'internet' : target.trim(),
      ports: parsePorts(ports),
      action,
      notes: notes.trim() || null,
    };
    return exception
      ? api.patch(`/policy-exceptions/${exception.id}`, body)
      : api.post('/policy-exceptions', { siteId, deviceId, ...body });
  });
  const liveDevices = (devices.data ?? []).filter((d) => d.status !== 'retired');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={exception ? 'Edit exception' : 'Add an exception'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!deviceId || (targetType !== 'internet' && !target.trim()) || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Device" htmlFor="ex-device">
            <Select
              id="ex-device"
              value={deviceId}
              disabled={!!exception || !!fixedDevice}
              onChange={(e) => setDeviceId(e.target.value)}
            >
              <option value="">— pick —</option>
              {liveDevices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Direction" htmlFor="ex-dir">
            <Select
              id="ex-dir"
              value={direction}
              onChange={(e) => setDirection(e.target.value as typeof direction)}
            >
              {EXCEPTION_DIRECTIONS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Peer type" htmlFor="ex-tt">
            <Select
              id="ex-tt"
              value={targetType}
              onChange={(e) => {
                setTargetType(e.target.value as ExceptionTarget);
                setTarget('');
              }}
            >
              {EXCEPTION_TARGETS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Peer" htmlFor="ex-target">
            {targetType === 'vlan' ? (
              <Select id="ex-target" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">— pick —</option>
                {vlans.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.vid} · {v.name}
                  </option>
                ))}
              </Select>
            ) : targetType === 'device' ? (
              <Select id="ex-target" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">— pick —</option>
                {liveDevices
                  .filter((d) => d.id !== deviceId)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </Select>
            ) : targetType === 'cidr' ? (
              <Input
                id="ex-target"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="1.1.1.1/32"
                className="font-mono"
              />
            ) : (
              <Input id="ex-target" value="Internet" disabled />
            )}
          </Field>
          <Field label="Ports" htmlFor="ex-ports" hint="Blank means any. e.g. 554/tcp, 443/tcp">
            <Input
              id="ex-ports"
              value={ports}
              onChange={(e) => setPorts(e.target.value)}
              className="font-mono"
            />
          </Field>
          <Field label="Action" htmlFor="ex-action">
            <Select
              id="ex-action"
              value={action}
              onChange={(e) => setAction(e.target.value as 'allow' | 'deny')}
            >
              <option value="allow">allow</option>
              <option value="deny">deny</option>
            </Select>
          </Field>
          <Field label="Why" htmlFor="ex-notes" className="sm:col-span-2">
            <Input id="ex-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <div className="mt-3">
          <ErrorBox error={save.error ? errorMessage(save.error) : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
