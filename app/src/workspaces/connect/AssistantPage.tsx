/**
 * Connect › AI Assistant (§13.6): chat with a local LLM (Ollama or any OpenAI-compatible LAN
 * endpoint) about the plan. Answers cite the objects they used; proposed changes land on a new
 * plan branch, never on main. Off until an owner points it at an endpoint.
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Bot, GitBranch, PlugZap, Send, Trash2, Wrench } from 'lucide-react';
import type { AssistantReply, AssistantSettings } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation } from '@/lib/queries';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { InternalLink, Markdown } from '@/components/common/Markdown';

type SettingsView = AssistantSettings & { apiKeySet: boolean };
type Turn = { role: 'user'; content: string } | ({ role: 'assistant' } & AssistantReply);

const EXAMPLES = [
  'Which IoT devices can reach the internet?',
  'What breaks if the NAS dies?',
  'Plan a camera VLAN and give me a parts list.',
];

function SettingsCard({ s }: { s: SettingsView }) {
  const [d, setD] = useState(s);
  useEffect(() => setD(s), [s]);
  const save = useApiMutation(
    (b: Partial<AssistantSettings>) => api.put('/assistant/settings', b),
    [['assistant']],
  );
  const test = useApiMutation(() =>
    api.post<{ ok: boolean; models: string[]; error: string | null }>('/assistant/test'),
  );
  return (
    <Card className="mb-4">
      <CardHeader title="Model endpoint" />
      <div className="space-y-3 p-4">
        <p className="text-sm text-muted">
          Any OpenAI-compatible endpoint on your LAN: Ollama (<Mono>http://ollama.lan:11434/v1</Mono>),
          llama.cpp, vLLM or LM Studio. Nothing is sent anywhere else unless you add its host to{' '}
          <Mono>ALLOW_OUTBOUND_HOSTS</Mono>. If it needs a key, put the key in an environment variable on the
          server and name the variable here; the key itself is never stored.
        </p>
        <ErrorBox error={save.error ?? test.error} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Base URL">
            <Input
              aria-label="Base URL"
              value={d.baseUrl}
              placeholder="http://ollama.lan:11434/v1"
              onChange={(e) => setD({ ...d, baseUrl: e.target.value })}
            />
          </Field>
          <Field label="Model">
            <Input
              aria-label="Model"
              value={d.model}
              placeholder="llama3.1:8b"
              onChange={(e) => setD({ ...d, model: e.target.value })}
            />
          </Field>
          <Field
            label="API key variable"
            hint={d.apiKeyEnv ? (s.apiKeySet ? 'Set on the server' : 'Not set') : 'Optional'}
          >
            <Input
              aria-label="API key variable"
              value={d.apiKeyEnv}
              placeholder="LLM_API_KEY"
              onChange={(e) => setD({ ...d, apiKeyEnv: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field
            label="Mode"
            hint="Auto uses tools and falls back to a plan summary for models without them."
          >
            <Select
              value={d.mode}
              onChange={(e) => setD({ ...d, mode: e.target.value as AssistantSettings['mode'] })}
              aria-label="Mode"
            >
              <option value="auto">Auto</option>
              <option value="tools">Tools only</option>
              <option value="context">Plan summary only</option>
            </Select>
          </Field>
          <Field label="Max tool calls per answer">
            <Input
              aria-label="Max tool calls per answer"
              type="number"
              value={d.maxToolCalls}
              onChange={(e) => setD({ ...d, maxToolCalls: Number(e.target.value) || 1 })}
            />
          </Field>
          <Field label="Timeout (s)">
            <Input
              aria-label="Timeout (s)"
              type="number"
              value={d.timeoutSec}
              onChange={(e) => setD({ ...d, timeoutSec: Number(e.target.value) || 120 })}
            />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-sm">
            <Checkbox checked={d.enabled} onChange={(e) => setD({ ...d, enabled: e.target.checked })} />
            Assistant on
          </label>
          <Button
            disabled={save.isPending}
            onClick={() => {
              const { apiKeySet: _k, ...body } = d;
              save.mutate(body, { onSuccess: () => toast('Assistant settings saved') });
            }}
          >
            Save
          </Button>
          <Button
            variant="secondary"
            disabled={!s.baseUrl || test.isPending}
            onClick={() =>
              test.mutate(undefined, {
                onSuccess: (r) =>
                  toast(
                    r.ok ? `Connected: ${r.models.length} model(s)` : `Not working: ${r.error}`,
                    r.ok ? 'info' : 'error',
                  ),
              })
            }
          >
            <PlugZap className="size-4" /> Test connection
          </Button>
          {test.data?.models.length ? (
            <span className="text-xs text-muted">Models: {test.data.models.join(', ')}</span>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

function Answer({ t }: { t: Extract<Turn, { role: 'assistant' }> }) {
  const app = useApp();
  const navigate = useNavigate();
  return (
    <div className="space-y-2">
      <Markdown>{t.content}</Markdown>
      {t.branch ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-accent/40 bg-accent/10 p-2 text-sm">
          <GitBranch className="size-4" />
          Proposed {t.branch.changes} change(s) on the branch <b>{t.branch.name}</b>. Main is unchanged.
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              app.setBranchId(t.branch!.id);
              void navigate({ to: '/build/branches' });
            }}
          >
            Review branch
          </Button>
        </div>
      ) : null}
      {t.citations.length ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-muted">Sources:</span>
          {t.citations.map((c) =>
            c.url ? (
              <InternalLink key={`${c.type}:${c.id}`} href={c.url}>
                {c.name}
              </InternalLink>
            ) : (
              <span key={`${c.type}:${c.id}`}>{c.name}</span>
            ),
          )}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted">
        <Badge>{t.mode === 'tools' ? 'tools' : 'plan summary'}</Badge>
        <span>{t.model}</span>
        {t.toolCalls.map((c, i) => (
          <Badge key={i} tone={c.ok ? 'neutral' : 'warn'} title={c.error}>
            <Wrench className="size-3" />
            {c.name}
          </Badge>
        ))}
        {t.note ? <span>· {t.note}</span> : null}
      </div>
    </div>
  );
}

function Chat() {
  const app = useApp();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const ask = useApiMutation((messages: Array<{ role: 'user' | 'assistant'; content: string }>) =>
    api.post<AssistantReply>('/assistant/chat', { siteId: app.site?.id, messages }),
  );
  // Braces: newer browsers return a Promise from scrollIntoView, which React would take as a cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [turns.length, ask.isPending]);

  const send = (text: string) => {
    const q = text.trim();
    if (!q || ask.isPending) return;
    const next: Turn[] = [...turns, { role: 'user', content: q }];
    setTurns(next);
    setDraft('');
    // Keep the conversation short enough for small local models.
    const history = next.slice(-20).map((t) => ({ role: t.role, content: t.content }));
    ask.mutate(history, { onSuccess: (r) => setTurns((cur) => [...cur, { role: 'assistant', ...r }]) });
  };

  return (
    <Card>
      <CardHeader
        title="Chat"
        action={
          turns.length ? (
            <Button size="sm" variant="ghost" onClick={() => setTurns([])}>
              <Trash2 className="size-4" /> Clear
            </Button>
          ) : null
        }
      />
      <div className="space-y-4 p-4" aria-live="polite">
        {!turns.length ? (
          <div className="flex flex-wrap gap-2">
            {EXAMPLES.map((e) => (
              <Button key={e} size="sm" variant="secondary" onClick={() => send(e)}>
                {e}
              </Button>
            ))}
          </div>
        ) : null}
        {turns.map((t, i) => (
          <div key={i} className={t.role === 'user' ? 'flex justify-end' : ''}>
            {t.role === 'user' ? (
              <div className="max-w-[80%] rounded-lg bg-accent/15 px-3 py-2 text-sm whitespace-pre-wrap">
                {t.content}
              </div>
            ) : (
              <div className="rounded-lg border border-border p-3" data-testid="assistant-answer">
                <Answer t={t} />
              </div>
            )}
          </div>
        ))}
        {ask.isPending ? (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Spinner /> Thinking… local models can take a while.
          </div>
        ) : null}
        <ErrorBox error={ask.error} />
        <div ref={end} />
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send(draft);
          }}
        >
          <Textarea
            className="min-h-12 flex-1"
            value={draft}
            placeholder="Ask about your network…"
            aria-label="Message"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send(draft);
              }
            }}
          />
          <Button type="submit" disabled={!draft.trim() || ask.isPending} aria-label="Send">
            <Send className="size-4" />
          </Button>
        </form>
      </div>
    </Card>
  );
}

export default function AssistantPage() {
  const app = useApp();
  const s = useQuery({
    queryKey: ['assistant', 'settings'],
    queryFn: () => api.get<SettingsView>('/assistant/settings'),
  });
  return (
    <div>
      <PageHeader
        title="AI Assistant"
        icon={Bot}
        description="Ask a local model about your plan. Answers cite what they used; changes go to a new branch."
      />
      <ErrorBox error={s.error} />
      {s.data && app.can('owner') ? <SettingsCard s={s.data} /> : null}
      {!s.data ? null : s.data.enabled ? (
        <Chat />
      ) : (
        <EmptyState title="The assistant is off" icon={Bot}>
          {app.can('owner')
            ? 'Point it at a model endpoint on your LAN above and turn it on.'
            : 'An owner can turn it on and point it at a local model.'}
        </EmptyState>
      )}
    </div>
  );
}
