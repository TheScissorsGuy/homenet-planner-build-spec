/**
 * Inventory → Cabling (§8.3): the cable table (the same links and routes as the Floor Planner, so
 * a label typed here shows on the plan), the patch panel view, and label printing. Cables with no
 * label or that stop at an unpatched panel port or jack are flagged.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Cable, FileDown, Map as MapIcon, Printer } from 'lucide-react';
import { formatLength, type CableRow } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { OPS_KEYS, useApiMutation, useCableTable, useDevices } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, PageHeader } from '@/components/common/common';
import { download } from '../../network/map/exporting';
import { PatchPanelMapper } from './PatchPanelMapper';
import { LABEL_SHEETS, labelPages, printLabels, type LabelSheet } from './labels';

const ISSUE_TEXT = { unlabeled: 'no label', 'one-ended': 'one end open' } as const;

export default function CablingPage() {
  const siteId = useSiteId();
  const [url, setUrl] = useUrlState();
  const q = useCableTable(siteId);
  const tab = String(url.tab ?? 'cables');
  const issues = (q.data ?? []).filter((r) => r.issues.length).length;
  return (
    <div>
      <PageHeader
        title="Cabling"
        icon={Cable}
        description="Every cable on the site, shared with the Floor Planner: labels, ends, lengths and patch panels. Print labels for both ends."
        actions={
          <Button variant="secondary" asChild>
            <Link to="/build/floor-planner">
              <MapIcon /> Floor planner
            </Link>
          </Button>
        }
      />
      <ErrorBox error={q.error} />
      <Tabs value={tab} onValueChange={(v) => setUrl({ tab: v === 'cables' ? undefined : v })}>
        <TabsList className="mb-3">
          <TabsTrigger value="cables">
            Cables <span className="ml-1 text-muted">{q.data?.length ?? ''}</span>
            {issues ? (
              <Badge tone="warn" className="ml-1">
                {issues}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="panels">Patch panels</TabsTrigger>
        </TabsList>
        <TabsContent value="cables">{q.data ? <CableTable rows={q.data} /> : <Spinner />}</TabsContent>
        <TabsContent value="panels">
          <Panels />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function CableTable({ rows }: { rows: CableRow[] }) {
  const { units, can } = useApp();
  const [show, setShow] = useState<'all' | 'runs' | 'cords' | 'issues'>('all');
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState<LabelSheet>(units === 'metric' ? 'a4' : 'letter');
  const setLabel = useApiMutation(
    ({ id, label }: { id: string; label: string | null }) => api.patch(`/links/${id}`, { label }),
    OPS_KEYS,
  );
  const f = filter.toLowerCase();
  const shown = rows.filter(
    (r) =>
      (show === 'runs'
        ? r.run
        : show === 'cords'
          ? !r.run
          : show === 'issues'
            ? r.issues.length > 0
            : true) &&
      (!f ||
        [r.link.label, r.a.deviceName, r.b.deviceName, r.a.roomName, r.b.roomName].some((x) =>
          x?.toLowerCase().includes(f),
        )),
  );
  const chosen = rows.filter((r) => picked.has(r.link.id));
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  if (!rows.length)
    return (
      <EmptyState title="No cables yet" icon={Cable}>
        Draw runs in the Floor Planner, or add cables from a device's Ports tab.
      </EmptyState>
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          className="h-8 w-44"
          value={show}
          onChange={(e) => setShow(e.target.value as typeof show)}
          aria-label="Show"
        >
          <option value="all">All cables</option>
          <option value="runs">In-wall runs</option>
          <option value="cords">Patch cords</option>
          <option value="issues">Needing attention</option>
        </Select>
        <Input
          className="h-8 w-56"
          placeholder="Filter by label, device or room"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter cables"
        />
        <div className="ml-auto flex items-center gap-2">
          <span className="text-sm text-muted">{chosen.length} selected</span>
          <Select
            className="h-8 w-24"
            value={sheet}
            onChange={(e) => setSheet(e.target.value as LabelSheet)}
            aria-label="Label sheet"
          >
            {Object.entries(LABEL_SHEETS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.name}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            variant="secondary"
            disabled={!chosen.length}
            onClick={() => printLabels(chosen, sheet)}
          >
            <Printer /> Print labels
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!chosen.length}
            onClick={() => download('cable-labels.svg', labelPages(chosen, sheet)[0] ?? '', 'image/svg+xml')}
            aria-label="Download labels (first page)"
          >
            <FileDown />
          </Button>
        </div>
      </div>
      <Card className="overflow-x-auto">
        <Table data-testid="cable-table">
          <thead>
            <tr>
              <Th className="w-8">
                <Checkbox
                  aria-label="Select all shown"
                  checked={shown.length > 0 && shown.every((r) => picked.has(r.link.id))}
                  onChange={(e) =>
                    setPicked(e.target.checked ? new Set(shown.map((r) => r.link.id)) : new Set())
                  }
                />
              </Th>
              <Th>Label</Th>
              <Th>From</Th>
              <Th>To</Th>
              <Th>Type</Th>
              <Th className="text-right">Length</Th>
              <Th>Status</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.link.id} data-cable={r.link.label ?? r.link.id}>
                <Td>
                  <Checkbox
                    aria-label={`Select ${r.link.label ?? 'cable'}`}
                    checked={picked.has(r.link.id)}
                    onChange={() => toggle(r.link.id)}
                  />
                </Td>
                <Td>
                  {can('editor') ? (
                    <Input
                      className="h-7 w-24 font-mono"
                      defaultValue={r.link.label ?? ''}
                      key={r.link.label ?? ''}
                      aria-label={`Label for ${r.a.deviceName} to ${r.b.deviceName}`}
                      onBlur={(e) => {
                        const v = e.target.value.trim() || null;
                        if (v !== (r.link.label ?? null)) setLabel.mutate({ id: r.link.id, label: v });
                      }}
                      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                    />
                  ) : (
                    <span className="font-mono">{r.link.label}</span>
                  )}
                </Td>
                <Td>
                  <End e={r.a} />
                </Td>
                <Td>
                  <End e={r.b} />
                </Td>
                <Td>
                  {r.link.cableType}
                  {r.run ? <span className="ml-1 text-xs text-muted">run</span> : null}
                </Td>
                <Td className="text-right whitespace-nowrap">
                  {r.lengthMm != null ? formatLength(r.lengthMm, units) : '—'}
                </Td>
                <Td>
                  <Badge tone={r.link.status === 'planned' ? 'warn' : 'neutral'}>{r.link.status}</Badge>
                  {r.routed ? <Badge className="ml-1">on plan</Badge> : null}
                </Td>
                <Td className="whitespace-nowrap">
                  {r.issues.map((i) => (
                    <Badge
                      key={i}
                      tone="warn"
                      className="mr-1"
                      title={i === 'one-ended' ? `Stops at ${r.openAt}` : undefined}
                    >
                      <AlertTriangle className="size-3" /> {ISSUE_TEXT[i]}
                    </Badge>
                  ))}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}

function End({ e }: { e: CableRow['a'] }) {
  return (
    <span>
      <Link to="/inventory/devices/$deviceId" params={{ deviceId: e.deviceId }} className="hover:text-accent">
        {e.deviceName}
      </Link>{' '}
      <span className="font-mono text-xs">{e.interfaceName}</span>
      {e.face ? <span className="ml-1 text-xs text-muted">({e.face})</span> : null}
      {e.roomName ? <div className="text-xs text-muted">{e.roomName}</div> : null}
    </span>
  );
}

function Panels() {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [url, setUrl] = useUrlState();
  const panels = (devices.data ?? []).filter((d) => d.status !== 'retired' && d.type === 'patch_panel');
  const id = String(url.panel ?? panels[0]?.id ?? '');
  if (!devices.data) return <Spinner />;
  if (!panels.length)
    return (
      <EmptyState title="No patch panels" icon={Cable}>
        Add a patch panel device (or drop one into a rack in the Rack Builder).
      </EmptyState>
    );
  return (
    <div className="space-y-3">
      <Select
        className="h-8 w-56"
        value={id}
        onChange={(e) => setUrl({ panel: e.target.value })}
        aria-label="Patch panel"
      >
        {panels.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      {id ? <PatchPanelMapper panelId={id} /> : null}
    </div>
  );
}
