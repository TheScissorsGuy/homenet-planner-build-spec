import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Check, ChevronLeft, ChevronRight, Wand2 } from 'lucide-react';
import { DEVICE_TYPES, PASSIVE_DEVICE_TYPES, type Device, type DeviceType } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { DeviceIcon, ErrorBox, KeyValue, typeLabel } from '@/components/common/common';
import {
  IdentityFields,
  LocationFields,
  PortsFields,
  PowerFields,
  buildPorts,
  defaultPorts,
  emptyForm,
  toPayload,
  type DeviceFormState,
  type PortsConfig,
} from './deviceForm';

const STEPS = ['Type', 'Identity', 'Location', 'Ports', 'Power & lifecycle', 'Review'] as const;

/** Six-step add-device wizard. Steps can be skipped; only a name and type are required. */
export function DeviceWizard({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const app = useApp();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [f, setF] = useState<DeviceFormState>(emptyForm());
  const [ports, setPorts] = useState<PortsConfig>(defaultPorts('switch'));
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<DeviceFormState>) => setF((x) => ({ ...x, ...p }));

  const create = useApiMutation(
    () =>
      api.post<Device>('/devices', { siteId: app.site!.id, ...toPayload(f), interfaces: buildPorts(ports) }),
    [['devices'], ['overview']],
  );

  // A name from the naming standard's pattern, unique in the site (Docs › Standards).
  const suggest = useApiMutation(() =>
    api.get<{ name: string }>('/naming/suggest', {
      siteId: app.site!.id,
      type: f.type,
      roomId: f.roomId || undefined,
      rackId: f.rackId || undefined,
    }),
  );

  const reset = () => {
    setStep(0);
    setF(emptyForm());
    setPorts(defaultPorts('switch'));
    setErr(null);
  };
  const close = (v: boolean) => {
    if (!v) reset();
    onOpenChange(v);
  };

  const pickType = (t: DeviceType) => {
    set({ type: t });
    setPorts(defaultPorts(t));
    setStep(1);
  };

  const next = () => {
    if (step === 1 && !f.name.trim()) {
      setErr('Give the device a name.');
      return;
    }
    setErr(null);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const submit = async () => {
    setErr(null);
    try {
      const d = await create.mutateAsync(undefined);
      close(false);
      void navigate({ to: '/inventory/devices/$deviceId', params: { deviceId: d.id } });
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  const portList = buildPorts(ports);
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        title="Add a device"
        description={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}
        className="w-[min(760px,calc(100vw-2rem))]"
        footer={
          <>
            {step > 0 ? (
              <Button variant="ghost" onClick={() => setStep((s) => s - 1)}>
                <ChevronLeft /> Back
              </Button>
            ) : null}
            <span className="flex-1" />
            {step > 0 && step < STEPS.length - 1 ? (
              <Button onClick={next}>
                Next <ChevronRight />
              </Button>
            ) : null}
            {step === STEPS.length - 1 ? (
              <Button onClick={() => void submit()} disabled={create.isPending}>
                <Check /> Create device
              </Button>
            ) : null}
          </>
        }
      >
        <ol className="mb-4 flex flex-wrap gap-1 text-xs" aria-label="Wizard steps">
          {STEPS.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                disabled={i > 0 && !f.name.trim() && i > 1}
                onClick={() => (i <= step || f.name.trim() ? setStep(i) : undefined)}
                className={cn(
                  'rounded-full border px-2.5 py-1',
                  i === step
                    ? 'border-accent bg-accent/15 text-fg'
                    : 'border-border text-muted hover:text-fg',
                )}
                aria-current={i === step ? 'step' : undefined}
              >
                {i + 1}. {s}
              </button>
            </li>
          ))}
        </ol>

        {step === 0 ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="listbox" aria-label="Device type">
            {DEVICE_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                role="option"
                aria-selected={f.type === t}
                onClick={() => pickType(t)}
                className={cn(
                  'flex items-center gap-2 rounded-md border border-border px-3 py-2 text-left text-sm hover:border-accent hover:bg-panel-2',
                  f.type === t && 'border-accent',
                )}
              >
                <DeviceIcon type={t} />
                {typeLabel(t)}
              </button>
            ))}
          </div>
        ) : null}
        {step === 1 ? (
          <IdentityFields
            f={f}
            set={set}
            nameAction={
              <Button
                type="button"
                variant="secondary"
                size="icon"
                title="Suggest a name from the naming standard"
                aria-label="Suggest a name"
                data-testid="suggest-name"
                disabled={suggest.isPending}
                onClick={() => suggest.mutate(undefined, { onSuccess: (r) => set({ name: r.name }) })}
              >
                <Wand2 />
              </Button>
            }
          />
        ) : null}
        {step === 2 ? <LocationFields f={f} set={set} /> : null}
        {step === 3 ? (
          <>
            {PASSIVE_DEVICE_TYPES.includes(f.type) ? (
              <p className="mb-3 text-sm text-muted">
                Each port on a {typeLabel(f.type).toLowerCase()} has a front (patch cord) and a rear (in-wall
                run) side.
              </p>
            ) : null}
            <PortsFields c={ports} set={(p) => setPorts((x) => ({ ...x, ...p }))} />
          </>
        ) : null}
        {step === 4 ? <PowerFields f={f} set={set} /> : null}
        {step === 5 ? (
          <KeyValue
            items={[
              ['Name', f.name],
              ['Type', typeLabel(f.type)],
              ['Status', f.status],
              ['Vendor / model', [f.vendor, f.model].filter(Boolean).join(' ') || null],
              ['Hostname', f.hostname || null],
              ['Ports', `${portList.length}`],
              [
                'Power',
                f.powerIdleW || f.powerMaxW
                  ? `${f.powerIdleW || '?'} W idle / ${f.powerMaxW || '?'} W max`
                  : null,
              ],
              ['Credential ref', f.credentialRef || null],
            ]}
          />
        ) : null}
        {err ? (
          <div className="mt-4">
            <ErrorBox error={err} />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
