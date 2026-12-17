import { Link } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Layers, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import {
  EXPOSURE_LEVELS,
  EXPOSURE_LABELS,
  SERVICE_KINDS,
  SERVICE_PROVIDES,
  SERVICE_PROVIDES_LABELS,
  type ServiceProvides,
  type Service,
  type ServicePort,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useDevices, useServiceDeps, useServices } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { blankToNull, cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, Spinner } from '@/components/ui/misc';
import {
  DeviceIcon,
  EmptyState,
  ErrorBox,
  ExposureBadge,
  Field,
  Mono,
  PageHeader,
} from '@/components/common/common';

const parsePorts = (s: string): ServicePort[] =>
  s
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const [p, proto] = x.split('/');
      return { port: Number(p), protocol: proto === 'udp' ? 'udp' : 'tcp' } as ServicePort;
    })
    .filter((p) => Number.isInteger(p.port) && p.port > 0 && p.port < 65536);

const portsText = (ps: ServicePort[]) => ps.map((p) => `${p.port}/${p.protocol}`).join(', ');

interface FormState {
  name: string;
  kind: string;
  hostDeviceId: string;
  parentServiceId: string;
  version: string;
  exposure: string;
  ports: string;
  webUrl: string;
  provides: ServiceProvides[];
  tags: string;
  notes: string;
}

const toForm = (s?: Service): FormState => ({
  name: s?.name ?? '',
  kind: s?.kind ?? 'app',
  hostDeviceId: s?.hostDeviceId ?? '',
  parentServiceId: s?.parentServiceId ?? '',
  version: s?.version ?? '',
  exposure: s?.exposure ?? 'lan',
  ports: s ? portsText(s.ports) : '',
  webUrl: s?.webUrl ?? '',
  provides: s?.provides ?? [],
  tags: s?.tags.join(', ') ?? '',
  notes: s?.notes ?? '',
});

function ServiceDialog({
  service,
  open,
  onOpenChange,
}: {
  service?: Service;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const services = useServices(siteId);
  const deps = useServiceDeps(siteId);
  const [f, setF] = useState<FormState>(toForm(service));
  const [addDep, setAddDep] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setF(toForm(service));
      setErr(null);
    }
  }, [open, service]);
  const set = (p: Partial<FormState>) => setF((x) => ({ ...x, ...p }));

  const payload = () => ({
    name: f.name.trim(),
    kind: f.kind,
    hostDeviceId: blankToNull(f.hostDeviceId),
    parentServiceId: blankToNull(f.parentServiceId),
    version: blankToNull(f.version),
    exposure: f.exposure,
    ports: parsePorts(f.ports),
    webUrl: blankToNull(f.webUrl),
    provides: f.provides,
    tags: f.tags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
    notes: blankToNull(f.notes),
  });
  const inv = [['services'], ['service-deps'], ['device'], ['overview']];
  const save = useApiMutation(
    () =>
      service
        ? api.patch(`/services/${service.id}`, payload())
        : api.post('/services', { siteId, ...payload() }),
    inv,
  );
  const remove = useApiMutation(() => api.del(`/services/${service!.id}`), inv);
  const depAdd = useApiMutation(
    (id: string) => api.post(`/services/${service!.id}/deps`, { dependsOnServiceId: id }),
    inv,
  );
  const depDel = useApiMutation((id: string) => api.del(`/services/${service!.id}/deps/${id}`), inv);

  const run = async (fn: () => Promise<unknown>, close = true) => {
    setErr(null);
    try {
      await fn();
      if (close) onOpenChange(false);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  const myDeps = service ? (deps.data ?? []).filter((d) => d.serviceId === service.id) : [];
  const svcName = (id: string) => services.data?.find((s) => s.id === id)?.name ?? id;
  const others = (services.data ?? []).filter((s) => s.id !== service?.id);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={service ? `Edit ${service.name}` : 'Add a service'}
        description="A service is anything that runs: an OS, VM, container or app. Nest it under a parent to model Proxmox → VM → Docker → container."
        className="w-[min(720px,calc(100vw-2rem))]"
        footer={
          <>
            {service ? (
              <Button
                variant="ghost"
                className="mr-auto text-danger"
                onClick={() => void run(() => remove.mutateAsync(undefined))}
              >
                <Trash2 /> Delete
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              disabled={!f.name.trim() || save.isPending}
              onClick={() => void run(() => save.mutateAsync(undefined))}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name *" htmlFor="svc-name">
            <Input id="svc-name" value={f.name} onChange={(e) => set({ name: e.target.value })} autoFocus />
          </Field>
          <Field label="Kind">
            <Select value={f.kind} onChange={(e) => set({ kind: e.target.value })} aria-label="Kind">
              {SERVICE_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </Select>
          </Field>
          <Field label="Runs on device" hint="Nested services inherit their parent’s device.">
            <Select
              value={f.hostDeviceId}
              onChange={(e) => set({ hostDeviceId: e.target.value })}
              aria-label="Host device"
            >
              <option value="">—</option>
              {devices.data
                ?.filter((d) => d.status !== 'retired')
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Inside (parent service)">
            <Select
              value={f.parentServiceId}
              onChange={(e) => set({ parentServiceId: e.target.value })}
              aria-label="Parent service"
            >
              <option value="">— top level —</option>
              {others.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.kind})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Version">
            <Input
              value={f.version}
              onChange={(e) => set({ version: e.target.value })}
              aria-label="Version"
            />
          </Field>
          <Field label="Exposure">
            <Select
              value={f.exposure}
              onChange={(e) => set({ exposure: e.target.value })}
              aria-label="Exposure"
            >
              {EXPOSURE_LEVELS.map((x) => (
                <option key={x} value={x}>
                  {EXPOSURE_LABELS[x]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Listening ports" hint="e.g. 443/tcp, 53/udp">
            <Input
              value={f.ports}
              onChange={(e) => set({ ports: e.target.value })}
              className="font-mono"
              aria-label="Ports"
            />
          </Field>
          <Field label="Web UI URL">
            <Input
              value={f.webUrl}
              onChange={(e) => set({ webUrl: e.target.value })}
              placeholder="https://nas.home.arpa:5001/"
              aria-label="Web UI URL"
            />
          </Field>
          <Field
            label="Provides"
            className="sm:col-span-2"
            hint="Core roles it serves for the network: shown in Core Services and used by the config generators."
          >
            <div className="flex flex-wrap gap-3 text-sm" data-testid="service-provides">
              {SERVICE_PROVIDES.map((r) => (
                <label key={r} className="flex items-center gap-1.5">
                  <Checkbox
                    checked={f.provides.includes(r)}
                    onChange={(e) =>
                      set({
                        provides: e.target.checked ? [...f.provides, r] : f.provides.filter((x) => x !== r),
                      })
                    }
                  />
                  {SERVICE_PROVIDES_LABELS[r]}
                </label>
              ))}
            </div>
          </Field>
          <Field label="Tags" className="sm:col-span-2">
            <Input value={f.tags} onChange={(e) => set({ tags: e.target.value })} aria-label="Tags" />
          </Field>
          <Field label="Notes" className="sm:col-span-2">
            <Textarea value={f.notes} onChange={(e) => set({ notes: e.target.value })} aria-label="Notes" />
          </Field>
        </div>
        {service ? (
          <div className="mt-5">
            <h4 className="mb-2 text-sm font-semibold">Depends on</h4>
            <div className="flex flex-wrap gap-1.5">
              {myDeps.length ? (
                myDeps.map((d) => (
                  <Badge key={d.dependsOnServiceId} tone="accent" className="py-1">
                    {svcName(d.dependsOnServiceId)}
                    {d.kind === 'optional' ? ' (optional)' : ''}
                    <button
                      type="button"
                      aria-label={`Remove dependency on ${svcName(d.dependsOnServiceId)}`}
                      onClick={() => void run(() => depDel.mutateAsync(d.dependsOnServiceId), false)}
                    >
                      <X className="size-3" />
                    </button>
                  </Badge>
                ))
              ) : (
                <span className="text-sm text-muted">Nothing yet.</span>
              )}
            </div>
            <div className="mt-2 flex gap-2">
              <Select value={addDep} onChange={(e) => setAddDep(e.target.value)} aria-label="Add dependency">
                <option value="">Add a dependency…</option>
                {others
                  .filter((s) => !myDeps.some((d) => d.dependsOnServiceId === s.id))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </Select>
              <Button
                variant="secondary"
                disabled={!addDep}
                onClick={() =>
                  void run(async () => {
                    await depAdd.mutateAsync(addDep);
                    setAddDep('');
                  }, false)
                }
              >
                Add
              </Button>
            </div>
          </div>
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

function Tree({
  all,
  parent,
  depth,
  focus,
  onEdit,
  depCount,
  canEdit,
}: {
  all: Service[];
  parent: string | null;
  depth: number;
  focus?: string;
  onEdit: (s: Service) => void;
  depCount: Map<string, number>;
  canEdit: boolean;
}) {
  return (
    <>
      {all
        .filter((s) => s.parentServiceId === parent)
        .map((s) => (
          <div key={s.id}>
            <div
              id={`svc-${s.id}`}
              className={cn(
                'group flex items-center gap-2 border-b border-border/50 py-2 pr-2 text-sm',
                focus === s.id && 'bg-accent/10',
              )}
              style={{ paddingLeft: depth * 22 + 12 }}
            >
              <Badge>{s.kind}</Badge>
              <span className="font-medium">{s.name}</span>
              {s.version ? <span className="text-xs text-muted">{s.version}</span> : null}
              <ExposureBadge exposure={s.exposure} />
              {s.provides.map((r) => (
                <Badge key={r} tone="accent">
                  {SERVICE_PROVIDES_LABELS[r]}
                </Badge>
              ))}
              {s.ports.length ? (
                <Mono className="hidden text-muted sm:inline">{portsText(s.ports)}</Mono>
              ) : null}
              {depCount.get(s.id) ? (
                <span className="text-xs text-muted">· {depCount.get(s.id)} dep(s)</span>
              ) : null}
              <span className="ml-auto flex items-center gap-1">
                {s.webUrl ? (
                  <a
                    href={s.webUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="rounded p-1 text-muted hover:text-accent"
                    aria-label={`Open ${s.name} web UI`}
                  >
                    <ExternalLink className="size-3.5" />
                  </a>
                ) : null}
                {canEdit ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Edit ${s.name}`}
                    onClick={() => onEdit(s)}
                  >
                    <Pencil />
                  </Button>
                ) : null}
              </span>
            </div>
            <Tree
              all={all}
              parent={s.id}
              depth={depth + 1}
              focus={focus}
              onEdit={onEdit}
              depCount={depCount}
              canEdit={canEdit}
            />
          </div>
        ))}
    </>
  );
}

export default function ServicesPage() {
  const app = useApp();
  const siteId = useSiteId();
  const services = useServices(siteId);
  const devices = useDevices(siteId);
  const deps = useServiceDeps(siteId);
  const [url, setUrl] = useUrlState();
  const [editing, setEditing] = useState<Service | undefined>();
  const [q, setQ] = useState('');
  const focus = url.focus ? String(url.focus) : undefined;

  useEffect(() => {
    if (focus && services.data) document.getElementById(`svc-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [focus, services.data]);

  const depCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of deps.data ?? []) m.set(d.serviceId, (m.get(d.serviceId) ?? 0) + 1);
    return m;
  }, [deps.data]);

  const groups = useMemo(() => {
    const needle = q.toLowerCase();
    const all = services.data ?? [];
    // Keep a service if it or any descendant matches, so the tree stays intact.
    const matches = new Set(
      all
        .filter(
          (s) =>
            !needle || [s.name, s.kind, s.version, ...s.tags].some((v) => v?.toLowerCase().includes(needle)),
        )
        .map((s) => s.id),
    );
    const byId = new Map(all.map((s) => [s.id, s]));
    for (const id of [...matches]) {
      let p = byId.get(id)?.parentServiceId;
      while (p && !matches.has(p)) {
        matches.add(p);
        p = byId.get(p)?.parentServiceId;
      }
    }
    const visible = all.filter((s) => matches.has(s.id));
    const hosts = new Map<string, Service[]>();
    for (const s of visible) {
      const top = (() => {
        let cur = s;
        while (cur.parentServiceId && byId.get(cur.parentServiceId)) cur = byId.get(cur.parentServiceId)!;
        return cur;
      })();
      const key = top.hostDeviceId ?? '';
      hosts.set(key, [...(hosts.get(key) ?? []), s]);
    }
    return [...hosts.entries()].map(([deviceId, list]) => ({
      device: devices.data?.find((d) => d.id === deviceId),
      list: list.map((s) =>
        s.parentServiceId && !list.some((x) => x.id === s.parentServiceId)
          ? { ...s, parentServiceId: null }
          : s,
      ),
    }));
  }, [services.data, devices.data, q]);

  return (
    <div>
      <PageHeader
        title="Services"
        icon={Layers}
        description="What runs where: OS, VMs, containers and apps, with their exposure and dependencies. Mark what each one provides (DNS, DHCP …) to see what breaks if it stops in Network › Core Services."
        actions={
          app.can('editor') ? (
            <Button onClick={() => setUrl({ new: 1 }, false)}>
              <Plus /> Add service
            </Button>
          ) : null
        }
      />
      <div className="relative mb-3 w-full sm:w-72">
        <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filter services…"
          className="pl-8"
          aria-label="Filter services"
        />
      </div>
      {services.isLoading ? (
        <Spinner />
      ) : !groups.length ? (
        <EmptyState title="No services">Add the things that run on your devices.</EmptyState>
      ) : (
        <div className="space-y-3">
          {groups.map(({ device, list }) => (
            <Card key={device?.id ?? 'none'}>
              <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-sm">
                {device ? (
                  <>
                    <DeviceIcon type={device.type} />
                    <Link
                      to="/inventory/devices/$deviceId"
                      params={{ deviceId: device.id }}
                      className="font-semibold hover:text-accent"
                    >
                      {device.name}
                    </Link>
                  </>
                ) : (
                  <span className="font-semibold text-muted">No host device</span>
                )}
                <span className="text-xs text-muted">{list.length} service(s)</span>
              </div>
              <Tree
                all={list}
                parent={null}
                depth={0}
                focus={focus}
                onEdit={setEditing}
                depCount={depCount}
                canEdit={app.can('editor')}
              />
            </Card>
          ))}
        </div>
      )}
      <ServiceDialog open={!!url.new} onOpenChange={(v) => setUrl({ new: v ? 1 : undefined }, false)} />
      <ServiceDialog service={editing} open={!!editing} onOpenChange={(v) => !v && setEditing(undefined)} />
    </div>
  );
}
