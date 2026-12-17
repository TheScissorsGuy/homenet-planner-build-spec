/**
 * Devices from a spreadsheet: upload a CSV, check how its columns map to device fields, look at
 * every row (with its problems), then import. Rows match existing devices by serial, MAC, then
 * name; an update only fills in what the file has and never blanks a field.
 */
import { useState } from 'react';
import { FileSpreadsheet, Upload } from 'lucide-react';
import {
  CSV_DEVICE_FIELDS,
  DEVICE_TYPE_LABELS,
  formatMoney,
  type CsvDeviceRow,
  type CsvImportResult,
  type CsvMapping,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { NET_KEYS, useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field, Mono } from '@/components/common/common';

type PreviewRow = CsvDeviceRow & {
  action: 'create' | 'update' | 'skip';
  match: { id: string; name: string } | null;
  warnings: string[];
};
interface Preview {
  headers: string[];
  mapping: CsvMapping;
  rows: PreviewRow[];
}

const ACTION_TONE = { create: 'ok', update: 'info', skip: 'neutral' } as const;

export function CsvImportPanel({ siteId }: { siteId: string }) {
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [mapping, setMapping] = useState<CsvMapping | undefined>(undefined);
  const [updateExisting, setUpdateExisting] = useState(true);

  const preview = useApiMutation((m: CsvMapping | undefined) =>
    api.post<Preview>('/io/csv/preview', { siteId, text, mapping: m }),
  );
  const apply = useApiMutation(
    () => api.post<CsvImportResult>('/io/csv/apply', { siteId, text, mapping, updateExisting }),
    NET_KEYS,
  );

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    apply.reset();
    setFileName(file.name);
    const t = await file.text();
    setText(t);
    const r = await api.post<Preview>('/io/csv/preview', { siteId, text: t }).catch(() => null);
    // Start from the server's guess; the user can then change it column by column.
    setMapping(r?.mapping);
    if (r) preview.mutate(r.mapping);
  };
  const remap = (header: string, field: string) => {
    const next = { ...mapping, [header]: field } as CsvMapping;
    setMapping(next);
    preview.mutate(next);
  };

  const data = preview.data;
  const rows = data?.rows ?? [];
  const willImport = rows.filter((r) => r.action === 'create' || (r.action === 'update' && updateExisting));
  const withErrors = rows.filter((r) => r.errors.length).length;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Spreadsheet" />
        <div className="flex flex-wrap items-end gap-4 p-4 text-sm">
          <Field label="CSV file" hint="Comma, semicolon or tab separated, with a header row.">
            <Input
              type="file"
              accept=".csv,.tsv,.txt,text/csv"
              data-testid="csv-file"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
          </Field>
          {fileName ? <Mono className="pb-6 text-muted">{fileName}</Mono> : null}
        </div>
      </Card>
      <ErrorBox error={preview.error ?? apply.error} />

      {data ? (
        <>
          <Card>
            <CardHeader title="Columns" />
            <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="csv-mapping">
              {data.headers.map((h) => (
                <Field key={h} label={h}>
                  <Select value={mapping?.[h] ?? ''} onChange={(e) => remap(h, e.target.value)}>
                    <option value="">Ignore</option>
                    {CSV_DEVICE_FIELDS.map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>
          </Card>

          <Card className="overflow-x-auto">
            <CardHeader
              title={
                <>
                  {rows.length} rows{' '}
                  {withErrors ? <Badge tone="warn">{withErrors} with problems</Badge> : null}
                </>
              }
              action={
                <div className="flex items-center gap-3 text-sm">
                  <label className="flex items-center gap-2">
                    <Checkbox
                      checked={updateExisting}
                      onChange={(e) => setUpdateExisting(e.target.checked)}
                    />
                    Update matching devices
                  </label>
                  <Button
                    size="sm"
                    onClick={() => apply.mutate(undefined)}
                    disabled={!willImport.length || apply.isPending}
                    data-testid="csv-apply"
                  >
                    <Upload /> Import {willImport.length} rows
                  </Button>
                </div>
              }
            />
            <Table data-testid="csv-rows">
              <thead>
                <tr>
                  <Th>Line</Th>
                  <Th>Action</Th>
                  <Th>Name</Th>
                  <Th>Type</Th>
                  <Th>Serial / MAC / IP</Th>
                  <Th>Location</Th>
                  <Th>Price</Th>
                  <Th>Problems</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.line}>
                    <Td className="font-mono text-xs text-muted">{r.line}</Td>
                    <Td>
                      <Badge tone={ACTION_TONE[r.action]}>{r.action}</Badge>
                      {r.match && r.match.name !== r.name ? (
                        <div className="text-xs text-muted">{r.match.name}</div>
                      ) : null}
                    </Td>
                    <Td>{r.name || <span className="text-muted">—</span>}</Td>
                    <Td>{DEVICE_TYPE_LABELS[r.type]}</Td>
                    <Td className="font-mono text-xs">
                      {[r.serial, r.mac, r.ip].filter(Boolean).join(' · ')}
                    </Td>
                    <Td className="text-xs">
                      {[r.room, r.rack, r.rackU != null ? `U${r.rackU}` : null].filter(Boolean).join(' · ')}
                    </Td>
                    <Td className="text-xs">
                      {r.purchasePriceCents != null ? formatMoney(r.purchasePriceCents) : ''}
                    </Td>
                    <Td className="text-xs">
                      {r.errors.map((e) => (
                        <div key={e} className="text-danger">
                          {e}
                        </div>
                      ))}
                      {r.warnings.map((w) => (
                        <div key={w} className="text-warn">
                          {w}
                        </div>
                      ))}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </>
      ) : !text ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <FileSpreadsheet className="size-4" /> Tip: export the Devices CSV first to see the columns this
          understands; it round-trips.
        </p>
      ) : null}

      {apply.data ? (
        <div className="rounded-md border border-ok/40 bg-ok/10 px-3 py-2 text-sm" data-testid="csv-result">
          <p className="font-medium">
            {apply.data.created} created, {apply.data.updated} updated, {apply.data.skipped} skipped.
          </p>
          {apply.data.errors.map((e) => (
            <p key={`${e.line}-${e.message}`} className="text-xs text-warn">
              Line {e.line}: {e.message}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
