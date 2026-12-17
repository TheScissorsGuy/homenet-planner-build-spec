/**
 * Full JSON backup and restore. A restore never overwrites: it adds the site(s) from the file,
 * with new ids and a "(restored)" name when the site already exists here.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DatabaseBackup, Download, Upload } from 'lucide-react';
import type { BackupSummary } from '@homenet/shared';
import { api, fetchBlob, saveBlob } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Checkbox, Input } from '@/components/ui/input';
import { Badge, Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field } from '@/components/common/common';

interface RestoreResult {
  sites: Array<{ id: string; name: string; newIds: boolean; rows: number }>;
  catalogAdded: number;
  filesWritten: number;
  settingsApplied: string[];
  warnings: string[];
}

export function BackupPanel({ siteId }: { siteId: string }) {
  const { site } = useApp();
  const qc = useQueryClient();
  const [scope, setScope] = useState<'site' | 'all'>('site');
  const [withFiles, setWithFiles] = useState(true);
  const [backup, setBackup] = useState<unknown>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [applySettings, setApplySettings] = useState(false);

  const download = useApiMutation(async () => {
    const blob = await fetchBlob('GET', '/io/backup', undefined, {
      siteId: scope === 'site' ? siteId : undefined,
      files: withFiles ? 'true' : 'false',
    });
    const label = scope === 'site' ? (site?.name ?? 'site') : 'all-sites';
    const slug = label.replace(/[^A-Za-z0-9._-]+/g, '-');
    saveBlob(blob, `homenet-${slug}-${new Date().toISOString().slice(0, 10)}.json`);
  });
  const inspect = useApiMutation((b: unknown) =>
    api.post<BackupSummary>('/io/backup/inspect', { backup: b }),
  );
  const restore = useApiMutation(
    () => api.post<RestoreResult>('/io/backup/restore', { backup, sites: picked, settings: applySettings }),
    [],
  );

  const onFile = async (file: File | undefined) => {
    setFileError(null);
    setBackup(null);
    inspect.reset();
    restore.reset();
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      setBackup(parsed);
      const summary = await inspect.mutateAsync(parsed);
      setPicked(summary.sites.map((s) => s.index));
    } catch (e) {
      if (e instanceof SyntaxError) setFileError('That file is not JSON.');
    }
  };

  const doRestore = async () => {
    await restore.mutateAsync(undefined);
    // A new site and maybe new catalog items and settings: refresh everything.
    await qc.invalidateQueries();
  };

  const summary = inspect.data;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader title="Back up" />
        <div className="space-y-3 p-4 text-sm">
          <p className="text-muted">
            A single JSON file with the whole plan: devices, network, cabling, docs, projects and the catalog
            items they use. Users, sessions and API tokens are never included. Device credentials are never
            stored, so they can't leak through a backup either.
          </p>
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2">
              <input type="radio" checked={scope === 'site'} onChange={() => setScope('site')} /> This site (
              {site?.name})
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} /> All sites
            </label>
            <label className="flex items-center gap-2">
              <Checkbox checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} /> Include
              uploaded files (photos, receipts, plans)
            </label>
          </div>
          <Button
            onClick={() => download.mutate(undefined)}
            disabled={download.isPending}
            data-testid="backup-download"
          >
            <Download /> Download backup
          </Button>
          <ErrorBox error={download.error} />
        </div>
      </Card>

      <Card>
        <CardHeader title="Restore" />
        <div className="space-y-3 p-4 text-sm">
          <p className="text-muted">
            Restoring adds the sites in the file; it never replaces what's here. A site that already exists
            comes back as a copy with new ids. Catalog items are matched to ones you already have.
          </p>
          <Field label="Backup file">
            <Input
              type="file"
              accept="application/json,.json"
              data-testid="restore-file"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
          </Field>
          <ErrorBox error={fileError ?? inspect.error} />
          {summary ? (
            <div className="space-y-3" data-testid="restore-summary">
              <p className="text-xs text-muted">
                Exported {summary.exportedAt.slice(0, 16).replace('T', ' ')}
                {summary.appVersion ? ` by version ${summary.appVersion}` : ''} · {summary.catalogItems}{' '}
                catalog items · {summary.files} files
              </p>
              {summary.warnings.map((w) => (
                <p key={w} className="text-xs text-warn">
                  {w}
                </p>
              ))}
              <Table>
                <thead>
                  <tr>
                    <Th />
                    <Th>Site</Th>
                    <Th>Restores as</Th>
                    <Th className="text-right">Rows</Th>
                  </tr>
                </thead>
                <tbody>
                  {summary.sites.map((s) => (
                    <tr key={s.index}>
                      <Td>
                        <Checkbox
                          checked={picked.includes(s.index)}
                          onChange={(e) =>
                            setPicked(
                              e.target.checked ? [...picked, s.index] : picked.filter((x) => x !== s.index),
                            )
                          }
                        />
                      </Td>
                      <Td>{s.name}</Td>
                      <Td>
                        {s.restoreAs} {s.exists ? <Badge tone="info">copy, new ids</Badge> : null}
                      </Td>
                      <Td
                        className="text-right font-mono"
                        title={s.counts.map((c) => `${c.table}: ${c.rows}`).join('\n')}
                      >
                        {s.counts.reduce((n, c) => n + c.rows, 0)}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              {summary.settings.length ? (
                <label className="flex items-center gap-2">
                  <Checkbox checked={applySettings} onChange={(e) => setApplySettings(e.target.checked)} />
                  Also apply the file's app-wide settings ({summary.settings.join(', ')})
                </label>
              ) : null}
              <Button
                onClick={() => void doRestore().catch(() => {})}
                disabled={!picked.length || restore.isPending}
                data-testid="restore-apply"
              >
                <Upload /> Restore {picked.length} site{picked.length === 1 ? '' : 's'}
              </Button>
            </div>
          ) : null}
          <ErrorBox error={restore.error} />
          {restore.data ? (
            <div
              className="rounded-md border border-ok/40 bg-ok/10 px-3 py-2 text-sm"
              data-testid="restore-result"
            >
              <p className="flex items-center gap-2 font-medium">
                <DatabaseBackup className="size-4" /> Restored{' '}
                {restore.data.sites.map((s) => `${s.name} (${s.rows} rows)`).join(', ')}
              </p>
              <p className="text-xs text-muted">
                {restore.data.catalogAdded} catalog items added · {restore.data.filesWritten} files written
                {restore.data.settingsApplied.length
                  ? ` · settings: ${restore.data.settingsApplied.join(', ')}`
                  : ''}
                . Switch to the site from the site picker.
              </p>
              {restore.data.warnings.map((w) => (
                <p key={w} className="text-xs text-warn">
                  {w}
                </p>
              ))}
            </div>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
