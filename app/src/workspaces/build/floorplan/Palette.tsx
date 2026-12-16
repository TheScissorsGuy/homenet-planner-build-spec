/**
 * Things that can go on the plan: devices, racks and outlets that have no position yet, and BOM
 * lines from an open project (dropping one installs a unit straight onto the plan as a planned
 * device). Drag an entry onto the canvas; the room is found from where it lands.
 */
import { useMemo, useState } from 'react';
import { Package, Plug, Server } from 'lucide-react';
import { remainingQty, type FloorPlan } from '@homenet/shared';
import { useProject, useProjects } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Input, Select } from '@/components/ui/input';
import { DeviceIcon } from '@/components/common/common';

const MIME = 'application/x-homenet-place';

function Item({ data, children, testId }: { data: object; children: React.ReactNode; testId?: string }) {
  return (
    <li
      draggable
      data-testid={testId}
      onDragStart={(e) => {
        e.dataTransfer.setData(MIME, JSON.stringify(data));
        e.dataTransfer.effectAllowed = 'copy';
      }}
      className="flex cursor-grab items-center gap-1.5 truncate rounded px-1.5 py-1 text-xs hover:bg-elevated active:cursor-grabbing"
    >
      {children}
    </li>
  );
}

export function Palette({ plan, siteId }: { plan: FloorPlan; siteId: string }) {
  const [q, setQ] = useState('');
  const [url, setUrl] = useUrlState();
  const projects = useProjects(siteId);
  const open = (projects.data ?? []).filter((p) => p.status !== 'done');
  const projectId = open.some((p) => p.id === url.bomProject) ? String(url.bomProject) : open[0]?.id;
  const project = useProject(projectId);
  const match = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase());

  const devices = useMemo(
    () => plan.devices.filter((d) => !d.at && !d.rackId && d.status !== 'retired' && match(d.name)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plan.devices, q],
  );
  const racks = plan.racks.filter((r) => r.posX == null && match(r.name));
  // UPS and PDU sockets live on their unit (Power page, Phase 7); only wall outlets go on the plan.
  const outlets = plan.outlets.filter((o) => o.sourceType === 'wall' && o.posX == null && match(o.label));
  const lines = (project.data?.lines ?? []).filter(
    (l) => l.becomesDevice && remainingQty(l) > 0 && l.status !== 'returned' && match(l.label),
  );

  return (
    <aside
      className="flex w-52 shrink-0 flex-col overflow-hidden rounded-md border border-border bg-panel"
      aria-label="Place on plan"
    >
      <div className="border-b border-border p-2">
        <p className="mb-1.5 text-xs font-medium">Drag onto the plan</p>
        <Input
          className="h-7 text-xs"
          placeholder="Filter…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2">
        <Section title="Devices" count={devices.length}>
          {devices.map((d) => (
            <Item key={d.id} data={{ kind: 'device', id: d.id }} testId={`palette-device-${d.name}`}>
              <DeviceIcon type={d.type} className="size-3.5 shrink-0 text-muted" />
              <span className="truncate">{d.name}</span>
            </Item>
          ))}
        </Section>
        {racks.length ? (
          <Section title="Racks" count={racks.length}>
            {racks.map((r) => (
              <Item key={r.id} data={{ kind: 'rack', id: r.id }}>
                <Server className="size-3.5 shrink-0 text-muted" />
                <span className="truncate">{r.name}</span>
              </Item>
            ))}
          </Section>
        ) : null}
        {outlets.length ? (
          <Section title="Outlets" count={outlets.length}>
            {outlets.map((o) => (
              <Item key={o.id} data={{ kind: 'outlet', id: o.id }}>
                <Plug className="size-3.5 shrink-0 text-muted" />
                <span className="truncate">{o.label}</span>
              </Item>
            ))}
          </Section>
        ) : null}
        <div>
          <p className="mb-1 text-[11px] font-medium tracking-wide text-muted uppercase">
            From a project BOM
          </p>
          {open.length ? (
            <>
              <Select
                aria-label="Project"
                className="mb-1 h-7 text-xs"
                value={projectId ?? ''}
                onChange={(e) => setUrl({ bomProject: e.target.value })}
              >
                {open.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
              <ul>
                {lines.map((l) => (
                  <Item
                    key={l.id}
                    data={{ kind: 'bom', id: l.id, label: l.label }}
                    testId={`palette-bom-${l.label}`}
                  >
                    <Package className="size-3.5 shrink-0 text-muted" />
                    <span className="truncate">{l.label}</span>
                    <span className="ml-auto text-muted">×{remainingQty(l)}</span>
                  </Item>
                ))}
                {!lines.length ? <li className="px-1.5 text-xs text-muted">Nothing left to place.</li> : null}
              </ul>
            </>
          ) : (
            <p className="px-1.5 text-xs text-muted">No open projects.</p>
          )}
        </div>
      </div>
    </aside>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-medium tracking-wide text-muted uppercase">
        {title} <span className="font-normal">{count}</span>
      </p>
      <ul>{count ? children : <li className="px-1.5 text-xs text-muted">All placed.</li>}</ul>
    </div>
  );
}
