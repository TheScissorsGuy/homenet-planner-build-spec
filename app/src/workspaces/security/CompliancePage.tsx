/**
 * Compliance (§9): the built-in CIS-style home baseline, each control mapped to evidence from
 * the plan (most are answered automatically; the rest you mark yourself), plus any frameworks
 * and controls you add. Export the report as Markdown or CSV.
 */
import { useState } from 'react';
import { ClipboardCheck, Download, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  BASELINE_FRAMEWORK,
  CONTROL_STATUSES,
  CONTROL_STATUS_LABELS,
  type ControlResult,
  type ControlStatus,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { SECURITY_KEYS, useApiMutation, useCompliance } from '@/lib/queries';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { ErrorBox, Field, PageHeader } from '@/components/common/common';
import { RefLink } from '@/workspaces/network/common';
import { CONTROL_TONE } from './common';
import { withBase } from '@/lib/base';

export default function CompliancePage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const q = useCompliance(siteId);
  const [editing, setEditing] = useState<ControlResult | 'new' | null>(null);
  const exportUrl = (format: 'md' | 'csv') =>
    withBase(`/api/v1/security/compliance/export?siteId=${encodeURIComponent(siteId)}&format=${format}`);
  return (
    <div>
      <PageHeader
        title="Compliance"
        icon={ClipboardCheck}
        description="A home security baseline mapped to evidence in your plan, plus your own frameworks and controls."
        actions={
          <>
            <a className={buttonVariants({ variant: 'secondary' })} href={exportUrl('md')} download>
              <Download /> Markdown
            </a>
            <a className={buttonVariants({ variant: 'secondary' })} href={exportUrl('csv')} download>
              <Download /> CSV
            </a>
            {can('editor') ? (
              <Button onClick={() => setEditing('new')}>
                <Plus /> Add control
              </Button>
            ) : null}
          </>
        }
      />
      <ErrorBox error={q.error} />
      {!q.data ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          {q.data.frameworks.map((f) => {
            const controls = q.data.controls.filter((c) => c.framework === f);
            const applicable = controls.filter((c) => c.status !== 'na');
            const met = applicable.filter((c) => c.status === 'pass').length;
            return (
              <Card key={f} data-framework={f}>
                <CardHeader
                  title={f}
                  action={
                    <span className="text-xs text-muted" data-testid="framework-progress">
                      {met} of {applicable.length} met
                    </span>
                  }
                />
                <ul className="divide-y divide-border/60">
                  {controls.map((c) => (
                    <ControlRow key={`${c.key}:${c.status}:${c.notes}`} c={c} onEdit={() => setEditing(c)} />
                  ))}
                </ul>
              </Card>
            );
          })}
        </div>
      )}
      {editing ? (
        <ControlDialog control={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

function ControlRow({ c, onEdit }: { c: ControlResult; onEdit: () => void }) {
  const siteId = useSiteId();
  const { can } = useApp();
  const [notes, setNotes] = useState(c.notes ?? '');
  const put = useApiMutation(
    (v: { status: ControlStatus; notes: string | null }) =>
      c.custom
        ? api.patch(`/compliance/controls/${c.id}`, v)
        : api.put(`/security/compliance/baseline/${c.key}`, { siteId, ...v }),
    SECURITY_KEYS,
  );
  const remove = useApiMutation(() => api.del(`/compliance/controls/${c.id}`), SECURITY_KEYS);
  const editor = can('editor');
  return (
    <li className="flex flex-wrap items-start gap-3 px-4 py-2.5" data-control={c.key}>
      <span className="w-14 shrink-0 font-mono text-xs text-muted">{c.key}</span>
      <div className="min-w-56 flex-1">
        <div className="flex items-center gap-2 text-sm font-medium">
          {c.title}
          {c.auto ? (
            <Badge tone="info" title="Answered from the plan">
              auto
            </Badge>
          ) : null}
        </div>
        {c.description ? <p className="text-xs text-muted">{c.description}</p> : null}
        {c.evidence ? (
          <p className="mt-0.5 text-xs">
            {c.href ? <RefLink url={c.href}>{c.evidence}</RefLink> : c.evidence}
          </p>
        ) : null}
        {editor ? (
          <Input
            className="mt-1 h-7 max-w-md text-xs"
            placeholder="Notes"
            aria-label={`Notes for ${c.key}`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => {
              if (notes.trim() !== (c.notes ?? ''))
                put.mutate({ status: c.status, notes: notes.trim() || null });
            }}
          />
        ) : c.notes ? (
          <p className="mt-0.5 text-xs text-muted italic">{c.notes}</p>
        ) : null}
        <ErrorBox error={put.error ?? remove.error} />
      </div>
      <div className="flex items-center gap-1">
        {editor && !c.auto ? (
          <Select
            className="h-7 w-32 text-xs"
            aria-label={`Status of ${c.key}`}
            value={c.status}
            onChange={(e) =>
              put.mutate({ status: e.target.value as ControlStatus, notes: notes.trim() || null })
            }
          >
            {CONTROL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {CONTROL_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        ) : (
          <Badge tone={CONTROL_TONE[c.status]}>{CONTROL_STATUS_LABELS[c.status]}</Badge>
        )}
        {editor && c.custom ? (
          <>
            <Button size="icon-sm" variant="ghost" aria-label={`Edit ${c.key}`} onClick={onEdit}>
              <Pencil />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Delete ${c.key}`}
              onClick={() => {
                if (confirm(`Delete control ${c.key}?`)) remove.mutate();
              }}
            >
              <Trash2 />
            </Button>
          </>
        ) : null}
      </div>
    </li>
  );
}

function ControlDialog({ control: c, onClose }: { control: ControlResult | null; onClose: () => void }) {
  const siteId = useSiteId();
  const q = useCompliance(siteId);
  const custom = (q.data?.frameworks ?? []).filter((f) => f !== BASELINE_FRAMEWORK);
  const [v, setV] = useState({
    framework: c?.framework ?? custom[0] ?? '',
    controlKey: c?.key ?? '',
    title: c?.title ?? '',
    description: c?.description ?? '',
  });
  const set = (k: keyof typeof v, x: string) => setV((p) => ({ ...p, [k]: x }));
  const save = useApiMutation(
    () =>
      c
        ? api.patch(`/compliance/controls/${c.id}`, {
            title: v.title.trim(),
            description: v.description.trim() || null,
          })
        : api.post('/compliance/controls', {
            siteId,
            framework: v.framework.trim(),
            controlKey: v.controlKey.trim(),
            title: v.title.trim(),
            description: v.description.trim() || null,
          }),
    SECURITY_KEYS,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={c ? `Edit ${c.key}` : 'Add a control'}
        description={c ? undefined : 'Type a new framework name to start one, or add to an existing one.'}
        footer={
          <Button
            disabled={!v.framework.trim() || !v.controlKey.trim() || !v.title.trim() || save.isPending}
            onClick={() => save.mutate(undefined, { onSuccess: onClose })}
          >
            Save
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Framework" htmlFor="ctl-fw">
            <Input
              id="ctl-fw"
              list="ctl-fw-list"
              disabled={!!c}
              value={v.framework}
              onChange={(e) => set('framework', e.target.value)}
            />
            <datalist id="ctl-fw-list">
              {custom.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </Field>
          <Field label="Control ID" htmlFor="ctl-key">
            <Input
              id="ctl-key"
              disabled={!!c}
              placeholder="ISP-1"
              value={v.controlKey}
              onChange={(e) => set('controlKey', e.target.value)}
            />
          </Field>
          <Field label="Title" htmlFor="ctl-title" className="sm:col-span-2">
            <Input id="ctl-title" value={v.title} onChange={(e) => set('title', e.target.value)} />
          </Field>
          <Field label="Description" htmlFor="ctl-desc" className="sm:col-span-2">
            <Textarea
              id="ctl-desc"
              rows={3}
              value={v.description}
              onChange={(e) => set('description', e.target.value)}
            />
          </Field>
        </div>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}
