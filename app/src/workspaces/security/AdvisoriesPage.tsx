/**
 * Security › Advisories. Which devices a known vulnerability hits, from advisories the owner
 * imports (CISA's KEV catalog as JSON, or a vendor CSV) or, once turned on, a daily KEV download.
 * "Affected" means the installed version is in the advisory's range; "check" means the product
 * matches but the version can't be told. Each can be dismissed per device, with a reason.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, ShieldAlert, Trash2, Undo2, Upload } from 'lucide-react';
import {
  ADVISORY_CSV_TEMPLATE,
  ADVISORY_SOURCE_LABELS,
  ADVISORY_STATUS_LABELS,
  DISMISS_REASONS,
  DISMISS_REASON_LABELS,
  type Advisory,
  type AdvisoryMatch,
  type AdvisorySettings,
  type AdvisorySource,
  type DismissReason,
} from '@homenet/shared';
import { api, saveBlob } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { SECURITY_KEYS, useApiMutation } from '@/lib/queries';
import { toast } from '@/lib/toast';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';
import { InternalLink } from '@/components/common/Markdown';

type Row = AdvisoryMatch & { advisory: Advisory; deviceName: string };
interface View {
  rows: Row[];
  counts: { affected: number; check: number; dismissed: number; exploited: number; devices: number };
  sources: Array<{ source: AdvisorySource; count: number; updatedAt: string | null }>;
  settings: AdvisorySettings;
  status: { kevFetchedAt: string | null; kevCatalogVersion: string | null; kevError: string | null };
}
interface ImportResult {
  format: 'kev' | 'csv';
  added: number;
  updated: number;
  removed: number;
  errors: Array<{ line: number; message: string }>;
}

const KEYS = [...SECURITY_KEYS, ['advisories']];
const STATUS_TONE = { affected: 'danger', check: 'warn', dismissed: 'neutral' } as const;
const SEVERITY_TONE = {
  critical: 'danger',
  high: 'danger',
  medium: 'warn',
  low: 'info',
  unknown: 'neutral',
} as const;

export function useAdvisories(siteId: string, deviceId?: string) {
  return useQuery({
    queryKey: ['security', 'advisories', siteId, deviceId ?? null],
    queryFn: () =>
      api.get<View>(`/security/advisories?siteId=${siteId}${deviceId ? `&deviceId=${deviceId}` : ''}`),
    enabled: !!siteId,
  });
}

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : '—';

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-lg border border-border bg-panel p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${tone ?? ''}`}>{value}</div>
    </div>
  );
}

function DismissDialog({ row, onClose }: { row: Row; onClose: () => void }) {
  const siteId = useSiteId();
  const [reason, setReason] = useState<DismissReason>('not_affected');
  const [note, setNote] = useState('');
  const save = useApiMutation(
    () =>
      api.post('/security/advisories/dismissals', {
        siteId,
        advisoryId: row.advisoryId,
        deviceId: row.deviceId,
        reason,
        note: note || null,
      }),
    KEYS,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Dismiss ${row.advisory.ref} on ${row.deviceName}`}>
        <div className="space-y-3" data-testid="dismiss-dialog">
          <fieldset className="space-y-1.5">
            <legend className="mb-1 text-sm font-medium">Why</legend>
            {DISMISS_REASONS.map((r) => (
              <label key={r} className="flex items-center gap-2 text-sm">
                <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} />
                {DISMISS_REASON_LABELS[r]}
              </label>
            ))}
          </fieldset>
          <Field label="Note" hint="What you checked, or why the risk is acceptable.">
            <Textarea
              aria-label="Note"
              rows={2}
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <ErrorBox error={save.error} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
              Dismiss
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The matches table; also used on a device's Security tab (with `compact`). */
export function AdvisoryTable({ rows, compact = false }: { rows: Row[]; compact?: boolean }) {
  const app = useApp();
  const canEdit = app.can('editor');
  const [dismissing, setDismissing] = useState<Row | null>(null);
  const undo = useApiMutation((id: string) => api.del(`/security/advisories/dismissals/${id}`), KEYS);
  return (
    <>
      <ErrorBox error={undo.error} />
      <Table data-testid="advisory-rows">
        <thead>
          <tr>
            {compact ? null : <Th>Device</Th>}
            <Th>Advisory</Th>
            <Th>Status</Th>
            <Th>Why</Th>
            <Th>What to do</Th>
            {canEdit ? <Th /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const a = r.advisory;
            return (
              <tr
                key={`${r.advisoryId}:${r.deviceId}`}
                data-advisory={a.ref}
                data-device={r.deviceName}
                className={r.status === 'dismissed' ? 'opacity-60' : undefined}
              >
                {compact ? null : (
                  <Td className="font-medium whitespace-nowrap">
                    <InternalLink href={`/inventory/devices/${r.deviceId}?tab=security`}>
                      {r.deviceName}
                    </InternalLink>
                  </Td>
                )}
                <Td className="max-w-sm">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {a.url ? (
                      <a
                        className="font-mono text-xs text-accent hover:underline"
                        href={a.url}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {a.ref}
                      </a>
                    ) : (
                      <span className="font-mono text-xs">{a.ref}</span>
                    )}
                    {a.severity !== 'unknown' ? (
                      <Badge tone={SEVERITY_TONE[a.severity]}>{a.severity}</Badge>
                    ) : null}
                    {a.exploited ? <Badge tone="danger">exploited</Badge> : null}
                    {a.ransomware ? <Badge tone="danger">ransomware</Badge> : null}
                  </div>
                  <div className="mt-1 text-sm">{a.title}</div>
                  <div className="text-xs text-muted">
                    {a.vendor} {a.product} · {ADVISORY_SOURCE_LABELS[a.source]}
                    {a.published ? ` · ${fmtDate(a.published)}` : ''}
                  </div>
                </Td>
                <Td className="whitespace-nowrap">
                  <Badge tone={STATUS_TONE[r.status]}>{ADVISORY_STATUS_LABELS[r.status]}</Badge>
                </Td>
                <Td className="max-w-xs text-xs">
                  {r.dismissal ? (
                    <>
                      <div>{DISMISS_REASON_LABELS[r.dismissal.reason]}</div>
                      {r.dismissal.note ? <div className="text-muted">{r.dismissal.note}</div> : null}
                    </>
                  ) : (
                    r.why
                  )}
                </Td>
                <Td className="max-w-xs text-xs">
                  {a.fixed ? <div>Fixed in {a.fixed}</div> : null}
                  {a.action ? <div className="text-muted">{a.action}</div> : null}
                  {a.dueDate ? <div className="text-muted">CISA due date {fmtDate(a.dueDate)}</div> : null}
                </Td>
                {canEdit ? (
                  <Td className="text-right whitespace-nowrap">
                    {r.dismissal ? (
                      <Button size="sm" variant="ghost" onClick={() => undo.mutate(r.dismissal!.id)}>
                        <Undo2 /> Undo
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setDismissing(r)}>
                        Dismiss
                      </Button>
                    )}
                  </Td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </Table>
      {dismissing ? <DismissDialog row={dismissing} onClose={() => setDismissing(null)} /> : null}
    </>
  );
}

function ImportCard() {
  const [result, setResult] = useState<ImportResult | null>(null);
  const [fileError, setFileError] = useState<Error | null>(null);
  const imp = useApiMutation(
    (text: string) => api.post<ImportResult>('/security/advisories/import', { text }),
    KEYS,
  );
  const onFile = async (f: File | undefined) => {
    setFileError(null);
    setResult(null);
    if (!f) return;
    if (f.size > 45 * 1024 * 1024)
      return setFileError(new Error('That file is too large to be an advisory list.'));
    imp.mutate(await f.text(), { onSuccess: (r) => setResult(r) });
  };
  return (
    <Card>
      <CardHeader title="Import advisories" />
      <div className="space-y-3 p-4 text-sm">
        <p className="text-muted">
          CISA's Known Exploited Vulnerabilities catalog (the JSON file from cisa.gov; a new one replaces the
          old) or a CSV from a vendor's security page: at least vendor and product, ideally the affected and
          fixed versions.
        </p>
        <Field label="File">
          <Input
            type="file"
            accept=".json,.csv,application/json,text/csv"
            data-testid="advisory-file"
            disabled={imp.isPending}
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </Field>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            saveBlob(new Blob([ADVISORY_CSV_TEMPLATE], { type: 'text/csv' }), 'advisories-template.csv')
          }
        >
          <Download /> CSV template
        </Button>
        {imp.isPending ? <Spinner /> : null}
        <ErrorBox error={fileError ?? imp.error} />
        {result ? (
          <div className="rounded-md border border-border p-3 text-xs" data-testid="import-result">
            {result.format === 'kev' ? 'KEV catalog' : 'CSV'}: {result.added} added, {result.updated} updated
            {result.format === 'kev' ? `, ${result.removed} no longer listed` : ''}.
            {result.errors.length ? (
              <ul className="mt-1 text-warn">
                {result.errors.slice(0, 5).map((e) => (
                  <li key={e.line}>
                    Row {e.line}: {e.message}
                  </li>
                ))}
                {result.errors.length > 5 ? <li>…and {result.errors.length - 5} more</li> : null}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function SourcesCard({ view }: { view: View }) {
  const app = useApp();
  const owner = app.can('owner');
  const setting = useApiMutation(
    (kevDownload: boolean) => api.put('/settings/advisories', { kevDownload }),
    KEYS,
  );
  const download = useApiMutation(() => api.post<ImportResult>('/security/advisories/download', {}), KEYS);
  const remove = useApiMutation((src: AdvisorySource) => api.del(`/security/advisories?source=${src}`), KEYS);
  const st = view.status;
  return (
    <Card>
      <CardHeader title="Advisory lists" />
      <div className="space-y-3 p-4 text-sm" data-testid="advisory-sources">
        {view.sources.length ? (
          <ul className="space-y-1.5">
            {view.sources.map((x) => (
              <li key={x.source} className="flex items-center gap-2">
                <span className="flex-1">
                  {ADVISORY_SOURCE_LABELS[x.source]}: {x.count.toLocaleString()} advisories
                  <span className="text-xs text-muted"> · updated {fmtDate(x.updatedAt)}</span>
                </span>
                {owner ? (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Remove ${ADVISORY_SOURCE_LABELS[x.source]}`}
                    onClick={() => remove.mutate(x.source)}
                  >
                    <Trash2 />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">None yet: import a file.</p>
        )}
        {st.kevCatalogVersion ? (
          <p className="text-xs text-muted">KEV catalog version {st.kevCatalogVersion}</p>
        ) : null}
        <div className="border-t border-border pt-3">
          <label className="flex items-start gap-2">
            <Checkbox
              checked={view.settings.kevDownload}
              disabled={!owner || setting.isPending}
              onChange={(e) => setting.mutate(e.target.checked)}
            />
            <span>
              Download the KEV catalog from cisa.gov once a day
              <span className="block text-xs text-muted">
                Off by default. The only request this page makes outside your network: a GET of CISA's public
                file, nothing about your devices is sent.
              </span>
            </span>
          </label>
          {view.settings.kevDownload && owner ? (
            <Button
              size="sm"
              variant="ghost"
              className="mt-2"
              disabled={download.isPending}
              onClick={() => download.mutate(undefined, { onSuccess: () => toast('KEV catalog updated') })}
            >
              <Upload className="rotate-180" /> {download.isPending ? 'Downloading…' : 'Download now'}
            </Button>
          ) : null}
          {st.kevFetchedAt ? (
            <p className="mt-1 text-xs text-muted">
              Last download {new Date(st.kevFetchedAt).toLocaleString()}
              {st.kevError ? <span className="text-danger"> · failed: {st.kevError}</span> : null}
            </p>
          ) : null}
        </div>
        <ErrorBox error={setting.error ?? download.error ?? remove.error} />
      </div>
    </Card>
  );
}

export default function AdvisoriesPage() {
  const siteId = useSiteId();
  const [url, setUrl] = useUrlState();
  const show = String(url.show ?? 'open');
  const device = typeof url.device === 'string' ? url.device : undefined;
  const q = useAdvisories(siteId);
  const rows = (q.data?.rows ?? []).filter(
    (r) =>
      (!device || r.deviceId === device) &&
      (show === 'all' || (show === 'open' ? r.status !== 'dismissed' : r.status === show)),
  );
  const c = q.data?.counts;
  return (
    <div>
      <PageHeader
        icon={ShieldAlert}
        title="Advisories"
        description="Known vulnerabilities matched to your devices by vendor, model or OS, and installed firmware. Import CISA's KEV catalog or a vendor list; nothing is looked up online unless you turn the KEV download on."
      />
      <ErrorBox error={q.error} />
      {!q.data ? (
        <Spinner />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[1fr_22rem]">
          <div className="min-w-0 space-y-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="advisory-stats">
              <Stat label="Affected" value={c!.affected} tone={c!.affected ? 'text-danger' : undefined} />
              <Stat label="To check" value={c!.check} tone={c!.check ? 'text-warn' : undefined} />
              <Stat label="Exploited in the wild" value={c!.exploited} />
              <Stat label="Devices" value={c!.devices} />
            </div>
            <Card>
              <CardHeader
                title={`Matches (${rows.length})`}
                action={
                  <div className="flex items-center gap-2">
                    {device ? (
                      <Button size="sm" variant="ghost" onClick={() => setUrl({ device: undefined })}>
                        All devices
                      </Button>
                    ) : null}
                    <Select
                      aria-label="Show"
                      className="w-40"
                      value={show}
                      onChange={(e) => setUrl({ show: e.target.value })}
                    >
                      <option value="open">Not dismissed</option>
                      <option value="affected">Affected</option>
                      <option value="check">To check</option>
                      <option value="dismissed">Dismissed</option>
                      <option value="all">All</option>
                    </Select>
                  </div>
                }
              />
              {rows.length ? (
                <AdvisoryTable rows={rows} />
              ) : (
                <EmptyState
                  title={q.data.sources.length ? 'Nothing matches' : 'No advisories yet'}
                  icon={ShieldAlert}
                >
                  {q.data.sources.length
                    ? 'None of the loaded advisories match your devices (or they are all dismissed).'
                    : 'Import the KEV catalog or a vendor CSV to see which devices are affected.'}
                </EmptyState>
              )}
            </Card>
          </div>
          <div className="space-y-4">
            <ImportCard />
            <SourcesCard view={q.data} />
          </div>
        </div>
      )}
    </div>
  );
}
