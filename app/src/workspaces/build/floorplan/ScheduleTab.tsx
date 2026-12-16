/**
 * Cable schedule: one row per cable on the site, generated from the plan (ids, ends, type, computed
 * and measured lengths, label, colour, conduits it passes through, warnings). Measured lengths can be
 * typed straight in. Export as CSV.
 */
import { useState } from 'react';
import { AlertTriangle, FileDown } from 'lucide-react';
import {
  cableLabel,
  displayToMm,
  formatLength,
  lengthUnitLabel,
  mmToDisplay,
  round,
  scheduleRows,
  scheduleToCsv,
  type FloorPlan,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { FLOORPLAN_KEYS, useApiMutation } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox } from '@/components/common/common';
import { download } from '../../network/map/exporting';

export default function ScheduleTab({ plan }: { plan: FloorPlan }) {
  const { units, can } = useApp();
  const [, setUrl] = useUrlState();
  const [show, setShow] = useState<'all' | 'routed' | 'unrouted' | 'warnings'>('all');
  const names = new Map<string, string>([
    ...plan.conduits.map((c) => [c.id, c.name] as const),
    ...plan.risers.map((r) => [r.id, r.name] as const),
  ]);
  const rows = scheduleRows(plan.runs, names).map((row, i) => ({ row, run: plan.runs[i]! }));
  const shown = rows.filter(({ run }) =>
    show === 'routed'
      ? !!run.route
      : show === 'unrouted'
        ? !run.route
        : show === 'warnings'
          ? run.warnings.length > 0
          : true,
  );
  const setActual = useApiMutation(
    ({ id, mm }: { id: string; mm: number | null }) => api.patch(`/links/${id}`, { actualLengthMm: mm }),
    FLOORPLAN_KEYS,
  );
  const total = (pick: (r: (typeof rows)[number]['run']) => number | null) =>
    rows.reduce((s, { run }) => s + (pick(run) ?? 0), 0);

  if (!plan.runs.length)
    return (
      <EmptyState title="No cables yet">
        Draw runs on the plan with the Cable tool, or add cables from a device's Ports tab.
      </EmptyState>
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          className="h-8 w-48"
          value={show}
          onChange={(e) => setShow(e.target.value as typeof show)}
          aria-label="Show"
        >
          <option value="all">All cables ({rows.length})</option>
          <option value="routed">Routed on the plan</option>
          <option value="unrouted">Not routed yet</option>
          <option value="warnings">With warnings</option>
        </Select>
        <span className="text-sm text-muted">
          Computed{' '}
          {formatLength(
            total((r) => r.computedLengthMm),
            units,
          )}{' '}
          · measured{' '}
          {formatLength(
            total((r) => r.actualLengthMm),
            units,
          )}
        </span>
        <Button
          className="ml-auto"
          variant="outline"
          size="sm"
          onClick={() =>
            download(
              'cable-schedule.csv',
              scheduleToCsv(
                shown.map((x) => x.row),
                units,
              ),
              'text/csv',
            )
          }
        >
          <FileDown /> CSV
        </Button>
      </div>
      <ErrorBox error={setActual.error ? errorMessage(setActual.error) : null} />
      <div className="overflow-x-auto rounded-md border border-border">
        <Table data-testid="cable-schedule">
          <thead>
            <tr>
              <Th>Run</Th>
              <Th>From</Th>
              <Th>To</Th>
              <Th>Type</Th>
              <Th className="text-right">Computed</Th>
              <Th className="text-right">Actual ({lengthUnitLabel(units)})</Th>
              <Th>Colour</Th>
              <Th>Status</Th>
              <Th>Conduit</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {shown.map(({ row, run }) => (
              <tr key={run.linkId}>
                <Td>
                  <button
                    type="button"
                    className="font-mono text-accent hover:underline disabled:text-fg disabled:no-underline"
                    disabled={!run.route}
                    title={run.route ? 'Show on the plan' : 'Not routed'}
                    onClick={() =>
                      setUrl({
                        tab: undefined,
                        sel: `run:${run.linkId}`,
                        floor: run.route?.segments[0]?.floorId,
                      })
                    }
                  >
                    {row.runId}
                  </button>
                </Td>
                <Td className="max-w-56 truncate" title={row.from}>
                  {row.from}
                </Td>
                <Td className="max-w-56 truncate" title={row.to}>
                  {row.to}
                </Td>
                <Td>{cableLabel(row.cableType)}</Td>
                <Td className="text-right tabular-nums">{formatLength(row.computedMm, units)}</Td>
                <Td className="text-right">
                  <Input
                    key={`${run.actualLengthMm}-${units}`}
                    className="ml-auto h-7 w-20 text-right"
                    type="number"
                    step="any"
                    min={0}
                    aria-label={`Actual length of ${row.runId}`}
                    disabled={!can('editor')}
                    defaultValue={
                      run.actualLengthMm == null ? '' : round(mmToDisplay(run.actualLengthMm, units), 1)
                    }
                    onBlur={(e) => {
                      const raw = e.target.value.trim();
                      const mm = raw === '' ? null : displayToMm(Number(raw), units);
                      if (mm !== run.actualLengthMm && (mm == null || mm >= 0))
                        setActual.mutate({ id: run.linkId, mm });
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                  />
                </Td>
                <Td>{row.color || '—'}</Td>
                <Td>
                  <Badge
                    tone={row.status === 'installed' ? 'ok' : row.status === 'faulty' ? 'danger' : 'neutral'}
                  >
                    {row.status}
                  </Badge>
                </Td>
                <Td>{row.conduits || '—'}</Td>
                <Td>
                  {row.warnings.length ? (
                    <span title={row.warnings.join('\n')} className="text-warn">
                      <AlertTriangle className="size-4" aria-label={row.warnings.join('; ')} />
                    </span>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </div>
  );
}
