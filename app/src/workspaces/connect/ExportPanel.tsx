/** Exporters and config generators: pick one, set its options, preview each file, then copy or download. */
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, Download, Eye, FileCode2 } from 'lucide-react';
import {
  EXPORTER_CATEGORIES,
  EXPORTER_CATEGORY_LABELS,
  type ExporterInfo,
  type GeneratedFile,
} from '@homenet/shared';
import { api, fetchBlob, saveBlob } from '@/lib/api';
import { useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field } from '@/components/common/common';
import { cn } from '@/lib/utils';

type OptionValues = Record<string, string | boolean>;

const defaultsOf = (ex: ExporterInfo): OptionValues =>
  Object.fromEntries(ex.options.map((o) => [o.key, o.default]));

/** The last path segment, for the browser's save dialog. */
const baseName = (name: string) => name.split('/').pop() ?? name;

export function ExportPanel({ siteId }: { siteId: string }) {
  const list = useQuery({
    queryKey: ['io', 'exporters'],
    queryFn: () => api.get<ExporterInfo[]>('/io/exporters'),
  });
  const [selected, setSelected] = useState<string | null>(null);
  const exporter = list.data?.find((e) => e.id === selected) ?? null;

  return (
    <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
      <Card className="h-fit p-2" data-testid="exporter-list">
        <ErrorBox error={list.error} />
        {!list.data ? (
          <Spinner />
        ) : (
          EXPORTER_CATEGORIES.map((cat) => {
            const items = list.data.filter((e) => e.category === cat);
            if (!items.length) return null;
            return (
              <div key={cat} className="mb-2">
                <p className="px-2 pt-1 pb-0.5 text-[11px] font-semibold tracking-wide text-muted uppercase">
                  {EXPORTER_CATEGORY_LABELS[cat]}
                </p>
                {items.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    data-testid={`exporter-${e.id}`}
                    onClick={() => setSelected(e.id)}
                    className={cn(
                      'w-full cursor-pointer rounded px-2 py-1.5 text-left text-sm hover:bg-panel-2',
                      selected === e.id && 'bg-panel-2 text-accent',
                    )}
                  >
                    {e.label}
                  </button>
                ))}
              </div>
            );
          })
        )}
      </Card>
      {exporter ? (
        <ExporterView key={exporter.id} siteId={siteId} exporter={exporter} />
      ) : (
        <EmptyState title="Pick an exporter" icon={FileCode2}>
          Configs are generated from the plan's VLANs, subnets, DHCP ranges, reservations and firewall policy.
          Review them before you paste anything into a live router.
        </EmptyState>
      )}
    </div>
  );
}

function ExporterView({ siteId, exporter }: { siteId: string; exporter: ExporterInfo }) {
  const [options, setOptions] = useState<OptionValues>(() => defaultsOf(exporter));
  const [file, setFile] = useState(0);
  const [copied, setCopied] = useState(false);
  const preview = useApiMutation((opts: OptionValues) =>
    api.post<{ files: GeneratedFile[] }>(`/io/export/${exporter.id}`, { siteId, options: opts }),
  );
  const download = useApiMutation(async (one?: string) => {
    const blob = await fetchBlob('POST', `/io/export/${exporter.id}/download`, {
      siteId,
      options,
      file: one,
    });
    const files = preview.data?.files ?? [];
    const single = one ?? (files.length === 1 ? files[0]!.name : null);
    saveBlob(blob, single ? baseName(single) : `${exporter.id}.zip`);
  });

  // Preview straight away with the defaults; re-run when the options change.
  const { mutate } = preview;
  useEffect(() => mutate(options), [mutate, options]);
  const files = preview.data?.files ?? [];
  const current = files[Math.min(file, Math.max(files.length - 1, 0))];
  const lines = useMemo(() => current?.content.split('\n').length ?? 0, [current]);

  const copy = async () => {
    if (!current) return;
    await navigator.clipboard.writeText(current.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="min-w-0 space-y-3">
      <Card>
        <CardHeader
          title={exporter.label}
          action={
            <Button
              size="sm"
              onClick={() => download.mutate(undefined)}
              disabled={!files.length}
              data-testid="export-download"
            >
              <Download /> {files.length > 1 ? `Download all (.zip)` : 'Download'}
            </Button>
          }
        />
        <div className="space-y-3 p-4">
          <p className="text-sm text-muted">{exporter.description}</p>
          {exporter.options.length ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {exporter.options.map((o) =>
                o.kind === 'boolean' ? (
                  <label key={o.key} className="flex items-center gap-2 self-end pb-2 text-sm">
                    <Checkbox
                      checked={options[o.key] === true}
                      onChange={(e) => setOptions({ ...options, [o.key]: e.target.checked })}
                    />
                    {o.label}
                  </label>
                ) : (
                  <Field key={o.key} label={o.label} hint={o.help}>
                    {o.kind === 'select' ? (
                      <Select
                        value={String(options[o.key] ?? '')}
                        onChange={(e) => setOptions({ ...options, [o.key]: e.target.value })}
                      >
                        {o.choices?.map((c) => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <TextOption
                        value={String(options[o.key] ?? '')}
                        onCommit={(v) => setOptions({ ...options, [o.key]: v })}
                        testId={`export-opt-${o.key}`}
                      />
                    )}
                  </Field>
                ),
              )}
            </div>
          ) : null}
        </div>
      </Card>
      <ErrorBox error={preview.error ?? download.error} />
      {preview.isPending && !files.length ? <Spinner /> : null}
      {current ? (
        <Card className="min-w-0">
          <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1.5">
            <Eye className="mx-1 size-4 text-muted" />
            {files.map((f, i) => (
              <button
                key={f.name}
                type="button"
                onClick={() => setFile(i)}
                className={cn(
                  'cursor-pointer rounded px-2 py-1 font-mono text-xs hover:bg-panel-2',
                  f === current && 'bg-panel-2 text-accent',
                )}
                data-testid="export-file-tab"
              >
                {f.name}
              </button>
            ))}
            <span className="ml-auto flex items-center gap-1">
              <Badge>{lines} lines</Badge>
              <Button size="sm" variant="ghost" onClick={copy}>
                {copied ? <Check /> : <Copy />} Copy
              </Button>
              {files.length > 1 ? (
                <Button size="sm" variant="ghost" onClick={() => download.mutate(current.name)}>
                  <Download /> This file
                </Button>
              ) : null}
            </span>
          </div>
          <pre
            className="max-h-[32rem] overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre"
            data-testid="export-preview"
          >
            {current.content}
          </pre>
        </Card>
      ) : null}
    </div>
  );
}

/** A text option applied on blur or Enter, so typing doesn't regenerate on every key. */
function TextOption({
  value,
  onCommit,
  testId,
}: {
  value: string;
  onCommit: (v: string) => void;
  testId: string;
}) {
  const [draft, setDraft] = useState(value);
  return (
    <Input
      value={draft}
      data-testid={testId}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => e.key === 'Enter' && draft !== value && onCommit(draft)}
    />
  );
}
