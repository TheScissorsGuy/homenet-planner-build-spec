import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Bookmark, Plus, Search, Server, Trash2, X } from 'lucide-react';
import { DEVICE_STATUSES, DEVICE_TYPES, type Device } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useDevices, useRacks, useRooms, useViews } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import {
  DeviceIcon,
  EmptyState,
  ErrorBox,
  PageHeader,
  StatusBadge,
  typeLabel,
} from '@/components/common/common';
import { DeviceActions } from './DeviceActions';
import { DeviceWizard } from './DeviceWizard';

const FILTER_KEYS = ['q', 'type', 'status', 'room', 'tag', 'sort', 'dir'] as const;
type SortKey = 'name' | 'type' | 'status' | 'location' | 'vendor' | 'updated';

export default function DevicesPage() {
  const app = useApp();
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const rooms = useRooms(siteId);
  const racks = useRacks(siteId);
  const views = useViews('devices', !app.share);
  const [url, setUrl] = useUrlState();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkErr, setBulkErr] = useState<string | null>(null);

  const q = String(url.q ?? '');
  const sort = (url.sort as SortKey) ?? 'name';
  const dir = url.dir === 'desc' ? -1 : 1;
  const roomName = useMemo(() => new Map(rooms.data?.map((r) => [r.id, r.name])), [rooms.data]);
  const rackName = useMemo(() => new Map(racks.data?.map((r) => [r.id, r.name])), [racks.data]);
  const allTags = useMemo(() => [...new Set(devices.data?.flatMap((d) => d.tags))].sort(), [devices.data]);

  const location = (d: Device) =>
    [
      d.roomId ? roomName.get(d.roomId) : null,
      d.rackId ? `${rackName.get(d.rackId) ?? 'rack'}${d.rackU ? ` U${d.rackU}` : ''}` : null,
    ]
      .filter(Boolean)
      .join(' · ');

  const rows = useMemo(() => {
    const needle = q.toLowerCase();
    const filtered = (devices.data ?? []).filter(
      (d) =>
        (!url.type || d.type === url.type) &&
        (!url.status || d.status === url.status) &&
        (!url.room || d.roomId === url.room) &&
        (!url.tag || d.tags.includes(String(url.tag))) &&
        (!needle ||
          [d.name, d.hostname, d.vendor, d.model, d.serial, ...d.macs, ...d.tags].some((v) =>
            v?.toLowerCase().includes(needle),
          )),
    );
    const key = (d: Device): string =>
      sort === 'type'
        ? typeLabel(d.type)
        : sort === 'status'
          ? d.status
          : sort === 'location'
            ? location(d)
            : sort === 'vendor'
              ? `${d.vendor ?? ''} ${d.model ?? ''}`
              : sort === 'updated'
                ? d.updatedAt
                : d.name;
    return filtered.sort((a, b) => key(a).localeCompare(key(b), undefined, { numeric: true }) * dir);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices.data, url, roomName, rackName]);

  const bulk = useApiMutation(
    (patch: Record<string, unknown>) => api.post('/devices/bulk', { ids: [...selected], patch }),
    [['devices'], ['device'], ['overview']],
  );
  const runBulk = async (patch: Record<string, unknown>) => {
    setBulkErr(null);
    try {
      await bulk.mutateAsync(patch);
      setSelected(new Set());
    } catch (e) {
      setBulkErr(errorMessage(e));
    }
  };

  const saveView = useApiMutation(
    (name: string) =>
      api.post('/views', {
        page: 'devices',
        name,
        state: Object.fromEntries(FILTER_KEYS.map((k) => [k, url[k]]).filter(([, v]) => v != null)),
      }),
    [['views']],
  );
  const delView = useApiMutation((id: string) => api.del(`/views/${id}`), [['views']]);

  const header = (key: SortKey, label: string) => (
    <Th>
      <button
        type="button"
        className="inline-flex items-center gap-1 hover:text-fg"
        onClick={() => setUrl({ sort: key, dir: sort === key && dir === 1 ? 'desc' : undefined })}
        aria-sort={sort === key ? (dir === 1 ? 'ascending' : 'descending') : 'none'}
      >
        {label}
        {sort === key ? dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
      </button>
    </Th>
  );

  const filtersActive = FILTER_KEYS.slice(0, 5).some((k) => url[k]);
  const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.id));

  return (
    <div>
      <PageHeader
        title="Devices"
        icon={Server}
        description="Everything on the network or in the closet, from planned to retired."
        actions={
          app.can('editor') ? (
            <Button onClick={() => setUrl({ new: 1 }, false)}>
              <Plus /> Add device
            </Button>
          ) : null
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted" />
          <Input
            value={q}
            onChange={(e) => setUrl({ q: e.target.value })}
            placeholder="Filter by name, MAC, model…"
            className="pl-8"
            aria-label="Filter devices"
          />
        </div>
        <Select
          value={String(url.type ?? '')}
          onChange={(e) => setUrl({ type: e.target.value })}
          className="w-auto"
          aria-label="Type filter"
        >
          <option value="">All types</option>
          {DEVICE_TYPES.map((t) => (
            <option key={t} value={t}>
              {typeLabel(t)}
            </option>
          ))}
        </Select>
        <Select
          value={String(url.status ?? '')}
          onChange={(e) => setUrl({ status: e.target.value })}
          className="w-auto"
          aria-label="Status filter"
        >
          <option value="">Any status</option>
          {DEVICE_STATUSES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
        <Select
          value={String(url.room ?? '')}
          onChange={(e) => setUrl({ room: e.target.value })}
          className="w-auto"
          aria-label="Room filter"
        >
          <option value="">All rooms</option>
          {rooms.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
        <Select
          value={String(url.tag ?? '')}
          onChange={(e) => setUrl({ tag: e.target.value })}
          className="w-auto"
          aria-label="Tag filter"
        >
          <option value="">Any tag</option>
          {allTags.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </Select>
        {filtersActive ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setUrl(Object.fromEntries(FILTER_KEYS.map((k) => [k, undefined])))}
          >
            <X /> Clear
          </Button>
        ) : null}
        {/* Saved views belong to an account; a share-link guest has none. */}
        {app.share ? null : (
          <Menu>
            <MenuTrigger asChild>
              <Button variant="outline" size="sm" className="ml-auto">
                <Bookmark /> Views
              </Button>
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>Saved views</MenuLabel>
              {views.data?.length ? (
                views.data.map((v) => (
                  <MenuItem
                    key={v.id}
                    onSelect={() =>
                      setUrl({
                        ...Object.fromEntries(FILTER_KEYS.map((k) => [k, undefined])),
                        ...(v.state as Record<string, string>),
                      })
                    }
                  >
                    <span className="flex-1">{v.name}</span>
                    <button
                      type="button"
                      aria-label={`Delete view ${v.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void delView.mutateAsync(v.id);
                      }}
                      className="rounded p-0.5 hover:text-danger"
                    >
                      <Trash2 />
                    </button>
                  </MenuItem>
                ))
              ) : (
                <MenuItem disabled>None yet</MenuItem>
              )}
              <MenuSeparator />
              <MenuItem
                disabled={!filtersActive && !url.sort}
                onSelect={() => {
                  const name = window.prompt('Name this view');
                  if (name?.trim()) void saveView.mutateAsync(name.trim());
                }}
              >
                <Plus /> Save current filters…
              </MenuItem>
            </MenuContent>
          </Menu>
        )}
      </div>

      {selected.size > 0 && app.can('editor') ? (
        <div
          className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-accent/40 bg-panel px-3 py-2 text-sm"
          role="region"
          aria-label="Bulk edit"
        >
          <span className="font-medium">{selected.size} selected</span>
          <Select
            className="h-8 w-auto"
            value=""
            onChange={(e) => e.target.value && void runBulk({ status: e.target.value })}
            aria-label="Set status"
          >
            <option value="">Set status…</option>
            {DEVICE_STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
          <Select
            className="h-8 w-auto"
            value=""
            onChange={(e) => e.target.value && void runBulk({ roomId: e.target.value })}
            aria-label="Set room"
          >
            <option value="">Set room…</option>
            {rooms.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              const t = window.prompt('Tag to add');
              if (t?.trim()) void runBulk({ addTags: [t.trim()] });
            }}
          >
            Add tag
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              const t = window.prompt('Tag to remove');
              if (t?.trim()) void runBulk({ removeTags: [t.trim()] });
            }}
          >
            Remove tag
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
          {bulk.isPending ? <Spinner /> : null}
          {bulkErr ? <span className="text-danger">{bulkErr}</span> : null}
        </div>
      ) : null}

      {devices.isLoading ? (
        <Spinner />
      ) : devices.error ? (
        <ErrorBox error={devices.error} />
      ) : rows.length === 0 ? (
        <EmptyState title={devices.data?.length ? 'No devices match these filters' : 'No devices yet'}>
          {devices.data?.length ? 'Try clearing a filter.' : 'Add your first device with the button above.'}
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <thead>
              <tr>
                <Th className="w-8">
                  <Checkbox
                    aria-label="Select all"
                    checked={allChecked}
                    onChange={() => setSelected(allChecked ? new Set() : new Set(rows.map((r) => r.id)))}
                  />
                </Th>
                {header('name', 'Name')}
                {header('type', 'Type')}
                {header('status', 'Status')}
                {header('location', 'Location')}
                {header('vendor', 'Vendor / model')}
                <Th>Hostname</Th>
                <Th>Tags</Th>
                <Th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className={cn('hover:bg-panel-2/50', selected.has(d.id) && 'bg-accent/5')}>
                  <Td>
                    <Checkbox
                      aria-label={`Select ${d.name}`}
                      checked={selected.has(d.id)}
                      onChange={() =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (n.has(d.id)) n.delete(d.id);
                          else n.add(d.id);
                          return n;
                        })
                      }
                    />
                  </Td>
                  <Td>
                    <Link
                      to="/inventory/devices/$deviceId"
                      params={{ deviceId: d.id }}
                      className="inline-flex items-center gap-2 font-medium hover:text-accent"
                    >
                      <DeviceIcon type={d.type} />
                      {d.name}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-muted">{typeLabel(d.type)}</Td>
                  <Td>
                    <StatusBadge status={d.status} />
                  </Td>
                  <Td className="text-muted">{location(d) || '—'}</Td>
                  <Td className="text-muted">{[d.vendor, d.model].filter(Boolean).join(' ') || '—'}</Td>
                  <Td className="font-mono text-xs text-muted">{d.hostname ?? '—'}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      {d.tags.map((t) => (
                        <Badge key={t}>{t}</Badge>
                      ))}
                    </div>
                  </Td>
                  <Td>
                    <DeviceActions device={d} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="px-3 py-2 text-xs text-muted">
            {rows.length} of {devices.data?.length} devices
          </div>
        </Card>
      )}
      <DeviceWizard open={!!url.new} onOpenChange={(v) => setUrl({ new: v ? 1 : undefined }, false)} />
    </div>
  );
}
