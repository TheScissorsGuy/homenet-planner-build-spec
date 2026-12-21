/**
 * New devices: a short checklist for each device that turned up from discovery or an integration
 * (or was opened by hand). Each answer becomes a plan change that is shown first and applied only
 * when ticked, each as its own audited change, like integration proposals.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle, ClipboardCheck, X } from 'lucide-react';
import {
  ADDRESS_CHOICE_LABELS,
  ADDRESS_CHOICES,
  CLOUD_CHOICE_LABELS,
  CLOUD_CHOICES,
  DEVICE_TYPE_LABELS,
  type DeviceType,
  type OnboardingAnswers,
  type OnboardingChange,
  type OnboardingView,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';

/** Under 'device' so device, address and IoT changes refresh it (see live.ts). */
const listKey = (siteId: string) => ['device', 'onboarding', 'list', siteId];
const viewKey = (id: string) => ['device', 'onboarding', id];
const KEYS = [['device'], ['devices'], ['security'], ['ipam']];

const typeLabel = (t: string) => DEVICE_TYPE_LABELS[t as DeviceType] ?? t;

export default function NewDevicesPage() {
  const siteId = useSiteId();
  const [url, setUrl] = useUrlState();
  const list = useQuery({
    queryKey: listKey(siteId),
    queryFn: () => api.get<OnboardingView[]>('/onboarding', { siteId }),
    enabled: !!siteId,
  });
  const picked = url.device ? String(url.device) : (list.data?.[0]?.deviceId ?? null);

  return (
    <div>
      <PageHeader
        title="New devices"
        icon={ClipboardCheck}
        description="A short checklist for each device that turns up from discovery or an integration: which VLAN, a fixed address or not, cloud or local, default password, firmware. Each answer becomes a plan change you check before it's applied."
      />
      <ErrorBox error={list.error} />
      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <div className="space-y-2" data-testid="onboarding-list">
          {!list.data ? (
            <Spinner />
          ) : !list.data.length && !url.device ? (
            <EmptyState title="Nothing waiting" icon={ClipboardCheck}>
              Devices approved from discovery or created by an integration show up here. You can also open a
              checklist from a device's action menu.
            </EmptyState>
          ) : (
            list.data.map((v) => {
              const done = v.steps.filter((s) => s.done).length;
              return (
                <button
                  key={v.deviceId}
                  type="button"
                  onClick={() => setUrl({ device: v.deviceId })}
                  className={`w-full rounded-md border px-3 py-2 text-left text-sm ${
                    picked === v.deviceId ? 'border-accent bg-accent/10' : 'border-border hover:bg-panel-2'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{v.name}</span>
                    <Badge tone={done ? 'info' : 'neutral'}>
                      {done} of {v.steps.length}
                    </Badge>
                  </div>
                  <div className="text-xs text-muted">
                    {typeLabel(v.type)}
                    {v.onboarding?.label ? ` · from ${v.onboarding.label}` : ''}
                  </div>
                </button>
              );
            })
          )}
        </div>
        {picked ? <Checklist key={picked} deviceId={picked} /> : null}
      </div>
    </div>
  );
}

function Checklist({ deviceId }: { deviceId: string }) {
  const { can } = useApp();
  const [, setUrl] = useUrlState();
  const q = useQuery({
    queryKey: viewKey(deviceId),
    queryFn: () => api.get<OnboardingView>(`/devices/${deviceId}/onboarding`),
  });
  const [a, setA] = useState<OnboardingAnswers | null>(null);
  useEffect(() => {
    if (q.data && !a) setA(q.data.suggested);
  }, [q.data, a]);

  const [preview, setPreview] = useState<OnboardingChange[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<{ skipped: Array<{ title: string; reason: string }> } | null>(null);

  // Preview whenever the answers change (debounced a little while typing).
  const body = useMemo(() => (a ? JSON.stringify(a) : null), [a]);
  const [previewError, setPreviewError] = useState<unknown>(null);
  useEffect(() => {
    if (!body) return;
    const t = setTimeout(() => {
      api
        .post<OnboardingChange[]>(`/devices/${deviceId}/onboarding/preview`, { answers: JSON.parse(body) })
        .then((cs) => {
          setPreviewError(null);
          setPreview(cs);
          setPicked(new Set(cs.filter((c) => !c.error).map((c) => c.id)));
        })
        .catch(setPreviewError);
    }, 250);
    return () => clearTimeout(t);
  }, [body, deviceId, q.dataUpdatedAt]);

  const apply = useApiMutation(
    () =>
      api.post<{ skipped: Array<{ title: string; reason: string }> }>(
        `/devices/${deviceId}/onboarding/apply`,
        {
          answers: a,
          changeIds: [...picked],
        },
      ),
    [...KEYS, viewKey(deviceId)],
  );
  const start = useApiMutation(() => api.post(`/devices/${deviceId}/onboarding/start`), [['device']]);
  const dismiss = useApiMutation(() => api.post(`/devices/${deviceId}/onboarding/dismiss`), [['device']]);

  if (!q.data || !a) return <Spinner />;
  const v = q.data;
  const has = (step: string) => v.steps.some((s) => s.step === step);
  const set = (patch: Partial<OnboardingAnswers>) => setA({ ...a, ...patch });
  const editor = can('editor');

  return (
    <Card data-testid="onboarding-checklist">
      <CardHeader
        title={
          <span>
            <Link to="/inventory/devices/$deviceId" params={{ deviceId }} className="hover:underline">
              {v.name}
            </Link>{' '}
            <span className="text-sm font-normal text-muted">{typeLabel(v.type)}</span>
          </span>
        }
        action={
          editor ? (
            v.onboarding ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => dismiss.mutate(undefined, { onSuccess: () => setUrl({ device: undefined }) })}
              >
                <X /> Close checklist
              </Button>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => start.mutate(undefined)}>
                Open checklist
              </Button>
            )
          ) : null
        }
      />
      <div className="grid gap-6 p-4 xl:grid-cols-2">
        <div className="space-y-4">
          <ol className="space-y-1 text-sm">
            {v.steps.map((s) => (
              <li key={s.step} className="flex items-center gap-2">
                {s.done ? (
                  <CheckCircle2 className="size-4 text-ok" />
                ) : (
                  <Circle className="size-4 text-muted" />
                )}
                <span className="font-medium">{s.label}</span>
                <span className="text-muted">· now: {s.now}</span>
              </li>
            ))}
          </ol>
          {has('vlan') ? (
            <Field label="Which VLAN" htmlFor="ob-vlan">
              <Select
                id="ob-vlan"
                value={a.vlanId ?? ''}
                onChange={(e) => set({ vlanId: e.target.value || null })}
              >
                <option value="">Leave as it is</option>
                {v.vlans.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} (VLAN {x.vid}){x.cidr ? ` · ${x.cidr}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {has('address') ? (
            <Field label="A fixed address?" htmlFor="ob-address">
              <Select
                id="ob-address"
                value={a.address ?? ''}
                onChange={(e) => set({ address: (e.target.value || null) as OnboardingAnswers['address'] })}
              >
                <option value="">Not decided</option>
                {ADDRESS_CHOICES.map((c) => (
                  <option key={c} value={c}>
                    {ADDRESS_CHOICE_LABELS[c]}
                  </option>
                ))}
              </Select>
              {a.address && a.address !== 'dhcp' ? (
                <Input
                  id="ob-ip"
                  className="mt-2"
                  aria-label="Fixed address"
                  placeholder="Next free address"
                  value={a.ip ?? ''}
                  onChange={(e) => set({ ip: e.target.value || null })}
                />
              ) : null}
            </Field>
          ) : null}
          {has('cloud') ? (
            <Field label="Cloud or local" htmlFor="ob-cloud">
              <Select
                id="ob-cloud"
                value={a.cloud ?? ''}
                onChange={(e) => set({ cloud: (e.target.value || null) as OnboardingAnswers['cloud'] })}
              >
                <option value="">Not sure yet</option>
                {CLOUD_CHOICES.map((c) => (
                  <option key={c} value={c}>
                    {CLOUD_CHOICE_LABELS[c]}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {has('password') ? (
            <Field label="Default password" htmlFor="ob-password">
              <Select
                id="ob-password"
                value={a.passwordChanged == null ? '' : a.passwordChanged ? 'yes' : 'no'}
                onChange={(e) =>
                  set({ passwordChanged: e.target.value === '' ? null : e.target.value === 'yes' })
                }
              >
                <option value="">Not checked</option>
                <option value="yes">Changed to a unique password</option>
                <option value="no">Not changed yet</option>
              </Select>
              <Input
                id="ob-cred"
                className="mt-2"
                aria-label="Login kept in"
                placeholder="Where the login is kept, e.g. Vaultwarden: camera admin (never the password)"
                value={a.credentialRef ?? ''}
                onChange={(e) => set({ credentialRef: e.target.value || null })}
              />
            </Field>
          ) : null}
          {has('firmware') ? (
            <Field label="Firmware" htmlFor="ob-fw">
              <div className="flex gap-2">
                <Input
                  id="ob-fw"
                  aria-label="Installed firmware"
                  placeholder="Installed"
                  value={a.firmwareCurrent ?? ''}
                  onChange={(e) => set({ firmwareCurrent: e.target.value || null })}
                />
                <Input
                  aria-label="Newest firmware"
                  placeholder="Newest on offer"
                  value={a.firmwareLatest ?? ''}
                  onChange={(e) => set({ firmwareLatest: e.target.value || null })}
                />
              </div>
            </Field>
          ) : null}
        </div>

        <div className="space-y-3" data-testid="onboarding-changes">
          <h3 className="font-semibold">Plan changes</h3>
          <ErrorBox error={previewError ?? apply.error} />
          {!preview ? (
            <Spinner />
          ) : !preview.length ? (
            <p className="text-sm text-muted">Answer a question to see what would change.</p>
          ) : (
            preview.map((c) => (
              <label key={c.id} className="flex gap-2 rounded-md border border-border p-2 text-sm">
                <Checkbox
                  aria-label={c.title}
                  disabled={!!c.error || !editor}
                  checked={picked.has(c.id)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(c.id);
                    else next.delete(c.id);
                    setPicked(next);
                  }}
                />
                <span>
                  <span className="font-medium">{c.title}</span>
                  {c.error ? <span className="block text-danger">{c.error}</span> : null}
                  {c.details.map((d) => (
                    <span key={d} className="block text-muted">
                      {d}
                    </span>
                  ))}
                  {!c.error && !c.details.length ? (
                    <span className="block text-muted">The plan already says so: this ticks the step.</span>
                  ) : null}
                </span>
              </label>
            ))
          )}
          {result?.skipped.length ? (
            <div role="status" className="text-sm text-warn">
              {result.skipped.map((s) => (
                <div key={s.title}>
                  Skipped “{s.title}”: {s.reason}
                </div>
              ))}
            </div>
          ) : null}
          {editor ? (
            <Button
              disabled={!picked.size || apply.isPending}
              onClick={() =>
                apply.mutate(undefined, {
                  onSuccess: async (r) => {
                    setResult(r);
                    const fresh = await q.refetch();
                    setA(fresh.data?.suggested ?? null);
                  },
                })
              }
            >
              Apply {picked.size} change{picked.size === 1 ? '' : 's'}
            </Button>
          ) : (
            <p className="text-sm text-muted">Editors can apply these.</p>
          )}
        </div>
      </div>
    </Card>
  );
}
