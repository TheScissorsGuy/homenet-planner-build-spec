/**
 * Wiki / Runbooks (§12): markdown pages for "how do I…" knowledge, linked to devices, services
 * and projects. `[[Page title]]` links pages together (and shows backlinks); `[[device:nas-01]]`
 * links a device, which also puts the page on that device's Wiki tab. Search covers titles,
 * bodies and tags; the global Ctrl+K search indexes pages too.
 */
import { useEffect, useMemo, useState } from 'react';
import { BookOpen, FilePlus2, Link2, Pencil, Search, Trash2, X } from 'lucide-react';
import {
  applyWikiTemplate,
  renderWikiRefs,
  WIKI_TEMPLATES,
  type DeviceType,
  type WikiTemplate,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useUrlState } from '@/lib/url-state';
import { useApiMutation, useDevices } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';
import { InternalLink, Markdown } from '@/components/common/Markdown';
import { DOCS_KEYS, useWikiList, useWikiPage, type WikiDetail, type WikiPageRow } from './data';

export default function WikiPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const [url, setUrl] = useUrlState();
  const [q, setQ] = useState('');
  const list = useWikiList(siteId, q.trim() ? { q: q.trim() } : {});
  const all = useWikiList(siteId);
  const slug = url.page ? String(url.page) : null;
  const current = all.data?.find((p) => p.slug === slug) ?? null;
  const [creating, setCreating] = useState(false);

  return (
    <div>
      <PageHeader
        title="Wiki / Runbooks"
        icon={BookOpen}
        description="Step-by-step notes for the jobs you only do once a year. Link pages with [[Page title]] and devices with [[device:name]]."
        actions={
          can('editor') ? (
            <Button onClick={() => setCreating(true)}>
              <FilePlus2 /> New page
            </Button>
          ) : null
        }
      />
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Card className="h-fit p-2">
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute top-2.5 left-2 size-4 text-muted" />
            <Input
              className="pl-8"
              placeholder="Search pages"
              aria-label="Search pages"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          {!list.data ? (
            <Spinner />
          ) : !list.data.length ? (
            <p className="p-2 text-sm text-muted">{q ? 'No pages match.' : 'No pages yet.'}</p>
          ) : (
            <ul className="space-y-0.5" data-testid="wiki-list">
              {list.data.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => setUrl({ page: p.slug }, false)}
                    className={`w-full rounded px-2 py-1.5 text-left text-sm hover:bg-panel-2 ${p.slug === slug ? 'bg-panel-2 font-medium' : ''}`}
                  >
                    <div className="truncate">{p.title}</div>
                    {q && p.excerpt ? <div className="truncate text-xs text-muted">{p.excerpt}</div> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <div className="min-w-0">
          {current ? (
            <PageView key={current.id} id={current.id} onDeleted={() => setUrl({ page: undefined }, false)} />
          ) : slug && all.data ? (
            <EmptyState title="Page not found" icon={BookOpen}>
              No page has the address “{slug}”. It may have been renamed or deleted.
            </EmptyState>
          ) : (
            <EmptyState title="Pick a page" icon={BookOpen}>
              Choose a page on the left, or start one from a template: “Internet is down”, “How to restore the
              NAS”, “After a power cut”…
            </EmptyState>
          )}
        </div>
      </div>
      {creating ? (
        <NewPageDialog
          siteId={siteId}
          onClose={() => setCreating(false)}
          onCreated={(p) => {
            setCreating(false);
            setUrl({ page: p.slug }, false);
          }}
        />
      ) : null}
    </div>
  );
}

function PageView({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const { can } = useApp();
  const [, setUrl] = useUrlState();
  const q = useWikiPage(id);
  const [editing, setEditing] = useState(false);
  const remove = useApiMutation(async () => {
    await api.del(`/wiki/${id}`);
    onDeleted();
  }, DOCS_KEYS);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const d = q.data;
  if (editing)
    return (
      <Editor
        detail={d}
        onDone={(p) => {
          setEditing(false);
          if (p && p.slug !== d.page.slug) setUrl({ page: p.slug }, true);
        }}
      />
    );
  return (
    <Card className="p-5" data-testid="wiki-page">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{d.page.title}</h2>
          <div className="mt-1 flex flex-wrap gap-1">
            {d.page.tags.map((t) => (
              <Badge key={t}>{t}</Badge>
            ))}
          </div>
        </div>
        {can('editor') ? (
          <div className="flex gap-1">
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Delete page"
              onClick={() => {
                if (confirm(`Delete “${d.page.title}”?`)) remove.mutate(undefined);
              }}
            >
              <Trash2 />
            </Button>
          </div>
        ) : null}
      </div>
      <ErrorBox error={remove.error} />
      <Rendered detail={d} />
      {d.links.length || d.backlinks.length ? (
        <div className="mt-6 grid gap-4 border-t border-border pt-3 text-sm sm:grid-cols-2">
          {d.links.length ? (
            <div>
              <div className="mb-1 text-xs font-medium text-muted uppercase">Linked to</div>
              <ul className="space-y-0.5">
                {d.links.map((l) => (
                  <li key={`${l.entityType}:${l.entityId}`} className="flex items-center gap-1">
                    <Link2 className="size-3.5 text-muted" />
                    {l.url ? <InternalLink href={l.url}>{l.label}</InternalLink> : l.label}
                    <span className="text-xs text-muted">{l.entityType.replace(/_/g, ' ')}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {d.backlinks.length ? (
            <div>
              <div className="mb-1 text-xs font-medium text-muted uppercase">Pages that link here</div>
              <ul className="space-y-0.5" data-testid="wiki-backlinks">
                {d.backlinks.map((b) => (
                  <li key={b.id}>
                    <button
                      type="button"
                      className="text-accent hover:underline"
                      onClick={() => setUrl({ page: b.slug }, false)}
                    >
                      {b.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

/** The page body with [[refs]] turned into links (or marked missing). */
function Rendered({ detail, body }: { detail: WikiDetail; body?: string }) {
  const text = body ?? detail.page.body;
  const html = useMemo(() => {
    const byKey = new Map(detail.refs.map((r) => [`${r.kind}:${r.target.toLowerCase()}`, r.url]));
    return renderWikiRefs(text, (r) => byKey.get(`${r.kind}:${r.target.toLowerCase()}`) ?? null);
  }, [text, detail.refs]);
  return text.trim() ? (
    <Markdown>{html}</Markdown>
  ) : (
    <p className="text-sm text-muted">This page is empty.</p>
  );
}

function Editor({ detail, onDone }: { detail: WikiDetail; onDone: (p: WikiPageRow | null) => void }) {
  const p = detail.page;
  const [title, setTitle] = useState(p.title);
  const [body, setBody] = useState(p.body);
  const [tags, setTags] = useState(p.tags.join(', '));
  const [preview, setPreview] = useState(false);
  const save = useApiMutation(async () => {
    const row = await api.patch<WikiPageRow>(`/wiki/${p.id}`, {
      title: title.trim(),
      body,
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    });
    onDone(row);
    return row;
  }, DOCS_KEYS);
  return (
    <Card className="space-y-3 p-4">
      <Field label="Title" htmlFor="wiki-title">
        <Input id="wiki-title" value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs text-muted">
            Markdown. <code>[[Page title]]</code> links a page, <code>[[device:name]]</code> a device (also{' '}
            <code>service:</code>, <code>project:</code>, <code>vlan:</code>, <code>ssid:</code>,{' '}
            <code>rack:</code>, <code>room:</code>).
          </span>
          <Button size="sm" variant="ghost" onClick={() => setPreview((v) => !v)}>
            {preview ? 'Edit' : 'Preview'}
          </Button>
        </div>
        {preview ? (
          <div className="min-h-64 rounded-md border border-border p-3">
            <Rendered detail={detail} body={body} />
            <p className="mt-3 text-xs text-muted">Links added in this edit resolve after saving.</p>
          </div>
        ) : (
          <Textarea
            aria-label="Page text"
            className="min-h-80 font-mono text-[13px]"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        )}
      </div>
      <Field label="Tags" htmlFor="wiki-tags" hint="Comma separated">
        <Input id="wiki-tags" value={tags} onChange={(e) => setTags(e.target.value)} />
      </Field>
      <ErrorBox error={save.error} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onDone(null)}>
          <X /> Cancel
        </Button>
        <Button disabled={!title.trim() || save.isPending} onClick={() => save.mutate(undefined)}>
          Save
        </Button>
      </div>
    </Card>
  );
}

/** Start a page from a template, optionally about one device (fills in its name and links it). */
export function NewPageDialog({
  siteId,
  device,
  onClose,
  onCreated,
}: {
  siteId: string;
  device?: { name: string; type: DeviceType };
  onClose: () => void;
  onCreated: (p: WikiPageRow) => void;
}) {
  const devices = useDevices(siteId);
  const templates = useMemo(
    () =>
      device
        ? [...WIKI_TEMPLATES].sort(
            (a, b) =>
              Number(!!b.forTypes?.includes(device.type)) - Number(!!a.forTypes?.includes(device.type)),
          )
        : WIKI_TEMPLATES,
    [device],
  );
  const [tpl, setTpl] = useState<WikiTemplate>(templates[0]!);
  const [deviceName, setDeviceName] = useState(device?.name ?? '');
  const filled = applyWikiTemplate(tpl, { device: deviceName || undefined });
  const [title, setTitle] = useState(filled.title);
  useEffect(
    () => setTitle(applyWikiTemplate(tpl, { device: deviceName || undefined }).title),
    [tpl, deviceName],
  );
  const needsDevice = tpl.body.includes('{{device}}') || tpl.title.includes('{{device}}');
  const create = useApiMutation(async () => {
    const body = applyWikiTemplate(tpl, { device: deviceName || undefined }).body;
    // A page started from a device links to it even when the template doesn't mention it.
    const withLink =
      device && !body.includes(`[[device:${device.name}]]`)
        ? `${body}\n\nDevice: [[device:${device.name}]]\n`
        : body;
    const p = await api.post<WikiPageRow>('/wiki', {
      siteId,
      title: title.trim(),
      body: withLink.trimStart(),
    });
    onCreated(p);
    return p;
  }, DOCS_KEYS);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="New page"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!title.trim() || create.isPending} onClick={() => create.mutate(undefined)}>
              Create
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Start from">
            <div className="grid gap-1 sm:grid-cols-2">
              {templates.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTpl(t)}
                  className={`rounded-md border p-2 text-left text-sm ${t.key === tpl.key ? 'border-accent bg-panel-2' : 'border-border hover:bg-panel-2'}`}
                >
                  <div className="font-medium">
                    {applyWikiTemplate(t, { device: deviceName || undefined }).title}
                  </div>
                  <div className="text-xs text-muted">{t.description}</div>
                </button>
              ))}
            </div>
          </Field>
          {needsDevice && !device ? (
            <Field label="Device" htmlFor="wiki-device">
              <Select id="wiki-device" value={deviceName} onChange={(e) => setDeviceName(e.target.value)}>
                <option value="">— none —</option>
                {(devices.data ?? []).map((d) => (
                  <option key={d.id} value={d.name}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field label="Title" htmlFor="wiki-new-title">
            <Input id="wiki-new-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
        </div>
        <ErrorBox error={create.error} />
      </DialogContent>
    </Dialog>
  );
}
