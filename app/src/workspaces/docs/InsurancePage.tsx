/**
 * Insurance report: the network's contents for the home insurer (what each thing is, its serial,
 * where it is, what was paid and what it would cost to replace), as a page, a PDF and a CSV. It
 * also lists what's still missing for a claim, with a place to attach each receipt or photo.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileSpreadsheet, Paperclip, ShieldCheck } from 'lucide-react';
import {
  INSURANCE_GAP_LABELS,
  formatMoney,
  type InsuranceGap,
  type InsuranceItem,
  type InsuranceReport,
  type InsuranceSettings,
} from '@homenet/shared';
import { api, fetchBlob, saveBlob } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field, PageHeader } from '@/components/common/common';
import { InternalLink } from '@/components/common/Markdown';
import { Attachments } from '../build/projects/common';

interface Data {
  report: InsuranceReport;
  settings: InsuranceSettings;
}
const money = (c: number | null) => (c == null ? '—' : formatMoney(c));
const GAP_SHORT: Record<InsuranceGap, string> = {
  serial: 'Serial',
  value: 'Value',
  date: 'Date',
  proof: 'Receipt',
};

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card className="p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      {sub ? <div className="text-xs text-muted">{sub}</div> : null}
    </Card>
  );
}

function PolicyCard({
  siteId,
  settings,
  editable,
}: {
  siteId: string;
  settings: InsuranceSettings;
  editable: boolean;
}) {
  const [v, setV] = useState(settings);
  useEffect(() => setV(settings), [settings]);
  const save = useApiMutation(
    (body: InsuranceSettings) => api.put(`/docs/insurance/settings?siteId=${siteId}`, body),
    [['insurance']],
  );
  const set = (k: keyof InsuranceSettings) => (e: { target: { value: string } }) =>
    setV((x) => ({ ...x, [k]: e.target.value || null }));
  const dirty = JSON.stringify(v) !== JSON.stringify(settings);
  return (
    <Card>
      <CardHeader title="Policy" />
      <div className="space-y-3 p-4 pt-0">
        <Field label="Policy holder" htmlFor="ins-holder">
          <Input id="ins-holder" value={v.holder ?? ''} onChange={set('holder')} disabled={!editable} />
        </Field>
        <Field label="Insurer" htmlFor="ins-insurer">
          <Input id="ins-insurer" value={v.insurer ?? ''} onChange={set('insurer')} disabled={!editable} />
        </Field>
        <Field label="Policy number" htmlFor="ins-policy">
          <Input
            id="ins-policy"
            value={v.policyNumber ?? ''}
            onChange={set('policyNumber')}
            disabled={!editable}
          />
        </Field>
        <Field label="Note on the cover" htmlFor="ins-notes">
          <Textarea
            id="ins-notes"
            rows={2}
            value={v.notes ?? ''}
            onChange={set('notes')}
            disabled={!editable}
          />
        </Field>
        <ErrorBox error={save.error} />
        {editable ? (
          <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate(v)}>
            Save
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

function ProofDialog({ item, onClose }: { item: InsuranceItem; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Receipts and photos: ${item.name}`} className="w-[min(560px,calc(100vw-2rem))]">
        <p className="mb-3 text-sm text-muted">
          A receipt, an order confirmation or a photo of the device and its serial label. The files stay on
          this server, with the device.
        </p>
        <Attachments ownerType="device" ownerId={item.id} label="Add a receipt or photo" />
      </DialogContent>
    </Dialog>
  );
}

export default function InsurancePage() {
  const siteId = useSiteId();
  const { site, can } = useApp();
  const q = useQuery({
    queryKey: ['insurance', siteId],
    queryFn: () => api.get<Data>('/docs/insurance', { siteId }),
    enabled: !!siteId,
  });
  const [paper, setPaper] = useState<'letter' | 'a4'>('letter');
  const [busy, setBusy] = useState<'pdf' | 'csv' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [proof, setProof] = useState<InsuranceItem | null>(null);
  const [onlyGaps, setOnlyGaps] = useState(false);

  const download = async (kind: 'pdf' | 'csv') => {
    setBusy(kind);
    setError(null);
    try {
      const blob = await fetchBlob(
        'GET',
        `/docs/insurance.${kind}`,
        undefined,
        kind === 'pdf' ? { siteId, paper } : { siteId },
      );
      saveBlob(blob, `${(site?.name ?? 'home').replace(/\W+/g, '-')}-insurance-inventory.${kind}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const r = q.data?.report;
  const items = r ? (onlyGaps ? r.items.filter((i) => i.gaps.length) : r.items) : [];
  const locations = [...new Set(items.map((i) => i.location))];
  return (
    <div className="space-y-4">
      <PageHeader
        title="Insurance report"
        icon={ShieldCheck}
        description="What's on the network for your home insurer: each item with its serial number, where it is, what you paid and what it would cost to replace. Keep a copy with the policy papers, away from home."
        actions={
          <>
            <Select
              className="h-9 w-28"
              aria-label="Paper"
              value={paper}
              onChange={(e) => setPaper(e.target.value as 'letter' | 'a4')}
            >
              <option value="letter">Letter</option>
              <option value="a4">A4</option>
            </Select>
            <Button
              variant="secondary"
              onClick={() => void download('csv')}
              disabled={!!busy || !r}
              data-testid="ins-csv"
            >
              <FileSpreadsheet /> {busy === 'csv' ? 'Preparing…' : 'CSV'}
            </Button>
            <Button onClick={() => void download('pdf')} disabled={!!busy || !r} data-testid="ins-pdf">
              <Download /> {busy === 'pdf' ? 'Preparing…' : 'Download PDF'}
            </Button>
          </>
        }
      />
      <ErrorBox error={q.error ?? error} />
      {!r || !q.data ? (
        <Spinner />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="ins-totals">
            <Stat
              label="Replacement cost"
              value={formatMoney(r.totals.valueCents)}
              sub={
                r.totals.unvalued
                  ? `${r.totals.unvalued} item(s) have no price yet`
                  : 'Every item has a value'
              }
            />
            <Stat label="Price paid" value={formatMoney(r.totals.paidCents)} sub="Where it was recorded" />
            <Stat
              label="Items"
              value={String(r.totals.items)}
              sub={
                r.totals.sparesCents
                  ? `plus spares worth ${formatMoney(r.totals.sparesCents)}`
                  : `${r.spares.length} spare(s) listed too`
              }
            />
            <Stat label="Claim-ready" value={`${r.readyPct}%`} sub="Serial, value, and a receipt or photo" />
          </div>

          <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
            <div className="space-y-4">
              <Card>
                <CardHeader
                  title="Items"
                  action={
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={onlyGaps}
                        onChange={(e) => setOnlyGaps(e.target.checked)}
                      />
                      Only items with something missing
                    </label>
                  }
                />
                <Table data-testid="ins-items">
                  <thead>
                    <tr>
                      <Th>Item</Th>
                      <Th>Serial</Th>
                      <Th>Bought</Th>
                      <Th className="text-right">Paid</Th>
                      <Th className="text-right">Replace</Th>
                      <Th>Missing</Th>
                      <Th />
                    </tr>
                  </thead>
                  {locations.map((loc) => (
                    <tbody key={loc}>
                      <tr>
                        <Td
                          colSpan={7}
                          className="bg-panel-2/60 text-xs font-semibold uppercase tracking-wide text-muted"
                        >
                          {loc}
                        </Td>
                      </tr>
                      {items
                        .filter((i) => i.location === loc)
                        .map((i) => (
                          <tr key={i.id} data-item={i.name}>
                            <Td>
                              <InternalLink href={`/inventory/devices/${i.id}`}>{i.name}</InternalLink>
                              <div className="text-xs text-muted">
                                {[i.kind, i.make].filter(Boolean).join(' · ')}
                              </div>
                            </Td>
                            <Td className="font-mono text-xs">
                              {i.serial ?? <span className="text-muted">—</span>}
                            </Td>
                            <Td className="whitespace-nowrap text-xs tabular-nums">
                              {i.purchaseDate ?? '—'}
                              {i.warranty === 'active' ? <div className="text-ok">In warranty</div> : null}
                            </Td>
                            <Td className="text-right tabular-nums">{money(i.paidCents)}</Td>
                            <Td className="text-right tabular-nums">
                              {money(i.valueCents)}
                              {i.valueSource === 'catalog' ? (
                                <div className="text-xs text-muted">catalog price</div>
                              ) : null}
                            </Td>
                            <Td>
                              <div className="flex flex-wrap gap-1">
                                {i.gaps.length ? (
                                  i.gaps.map((g) => (
                                    <Badge
                                      key={g}
                                      tone={g === 'date' ? 'neutral' : 'warn'}
                                      title={INSURANCE_GAP_LABELS[g]}
                                    >
                                      {GAP_SHORT[g]}
                                    </Badge>
                                  ))
                                ) : (
                                  <Badge tone="ok">Ready</Badge>
                                )}
                              </div>
                            </Td>
                            <Td className="text-right">
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Receipts for ${i.name}`}
                                onClick={() => setProof(i)}
                              >
                                <Paperclip /> {i.proof || ''}
                              </Button>
                            </Td>
                          </tr>
                        ))}
                    </tbody>
                  ))}
                </Table>
                {!items.length ? (
                  <p className="p-4 text-sm text-muted">Nothing missing. The list is ready for a claim.</p>
                ) : null}
              </Card>
              {r.spares.length ? (
                <Card>
                  <CardHeader title="Spares" />
                  <Table>
                    <thead>
                      <tr>
                        <Th>Spare</Th>
                        <Th className="text-right">Qty</Th>
                        <Th>Kept</Th>
                        <Th className="text-right">Replace</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.spares.map((x) => (
                        <tr key={x.id}>
                          <Td>{x.description}</Td>
                          <Td className="text-right tabular-nums">{x.qty}</Td>
                          <Td>{x.location}</Td>
                          <Td className="text-right tabular-nums">{money(x.valueCents)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </Card>
              ) : null}
            </div>

            <div className="space-y-4">
              <Card data-testid="ins-gaps">
                <CardHeader title="Still to record" />
                <ul className="space-y-1.5 p-4 pt-0 text-sm">
                  {(Object.keys(INSURANCE_GAP_LABELS) as InsuranceGap[]).map((g) => (
                    <li key={g} className="flex justify-between gap-2">
                      <span className={r.gaps[g] ? '' : 'text-muted'}>{INSURANCE_GAP_LABELS[g]}</span>
                      <span className="tabular-nums">{r.gaps[g]}</span>
                    </li>
                  ))}
                </ul>
                <p className="px-4 pb-4 text-xs text-muted">
                  Serials and prices go on each device (Inventory). Replacement cost uses today's catalog
                  price when the device is linked to a catalog item. Patch panels and wall plates count as
                  part of the building.
                </p>
              </Card>
              <Card>
                <CardHeader title="By room" />
                <ul className="space-y-1.5 p-4 pt-0 text-sm">
                  {r.byLocation.map((l) => (
                    <li key={l.location} className="flex justify-between gap-2">
                      <span>
                        {l.location} <span className="text-muted">({l.count})</span>
                      </span>
                      <span className="tabular-nums">{formatMoney(l.valueCents)}</span>
                    </li>
                  ))}
                </ul>
              </Card>
              <PolicyCard siteId={siteId!} settings={q.data.settings} editable={can('editor')} />
            </div>
          </div>
        </>
      )}
      {proof ? <ProofDialog item={proof} onClose={() => setProof(null)} /> : null}
    </div>
  );
}
