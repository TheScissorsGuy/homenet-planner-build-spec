import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Gauge } from 'lucide-react';
import type { DisplaySettings } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { qk } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Card, CardHeader } from '@/components/ui/misc';
import { ErrorBox, Field, PageHeader } from '@/components/common/common';

export default function DisplayPage() {
  const app = useApp();
  const qc = useQueryClient();
  const d = app.display;
  const [err, setErr] = useState<string | null>(null);
  const isOwner = app.can('owner');
  const save = async (patch: Partial<DisplaySettings>) => {
    setErr(null);
    try {
      const next = await api.put<DisplaySettings>('/settings/display', patch);
      qc.setQueryData(qk.display, next);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  if (!d) return null;
  return (
    <div>
      <PageHeader
        title="Display"
        icon={Gauge}
        description="Defaults for everyone. Each browser can switch units from the top bar without changing these."
      />
      {err ? (
        <div className="mb-3">
          <ErrorBox error={err} />
        </div>
      ) : null}
      <Card className="max-w-2xl">
        <CardHeader title="Defaults" />
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          <Field label="Units">
            <Select
              disabled={!isOwner}
              value={d.units}
              onChange={(e) => void save({ units: e.target.value as DisplaySettings['units'] })}
              aria-label="Default units"
            >
              <option value="imperial">Imperial (ft, in, lb)</option>
              <option value="metric">Metric (m, cm, kg)</option>
            </Select>
          </Field>
          <Field label="Theme">
            <Select
              disabled={!isOwner}
              value={d.theme}
              onChange={(e) => void save({ theme: e.target.value as DisplaySettings['theme'] })}
              aria-label="Theme"
            >
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </Select>
          </Field>
          <Field label="Currency (ISO code)">
            <Input
              disabled={!isOwner}
              defaultValue={d.currency}
              maxLength={3}
              aria-label="Currency"
              onBlur={(e) =>
                e.target.value.length === 3 &&
                e.target.value !== d.currency &&
                void save({ currency: e.target.value.toUpperCase() })
              }
            />
          </Field>
          <Field label="Energy price per kWh" hint="Used for monthly energy cost estimates.">
            <Input
              disabled={!isOwner}
              type="number"
              step="0.01"
              min={0}
              defaultValue={d.energyPricePerKwh}
              aria-label="Energy price"
              onBlur={(e) =>
                Number(e.target.value) !== d.energyPricePerKwh &&
                void save({ energyPricePerKwh: Number(e.target.value) })
              }
            />
          </Field>
        </div>
        {!isOwner ? <p className="px-4 pb-4 text-xs text-muted">Only owners can change defaults.</p> : null}
      </Card>
      <Card className="mt-4 max-w-2xl">
        <CardHeader title="This browser" />
        <div className="flex flex-wrap items-center gap-3 p-4 text-sm">
          <span>
            Units here: <strong>{app.units}</strong>
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => app.setUnits(app.units === 'metric' ? 'imperial' : 'metric')}
          >
            Switch
          </Button>
          <span className="ml-4">
            Closet mode: <strong>{app.closet ? 'on' : 'off'}</strong>
          </span>
          <Button size="sm" variant="secondary" onClick={() => app.setCloset(!app.closet)}>
            Toggle
          </Button>
        </div>
      </Card>
    </div>
  );
}
