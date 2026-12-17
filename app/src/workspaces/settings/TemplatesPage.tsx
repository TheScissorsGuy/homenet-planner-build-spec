/**
 * Templates (§10.4): reusable devices (with their ports), VLAN sets (with the policy between
 * them), racks (with accessories), builds and projects (with tasks and BOM). Saved from the
 * thing's own page; applied here to make a new one in the current site, on the current branch.
 */
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { LayoutTemplate, Pencil, Play, Trash2 } from 'lucide-react';
import { TEMPLATE_KIND_LABELS, TEMPLATE_KINDS, type TemplateKind, type TemplateView } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation, useTemplates } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tip } from '@/components/ui/menu';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';

/** Everything a new device, VLAN, rack, build or project can show up in. */
const APPLY_KEYS = [
  ['devices'],
  ['device'],
  ['vlans'],
  ['policy'],
  ['racks'],
  ['ops'],
  ['builds'],
  ['build-report'],
  ['projects'],
  ['project'],
  ['lint'],
  ['branches'],
];

export default function TemplatesPage() {
  const { can } = useApp();
  const [url, setUrl] = useUrlState();
  const kind = (url.kind ? String(url.kind) : '') as TemplateKind | '';
  const q = useTemplates();
  const [applying, setApplying] = useState<TemplateView | null>(null);
  const [editing, setEditing] = useState<TemplateView | null>(null);
  const remove = useApiMutation((id: string) => api.del(`/templates/${id}`), [['templates']]);
  const rows = (q.data ?? []).filter((t) => !kind || t.kind === kind);

  return (
    <div>
      <PageHeader
        title="Templates"
        icon={LayoutTemplate}
        description="Save a device, VLAN set, rack, build or project once and reuse it. Use “Save as template” on any of those pages."
        actions={
          <Select
            aria-label="Kind"
            value={kind}
            onChange={(e) => setUrl({ kind: e.target.value || undefined })}
            className="w-40"
          >
            <option value="">All kinds</option>
            {TEMPLATE_KINDS.map((k) => (
              <option key={k} value={k}>
                {TEMPLATE_KIND_LABELS[k]}
              </option>
            ))}
          </Select>
        }
      />
      <ErrorBox error={q.error ?? remove.error} />
      {!q.data ? (
        <Spinner />
      ) : !rows.length ? (
        <EmptyState title="No templates yet" icon={LayoutTemplate}>
          Open a device, the VLANs page, a rack, a build or a project and choose “Save as template”.
        </EmptyState>
      ) : (
        <Card>
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th className="w-28">Kind</Th>
                <Th>Contents</Th>
                <Th className="w-32">Saved</Th>
                <Th className="w-40" />
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <Td>
                    <div className="font-medium">{t.name}</div>
                    {t.description ? <div className="text-xs text-muted">{t.description}</div> : null}
                  </Td>
                  <Td>
                    <Badge tone="neutral">{TEMPLATE_KIND_LABELS[t.kind]}</Badge>
                  </Td>
                  <Td className="text-sm text-muted">{t.summary}</Td>
                  <Td className="text-xs text-muted">{new Date(t.createdAt).toLocaleDateString()}</Td>
                  <Td className="text-right">
                    {can('editor') ? (
                      <span className="flex justify-end gap-1">
                        <Button size="sm" onClick={() => setApplying(t)}>
                          <Play /> Use
                        </Button>
                        <Tip content="Rename">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Rename ${t.name}`}
                            onClick={() => setEditing(t)}
                          >
                            <Pencil />
                          </Button>
                        </Tip>
                        <Tip content="Delete">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Delete ${t.name}`}
                            onClick={() => confirm(`Delete the template "${t.name}"?`) && remove.mutate(t.id)}
                          >
                            <Trash2 />
                          </Button>
                        </Tip>
                      </span>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
      {applying ? <ApplyDialog template={applying} onClose={() => setApplying(null)} /> : null}
      {editing ? <RenameDialog template={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function ApplyDialog({ template: t, onClose }: { template: TemplateView; onClose: () => void }) {
  const app = useApp();
  const navigate = useNavigate();
  const [name, setName] = useState(t.kind === 'vlan_set' ? '' : t.name);
  const [siteId, setSiteId] = useState(app.site?.id ?? '');
  const apply = useApiMutation(
    () =>
      api.post<{ url: string; created: number }>(`/templates/${t.id}/apply`, {
        siteId,
        name: t.kind === 'vlan_set' ? undefined : name,
      }),
    APPLY_KEYS,
  );
  const go = (url: string) => {
    if (siteId !== app.site?.id) app.setSiteId(siteId);
    const [path, query] = url.split('?');
    void navigate({ to: path as '/', search: Object.fromEntries(new URLSearchParams(query ?? '')) as never });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Use “${t.name}”`}
        description={
          t.kind === 'vlan_set'
            ? 'Adds the VLANs the site doesn’t have yet (by number) and the policy between them.'
            : `Makes a new ${TEMPLATE_KIND_LABELS[t.kind].toLowerCase()} from the template (${t.summary}).`
        }
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={(t.kind !== 'vlan_set' && !name.trim()) || !siteId || apply.isPending}
              onClick={() =>
                apply.mutate(undefined, {
                  onSuccess: (r) => {
                    onClose();
                    go(r.url);
                  },
                })
              }
            >
              <Play /> {t.kind === 'vlan_set' ? 'Add VLANs' : 'Create'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {t.kind !== 'vlan_set' ? (
            <Field label="Name" htmlFor="tpl-name">
              <Input id="tpl-name" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
            </Field>
          ) : null}
          <Field label="Site" htmlFor="tpl-site">
            <Select id="tpl-site" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              {app.sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          {app.branch ? (
            <p className="text-xs text-muted">
              This goes on the branch <strong>{app.branch.name}</strong>, not main.
            </p>
          ) : null}
          <ErrorBox error={apply.error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RenameDialog({ template: t, onClose }: { template: TemplateView; onClose: () => void }) {
  const [name, setName] = useState(t.name);
  const [description, setDescription] = useState(t.description ?? '');
  const save = useApiMutation(
    () => api.patch(`/templates/${t.id}`, { name, description: description || null }),
    [['templates']],
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Rename template"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!name.trim() || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Name" htmlFor="tpl-rename">
            <Input id="tpl-rename" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Description" htmlFor="tpl-desc">
            <Textarea
              id="tpl-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          <ErrorBox error={save.error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
