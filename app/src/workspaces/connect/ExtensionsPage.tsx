/**
 * Connect › Extensions (§16): install from a zip or a folder, approve permissions, enable/disable,
 * configure, update and uninstall (keeping or deleting the extension's data). Bundled examples and
 * extensions in the dev folder are offered here, not installed by default.
 */
import { useRef, useState, type ChangeEvent } from 'react';
import { AlertTriangle, FolderOpen, Puzzle, ScrollText, Settings2, Trash2, Upload } from 'lucide-react';
import {
  EXTENSION_PERMISSION_INFO,
  type ExtensionInfo,
  type ExtensionManifest,
  type ExtensionPermission,
  type ExtensionStaged,
  type SettingsValues,
} from '@homenet/shared';
import { ApiError, CLIENT_HEADER, api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useExtensions } from '@/lib/extensions';
import { useApiMutation } from '@/lib/queries';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { withBase } from '@/lib/base';

const KEYS = [['extensions'], ['lint']];

const STATE_TONE: Record<string, 'ok' | 'warn' | 'danger' | 'neutral'> = {
  enabled: 'ok',
  disabled: 'neutral',
  'needs-approval': 'warn',
  crashed: 'danger',
  incompatible: 'danger',
  invalid: 'danger',
};
const STATE_LABEL: Record<string, string> = {
  enabled: 'Enabled',
  disabled: 'Disabled',
  'needs-approval': 'Needs approval',
  crashed: 'Stopped after a crash',
  incompatible: 'Needs a newer app',
  invalid: 'Invalid',
};
const RISK_TONE = { low: 'neutral', medium: 'warn', high: 'danger' } as const;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** What an extension adds, in words. */
function contributionSummary(m: ExtensionManifest): string[] {
  const c = m.contributes;
  const out: string[] = [];
  const n = (k: number, one: string, many = `${one}s`) => (k ? `${k} ${k === 1 ? one : many}` : null);
  for (const s of [
    n(c.pages.length, 'page'),
    n(c.deviceTabs.length, 'device tab'),
    n(c.widgets.length, 'dashboard widget'),
    n(c.commands.length, 'command'),
    n(c.mapOverlays.length, 'map overlay'),
    n(c.lintRules.length, 'lint rule'),
    n(c.exporters.length, 'exporter'),
    n(c.jobs.length, 'scheduled job'),
    c.eventHooks ? 'change events' : null,
  ])
    if (s) out.push(s);
  return out;
}

function Permissions({
  perms,
  highlight,
}: {
  perms: ExtensionPermission[];
  highlight?: ExtensionPermission[];
}) {
  if (!perms.length)
    return <p className="text-sm text-muted">No permissions: it only shows its own content.</p>;
  return (
    <ul className="space-y-2">
      {perms.map((p) => {
        const info = EXTENSION_PERMISSION_INFO[p];
        return (
          <li key={p} className="flex items-start gap-2 text-sm" data-testid={`perm-${p}`}>
            <Badge tone={RISK_TONE[info.risk]}>{info.risk}</Badge>
            <div>
              <span className="font-medium">{info.label}</span>
              {highlight?.includes(p) ? <span className="ml-2 text-xs text-warn">new</span> : null}
              <p className="text-xs text-muted">{info.description}</p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Approve every permission and install (all or nothing). */
function ApproveDialog({ staged, onClose }: { staged: ExtensionStaged; onClose: () => void }) {
  const m = staged.manifest;
  const install = useApiMutation(
    () => api.post<ExtensionInfo>('/extensions/install', { token: staged.token, approve: m.permissions }),
    KEYS,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`${staged.installedVersion ? 'Update' : 'Install'} ${m.name} ${m.version}`}
        description={m.description || undefined}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              data-testid="approve-install"
              disabled={install.isPending}
              onClick={() => install.mutate(undefined, { onSuccess: onClose })}
            >
              {m.permissions.length ? 'Approve and install' : 'Install'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-xs text-muted">
            <Mono>{m.id}</Mono>
            {m.author ? ` · by ${m.author}` : ''} · {staged.files} files ·{' '}
            {Math.max(1, Math.round(staged.bytes / 1024))} KB
            {staged.installedVersion ? ` · installed: ${staged.installedVersion}` : ''}
          </p>
          <div>
            <h3 className="mb-2 text-sm font-semibold">It asks to</h3>
            <Permissions
              perms={m.permissions}
              highlight={staged.installedVersion ? staged.newPermissions : undefined}
            />
          </div>
          {contributionSummary(m).length ? (
            <p className="text-sm">
              <span className="font-semibold">It adds </span>
              {contributionSummary(m).join(', ')}.
            </p>
          ) : null}
          {staged.warnings.map((w) => (
            <p key={w} className="flex items-start gap-2 text-sm text-warn">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {w}
            </p>
          ))}
          <p className="text-xs text-muted">
            Its code runs in a sandbox: no access to your files, other extensions or the network beyond what
            you approve here. You can disable or remove it at any time.
          </p>
          {install.error ? <ErrorBox error={install.error} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SettingsDialog({ ext, onClose }: { ext: ExtensionInfo; onClose: () => void }) {
  const props = ext.manifest?.settings?.properties ?? {};
  const [values, setValues] = useState<SettingsValues>(ext.settings);
  const save = useApiMutation(() => api.put<ExtensionInfo>(`/extensions/${ext.id}/settings`, values), KEYS);
  const errs: Record<string, string> = {};
  if (save.error instanceof ApiError) {
    for (const d of (save.error.details as Array<{ path: string; message: string }> | undefined) ?? [])
      errs[d.path.replace(/^\//, '')] = d.message;
  }
  const set = (k: string, v: SettingsValues[string]) => setValues((s) => ({ ...s, [k]: v }));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`${ext.name} settings`}
        description="Stored in plain text in your database: never put a password or key here."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {Object.entries(props).map(([key, d]) => {
            const v = values[key];
            const hint = [d.description, errs[key]].filter(Boolean).join(' · ') || undefined;
            let input;
            if (d.type === 'boolean')
              input = <Checkbox checked={!!v} onChange={(e) => set(key, e.target.checked)} />;
            else if (d.type === 'array')
              input = (
                <Textarea
                  rows={5}
                  value={Array.isArray(v) ? v.join('\n') : ''}
                  onChange={(e) => set(key, e.target.value.split('\n'))}
                  placeholder="One per line"
                />
              );
            else if (d.type === 'string' && d.enum)
              input = (
                <Select value={String(v ?? '')} onChange={(e) => set(key, e.target.value)}>
                  {d.enum.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </Select>
              );
            else if (d.type === 'string' && d.multiline)
              input = (
                <Textarea rows={4} value={String(v ?? '')} onChange={(e) => set(key, e.target.value)} />
              );
            else
              input = (
                <Input
                  type={d.type === 'string' ? 'text' : 'number'}
                  value={String(v ?? '')}
                  onChange={(e) => set(key, d.type === 'string' ? e.target.value : e.target.value)}
                />
              );
            return (
              <Field key={key} label={d.title} hint={hint}>
                {input}
              </Field>
            );
          })}
          {!Object.keys(props).length ? <p className="text-sm text-muted">It has no settings.</p> : null}
          {ext.allowedHosts.length ? (
            <p className="text-xs text-muted">
              It may fetch from: <Mono>{ext.allowedHosts.join(', ')}</Mono>
            </p>
          ) : null}
          {save.error && !Object.keys(errs).length ? <ErrorBox error={save.error} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function UninstallDialog({ ext, onClose }: { ext: ExtensionInfo; onClose: () => void }) {
  const [keep, setKeep] = useState(true);
  const remove = useApiMutation(() => api.del(`/extensions/${ext.id}?keepData=${keep}`), KEYS);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Uninstall ${ext.name}?`}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="danger"
              data-testid="confirm-uninstall"
              disabled={remove.isPending}
              onClick={() => remove.mutate(undefined, { onSuccess: onClose })}
            >
              Uninstall
            </Button>
          </>
        }
      >
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          Keep its settings and stored data (used again if you reinstall it)
        </label>
        <p className="mt-2 text-xs text-muted">
          Changes it made to your plan stay; they're in the audit log under its name.
        </p>
        {remove.error ? <ErrorBox error={remove.error} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ExtensionCard({
  ext,
  owner,
  onStage,
}: {
  ext: ExtensionInfo;
  owner: boolean;
  onStage: (p: Promise<ExtensionStaged>) => void;
}) {
  const [dialog, setDialog] = useState<'settings' | 'uninstall' | null>(null);
  const [logs, setLogs] = useState(false);
  const act = useApiMutation(
    (path: string) => api.post<ExtensionInfo>(`/extensions/${ext.id}/${path}`),
    KEYS,
  );
  const stage = () => onStage(api.post<ExtensionStaged>(`/extensions/${ext.id}/inspect`));
  const m = ext.manifest;
  return (
    <Card className="p-4" data-testid={`ext-${ext.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Puzzle className="size-4 text-accent" />
            <span className="font-semibold">{ext.name}</span>
            <span className="text-xs text-muted">{ext.version}</span>
            <Badge tone="neutral">{ext.source}</Badge>
            {ext.installed ? (
              <Badge tone={STATE_TONE[ext.state]} data-testid="ext-state">
                {STATE_LABEL[ext.state]}
              </Badge>
            ) : (
              <Badge tone="neutral">Not installed</Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-muted">{ext.description}</p>
          {m && contributionSummary(m).length ? (
            <p className="mt-1 text-xs text-muted">Adds {contributionSummary(m).join(', ')}.</p>
          ) : null}
          {ext.installed && ext.grantedPermissions.length ? (
            <p className="mt-1 text-xs text-muted">
              Allowed to:{' '}
              {ext.grantedPermissions.map((p) => EXTENSION_PERMISSION_INFO[p].label.toLowerCase()).join(', ')}
            </p>
          ) : null}
          {ext.error ? <p className="mt-1 text-xs text-danger">{ext.error}</p> : null}
          {ext.state === 'needs-approval' ? (
            <div className="mt-2">
              <p className="mb-1 text-xs text-warn">This version asks for more:</p>
              <Permissions perms={ext.pendingPermissions} />
            </div>
          ) : null}
        </div>
        {owner ? (
          <div className="flex flex-wrap gap-2">
            {!ext.installed ? (
              <Button size="sm" onClick={stage} data-testid="ext-install">
                Install
              </Button>
            ) : (
              <>
                {ext.availableVersion ? (
                  <Button size="sm" variant="secondary" onClick={stage}>
                    Update to {ext.availableVersion}
                  </Button>
                ) : null}
                {ext.state === 'needs-approval' ? (
                  <Button size="sm" onClick={() => act.mutate('approve')}>
                    Approve
                  </Button>
                ) : ext.state === 'enabled' ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => act.mutate('disable')}
                    data-testid="ext-disable"
                  >
                    Disable
                  </Button>
                ) : ext.state === 'disabled' || ext.state === 'crashed' ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => act.mutate('enable')}
                    data-testid="ext-enable"
                  >
                    Enable
                  </Button>
                ) : null}
                {m?.settings && Object.keys(m.settings.properties).length ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDialog('settings')}
                    aria-label="Settings"
                  >
                    <Settings2 /> Settings
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => setLogs((v) => !v)}>
                  <ScrollText /> Log
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setDialog('uninstall')}
                  aria-label="Uninstall"
                  data-testid="ext-uninstall"
                >
                  <Trash2 />
                </Button>
              </>
            )}
          </div>
        ) : null}
      </div>
      {act.error ? (
        <div className="mt-2">
          <ErrorBox error={act.error} />
        </div>
      ) : null}
      {logs ? (
        <pre className="mt-3 max-h-64 overflow-auto rounded bg-panel-2 p-2 text-xs">
          {ext.logs.length
            ? ext.logs.map((l) => `${relativeTime(l.at)}  ${l.level.toUpperCase()}  ${l.message}`).join('\n')
            : 'Nothing logged since the server started.'}
        </pre>
      ) : null}
      {dialog === 'settings' ? <SettingsDialog ext={ext} onClose={() => setDialog(null)} /> : null}
      {dialog === 'uninstall' ? <UninstallDialog ext={ext} onClose={() => setDialog(null)} /> : null}
    </Card>
  );
}

export default function ExtensionsPage() {
  const app = useApp();
  const owner = app.can('owner');
  const q = useExtensions();
  const [staged, setStaged] = useState<ExtensionStaged | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const zipRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);

  const stage = (p: Promise<ExtensionStaged>) => {
    setBusy(true);
    setError(null);
    p.then(setStaged)
      .catch((e) => {
        const details =
          e instanceof ApiError
            ? (e.details as Array<{ path: string; message: string }> | undefined)
            : undefined;
        setError(
          `${errorMessage(e)}${details?.length ? `: ${details.map((d) => `${d.path} ${d.message}`).join('; ')}` : ''}`,
        );
      })
      .finally(() => setBusy(false));
  };

  const onZip = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    stage(
      f.arrayBuffer().then((buf) =>
        fetch(withBase('/api/v1/extensions/inspect'), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { ...CLIENT_HEADER, 'content-type': 'application/zip' },
          body: buf,
        }).then(async (r) => {
          const data = await r.json();
          if (!r.ok)
            throw new ApiError(
              r.status,
              data.error?.code ?? 'error',
              data.error?.message ?? r.statusText,
              data.error?.details,
            );
          return data as ExtensionStaged;
        }),
      ),
    );
  };

  const onFolder = (e: ChangeEvent<HTMLInputElement>) => {
    const list = [...(e.target.files ?? [])];
    e.target.value = '';
    if (!list.length) return;
    stage(
      Promise.all(
        list.map(async (f) => ({
          path: f.webkitRelativePath || f.name,
          data: toBase64(await f.arrayBuffer()),
        })),
      ).then((files) => api.post<ExtensionStaged>('/extensions/inspect-folder', { files })),
    );
  };

  const list = q.data ?? [];
  const installed = list.filter((e) => e.installed);
  const available = list.filter((e) => !e.installed);

  return (
    <div>
      <PageHeader
        title="Extensions"
        icon={Puzzle}
        description="Add pages, widgets, lint rules, exporters and more. Extensions run sandboxed with only the permissions you approve. Local files only: there's no marketplace."
        actions={
          owner ? (
            <>
              <input
                ref={zipRef}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={onZip}
                data-testid="ext-zip-input"
              />
              <input
                ref={dirRef}
                type="file"
                className="hidden"
                onChange={onFolder}
                {...({ webkitdirectory: '', directory: '' } as object)}
              />
              <Button size="sm" variant="secondary" onClick={() => zipRef.current?.click()} disabled={busy}>
                <Upload /> Install from zip
              </Button>
              <Button size="sm" variant="secondary" onClick={() => dirRef.current?.click()} disabled={busy}>
                <FolderOpen /> Install from folder
              </Button>
            </>
          ) : null
        }
      />
      {error ? (
        <div className="mb-4">
          <ErrorBox error={error} />
        </div>
      ) : null}
      {!owner ? (
        <p className="mb-4 text-sm text-muted">Only the owner can install or change extensions.</p>
      ) : null}
      {q.isLoading ? <Spinner /> : q.error ? <ErrorBox error={q.error} /> : null}
      {q.data && !installed.length ? (
        <EmptyState title="No extensions installed">
          Install one from a zip or a folder, or try one of the examples below. See extensions/README.md to
          write your own.
        </EmptyState>
      ) : null}
      <div className="space-y-3">
        {installed.map((e) => (
          <ExtensionCard key={e.id} ext={e} owner={owner} onStage={stage} />
        ))}
      </div>
      {available.length ? (
        <>
          <h2 className="mt-6 mb-2 text-sm font-semibold text-muted">
            Available (examples and your dev folder)
          </h2>
          <div className="space-y-3">
            {available.map((e) => (
              <ExtensionCard key={e.id} ext={e} owner={owner} onStage={stage} />
            ))}
          </div>
        </>
      ) : null}
      {staged ? <ApproveDialog staged={staged} onClose={() => setStaged(null)} /> : null}
    </div>
  );
}
