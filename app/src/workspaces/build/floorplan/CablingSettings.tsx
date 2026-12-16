/**
 * Cabling defaults used for every computed length and the take-off: service loop, termination
 * allowance, rounding, waste and box size, patch cord lengths. Owners edit them; changing them
 * recomputes every run on every site.
 */
import { useEffect, useState } from 'react';
import {
  displayToMm,
  lengthUnitLabel,
  mmToDisplay,
  round,
  type CablingSettings,
  type LengthScale,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { FLOORPLAN_KEYS, useApiMutation, useCablingSettings } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ErrorBox, Field } from '@/components/common/common';

const FIELDS: Array<{
  key: Exclude<keyof CablingSettings, 'wastePct'>;
  label: string;
  scale: LengthScale;
  hint: string;
}> = [
  { key: 'serviceLoopMm', label: 'Service loop per end', scale: 'long', hint: 'Spare coiled at each end' },
  { key: 'terminationMm', label: 'Termination per end', scale: 'short', hint: 'Dressing and punch-down' },
  { key: 'roundUpMm', label: 'Round lengths up to', scale: 'short', hint: '1 ft / 30 cm is typical' },
  { key: 'boxLengthMm', label: 'Bulk box length', scale: 'long', hint: 'When the catalog has no bulk cable' },
  { key: 'rackCordMm', label: 'Rack patch cord', scale: 'short', hint: 'Panel to switch' },
  { key: 'deskCordMm', label: 'Desk patch cord', scale: 'long', hint: 'Wall plate to device' },
];

export function CablingSettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { units, can } = useApp();
  const q = useCablingSettings();
  const [form, setForm] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!q.data || !open) return;
    const next: Record<string, string> = { wastePct: String(q.data.wastePct) };
    for (const f of FIELDS) next[f.key] = String(round(mmToDisplay(q.data[f.key], units, f.scale), 2));
    setForm(next);
  }, [q.data, open, units]);
  const save = useApiMutation(() => {
    const body: Partial<CablingSettings> = { wastePct: Number(form.wastePct) };
    for (const f of FIELDS) body[f.key] = displayToMm(Number(form[f.key]), units, f.scale);
    return api.put<CablingSettings>('/settings/cabling', body);
  }, FLOORPLAN_KEYS);
  const owner = can('owner');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Cabling defaults"
        description="Used for every computed cable length and the materials take-off. Changing them recomputes all runs."
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            {owner ? (
              <Button
                disabled={save.isPending}
                onClick={() => save.mutate(undefined, { onSuccess: () => onOpenChange(false) })}
              >
                Save
              </Button>
            ) : null}
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          {FIELDS.map((f) => (
            <Field key={f.key} label={`${f.label} (${lengthUnitLabel(units, f.scale)})`} hint={f.hint}>
              <Input
                type="number"
                step="any"
                min={0}
                disabled={!owner}
                aria-label={f.label}
                value={form[f.key] ?? ''}
                onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
              />
            </Field>
          ))}
          <Field label="Waste allowance (%)" hint="Added to bulk cable">
            <Input
              type="number"
              min={0}
              max={100}
              disabled={!owner}
              aria-label="Waste allowance"
              value={form.wastePct ?? ''}
              onChange={(e) => setForm({ ...form, wastePct: e.target.value })}
            />
          </Field>
        </div>
        {!owner ? <p className="mt-3 text-xs text-muted">Only an owner can change these.</p> : null}
        <div className="mt-3">
          <ErrorBox error={save.error ? errorMessage(save.error) : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
