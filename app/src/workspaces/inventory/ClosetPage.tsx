/**
 * Inventory › Closet (§10.5): built for a phone or tablet at the rack. Scan a device's asset QR
 * label (or type a name), see its ports and what each one is patched to, and fix its status or
 * notes in one tap. Pairs with closet mode (big touch targets), which this page turns on.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Cable, QrCode, ScanLine, Search, X } from 'lucide-react';
import { DEVICE_STATUSES, deviceIdFromQr, type DeviceDetail } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useDevice, useDevices } from '@/lib/queries';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Card, CardHeader, Spinner } from '@/components/ui/misc';
import { ErrorBox, PageHeader, StatusBadge } from '@/components/common/common';
import { cn } from '@/lib/utils';

interface Detector {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>;
}
type DetectorCtor = new (o: { formats: string[] }) => Detector;
const BarcodeDetectorCtor = (globalThis as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;

/** Camera QR scanner using the browser's own BarcodeDetector (no library, nothing leaves the device). */
function Scanner({ onCode, onClose }: { onCode: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!BarcodeDetectorCtor) return;
    let stream: MediaStream | null = null;
    let stop = false;
    const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stop || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        while (!stop) {
          const codes = await detector.detect(video.current).catch(() => []);
          if (codes[0]?.rawValue) {
            onCode(codes[0].rawValue);
            return;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch (e) {
        setErr(
          (e as Error).name === 'NotAllowedError'
            ? 'Camera permission was refused.'
            : `The camera didn't start: ${(e as Error).message}`,
        );
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);

  return (
    <Card className="mb-4">
      <CardHeader
        title="Scan an asset label"
        action={
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close scanner">
            <X className="size-4" />
          </Button>
        }
      />
      <div className="p-4">
        {!BarcodeDetectorCtor ? (
          <p className="text-sm text-muted">
            This browser can't read QR codes (Chrome and Edge on Android and desktop can; Safari can't yet).
            Search by name instead, or use the phone's camera app: the label opens the device page directly.
          </p>
        ) : err ? (
          <ErrorBox error={err} />
        ) : (
          <video
            ref={video}
            className="aspect-video w-full rounded-md bg-black object-cover"
            muted
            playsInline
          />
        )}
        <p className="mt-2 text-xs text-muted">
          Camera access needs HTTPS or localhost. Print asset labels from Docs › Labels.
        </p>
      </div>
    </Card>
  );
}

function DevicePanel({ d }: { d: DeviceDetail }) {
  const [port, setPort] = useState('');
  const [notes, setNotes] = useState(d.device.notes ?? '');
  useEffect(() => setNotes(d.device.notes ?? ''), [d.device.notes]);
  const app = useApp();
  const canEdit = app.can('editor');
  const save = useApiMutation(
    (patch: Record<string, unknown>) => api.patch(`/devices/${d.device.id}`, patch),
    [['devices']],
  );
  const peers = useMemo(() => {
    const byIface = new Map(d.connections.map((c) => [c.localInterface.id, c]));
    const q = port.trim().toLowerCase();
    return d.interfaces
      .filter((i) => !q || i.name.toLowerCase().includes(q))
      .map((i) => ({ iface: i, conn: byIface.get(i.id) ?? null }));
  }, [d, port]);

  return (
    <>
      <Card className="mb-4">
        <CardHeader
          title={
            <Link
              to="/inventory/devices/$deviceId"
              params={{ deviceId: d.device.id }}
              className="hover:underline"
            >
              {d.device.name}
            </Link>
          }
          action={<StatusBadge status={d.device.status} />}
        />
        <div className="space-y-3 p-4">
          <ErrorBox error={save.error} />
          <div className="text-sm text-muted">
            {[d.device.vendor, d.device.model].filter(Boolean).join(' ') || d.device.type}
            {d.ips.length ? ` · ${d.ips.map((i) => i.address).join(', ')}` : ''}
          </div>
          {canEdit ? (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Status">
                {DEVICE_STATUSES.map((st) => (
                  <Button
                    key={st}
                    className="h-12 capitalize"
                    variant={d.device.status === st ? 'default' : 'secondary'}
                    aria-pressed={d.device.status === st}
                    disabled={save.isPending}
                    onClick={() =>
                      save.mutate({ status: st }, { onSuccess: () => toast(`${d.device.name}: ${st}`) })
                    }
                  >
                    {st}
                  </Button>
                ))}
              </div>
              <div className="flex items-end gap-2">
                <Textarea
                  className="flex-1"
                  value={notes}
                  aria-label="Notes"
                  placeholder="Notes (what you changed, what you saw)"
                  onChange={(e) => setNotes(e.target.value)}
                />
                <Button
                  className="h-12"
                  disabled={save.isPending || notes === (d.device.notes ?? '')}
                  onClick={() =>
                    save.mutate({ notes: notes || null }, { onSuccess: () => toast('Notes saved') })
                  }
                >
                  Save
                </Button>
              </div>
            </>
          ) : null}
        </div>
      </Card>
      <Card>
        <CardHeader title="Port lookup" />
        <div className="p-4">
          <Input
            className="mb-3 h-12 text-base"
            inputMode="search"
            value={port}
            placeholder="Port name or number, e.g. 12"
            aria-label="Port"
            onChange={(e) => setPort(e.target.value)}
          />
          {peers.length ? (
            <ul className="divide-y divide-border">
              {peers.map(({ iface, conn }) => (
                <li key={iface.id} className="flex items-center gap-3 py-3">
                  <span className="w-28 shrink-0 font-mono text-base">{iface.name}</span>
                  <Cable className={cn('size-4 shrink-0', conn ? 'text-accent' : 'text-muted')} />
                  {conn ? (
                    <Link
                      to="/inventory/devices/$deviceId"
                      params={{ deviceId: conn.remoteDevice.id }}
                      className="min-w-0 flex-1 truncate text-base hover:underline"
                    >
                      {conn.remoteDevice.name}{' '}
                      <span className="font-mono text-muted">{conn.remoteInterface.name}</span>
                    </Link>
                  ) : (
                    <span className="flex-1 text-muted">empty</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-sm text-muted">
              {d.interfaces.length ? 'No port matches.' : 'This device has no ports recorded.'}
            </div>
          )}
        </div>
      </Card>
    </>
  );
}

export default function ClosetPage() {
  const app = useApp();
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [q, setQ] = useState('');
  const [id, setId] = useState<string | null>(null);
  const [scan, setScan] = useState(false);
  const detail = useDevice(id ?? '');

  // This page is for the rack: switch on big touch targets.
  const { closet, setCloset } = app;
  useEffect(() => {
    if (!closet) setCloset(true);
  }, [closet, setCloset]);

  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return (devices.data ?? [])
      .filter((d) =>
        [d.name, d.hostname, d.serial, d.model].some((v) => v && String(v).toLowerCase().includes(s)),
      )
      .slice(0, 12);
  }, [q, devices.data]);

  const onCode = (text: string) => {
    setScan(false);
    const found = deviceIdFromQr(text);
    if (found) {
      setId(found);
      setQ('');
    } else toast("That QR code isn't a HomeNet asset label", 'error');
  };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Closet"
        icon={QrCode}
        description="Scan or find a device, check what each port is patched to, and update it on the spot."
      />
      <div className="mb-4 flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted" />
          <Input
            className="h-12 pl-10 text-base"
            value={q}
            placeholder="Device name, hostname or serial"
            aria-label="Find a device"
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Button className="h-12" onClick={() => setScan(true)}>
          <ScanLine className="size-5" /> Scan
        </Button>
      </div>
      {scan ? <Scanner onCode={onCode} onClose={() => setScan(false)} /> : null}
      {matches.length ? (
        <div className="mb-4 grid gap-2 sm:grid-cols-2">
          {matches.map((d) => (
            <Button
              key={d.id}
              variant={d.id === id ? 'default' : 'secondary'}
              className="h-14 justify-start text-base"
              onClick={() => {
                setId(d.id);
                setQ('');
              }}
            >
              {d.name}
              <span className="ml-auto text-xs text-muted">{d.type}</span>
            </Button>
          ))}
        </div>
      ) : null}
      {id ? (
        detail.data ? (
          <DevicePanel d={detail.data} />
        ) : detail.isError ? (
          <ErrorBox error={detail.error} />
        ) : (
          <Spinner />
        )
      ) : null}
    </div>
  );
}
