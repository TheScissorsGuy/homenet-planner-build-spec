/**
 * Guided first plan: a few questions about the home, answered on the left, and the starter network
 * they lead to on the right: VLANs, access points and where they go, a parts list with typical
 * prices and the budget. "Create this plan" adds the VLANs and subnets and puts the parts in a
 * Part Picker build.
 */
import { useDeferredValue, useEffect, useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Sparkles, Wand2 } from 'lucide-react';
import { DEFAULT_FIRST_PLAN, formatMoney, type FirstPlan, type FirstPlanAnswers } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';

const SQFT_PER_M2 = 10.7639;

type ApplyResult = { createdVlans: number; createdCells: number; buildId: string | null; skipped: string[] };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <legend className="col-span-full mb-1 text-sm font-semibold">{title}</legend>
      {children}
    </fieldset>
  );
}

function Toggle({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label htmlFor={id} className="flex items-center gap-2 text-sm">
      <Checkbox id={id} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export default function FirstPlanPage() {
  const siteId = useSiteId();
  const { units, can } = useApp();
  const qc = useQueryClient();
  const saved = useQuery({
    queryKey: ['first-plan-answers', siteId],
    queryFn: () => api.get<{ answers: FirstPlanAnswers | null }>('/first-plan/answers', { siteId }),
    enabled: !!siteId,
  });
  const [a, setA] = useState<FirstPlanAnswers>(DEFAULT_FIRST_PLAN);
  useEffect(() => {
    if (saved.data?.answers) setA(saved.data.answers);
  }, [saved.data]);
  const set = <K extends keyof FirstPlanAnswers>(k: K, v: FirstPlanAnswers[K]) =>
    setA((x) => ({ ...x, [k]: v }));

  const answers = useDeferredValue(a);
  const preview = useQuery({
    queryKey: ['first-plan', siteId, units, answers],
    queryFn: () => api.post<FirstPlan>('/first-plan/preview', { siteId, units, answers }),
    enabled: !!siteId,
    placeholderData: keepPreviousData,
  });

  const [withVlans, setWithVlans] = useState(true);
  const [withBuild, setWithBuild] = useState(true);
  const apply = useMutation({
    mutationFn: () =>
      api.post<ApplyResult>('/first-plan/apply', {
        siteId,
        units,
        answers: a,
        vlans: withVlans,
        build: withBuild,
      }),
    onSuccess: () => qc.invalidateQueries(),
  });

  const imperial = units === 'imperial';
  const area = imperial ? Math.round(a.areaPerFloorM2 * SQFT_PER_M2) : Math.round(a.areaPerFloorM2);
  const int = (v: string, min = 0) => Math.max(min, Math.round(Number(v) || 0));
  const plan = preview.data;

  return (
    <div>
      <PageHeader
        icon={Wand2}
        title="Guided First Plan"
        description="Answer a few questions about your home and how you use it. You'll get a starter network: which VLANs to make, how many access points and where, and a parts list with typical prices. Nothing changes until you create the plan."
      />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <Card className="space-y-6 p-4" aria-label="Questions">
          <Section title="Your home">
            <Field label="Floors" htmlFor="fp-floors">
              <Input
                id="fp-floors"
                type="number"
                min={1}
                max={6}
                value={a.floors}
                onChange={(e) => set('floors', Math.min(6, int(e.target.value, 1)))}
              />
            </Field>
            <Field label={`Area per floor (${imperial ? 'ft²' : 'm²'})`} htmlFor="fp-area">
              <Input
                id="fp-area"
                type="number"
                min={1}
                value={area}
                onChange={(e) => {
                  const v = Math.max(1, Number(e.target.value) || 0);
                  set('areaPerFloorM2', Math.max(10, imperial ? v / SQFT_PER_M2 : v));
                }}
              />
            </Field>
            <Field label="Walls" htmlFor="fp-walls" className="col-span-full">
              <Select
                id="fp-walls"
                value={a.walls}
                onChange={(e) => set('walls', e.target.value as FirstPlanAnswers['walls'])}
              >
                <option value="open">Mostly open plan</option>
                <option value="drywall">Drywall (most US homes)</option>
                <option value="brick">Brick, block or concrete</option>
              </Select>
            </Field>
          </Section>

          <Section title="Internet">
            <Field label="Connection" htmlFor="fp-conn">
              <Select
                id="fp-conn"
                value={a.connection}
                onChange={(e) => set('connection', e.target.value as FirstPlanAnswers['connection'])}
              >
                <option value="cable">Cable</option>
                <option value="fiber">Fiber</option>
                <option value="dsl">DSL</option>
                <option value="fixed_wireless">5G / fixed wireless</option>
                <option value="other">Other</option>
              </Select>
            </Field>
            <Field label="Download speed (Mbps)" htmlFor="fp-down">
              <Input
                id="fp-down"
                type="number"
                min={1}
                value={a.downMbps}
                onChange={(e) => set('downMbps', int(e.target.value, 1))}
              />
            </Field>
          </Section>

          <Section title="People and devices">
            <Field label="People at home" htmlFor="fp-people">
              <Input
                id="fp-people"
                type="number"
                min={1}
                value={a.people}
                onChange={(e) => set('people', int(e.target.value, 1))}
              />
            </Field>
            <Field label="Wired devices" hint="Desktops, TVs, consoles, printers" htmlFor="fp-wired">
              <Input
                id="fp-wired"
                type="number"
                min={0}
                value={a.wiredDevices}
                onChange={(e) => set('wiredDevices', int(e.target.value))}
              />
            </Field>
            <Toggle
              id="fp-wfh"
              label="Someone works from home"
              checked={a.workFromHome}
              onChange={(v) => set('workFromHome', v)}
            />
            <Toggle
              id="fp-guests"
              label="Guest Wi-Fi"
              checked={a.guests}
              onChange={(v) => set('guests', v)}
            />
          </Section>

          <Section title="Smart home and cameras">
            <Field label="Smart devices" htmlFor="fp-smart">
              <Select
                id="fp-smart"
                value={a.smartHome}
                onChange={(e) => set('smartHome', e.target.value as FirstPlanAnswers['smartHome'])}
              >
                <option value="none">None</option>
                <option value="some">A few</option>
                <option value="lots">Lots</option>
              </Select>
            </Field>
            <Field label="Cameras" htmlFor="fp-cams">
              <Input
                id="fp-cams"
                type="number"
                min={0}
                value={a.cameras}
                onChange={(e) => set('cameras', Math.min(32, int(e.target.value)))}
              />
            </Field>
            <Toggle
              id="fp-local"
              label="Some devices must stay off the internet"
              checked={a.localOnly}
              onChange={(v) => set('localOnly', v)}
            />
            <Toggle
              id="fp-doorbell"
              label="Video doorbell"
              checked={a.doorbell}
              onChange={(v) => set('doorbell', v)}
            />
            <div className="col-span-full flex flex-wrap gap-4">
              {(['zigbee', 'zwave', 'thread'] as const).map((r) => (
                <Toggle
                  key={r}
                  id={`fp-radio-${r}`}
                  label={r === 'zwave' ? 'Z-Wave' : r === 'zigbee' ? 'Zigbee' : 'Thread / Matter'}
                  checked={a.radios.includes(r)}
                  onChange={(v) => set('radios', v ? [...a.radios, r] : a.radios.filter((x) => x !== r))}
                />
              ))}
            </div>
          </Section>

          <Section title="Extras and budget">
            <Field label="Self-hosting" htmlFor="fp-self">
              <Select
                id="fp-self"
                value={a.selfHost}
                onChange={(e) => set('selfHost', e.target.value as FirstPlanAnswers['selfHost'])}
              >
                <option value="none">None</option>
                <option value="nas">A NAS for files and backups</option>
                <option value="homelab">NAS plus a small server</option>
              </Select>
            </Field>
            <Field label="Quality" htmlFor="fp-tier">
              <Select
                id="fp-tier"
                value={a.tier}
                onChange={(e) => set('tier', e.target.value as FirstPlanAnswers['tier'])}
              >
                <option value="budget">Budget</option>
                <option value="balanced">Balanced</option>
                <option value="performance">Performance (Wi-Fi 7, 2.5G+)</option>
              </Select>
            </Field>
            <Toggle
              id="fp-ups"
              label="Battery backup (UPS)"
              checked={a.ups}
              onChange={(v) => set('ups', v)}
            />
            {a.ups ? (
              <Field label="Runtime (min)" htmlFor="fp-runtime">
                <Input
                  id="fp-runtime"
                  type="number"
                  min={5}
                  value={a.upsRuntimeMin}
                  onChange={(e) => set('upsRuntimeMin', Math.min(120, int(e.target.value, 5)))}
                />
              </Field>
            ) : (
              <span />
            )}
            <Field
              label="Budget (USD)"
              hint="Leave empty for no target"
              htmlFor="fp-budget"
              className="col-span-full"
            >
              <Input
                id="fp-budget"
                type="number"
                min={0}
                value={a.budgetCents == null ? '' : Math.round(a.budgetCents / 100)}
                onChange={(e) => set('budgetCents', e.target.value === '' ? null : int(e.target.value) * 100)}
              />
            </Field>
          </Section>
        </Card>

        <div className="space-y-5" data-testid="first-plan">
          {preview.error ? <ErrorBox error={preview.error} /> : null}
          {!plan ? <Spinner /> : null}
          {plan ? (
            <>
              <Card>
                <CardHeader title="Networks (VLANs)" />
                <Table>
                  <thead>
                    <tr>
                      <Th>VLAN</Th>
                      <Th>Addresses</Th>
                      <Th>Internet</Th>
                      <Th>Why</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.vlans.map((v) => (
                      <tr key={v.vid}>
                        <Td className="whitespace-nowrap">
                          <span
                            className="mr-2 inline-block size-2.5 rounded-full"
                            style={{ background: v.color }}
                          />
                          {v.vid} {v.name} {v.exists ? <Badge>exists</Badge> : null}
                        </Td>
                        <Td>
                          <Mono>{v.cidr}</Mono>
                        </Td>
                        <Td>{v.internet === 'allow' ? 'Yes' : v.internet === 'deny' ? 'No' : 'Limited'}</Td>
                        <Td className="text-xs text-muted">{v.why}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </Card>

              <Card>
                <CardHeader
                  title={`Wi-Fi: ${plan.sizing.apCount} access point${plan.sizing.apCount === 1 ? '' : 's'}`}
                />
                <div className="space-y-2 p-4 text-sm">
                  {plan.aps.map((f) => (
                    <div key={f.floor}>
                      <span className="font-medium">{f.floor}:</span> {f.count} AP{f.count === 1 ? '' : 's'}
                      {f.spots.length
                        ? ` — ${f.spots.map((s) => s.roomName ?? 'on the plan').join(', ')}`
                        : ''}
                    </div>
                  ))}
                  <p className="text-xs text-muted">{plan.aps[0]?.advice}</p>
                  {!plan.aps.some((f) => f.spots.length) ? (
                    <p className="text-xs text-muted">
                      Draw your rooms in the{' '}
                      <Link to="/build/floor-planner" className="underline">
                        Floor Planner
                      </Link>{' '}
                      to get suggested spots.
                    </p>
                  ) : null}
                </div>
              </Card>

              <Card>
                <CardHeader
                  title="Parts"
                  action={
                    <span className="text-sm font-semibold" data-testid="first-plan-total">
                      {formatMoney(plan.totalCents)}
                    </span>
                  }
                />
                <Table>
                  <thead>
                    <tr>
                      <Th>Part</Th>
                      <Th className="text-right">Qty</Th>
                      <Th className="text-right">Typical price</Th>
                      <Th>Why</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.parts.map((p) => (
                      <tr key={`${p.key}-${p.vid}`}>
                        <Td>
                          {p.label} {p.optional ? <Badge>optional</Badge> : null}
                          {!p.inCatalog ? <Badge tone="warn">not in catalog</Badge> : null}
                        </Td>
                        <Td className="text-right">{p.qty}</Td>
                        <Td className="text-right whitespace-nowrap">
                          {p.unitCents == null ? '—' : formatMoney(p.totalCents)}
                        </Td>
                        <Td className="text-xs text-muted">{p.why}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
                {plan.budget ? (
                  <div
                    className="space-y-1 border-t border-border p-4 text-sm"
                    data-testid="first-plan-budget"
                  >
                    {plan.budget.diffCents >= 0 ? (
                      <Badge tone="ok">{formatMoney(plan.budget.diffCents)} under your budget</Badge>
                    ) : (
                      <Badge tone="warn">{formatMoney(-plan.budget.diffCents)} over your budget</Badge>
                    )}
                    <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
                      {plan.budget.cuts.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <p className="border-t border-border px-4 py-2 text-[11px] text-muted">
                  Typical prices from the built-in catalog, not live quotes. Check current prices before
                  buying.
                </p>
              </Card>

              <Card>
                <CardHeader title="How it was worked out" />
                <ul className="list-disc space-y-1 p-4 pl-8 text-xs text-muted">
                  {plan.reasoning.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </Card>

              <Card className="space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-4">
                  <Toggle
                    id="fp-apply-vlans"
                    label="Add the VLANs, subnets and firewall rules"
                    checked={withVlans}
                    onChange={setWithVlans}
                  />
                  <Toggle
                    id="fp-apply-build"
                    label="Put the parts in a Part Picker build"
                    checked={withBuild}
                    onChange={setWithBuild}
                  />
                </div>
                <Button
                  onClick={() => apply.mutate()}
                  disabled={!can('editor') || apply.isPending || (!withVlans && !withBuild)}
                  title={can('editor') ? undefined : 'Needs Editor'}
                >
                  <Sparkles /> {apply.isPending ? 'Creating…' : 'Create this plan'}
                </Button>
                {apply.error ? <ErrorBox error={apply.error} /> : null}
                {apply.data ? (
                  <p className="text-sm" role="status">
                    Added {apply.data.createdVlans} VLAN{apply.data.createdVlans === 1 ? '' : 's'} and{' '}
                    {apply.data.createdCells} firewall rule{apply.data.createdCells === 1 ? '' : 's'}.
                    {apply.data.buildId ? (
                      <>
                        {' '}
                        <Link
                          to="/build/part-picker"
                          search={{ build: apply.data.buildId }}
                          className="underline"
                        >
                          Open the build
                        </Link>
                      </>
                    ) : null}
                    {apply.data.skipped.length
                      ? ` Not in the catalog, so left out: ${apply.data.skipped.join(', ')}.`
                      : ''}
                  </p>
                ) : null}
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
                  {plan.nextSteps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </Card>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
