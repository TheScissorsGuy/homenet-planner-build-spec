/**
 * Power & UPS (§8.4): each UPS with its estimated load and runtime and its outlets, PDUs, wall
 * outlets, critical devices left without battery backup, and the monthly energy cost by device,
 * rack, VLAN and project. Runtime is an estimate from the battery size; live NUT readings come later.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { BatteryCharging, Pencil, Plug, Plus, ShieldAlert, Zap } from 'lucide-react';
import { formatMoney, type OutletView, type PowerSummary, type UpsView } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { OPS_KEYS, useApiMutation, usePower, usePowerSettings } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DeviceIcon, EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';

export default function PowerPage() {
  const siteId = useSiteId();
  const q = usePower(siteId);
  return (
    <div>
      <PageHeader
        title="Power & UPS"
        icon={Zap}
        description="What's plugged in where, how long the UPS holds, which critical gear has no battery behind it, and what it all costs to run."
      />
      <ErrorBox error={q.error} />
      {!q.data ? <Spinner /> : <Power p={q.data} />}
    </div>
  );
}

function Power({ p }: { p: PowerSummary }) {
  const money = (c: number) => formatMoney(c, p.currency);
  const byId = new Map(p.devices.map((d) => [d.id, d]));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Stat label="Typical draw" value={`${p.energy.total.watts} W`} />
        <Stat
          label="Energy / month"
          value={money(p.energy.total.monthlyCents)}
          sub={`at ${money(p.pricePerKwh * 100)}/kWh`}
        />
        <Stat label="Per year" value={money(p.energy.total.monthlyCents * 12)} />
        <Stat label="UPS" value={String(p.upses.length)} sub={`${p.pdus.length} PDU`} />
      </div>
      {p.unprotected.length ? (
        <Card className="border-warn/50" data-testid="unprotected">
          <CardHeader
            title={
              <span className="flex items-center gap-2 text-warn">
                <ShieldAlert className="size-4" /> Critical gear with no battery backup
              </span>
            }
          />
          <ul className="space-y-1 p-3 text-sm">
            {p.unprotected.map((id) => {
              const d = byId.get(id)!;
              return (
                <li key={id} className="flex items-center gap-2">
                  <DeviceIcon type={d.type} className="size-4 text-muted" />
                  <Link
                    to="/inventory/devices/$deviceId"
                    params={{ deviceId: id }}
                    search={{ tab: 'power' }}
                    className="hover:text-accent"
                  >
                    {d.name}
                  </Link>
                  <span className="text-muted">
                    {d.outletLabel ? `on ${d.outletLabel}` : 'not plugged in anywhere recorded'}
                  </span>
                  {d.critical ? <Badge tone="warn">critical</Badge> : null}
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
      {p.upses.map((u) => (
        <UpsCard key={u.deviceId} u={u} p={p} />
      ))}
      {p.pdus.map((d) => (
        <Card key={d.deviceId}>
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <Plug className="size-4" /> {d.name}
                {d.protectedBy ? <Badge tone="ok">on UPS</Badge> : <Badge tone="warn">no UPS</Badge>}
              </span>
            }
            action={<AddOutlets deviceId={d.deviceId} ups={false} />}
          />
          <div className="p-3 text-sm text-muted">
            Load {d.load.idleW}–{d.load.maxW} W{d.maxAmps ? ` · rated ${d.maxAmps} A` : ''}
          </div>
          <OutletTable outlets={d.outlets} p={p} />
        </Card>
      ))}
      <Card>
        <CardHeader title="Wall outlets" />
        {p.wallOutlets.length ? (
          <OutletTable outlets={p.wallOutlets} p={p} />
        ) : (
          <p className="p-3 text-sm text-muted">Place wall outlets on the Floor Planner.</p>
        )}
      </Card>
      <Energy p={p} />
      <Settings />
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-36 rounded-lg border border-border bg-panel px-3 py-2">
      <div className="text-[11px] text-muted uppercase">{label}</div>
      <div className="text-base font-semibold">{value}</div>
      {sub ? <div className="text-[11px] text-muted">{sub}</div> : null}
    </div>
  );
}

function UpsCard({ u, p }: { u: UpsView; p: PowerSummary }) {
  const { can } = useApp();
  const [edit, setEdit] = useState(false);
  const r = u.report;
  const pct = r.loadPct ?? 0;
  return (
    <Card data-testid="ups-card">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <BatteryCharging className="size-4" /> {u.name}
            {r.overloaded ? <Badge tone="danger">overloaded</Badge> : null}
            {r.belowTarget ? <Badge tone="warn">runtime below target</Badge> : null}
          </span>
        }
        action={
          can('editor') ? (
            <span className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => setEdit(true)}>
                <Pencil /> Battery & rating
              </Button>
              <AddOutlets deviceId={u.deviceId} ups />
            </span>
          ) : null
        }
      />
      <div className="grid gap-4 p-3 text-sm sm:grid-cols-3">
        <div>
          <div className="text-[11px] text-muted uppercase">Load on battery</div>
          <div className="text-lg font-semibold" data-testid="ups-load">
            {r.loadIdleW} W{' '}
            <span className="text-sm font-normal text-muted">typical, {r.loadMaxW} W peak</span>
          </div>
          {u.capacity.watts ? (
            <>
              <div className="mt-1 h-2 overflow-hidden rounded bg-panel-2">
                <div
                  className={`h-full ${pct > 100 ? 'bg-danger' : pct > 80 ? 'bg-warn' : 'bg-ok'}`}
                  style={{ width: `${Math.min(pct, 100)}%` }}
                />
              </div>
              <div className="mt-1 text-xs text-muted">
                {pct}% of {u.capacity.watts} W{u.capacity.va ? ` / ${u.capacity.va} VA` : ''}
              </div>
            </>
          ) : (
            <div className="text-xs text-muted">Set the watt rating to see the load %.</div>
          )}
        </div>
        <div>
          <div className="text-[11px] text-muted uppercase">Estimated runtime</div>
          <div className="text-lg font-semibold" data-testid="ups-runtime">
            {r.runtimeIdleMin != null ? `${r.runtimeIdleMin} min` : '—'}
          </div>
          <div className="text-xs text-muted">
            {r.runtimeMaxMin != null ? `${r.runtimeMaxMin} min at peak · ` : ''}
            {u.capacity.batteryWh ? `${u.capacity.batteryWh} Wh battery` : 'battery size unknown'}
            {u.capacity.runtimeTargetMin ? ` · target ${u.capacity.runtimeTargetMin} min` : ''}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-muted uppercase">Everything plugged in</div>
          <div className="text-lg font-semibold">{u.totalLoad.idleW} W</div>
          <div className="text-xs text-muted">surge-only outlets included; they don't run on battery</div>
        </div>
      </div>
      <OutletTable outlets={u.outlets} p={p} />
      {edit ? <UpsDialog u={u} onClose={() => setEdit(false)} /> : null}
    </Card>
  );
}

function OutletTable({ outlets, p }: { outlets: OutletView[]; p: PowerSummary }) {
  const { can } = useApp();
  const plug = useApiMutation(
    ({ id, deviceId }: { id: string; deviceId: string | null }) => api.patch(`/outlets/${id}`, { deviceId }),
    OPS_KEYS,
  );
  const setBattery = useApiMutation(
    ({ id, battery }: { id: string; battery: boolean }) => api.patch(`/outlets/${id}`, { battery }),
    OPS_KEYS,
  );
  const plugged = new Set(outlets.map((o) => o.deviceId).filter(Boolean));
  const draw = new Map(p.devices.map((d) => [d.id, d]));
  if (!outlets.length) return <p className="p-3 text-sm text-muted">No outlets recorded.</p>;
  return (
    <div className="overflow-x-auto border-t border-border">
      <ErrorBox error={plug.error ?? setBattery.error} />
      <Table>
        <thead>
          <tr>
            <Th>Outlet</Th>
            <Th>Plugged in</Th>
            <Th className="text-right">Draw</Th>
            {outlets.some((o) => o.sourceType === 'ups') ? <Th>Battery</Th> : null}
          </tr>
        </thead>
        <tbody>
          {outlets.map((o) => {
            const d = o.deviceId ? draw.get(o.deviceId) : undefined;
            return (
              <tr key={o.id} data-outlet={o.label}>
                <Td className="font-mono text-xs">{o.label}</Td>
                <Td>
                  {can('editor') ? (
                    <Select
                      className="h-7 w-56"
                      value={o.deviceId ?? ''}
                      aria-label={`Device on ${o.label}`}
                      onChange={(e) => plug.mutate({ id: o.id, deviceId: e.target.value || null })}
                    >
                      <option value="">— empty —</option>
                      {p.devices
                        .filter((x) => !x.poeFed && (x.id === o.deviceId || !plugged.has(x.id)))
                        .map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                    </Select>
                  ) : (
                    (o.deviceName ?? '—')
                  )}
                </Td>
                <Td className="text-right text-muted">{d ? `${d.idleW} W` : ''}</Td>
                {o.sourceType === 'ups' ? (
                  <Td>
                    <label className="flex items-center gap-1.5 text-xs">
                      <Checkbox
                        checked={o.battery}
                        disabled={!can('editor')}
                        onChange={(e) => setBattery.mutate({ id: o.id, battery: e.target.checked })}
                      />
                      {o.battery ? 'battery' : 'surge only'}
                    </label>
                  </Td>
                ) : outlets.some((x) => x.sourceType === 'ups') ? (
                  <Td />
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </Table>
    </div>
  );
}

function AddOutlets({ deviceId, ups }: { deviceId: string; ups: boolean }) {
  const siteId = useSiteId();
  const { can } = useApp();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState('4');
  const [surge, setSurge] = useState('0');
  const add = useApiMutation(
    () =>
      api.post('/outlets/batch', {
        siteId,
        sourceDeviceId: deviceId,
        count: Number(count),
        surgeOnly: ups ? Number(surge) : 0,
      }),
    OPS_KEYS,
  );
  if (!can('editor')) return null;
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <Plus /> Outlets
      </Button>
      {open ? (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent
            title="Add outlets"
            footer={
              <Button
                disabled={add.isPending}
                onClick={() => add.mutate(undefined, { onSuccess: () => setOpen(false) })}
              >
                Add
              </Button>
            }
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="How many" htmlFor="outlet-count">
                <Input
                  id="outlet-count"
                  inputMode="numeric"
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                />
              </Field>
              {ups ? (
                <Field
                  label="Of which surge-only"
                  htmlFor="outlet-surge"
                  hint="Added last; they don't run on battery."
                >
                  <Input
                    id="outlet-surge"
                    inputMode="numeric"
                    value={surge}
                    onChange={(e) => setSurge(e.target.value)}
                  />
                </Field>
              ) : null}
            </div>
            <ErrorBox error={add.error} />
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

function UpsDialog({ u, onClose }: { u: UpsView; onClose: () => void }) {
  const c = u.capacity;
  const [va, setVa] = useState(String(c.va ?? ''));
  const [watts, setWatts] = useState(String(c.watts ?? ''));
  const [wh, setWh] = useState(String(c.batteryWh ?? ''));
  const [target, setTarget] = useState(String(c.runtimeTargetMin ?? ''));
  const n = (s: string) => (s.trim() ? Number(s) : null);
  const save = useApiMutation(
    () =>
      api.put(`/ups/${u.deviceId}`, {
        va: n(va),
        watts: n(watts),
        batteryWh: n(wh),
        runtimeTargetMin: n(target),
      }),
    OPS_KEYS,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`${u.name}: battery & rating`}
        description="Overrides the catalog's figures. Runtime is estimated from usable battery energy over the load."
        footer={
          <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
            Save
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="VA rating" htmlFor="ups-va">
            <Input id="ups-va" inputMode="numeric" value={va} onChange={(e) => setVa(e.target.value)} />
          </Field>
          <Field label="Watt rating" htmlFor="ups-w">
            <Input id="ups-w" inputMode="numeric" value={watts} onChange={(e) => setWatts(e.target.value)} />
          </Field>
          <Field label="Battery (Wh)" htmlFor="ups-wh">
            <Input id="ups-wh" inputMode="decimal" value={wh} onChange={(e) => setWh(e.target.value)} />
          </Field>
          <Field label="Runtime target (min)" htmlFor="ups-target">
            <Input
              id="ups-target"
              inputMode="numeric"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
          </Field>
        </div>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}

function Energy({ p }: { p: PowerSummary }) {
  const [url, setUrl] = useUrlState();
  const tab = String(url.by ?? 'device');
  const money = (c: number) => formatMoney(c, p.currency);
  const groups = (rows: PowerSummary['energy']['byRack']) => (
    <Table>
      <thead>
        <tr>
          <Th>Group</Th>
          <Th className="text-right">Typical draw</Th>
          <Th className="text-right">Per month</Th>
          <Th className="text-right">Per year</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((g) => (
          <tr key={g.id ?? g.label}>
            <Td>{g.label}</Td>
            <Td className="text-right">{g.watts} W</Td>
            <Td className="text-right">{money(g.monthlyCents)}</Td>
            <Td className="text-right">{money(g.monthlyCents * 12)}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
  return (
    <Card data-testid="energy">
      <CardHeader title="Energy cost" />
      <div className="p-3">
        <Tabs value={tab} onValueChange={(v) => setUrl({ by: v === 'device' ? undefined : v }, true)}>
          <TabsList className="mb-2">
            <TabsTrigger value="device">By device</TabsTrigger>
            <TabsTrigger value="rack">By rack</TabsTrigger>
            <TabsTrigger value="vlan">By VLAN</TabsTrigger>
            <TabsTrigger value="project">By project</TabsTrigger>
          </TabsList>
          <TabsContent value="device">
            <Table>
              <thead>
                <tr>
                  <Th>Device</Th>
                  <Th>Fed from</Th>
                  <Th className="text-right">Typical</Th>
                  <Th className="text-right">kWh / month</Th>
                  <Th className="text-right">Per month</Th>
                </tr>
              </thead>
              <tbody>
                {[...p.devices]
                  .filter((d) => d.idleW > 0)
                  .sort((a, b) => b.idleW - a.idleW)
                  .map((d) => (
                    <tr key={d.id}>
                      <Td>
                        <Link
                          to="/inventory/devices/$deviceId"
                          params={{ deviceId: d.id }}
                          className="hover:text-accent"
                        >
                          {d.name}
                        </Link>
                      </Td>
                      <Td className="text-muted">{d.poeFed ? 'PoE' : (d.outletLabel ?? '—')}</Td>
                      <Td className="text-right">{d.idleW} W</Td>
                      <Td className="text-right">{d.monthlyKwh}</Td>
                      <Td className="text-right">{money(d.monthlyCents)}</Td>
                    </tr>
                  ))}
              </tbody>
            </Table>
          </TabsContent>
          <TabsContent value="rack">{groups(p.energy.byRack)}</TabsContent>
          <TabsContent value="vlan">{groups(p.energy.byVlan)}</TabsContent>
          <TabsContent value="project">
            {p.energy.byProject.length ? (
              groups(p.energy.byProject)
            ) : (
              <EmptyState title="No project gear with known power draw" />
            )}
            <p className="mt-2 text-xs text-muted">
              Installed devices plus units still to install (catalog idle draw).
            </p>
          </TabsContent>
        </Tabs>
        <p className="mt-2 text-xs text-muted">
          Typical (idle) draw running all month (730 h). PoE devices count once, on their own row; their
          switch's row shows only its own draw. Base price is set in Settings → Display.
        </p>
      </div>
    </Card>
  );
}

function Settings() {
  const { can } = useApp();
  const q = usePowerSettings();
  const save = useApiMutation(
    (patch: object) => api.put('/settings/power', patch),
    [...OPS_KEYS, ['ops', 'power-settings']],
  );
  if (!q.data || !can('owner')) return null;
  const s = q.data;
  return (
    <Card>
      <CardHeader title="Tariff and reminders" />
      <div className="grid gap-3 p-3 sm:grid-cols-3 lg:grid-cols-6" key={JSON.stringify(s)}>
        <label className="flex items-center gap-2 text-sm sm:col-span-3 lg:col-span-6">
          <Checkbox
            checked={s.tou.enabled}
            onChange={(e) => save.mutate({ tou: { enabled: e.target.checked } })}
            aria-label="Time-of-use tariff"
          />
          Time-of-use tariff (a peak window at a higher price)
        </label>
        <Num
          label="Peak price / kWh"
          value={s.tou.peakPricePerKwh}
          disabled={!s.tou.enabled}
          onSave={(v) => save.mutate({ tou: { peakPricePerKwh: v } })}
        />
        <Num
          label="Peak from (hour)"
          value={s.tou.peakStartHour}
          disabled={!s.tou.enabled}
          onSave={(v) => save.mutate({ tou: { peakStartHour: v } })}
        />
        <Num
          label="Peak until (hour)"
          value={s.tou.peakEndHour}
          disabled={!s.tou.enabled}
          onSave={(v) => save.mutate({ tou: { peakEndHour: v } })}
        />
        <Num
          label="Default runtime target (min)"
          value={s.runtimeTargetMin}
          onSave={(v) => save.mutate({ runtimeTargetMin: v })}
        />
        <Num
          label="Lifecycle reminders (days ahead)"
          value={s.reminderDays}
          onSave={(v) => save.mutate({ reminderDays: v })}
        />
      </div>
      <div className="px-3 pb-3">
        <ErrorBox error={save.error} />
      </div>
    </Card>
  );
}

function Num({
  label,
  value,
  onSave,
  disabled,
}: {
  label: string;
  value: number;
  onSave: (v: number) => void;
  disabled?: boolean;
}) {
  const id = `ps-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <Field label={label} htmlFor={id}>
      <Input
        id={id}
        inputMode="decimal"
        defaultValue={String(value)}
        disabled={disabled}
        onBlur={(e) => {
          const v = Number(e.target.value);
          if (e.target.value.trim() && Number.isFinite(v) && v !== value) onSave(v);
        }}
      />
    </Field>
  );
}
