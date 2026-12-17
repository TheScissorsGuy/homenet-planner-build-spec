import { useState, type ReactNode } from 'react';
import { Building2, Plus, Trash2 } from 'lucide-react';
import {
  ROOM_KINDS,
  displayToMm,
  formatLength,
  lengthUnitLabel,
  mmToDisplay,
  round,
  type Floor,
  type Rack,
  type Room,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation, useFloors, useRacks, useRooms } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, PageHeader } from '@/components/common/common';

/** Text input that saves on blur/Enter when changed. */
function InlineText({
  value,
  onSave,
  label,
  className,
  allowEmpty = false,
  placeholder,
}: {
  value: string;
  onSave: (v: string) => void;
  label: string;
  className?: string;
  allowEmpty?: boolean;
  placeholder?: string;
}) {
  const [v, setV] = useState(value);
  return (
    <Input
      aria-label={label}
      value={v}
      className={className ?? 'h-8'}
      onChange={(e) => setV(e.target.value)}
      placeholder={placeholder}
      onBlur={() => (v.trim() || allowEmpty) && v.trim() !== value && onSave(v.trim())}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <Card className="mb-4">
      <CardHeader title={title} action={action} />
      <div className="overflow-x-auto">{children}</div>
    </Card>
  );
}

export default function SitesPage() {
  const app = useApp();
  const site = app.site!;
  const canEdit = app.can('editor');
  const floors = useFloors(site.id);
  const rooms = useRooms(site.id);
  const racks = useRacks(site.id);
  const [err, setErr] = useState<string | null>(null);
  const [newSite, setNewSite] = useState('');
  const [newFloor, setNewFloor] = useState('');
  const [newRoom, setNewRoom] = useState({ name: '', floorId: '' });
  const [newRack, setNewRack] = useState({ name: '', roomId: '', u: '12' });
  const inv = [['sites'], ['floors'], ['rooms'], ['racks'], ['devices']];
  const call = useApiMutation((fn: () => Promise<unknown>) => fn(), inv);
  const run = (fn: () => Promise<unknown>) => {
    setErr(null);
    call.mutateAsync(fn).catch((e) => setErr(errorMessage(e)));
  };
  const u = app.units;
  const floorName = (id: string) => floors.data?.find((f) => f.id === id)?.name ?? '';

  return (
    <div>
      <PageHeader
        title="Sites"
        icon={Building2}
        description="Each site is its own plan (home, cabin, a client). The catalog is shared across sites."
      />
      {err ? (
        <div className="mb-3">
          <ErrorBox error={err} />
        </div>
      ) : null}

      <Section title="Sites">
        <Table>
          <tbody>
            {app.sites.map((s) => (
              <tr key={s.id}>
                <Td className="w-full">
                  {canEdit ? (
                    <InlineText
                      label="Site name"
                      value={s.name}
                      onSave={(name) => run(() => api.patch(`/sites/${s.id}`, { name }))}
                    />
                  ) : (
                    s.name
                  )}
                </Td>
                <Td
                  className="min-w-48"
                  title="Local DNS domain, used by the exporters and config generators"
                >
                  {canEdit ? (
                    <InlineText
                      label="DNS domain"
                      value={s.domain ?? ''}
                      placeholder="DNS domain (lan)"
                      allowEmpty
                      className="h-8 font-mono"
                      onSave={(domain) => run(() => api.patch(`/sites/${s.id}`, { domain: domain || null }))}
                    />
                  ) : (
                    <span className="font-mono">{s.domain ?? ''}</span>
                  )}
                </Td>
                <Td>
                  {s.id === site.id ? (
                    <span className="text-xs text-accent">current</span>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => app.setSiteId(s.id)}>
                      Switch
                    </Button>
                  )}
                </Td>
                <Td>
                  {app.can('owner') && app.sites.length > 1 ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete site ${s.name}`}
                      onClick={() =>
                        window.confirm(`Delete site "${s.name}" and everything in it?`) &&
                        run(() => api.del(`/sites/${s.id}`))
                      }
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {canEdit ? (
          <form
            className="flex gap-2 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (newSite.trim())
                run(async () => {
                  await api.post('/sites', { name: newSite.trim() });
                  setNewSite('');
                });
            }}
          >
            <Input
              value={newSite}
              onChange={(e) => setNewSite(e.target.value)}
              placeholder="New site name"
              aria-label="New site name"
            />
            <Button type="submit" variant="secondary">
              <Plus /> Add site
            </Button>
          </form>
        ) : null}
      </Section>

      <Section title={`Floors in ${site.name}`}>
        <Table>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Level</Th>
              <Th>Ceiling ({lengthUnitLabel(u)})</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {floors.data?.map((f: Floor) => (
              <tr key={f.id}>
                <Td>
                  {canEdit ? (
                    <InlineText
                      label="Floor name"
                      value={f.name}
                      onSave={(name) => run(() => api.patch(`/floors/${f.id}`, { name }))}
                    />
                  ) : (
                    f.name
                  )}
                </Td>
                <Td className="w-24">{f.level}</Td>
                <Td className="w-40">
                  {canEdit ? (
                    <InlineText
                      label="Ceiling height"
                      value={String(round(mmToDisplay(f.ceilingHeightMm, u), 2))}
                      onSave={(v) =>
                        !isNaN(Number(v)) &&
                        run(() =>
                          api.patch(`/floors/${f.id}`, { ceilingHeightMm: displayToMm(Number(v), u) }),
                        )
                      }
                    />
                  ) : (
                    formatLength(f.ceilingHeightMm, u, 'long', 2)
                  )}
                </Td>
                <Td>
                  {canEdit ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete floor ${f.name}`}
                      onClick={() =>
                        window.confirm(`Delete floor "${f.name}" and its rooms?`) &&
                        run(() => api.del(`/floors/${f.id}`))
                      }
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {canEdit ? (
          <form
            className="flex gap-2 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (newFloor.trim())
                run(async () => {
                  await api.post('/floors', {
                    siteId: site.id,
                    name: newFloor.trim(),
                    level: floors.data?.length ?? 0,
                  });
                  setNewFloor('');
                });
            }}
          >
            <Input
              value={newFloor}
              onChange={(e) => setNewFloor(e.target.value)}
              placeholder="New floor (e.g. Basement)"
              aria-label="New floor name"
            />
            <Button type="submit" variant="secondary">
              <Plus /> Add floor
            </Button>
          </form>
        ) : null}
      </Section>

      <Section title="Rooms">
        <Table>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Floor</Th>
              <Th>Kind</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {rooms.data?.map((r: Room) => (
              <tr key={r.id}>
                <Td>
                  {canEdit ? (
                    <InlineText
                      label="Room name"
                      value={r.name}
                      onSave={(name) => run(() => api.patch(`/rooms/${r.id}`, { name }))}
                    />
                  ) : (
                    r.name
                  )}
                </Td>
                <Td className="text-muted">{floorName(r.floorId)}</Td>
                <Td>
                  {canEdit ? (
                    <Select
                      className="h-8 w-auto"
                      value={r.kind}
                      aria-label="Room kind"
                      onChange={(e) => run(() => api.patch(`/rooms/${r.id}`, { kind: e.target.value }))}
                    >
                      {ROOM_KINDS.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </Select>
                  ) : (
                    r.kind
                  )}
                </Td>
                <Td>
                  {canEdit ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete room ${r.name}`}
                      onClick={() =>
                        window.confirm(
                          `Delete room "${r.name}"? Devices in it keep their records but lose the room.`,
                        ) && run(() => api.del(`/rooms/${r.id}`))
                      }
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {canEdit ? (
          <form
            className="flex flex-wrap gap-2 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              const floorId = newRoom.floorId || floors.data?.[0]?.id;
              if (newRoom.name.trim() && floorId)
                run(async () => {
                  await api.post('/rooms', { siteId: site.id, floorId, name: newRoom.name.trim() });
                  setNewRoom({ name: '', floorId });
                });
            }}
          >
            <Input
              className="flex-1"
              value={newRoom.name}
              onChange={(e) => setNewRoom((x) => ({ ...x, name: e.target.value }))}
              placeholder="New room"
              aria-label="New room name"
            />
            <Select
              className="w-auto"
              value={newRoom.floorId}
              onChange={(e) => setNewRoom((x) => ({ ...x, floorId: e.target.value }))}
              aria-label="Floor for new room"
            >
              {floors.data?.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
            <Button type="submit" variant="secondary" disabled={!floors.data?.length}>
              <Plus /> Add room
            </Button>
          </form>
        ) : null}
      </Section>

      <Section title="Racks">
        <Table>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Room</Th>
              <Th>Height</Th>
              <Th>Depth</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {racks.data?.map((r: Rack) => (
              <tr key={r.id}>
                <Td>
                  {canEdit ? (
                    <InlineText
                      label="Rack name"
                      value={r.name}
                      onSave={(name) => run(() => api.patch(`/racks/${r.id}`, { name }))}
                    />
                  ) : (
                    r.name
                  )}
                </Td>
                <Td className="text-muted">{rooms.data?.find((x) => x.id === r.roomId)?.name ?? '—'}</Td>
                <Td>{r.uHeight}U</Td>
                <Td>{formatLength(r.depthMm, u, 'short', 0)}</Td>
                <Td>
                  {canEdit ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete rack ${r.name}`}
                      onClick={() =>
                        window.confirm(
                          `Delete rack "${r.name}"? Racked devices are un-racked, not deleted.`,
                        ) && run(() => api.del(`/racks/${r.id}`))
                      }
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {canEdit ? (
          <form
            className="flex flex-wrap gap-2 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (newRack.name.trim())
                run(async () => {
                  await api.post('/racks', {
                    siteId: site.id,
                    name: newRack.name.trim(),
                    roomId: newRack.roomId || null,
                    uHeight: Number(newRack.u) || 12,
                  });
                  setNewRack({ name: '', roomId: '', u: '12' });
                });
            }}
          >
            <Input
              className="flex-1"
              value={newRack.name}
              onChange={(e) => setNewRack((x) => ({ ...x, name: e.target.value }))}
              placeholder="New rack"
              aria-label="New rack name"
            />
            <Select
              className="w-auto"
              value={newRack.roomId}
              onChange={(e) => setNewRack((x) => ({ ...x, roomId: e.target.value }))}
              aria-label="Room for new rack"
            >
              <option value="">No room</option>
              {rooms.data?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
            <Input
              className="w-20"
              type="number"
              min={1}
              max={60}
              value={newRack.u}
              onChange={(e) => setNewRack((x) => ({ ...x, u: e.target.value }))}
              aria-label="Rack height in U"
            />
            <Button type="submit" variant="secondary">
              <Plus /> Add rack
            </Button>
          </form>
        ) : null}
        <p className="px-3 pb-3 text-xs text-muted">
          Lay out what goes in each rack in Build → Rack Builder.
        </p>
      </Section>
    </div>
  );
}
