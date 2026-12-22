/**
 * Read-only share links (§14): the whole site, one view, or a kiosk dashboard, with an expiry.
 * The link's token is shown once (only its hash is stored); revoke any time.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Link2, Trash2 } from 'lucide-react';
import { SHARE_VIEWS, type ShareLinkView, type ShareScope, type ShareView } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation, usePublicOrigin } from '@/lib/queries';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field, Mono } from '@/components/common/common';

const VIEWS = Object.keys(SHARE_VIEWS) as ShareView[];

function what(l: Pick<ShareLinkView, 'scope' | 'view'>): string {
  if (l.scope === 'kiosk') return 'Kiosk dashboard';
  if (l.scope === 'view' && l.view) return SHARE_VIEWS[l.view].label;
  return 'Whole site (read-only)';
}

export function ShareLinksPanel({
  scopes,
  title = 'Share links',
  intro,
}: {
  scopes: ShareScope[];
  title?: string;
  intro?: string;
}) {
  const app = useApp();
  const siteId = app.site?.id ?? '';
  const links = useQuery({
    queryKey: ['share-links', siteId],
    queryFn: () => api.get<ShareLinkView[]>('/share-links', { siteId }),
    enabled: !!siteId,
  });
  const [f, setF] = useState({ name: '', scope: scopes[0]!, view: VIEWS[0]!, days: 7 });
  const [made, setMade] = useState<string | null>(null);
  const origin = usePublicOrigin();
  const create = useApiMutation(
    () =>
      api.post<{ url: string }>('/share-links', {
        siteId,
        name: f.name,
        scope: f.scope,
        view: f.scope === 'view' ? f.view : null,
        expiresInDays: f.days,
      }),
    [['share-links']],
  );
  const revoke = useApiMutation((id: string) => api.post(`/share-links/${id}/revoke`), [['share-links']]);
  const del = useApiMutation((id: string) => api.del(`/share-links/${id}`), [['share-links']]);
  const shown = (links.data ?? []).filter((l) => scopes.includes(l.scope));

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Link copied');
    } catch {
      toast('Copy failed: select the link and copy it yourself', 'error');
    }
  };

  return (
    <Card className="mb-4">
      <CardHeader title={title} />
      <div className="space-y-3 p-4">
        <p className="text-sm text-muted">
          {intro ??
            'Anyone with the link can look, never change anything, and only on main. Links expire; revoke one any time.'}
        </p>
        <ErrorBox error={create.error ?? revoke.error ?? del.error ?? links.error} />
        {made ? (
          <div className="rounded-md border border-ok/40 bg-ok/10 p-3 text-sm" role="status">
            <div className="mb-1 font-medium">Here's the link. It is shown once.</div>
            <div className="flex items-center gap-2">
              <code className="font-mono text-[12.5px] break-all" data-testid="share-url">
                {made}
              </code>
              <Button size="sm" variant="ghost" aria-label="Copy link" onClick={() => void copy(made)}>
                <Copy className="size-4" />
              </Button>
            </div>
          </div>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Name">
            <Input
              aria-label="Name"
              value={f.name}
              placeholder={scopes.includes('kiosk') ? 'Hallway tablet' : 'For the electrician'}
              onChange={(e) => setF({ ...f, name: e.target.value })}
            />
          </Field>
          {scopes.length > 1 ? (
            <Field label="Shows">
              <Select
                aria-label="Shows"
                value={f.scope === 'view' ? f.view : f.scope}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'site' || v === 'kiosk') setF({ ...f, scope: v });
                  else setF({ ...f, scope: 'view', view: v as ShareView });
                }}
              >
                {scopes.includes('site') ? <option value="site">Whole site</option> : null}
                {scopes.includes('view')
                  ? VIEWS.map((v) => (
                      <option key={v} value={v}>
                        {SHARE_VIEWS[v].label}
                      </option>
                    ))
                  : null}
              </Select>
            </Field>
          ) : null}
          <Field label="Expires after (days)">
            <Input
              aria-label="Expires after (days)"
              type="number"
              min={1}
              max={365}
              value={f.days}
              onChange={(e) => setF({ ...f, days: Number(e.target.value) || 1 })}
            />
          </Field>
          <Button
            disabled={!f.name.trim() || !siteId || create.isPending}
            onClick={() =>
              create.mutate(undefined, {
                onSuccess: (r) => {
                  setMade(`${origin}${r.url}`);
                  setF({ ...f, name: '' });
                },
              })
            }
          >
            <Link2 className="size-4" /> Create link
          </Button>
        </div>
      </div>
      {shown.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Shows</Th>
              <Th>Status</Th>
              <Th>Used</Th>
              <Th>Expires</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {shown.map((l) => (
              <tr key={l.id}>
                <Td className="font-medium">
                  {l.name} <Mono className="text-muted">{l.prefix}…</Mono>
                </Td>
                <Td>{what(l)}</Td>
                <Td>
                  {l.active ? (
                    <Badge tone="ok">active</Badge>
                  ) : (
                    <Badge tone="warn">{l.revokedAt ? 'revoked' : 'expired'}</Badge>
                  )}
                </Td>
                <Td>
                  {l.uses}× {l.lastUsedAt ? `· ${new Date(l.lastUsedAt).toLocaleString()}` : ''}
                </Td>
                <Td>{new Date(l.expiresAt).toLocaleDateString()}</Td>
                <Td className="text-right whitespace-nowrap">
                  {l.active ? (
                    <Button size="sm" variant="secondary" onClick={() => revoke.mutate(l.id)}>
                      Revoke
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete ${l.name}`}
                    onClick={() => del.mutate(l.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <div className="px-4 pb-4 text-sm text-muted">No links yet.</div>
      )}
    </Card>
  );
}
