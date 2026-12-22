/**
 * Connect › API & Webhooks (§13.5): personal API tokens (shown once, stored hashed), outbound
 * webhooks with signed deliveries and retries, and how to point an MCP client at this server.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound, Plus, RotateCw, Send, Trash2, Webhook } from 'lucide-react';
import {
  TOKEN_SCOPE_INFO,
  TOKEN_SCOPES,
  WEBHOOK_EVENTS,
  type ApiTokenView,
  type TokenScope,
  type WebhookDeliveryView,
  type WebhookView,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation, usePublicOrigin } from '@/lib/queries';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { withBase } from '@/lib/base';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast('Copy failed: select the text and copy it yourself', 'error');
  }
}

// ------------------------------------------------------------------------------------- tokens

function TokensCard() {
  const app = useApp();
  const tokens = useQuery({ queryKey: ['tokens'], queryFn: () => api.get<ApiTokenView[]>('/tokens') });
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<TokenScope[]>(['read']);
  const [days, setDays] = useState('90');
  const [issued, setIssued] = useState<string | null>(null);
  const create = useApiMutation(
    () =>
      api.post<{ token: string }>('/tokens', {
        name,
        scopes,
        expiresInDays: days === 'never' ? null : Number(days),
      }),
    [['tokens']],
  );
  const revoke = useApiMutation((id: string) => api.del(`/tokens/${id}`), [['tokens']]);
  const offered = TOKEN_SCOPES.filter((s) => s !== 'admin' || app.can('owner'));

  return (
    <Card className="mb-4">
      <CardHeader title="API tokens" />
      <div className="space-y-3 p-4">
        <p className="text-sm text-muted">
          Send a token as <Mono>Authorization: Bearer hnp_…</Mono>. It acts as you, never above your own role,
          and only with the scopes you tick. Only a hash is kept: copy it now, it is shown once.
        </p>
        <ErrorBox error={create.error ?? revoke.error ?? tokens.error} />
        {issued ? (
          <div className="rounded-md border border-ok/40 bg-ok/10 p-3 text-sm" role="status">
            <div className="mb-1 font-medium">Your new token. Copy it now; it won't be shown again.</div>
            <div className="flex items-center gap-2">
              <code className="font-mono text-[12.5px] break-all" data-testid="new-token">
                {issued}
              </code>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void copy(issued, 'Token')}
                aria-label="Copy token"
              >
                <Copy className="size-4" />
              </Button>
            </div>
          </div>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Name">
            <Input
              aria-label="Name"
              value={name}
              placeholder="Grafana, scripts…"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Expires">
            <Select value={days} onChange={(e) => setDays(e.target.value)} aria-label="Expires">
              <option value="30">in 30 days</option>
              <option value="90">in 90 days</option>
              <option value="365">in a year</option>
              <option value="never">never</option>
            </Select>
          </Field>
          <fieldset className="flex flex-wrap gap-3 pb-2">
            <legend className="sr-only">Scopes</legend>
            {offered.map((s) => (
              <label
                key={s}
                className="flex items-center gap-1.5 text-sm"
                title={TOKEN_SCOPE_INFO[s].description}
              >
                <Checkbox
                  checked={scopes.includes(s)}
                  onChange={(e) =>
                    setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s))
                  }
                />
                {TOKEN_SCOPE_INFO[s].label}
              </label>
            ))}
          </fieldset>
          <Button
            disabled={!name.trim() || !scopes.length || create.isPending}
            onClick={() =>
              create.mutate(undefined, {
                onSuccess: (r) => {
                  setIssued(r.token);
                  setName('');
                },
              })
            }
          >
            <KeyRound className="size-4" /> Create token
          </Button>
        </div>
      </div>
      {tokens.data?.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Token</Th>
              <Th>Scopes</Th>
              {app.can('owner') ? <Th>User</Th> : null}
              <Th>Last used</Th>
              <Th>Expires</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {tokens.data.map((t) => (
              <tr key={t.id}>
                <Td className="font-medium">{t.name}</Td>
                <Td>
                  <Mono>{t.prefix}…</Mono>
                </Td>
                <Td>
                  <div className="flex flex-wrap gap-1">
                    {t.scopes.map((s) => (
                      <Badge key={s}>{s}</Badge>
                    ))}
                  </div>
                </Td>
                {app.can('owner') ? <Td>{t.userName}</Td> : null}
                <Td>{when(t.lastUsedAt)}</Td>
                <Td>
                  {t.expired ? <Badge tone="warn">expired</Badge> : t.expiresAt ? when(t.expiresAt) : 'never'}
                </Td>
                <Td className="text-right">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Revoke ${t.name}`}
                    onClick={() => {
                      if (confirm(`Revoke "${t.name}"? Anything using it stops working.`))
                        revoke.mutate(t.id);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <div className="px-4 pb-4 text-sm text-muted">No tokens yet.</div>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------------- webhooks

function Deliveries({ hook }: { hook: WebhookView }) {
  const q = useQuery({
    queryKey: ['webhooks', hook.id, 'deliveries'],
    queryFn: () => api.get<WebhookDeliveryView[]>(`/webhooks/${hook.id}/deliveries`),
    refetchInterval: 5000,
  });
  const retry = useApiMutation(
    () => api.post<{ queued: number }>(`/webhooks/${hook.id}/retry`),
    [['webhooks']],
  );
  const secret = useApiMutation(() => api.get<{ secret: string }>(`/webhooks/${hook.id}/secret`));
  const failed = q.data?.filter((d) => d.status === 'failed').length ?? 0;
  return (
    <div className="space-y-2 border-t border-border bg-panel-2/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={!failed}
          onClick={() => retry.mutate(undefined, { onSuccess: (r) => toast(`${r.queued} queued again`) })}
        >
          <RotateCw className="size-4" /> Retry failed ({failed})
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            secret.mutate(undefined, { onSuccess: (r) => void copy(r.secret, 'Signing secret') })
          }
        >
          <Copy className="size-4" /> Copy signing secret
        </Button>
        <span className="text-xs text-muted">
          Check <Mono>X-HomeNet-Signature: sha256=HMAC(secret, "timestamp.body")</Mono> with{' '}
          <Mono>X-HomeNet-Timestamp</Mono>.
        </span>
      </div>
      {q.data?.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Event</Th>
              <Th>Status</Th>
              <Th>Tries</Th>
              <Th>Response</Th>
              <Th>When</Th>
            </tr>
          </thead>
          <tbody>
            {q.data.map((d) => (
              <tr key={d.id}>
                <Td>
                  <Mono>{d.event}</Mono>
                </Td>
                <Td>
                  <Badge tone={d.status === 'ok' ? 'ok' : d.status === 'failed' ? 'danger' : 'info'}>
                    {d.status}
                  </Badge>
                </Td>
                <Td>{d.attempts}</Td>
                <Td className="max-w-[24rem] truncate" title={d.error ?? undefined}>
                  {d.responseCode ?? ''} {d.error ?? ''}
                </Td>
                <Td>{when(d.updatedAt)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <div className="text-sm text-muted">No deliveries yet.</div>
      )}
    </div>
  );
}

function WebhooksCard() {
  const app = useApp();
  const hooks = useQuery({ queryKey: ['webhooks'], queryFn: () => api.get<WebhookView[]>('/webhooks') });
  const [f, setF] = useState({ name: '', url: '', events: ['*'] as string[], thisSite: false });
  const [open, setOpen] = useState<string | null>(null);
  const create = useApiMutation(
    () =>
      api.post('/webhooks', {
        name: f.name,
        url: f.url,
        events: f.events,
        siteId: f.thisSite ? (app.site?.id ?? null) : null,
      }),
    [['webhooks']],
  );
  const patch = useApiMutation(
    (v: { id: string; enabled: boolean }) => api.patch(`/webhooks/${v.id}`, { enabled: v.enabled }),
    [['webhooks']],
  );
  const del = useApiMutation((id: string) => api.del(`/webhooks/${id}`), [['webhooks']]);
  const test = useApiMutation(
    (id: string) =>
      api.post<{ ok: boolean; code: number | null; error: string | null }>(`/webhooks/${id}/test`),
    [['webhooks']],
  );
  const toggle = (ev: string) => {
    if (ev === '*') return setF({ ...f, events: ['*'] });
    const rest = f.events.filter((x) => x !== '*');
    const next = rest.includes(ev) ? rest.filter((x) => x !== ev) : [...rest, ev];
    setF({ ...f, events: next.length ? next : ['*'] });
  };

  return (
    <Card className="mb-4">
      <CardHeader title="Webhooks" />
      <div className="space-y-3 p-4">
        <p className="text-sm text-muted">
          HomeNet POSTs JSON to these URLs when things change. LAN addresses only, unless the host is listed
          in <Mono>ALLOW_OUTBOUND_HOSTS</Mono>. Failed deliveries are retried after 10 s, 1 min and 5 min.
        </p>
        <ErrorBox error={create.error ?? patch.error ?? del.error ?? test.error ?? hooks.error} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name">
            <Input
              aria-label="Name"
              value={f.name}
              onChange={(e) => setF({ ...f, name: e.target.value })}
              placeholder="Home Assistant"
            />
          </Field>
          <Field label="URL">
            <Input
              aria-label="URL"
              value={f.url}
              onChange={(e) => setF({ ...f, url: e.target.value })}
              placeholder="http://homeassistant.lan:8123/api/webhook/homenet"
            />
          </Field>
        </div>
        <fieldset className="flex flex-wrap gap-3">
          <legend className="mb-1 text-xs text-muted">Events</legend>
          {(['*', ...WEBHOOK_EVENTS] as string[]).map((ev) => (
            <label key={ev} className="flex items-center gap-1.5 text-sm">
              <Checkbox checked={f.events.includes(ev)} onChange={() => toggle(ev)} />
              {ev === '*' ? 'Everything' : <Mono>{ev}</Mono>}
            </label>
          ))}
        </fieldset>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-1.5 text-sm">
            <Checkbox checked={f.thisSite} onChange={(e) => setF({ ...f, thisSite: e.target.checked })} />
            Only events from {app.site?.name ?? 'this site'}
          </label>
          <Button
            disabled={!f.name.trim() || !f.url.trim() || create.isPending}
            onClick={() => create.mutate(undefined, { onSuccess: () => setF({ ...f, name: '', url: '' }) })}
          >
            <Plus className="size-4" /> Add webhook
          </Button>
        </div>
      </div>
      {hooks.data?.length ? (
        <div className="divide-y divide-border border-t border-border">
          {hooks.data.map((h) => (
            <div key={h.id}>
              <div className="flex flex-wrap items-center gap-3 px-4 py-2">
                <button
                  className="min-w-0 flex-1 text-left"
                  onClick={() => setOpen(open === h.id ? null : h.id)}
                  aria-expanded={open === h.id}
                >
                  <div className="font-medium">{h.name}</div>
                  <div className="truncate text-xs text-muted">
                    {h.url} · {h.events.join(', ')}
                  </div>
                </button>
                {h.lastStatus ? (
                  <Badge tone={h.lastStatus === 'ok' ? 'ok' : 'danger'} title={h.lastError ?? undefined}>
                    last {h.lastStatus}
                  </Badge>
                ) : null}
                <label className="flex items-center gap-1.5 text-sm">
                  <Checkbox
                    checked={h.enabled}
                    onChange={(e) => patch.mutate({ id: h.id, enabled: e.target.checked })}
                    aria-label={`Enable ${h.name}`}
                  />
                  On
                </label>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    test.mutate(h.id, {
                      onSuccess: (r) =>
                        toast(
                          r.ok ? `Test delivered (HTTP ${r.code})` : `Test failed: ${r.error ?? r.code}`,
                          r.ok ? 'info' : 'error',
                        ),
                    })
                  }
                >
                  <Send className="size-4" /> Test
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Delete ${h.name}`}
                  onClick={() => {
                    if (confirm(`Delete the webhook "${h.name}"?`)) del.mutate(h.id);
                  }}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
              {open === h.id ? <Deliveries hook={h} /> : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="px-4 pb-4 text-sm text-muted">No webhooks yet.</div>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------------- MCP

function McpCard() {
  const origin = usePublicOrigin();
  const config = JSON.stringify(
    {
      mcpServers: {
        homenet: { type: 'http', url: `${origin}/mcp`, headers: { Authorization: 'Bearer hnp_…' } },
      },
    },
    null,
    2,
  );
  return (
    <Card className="mb-4">
      <CardHeader title="MCP server" />
      <div className="space-y-3 p-4 text-sm">
        <p className="text-muted">
          AI tools that speak the Model Context Protocol can read this plan at <Mono>{origin}/mcp</Mono>{' '}
          (Streamable HTTP). Create a token with the <b>MCP</b> scope and give it to the client. Tools: search
          the plan, list and inspect devices, network summary, access paths, blast radius, lint issues,
          catalog search, and <Mono>propose_changes</Mono>, which only ever creates a new plan branch for you
          to review and merge.
        </p>
        <pre className="overflow-x-auto rounded-md bg-panel-2 p-3 font-mono text-xs">{config}</pre>
        <Button size="sm" variant="secondary" onClick={() => void copy(config, 'Client config')}>
          <Copy className="size-4" /> Copy client config
        </Button>
      </div>
    </Card>
  );
}

export default function ApiPage() {
  const app = useApp();
  if (app.authDisabled)
    return (
      <div>
        <PageHeader title="API & Webhooks" icon={Webhook} />
        <EmptyState title="Tokens need login">
          The server runs with <Mono>AUTH_DISABLED=true</Mono>, so the API is open to anyone who can reach it
          and tokens are not used. Turn login on to issue tokens. Interactive docs are at{' '}
          <a className="underline" href={withBase('/api/docs')}>
            /api/docs
          </a>
          .
        </EmptyState>
        {app.can('owner') ? <WebhooksCard /> : null}
        <McpCard />
      </div>
    );
  return (
    <div>
      <PageHeader
        title="API & Webhooks"
        icon={Webhook}
        description={
          <>
            Tokens for scripts and integrations, webhooks for events, and the MCP server. Interactive API docs
            are at{' '}
            <a className="underline" href={withBase('/api/docs')}>
              /api/docs
            </a>
            .
          </>
        }
      />
      <TokensCard />
      {app.can('owner') ? <WebhooksCard /> : null}
      <McpCard />
    </div>
  );
}
