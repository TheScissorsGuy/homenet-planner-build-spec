/**
 * Labels & Cards (§12): printable sheets for common label stock (Avery-style, Letter and A4).
 *  - Asset labels with a QR code that opens the device's page in HomeNet Planner.
 *  - Cable labels, one per end, each naming where the other end goes.
 *  - Patch panel / wall plate port labels.
 *  - Guest Wi-Fi cards with a join QR code. The password is typed here for this print only and
 *    is never saved.
 * "Skip" starts part-way down a part-used sheet.
 */
import { useEffect, useMemo, useState } from 'react';
import { Printer, Tags } from 'lucide-react';
import { LABEL_SHEETS, type LabelKind } from '@homenet/shared';
import { api, fetchBlob, saveBlob } from '@/lib/api';
import { useSiteId } from '@/lib/app-state';
import { useDevices, useWifi } from '@/lib/queries';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Card } from '@/components/ui/misc';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ErrorBox, Field, PageHeader } from '@/components/common/common';

const KIND_LABEL: Record<LabelKind, string> = {
  asset: 'Asset QR labels',
  cable: 'Cable labels',
  patch: 'Patch panel labels',
  wifi: 'Guest Wi-Fi card',
};

interface Preview {
  count: number;
  sheets: number;
  sample: Array<{ lines: string[]; qr: boolean }>;
}

export default function LabelsPage() {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const wifi = useWifi(siteId);
  const [kind, setKind] = useState<LabelKind>('asset');
  const sheets = useMemo(() => LABEL_SHEETS.filter((s) => s.suits.includes(kind)), [kind]);
  const [sheet, setSheet] = useState(sheets[0]!.key);
  useEffect(() => {
    if (!sheets.some((s) => s.key === sheet)) setSheet(sheets[0]!.key);
  }, [sheets, sheet]);
  const [skip, setSkip] = useState('0');
  const [copies, setCopies] = useState('1');
  const [outline, setOutline] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [ssidId, setSsidId] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => setPicked(new Set()), [kind]);
  const ssids = useMemo(() => wifi.data?.ssids ?? [], [wifi.data]);
  useEffect(() => {
    if (!ssidId && ssids.length) setSsidId((ssids.find((s) => /guest/i.test(s.name)) ?? ssids[0]!).id);
  }, [ssids, ssidId]);

  const candidates = (devices.data ?? []).filter((d) =>
    kind === 'patch' ? d.type === 'patch_panel' || d.type === 'wall_plate' : d.status !== 'retired',
  );
  const visible = candidates.filter((d) => !filter || d.name.toLowerCase().includes(filter.toLowerCase()));

  const body = {
    siteId,
    kind,
    sheet,
    skip: Math.max(0, Number(skip) || 0),
    copies: Math.min(50, Math.max(1, Number(copies) || 1)),
    ids: [...picked],
    ...(kind === 'wifi' ? { ssidId, passphrase: passphrase || undefined } : {}),
    outline,
  };
  // The preview never needs the password, so it isn't sent until printing.
  const previewBody = { ...body, passphrase: undefined };
  const preview = useQuery({
    queryKey: ['labels', previewBody],
    queryFn: () => api.post<Preview>('/docs/labels/preview', previewBody),
    enabled: !!siteId && (kind !== 'wifi' || !!ssidId),
    retry: false,
  });
  const ssid = ssids.find((s) => s.id === ssidId);
  const needsPass = kind === 'wifi' && ssid && ssid.security !== 'open' && ssid.security !== 'owe';

  const print = async () => {
    setBusy(true);
    setError(null);
    try {
      const blob = await fetchBlob('POST', '/docs/labels', body);
      saveBlob(blob, `${kind}-labels-${sheet}.pdf`);
      setPassphrase('');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Labels & Cards"
        icon={Tags}
        description="Print labels on standard sticker sheets. Asset labels carry a QR code that opens the device here."
      />
      <Tabs value={kind} onValueChange={(v) => setKind(v as LabelKind)}>
        <TabsList className="mb-3">
          {(Object.keys(KIND_LABEL) as LabelKind[]).map((k) => (
            <TabsTrigger key={k} value={k}>
              {KIND_LABEL[k]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div className="grid gap-4 lg:grid-cols-[22rem_1fr]">
        <Card className="space-y-3 p-4">
          <Field label="Label sheet" htmlFor="label-sheet">
            <Select id="label-sheet" value={sheet} onChange={(e) => setSheet(e.target.value)}>
              {sheets.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Skip used labels" htmlFor="label-skip">
              <Input
                id="label-skip"
                inputMode="numeric"
                value={skip}
                onChange={(e) => setSkip(e.target.value)}
              />
            </Field>
            <Field label="Copies of each" htmlFor="label-copies">
              <Input
                id="label-copies"
                inputMode="numeric"
                value={copies}
                onChange={(e) => setCopies(e.target.value)}
              />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={outline} onChange={(e) => setOutline(e.target.checked)} />
            Draw label outlines (plain paper / alignment test)
          </label>

          {kind === 'wifi' ? (
            <>
              <Field label="Wi-Fi network" htmlFor="label-ssid">
                <Select id="label-ssid" value={ssidId} onChange={(e) => setSsidId(e.target.value)}>
                  {ssids.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {needsPass ? (
                <Field
                  label="Password"
                  htmlFor="label-pass"
                  hint="Used for this print only. It's printed on the card and never saved."
                >
                  <Input
                    id="label-pass"
                    type="password"
                    autoComplete="off"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                  />
                </Field>
              ) : null}
            </>
          ) : kind === 'cable' ? (
            <p className="text-sm text-muted">
              Two labels per cable (one for each end), from Inventory → Cabling. Unnamed cables get a short
              id.
            </p>
          ) : (
            <Field label={kind === 'patch' ? 'Panels and wall plates' : 'Devices'} hint="None ticked = all">
              <Input
                className="mb-1 h-8"
                placeholder="Filter"
                aria-label="Filter devices"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <div className="grid max-h-64 grid-cols-2 gap-1 overflow-y-auto rounded border border-border p-2 text-sm">
                {visible.map((d) => (
                  <label key={d.id} className="flex items-center gap-2 truncate">
                    <Checkbox
                      checked={picked.has(d.id)}
                      onChange={(e) =>
                        setPicked((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(d.id);
                          else n.delete(d.id);
                          return n;
                        })
                      }
                    />
                    {d.name}
                  </label>
                ))}
              </div>
            </Field>
          )}
          <ErrorBox error={error ?? (kind !== 'wifi' ? preview.error : null)} />
          <Button
            className="w-full"
            onClick={() => void print()}
            disabled={busy || !preview.data?.count || (needsPass && !passphrase)}
            data-testid="labels-print"
          >
            <Printer /> {busy ? 'Preparing…' : 'Download PDF'}
          </Button>
        </Card>

        <div>
          {preview.data ? (
            <>
              <p className="mb-2 text-sm text-muted" data-testid="labels-summary">
                {preview.data.count} label{preview.data.count === 1 ? '' : 's'} on {preview.data.sheets} sheet
                {preview.data.sheets === 1 ? '' : 's'}.
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {preview.data.sample.map((l, i) => (
                  <div key={i} className="flex gap-2 rounded border border-border bg-white p-2 text-black">
                    {l.qr ? (
                      <div
                        className="size-10 shrink-0 bg-[repeating-conic-gradient(#000_0_25%,#fff_0_50%)] bg-[length:8px_8px]"
                        aria-hidden
                      />
                    ) : null}
                    <div className="min-w-0 text-xs">
                      <div className="truncate font-semibold">{l.lines[0]}</div>
                      {l.lines.slice(1).map((x, j) => (
                        <div key={j} className="truncate text-[10px] text-neutral-600">
                          {x}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {preview.data.count > preview.data.sample.length ? (
                <p className="mt-2 text-xs text-muted">
                  …and {preview.data.count - preview.data.sample.length} more.
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
