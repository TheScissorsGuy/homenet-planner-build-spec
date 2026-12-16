/**
 * Materials take-off: what to buy for the planned runs drawn on the plan (bulk cable with waste,
 * keystones, plates, panel ports, plugs, patch cords, conduit sticks, ties), priced from the catalog.
 * One click sends it to a project BOM; sending again updates the same lines.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Send } from 'lucide-react';
import { cableLabel, formatLength, formatMoney, type FloorPlan, type TakeoffGroup } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { FLOORPLAN_KEYS, PROJECT_KEYS, useApiMutation, useProjects, useTakeoff } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field } from '@/components/common/common';
import { CablingSettingsDialog } from './CablingSettings';

const GROUPS: Record<TakeoffGroup, string> = {
  cable: 'Cable',
  termination: 'Terminations',
  cord: 'Patch cords',
  conduit: 'Conduit',
  supplies: 'Supplies',
};

export default function TakeoffTab({ plan, siteId }: { plan: FloorPlan; siteId: string }) {
  const { units, display, can } = useApp();
  const [floorId, setFloorId] = useState('');
  const [includeInstalled, setIncludeInstalled] = useState(false);
  const [sending, setSending] = useState(false);
  const [settings, setSettings] = useState(false);
  const q = useTakeoff({ siteId, floorId: floorId || undefined, includeInstalled });
  const currency = display?.currency ?? 'USD';
  const t = q.data;
  const total = t?.lines.reduce((s, l) => s + (l.estUnitCents ?? 0) * l.qty, 0) ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select
          className="h-8 w-48"
          value={floorId}
          onChange={(e) => setFloorId(e.target.value)}
          aria-label="Floor"
        >
          <option value="">Whole site</option>
          {[...plan.floors]
            .sort((a, b) => a.level - b.level)
            .map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
        </Select>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={includeInstalled} onChange={(e) => setIncludeInstalled(e.target.checked)} />{' '}
          Include installed runs
        </label>
        <Button variant="outline" size="sm" onClick={() => setSettings(true)}>
          Cabling defaults
        </Button>
        {can('editor') ? (
          <Button className="ml-auto" size="sm" disabled={!t?.lines.length} onClick={() => setSending(true)}>
            <Send /> Send to project BOM
          </Button>
        ) : null}
      </div>
      {q.error ? <ErrorBox error={q.error} /> : null}
      {!t ? (
        <Spinner />
      ) : !t.lines.length ? (
        <EmptyState title="Nothing to buy yet">
          Only planned runs drawn on the plan are counted
          {includeInstalled ? ' (installed ones too, as asked)' : ''}. Draw cable runs with the Cable tool.
          {t.unmeasured ? ` ${t.unmeasured} cable(s) are not routed yet.` : ''}
        </EmptyState>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {t.cableByType.map((c) => (
              <Card key={c.cableType} className="p-4">
                <p className="text-xs text-muted">{cableLabel(c.cableType)}</p>
                <p className="text-xl font-semibold">{formatLength(c.withWasteMm, units, 'long', 0)}</p>
                <p className="text-xs text-muted">
                  {c.runs} run{c.runs === 1 ? '' : 's'} · {formatLength(c.lengthMm, units, 'long', 0)} + waste
                </p>
              </Card>
            ))}
            <Card className="p-4">
              <p className="text-xs text-muted">Estimated total</p>
              <p className="text-xl font-semibold" data-testid="takeoff-total">
                {formatMoney(total, currency)}
              </p>
              <p className="text-xs text-muted">From catalog prices, where known</p>
            </Card>
          </div>
          {t.unmeasured ? (
            <p className="text-sm text-warn">
              {t.unmeasured} cable{t.unmeasured === 1 ? ' is' : 's are'} not routed on the plan, so not
              counted.
            </p>
          ) : null}
          <Card>
            <CardHeader title="Materials" />
            <Table data-testid="takeoff">
              <thead>
                <tr>
                  <Th>Item</Th>
                  <Th className="text-right">Qty</Th>
                  <Th>Unit</Th>
                  <Th>Why</Th>
                  <Th className="text-right">Est. each</Th>
                  <Th className="text-right">Est. total</Th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(GROUPS) as TakeoffGroup[]).flatMap((g) => {
                  const lines = t.lines.filter((l) => l.group === g);
                  if (!lines.length) return [];
                  return [
                    <tr key={g}>
                      <Td colSpan={6} className="bg-elevated/50 text-xs font-medium text-muted uppercase">
                        {GROUPS[g]}
                      </Td>
                    </tr>,
                    ...lines.map((l) => (
                      <tr key={l.key}>
                        <Td>{l.label}</Td>
                        <Td className="text-right tabular-nums">{l.qty}</Td>
                        <Td>{l.unit}</Td>
                        <Td className="text-xs text-muted">{l.detail}</Td>
                        <Td className="text-right tabular-nums">
                          {l.estUnitCents == null ? '—' : formatMoney(l.estUnitCents, currency)}
                        </Td>
                        <Td className="text-right tabular-nums">
                          {l.estUnitCents == null ? '—' : formatMoney(l.estUnitCents * l.qty, currency)}
                        </Td>
                      </tr>
                    )),
                  ];
                })}
              </tbody>
            </Table>
          </Card>
        </>
      )}
      {sending ? (
        <SendDialog
          siteId={siteId}
          floorId={floorId || null}
          includeInstalled={includeInstalled}
          close={() => setSending(false)}
        />
      ) : null}
      <CablingSettingsDialog open={settings} onOpenChange={setSettings} />
    </div>
  );
}

function SendDialog({
  siteId,
  floorId,
  includeInstalled,
  close,
}: {
  siteId: string;
  floorId: string | null;
  includeInstalled: boolean;
  close: () => void;
}) {
  const projects = useProjects(siteId);
  const open = (projects.data ?? []).filter((p) => p.status !== 'done');
  const cabling = open.find((p) => p.tags.includes('cabling'));
  const [projectId, setProjectId] = useState<string>('');
  const chosen = projectId || cabling?.id || '';
  const [name, setName] = useState('Structured cabling');
  const [result, setResult] = useState<{
    projectId: string;
    added: number;
    updated: number;
    removed: number;
  } | null>(null);
  const send = useApiMutation(
    () =>
      api.post<{ projectId: string; added: number; updated: number; removed: number }>(
        '/floorplan/takeoff/to-project',
        {
          siteId,
          floorId,
          includeInstalled,
          projectId: chosen === 'new' || !chosen ? null : chosen,
          newProjectName: chosen === 'new' || !chosen ? name.trim() : null,
        },
      ),
    [...FLOORPLAN_KEYS, ...PROJECT_KEYS],
  );
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent
        title="Send take-off to a project BOM"
        description="Adds the materials as BOM lines. Sending again updates the same lines; ordered or installed lines are never changed."
        footer={
          result ? (
            <Button onClick={close}>Done</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button
                disabled={send.isPending || ((chosen === 'new' || !chosen) && !name.trim())}
                onClick={() => send.mutate(undefined, { onSuccess: setResult })}
              >
                Send
              </Button>
            </>
          )
        }
      >
        {result ? (
          <div className="space-y-2 text-sm" data-testid="takeoff-sent">
            <p>
              {result.added} added, {result.updated} updated, {result.removed} removed.
            </p>
            <Link
              to="/build/projects"
              search={{ project: result.projectId }}
              className="text-accent hover:underline"
              onClick={close}
            >
              Open the project
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Project">
              <Select
                value={chosen || 'new'}
                onChange={(e) => setProjectId(e.target.value)}
                aria-label="Project"
              >
                {open.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value="new">New project…</option>
              </Select>
            </Field>
            {chosen === 'new' || !chosen ? (
              <Field label="New project name">
                <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="New project name" />
              </Field>
            ) : null}
            <ErrorBox error={send.error ? errorMessage(send.error) : null} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
