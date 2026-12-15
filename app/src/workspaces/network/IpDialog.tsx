/**
 * Add or edit one IP assignment. Shared by the IP Plan and the device IPs tab.
 * As you type, /ips/check says which subnet the address falls in and whether it is free, so
 * conflicts show before saving (the server still blocks them on write).
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Wand2 } from 'lucide-react';
import { IP_ASSIGNMENT_KINDS, normalizeIp, type IpAssignmentKind, type IpRow } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useDevice, useDevices } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { ErrorBox, Field } from '@/components/common/common';
import { useNetMutation } from './common';

interface CheckResult {
  valid: boolean;
  subnetId?: string | null;
  subnet?: string | null;
  reserved?: boolean;
  inPool?: boolean;
  takenBy?: { ipId: string; deviceName: string | null } | null;
}

export interface IpDialogProps {
  siteId: string;
  /** The row being edited; omit to add. */
  ip?: IpRow | null;
  /** Prefills for a new row. */
  defaults?: { address?: string; deviceId?: string; subnetId?: string };
  onClose: () => void;
}

export function IpDialog({ siteId, ip, defaults, onClose }: IpDialogProps) {
  const [address, setAddress] = useState(ip?.address ?? defaults?.address ?? '');
  const [kind, setKind] = useState<IpAssignmentKind>(ip?.kind ?? 'static');
  const [deviceId, setDeviceId] = useState(ip?.deviceId ?? defaults?.deviceId ?? '');
  const [interfaceId, setInterfaceId] = useState(ip?.interfaceId ?? '');
  const [dnsName, setDnsName] = useState(ip?.dnsName ?? '');
  const devices = useDevices(siteId);
  const device = useDevice(deviceId);
  const normalized = normalizeIp(address.trim());

  const check = useQuery({
    queryKey: ['ips', 'check', siteId, normalized],
    queryFn: () => api.get<CheckResult>('/ips/check', { siteId, address: normalized! }),
    enabled: !!normalized,
  });
  const subnetId = check.data?.subnetId ?? defaults?.subnetId ?? ip?.subnetId ?? null;

  // A device change invalidates the interface choice.
  useEffect(() => {
    if (device.data && interfaceId && !device.data.interfaces.some((i) => i.id === interfaceId))
      setInterfaceId('');
  }, [device.data, interfaceId]);

  const save = useNetMutation(() => {
    const body = {
      address: address.trim(),
      kind,
      deviceId: deviceId || null,
      interfaceId: interfaceId || null,
      dnsName: dnsName.trim() || null,
    };
    return ip ? api.patch(`/ips/${ip.id}`, body) : api.post('/ips', { siteId, ...body });
  });
  const nextFree = useNetMutation(async () => {
    if (!subnetId)
      throw new Error('Type an address in a known subnet first, or pick a subnet in the IP Plan.');
    const r = await api.get<{ address: string | null }>(`/subnets/${subnetId}/next-free`, {
      avoidPools: kind === 'static' ? 'true' : 'false',
    });
    if (!r.address) throw new Error('That subnet has no free addresses left.');
    setAddress(r.address);
    return r;
  });

  const c = check.data;
  const takenByOther = c?.takenBy && c.takenBy.ipId !== ip?.id;
  const status = !address.trim()
    ? null
    : !normalized
      ? { tone: 'text-danger', text: 'Not a valid IPv4 or IPv6 address.' }
      : !c
        ? null
        : takenByOther
          ? { tone: 'text-danger', text: `Already assigned to ${c.takenBy!.deviceName ?? 'another row'}.` }
          : c.reserved
            ? { tone: 'text-danger', text: `Network or broadcast address of ${c.subnet}.` }
            : !c.subnet
              ? { tone: 'text-warn', text: 'Not inside any subnet of this site.' }
              : c.inPool && kind === 'static'
                ? { tone: 'text-warn', text: `Free, in ${c.subnet}, but inside a DHCP pool.` }
                : { tone: 'text-ok', text: `Free, in ${c.subnet}.` };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={ip ? `Edit ${ip.address}` : 'Assign an IP address'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!normalized || save.isPending || !!takenByOther}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              {ip ? 'Save' : 'Assign'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Address" htmlFor="ip-address" className="sm:col-span-2">
            <div className="flex gap-2">
              <Input
                id="ip-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="10.0.20.42"
                className="font-mono"
                autoFocus
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => nextFree.mutate(undefined)}
                disabled={nextFree.isPending}
                title="Lowest free address in this subnet (skips DHCP pools for static IPs)"
              >
                <Wand2 /> Next free
              </Button>
            </div>
            {status ? (
              <p className={`text-xs ${status.tone}`} data-testid="ip-status">
                {status.text}
              </p>
            ) : null}
          </Field>
          <Field label="Kind" htmlFor="ip-kind">
            <Select id="ip-kind" value={kind} onChange={(e) => setKind(e.target.value as IpAssignmentKind)}>
              {IP_ASSIGNMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="DNS name" htmlFor="ip-dns">
            <Input
              id="ip-dns"
              value={dnsName}
              onChange={(e) => setDnsName(e.target.value)}
              placeholder="nas.home.arpa"
              className="font-mono"
            />
          </Field>
          <Field label="Device" htmlFor="ip-device">
            <Select id="ip-device" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
              <option value="">— none —</option>
              {(devices.data ?? [])
                .filter((d) => d.status !== 'retired')
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Interface" htmlFor="ip-iface">
            <Select
              id="ip-iface"
              value={interfaceId}
              onChange={(e) => setInterfaceId(e.target.value)}
              disabled={!deviceId}
            >
              <option value="">— any —</option>
              {(deviceId ? (device.data?.interfaces ?? []) : []).map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="mt-3 space-y-2">
          <ErrorBox error={save.error ? errorMessage(save.error) : null} />
          <ErrorBox error={nextFree.error ? errorMessage(nextFree.error) : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
