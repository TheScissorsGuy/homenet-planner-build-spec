/**
 * Build → Projects (§6.3). Without ?project= this is the index: a status board (drag a card to change its
 * status, or use its menu), spend per year, and filters by status, tag and text. With ?project= it shows
 * the project page.
 */
import { useMemo, useState } from 'react';
import { MoreHorizontal, Plus, Search, Wrench } from 'lucide-react';
import {
  PROJECT_STATUSES,
  PROJECT_STATUS_LABELS,
  formatMoney,
  type Project,
  type ProjectListItem,
  type ProjectStatus,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useProjectSpend, useProjects } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from '@/components/ui/menu';
import { Badge, Card, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';
import { MoneyInput, useProjectMutation } from './common';
import { ProjectPage } from './ProjectPage';

export default function ProjectsPage() {
  const [url, setUrl] = useUrlState();
  const id = url.project ? String(url.project) : null;
  return (
    <>
      {id && id !== 'new' ? <ProjectPage key={id} projectId={id} /> : <ProjectIndex />}
      {id === 'new' ? (
        <ProjectDialog
          project={null}
          onClose={() => setUrl({ project: undefined })}
          onSaved={(p) => setUrl({ project: p.id }, false)}
        />
      ) : null}
    </>
  );
}

function ProjectIndex() {
  const siteId = useSiteId();
  const { can, display } = useApp();
  const [url, setUrl] = useUrlState();
  const projects = useProjects(siteId);
  const spend = useProjectSpend(siteId);
  const status = url.status ? String(url.status) : '';
  const tag = url.tag ? String(url.tag) : '';
  const q = url.q ? String(url.q) : '';
  const [dragging, setDragging] = useState<string | null>(null);
  const move = useProjectMutation(({ id, status: s }: { id: string; status: ProjectStatus }) =>
    api.patch(`/projects/${id}`, { status: s }),
  );

  const all = useMemo(() => projects.data ?? [], [projects.data]);
  const tags = useMemo(() => [...new Set(all.flatMap((p) => p.tags))].sort(), [all]);
  const shown = all.filter(
    (p) =>
      (!status || p.status === status) &&
      (!tag || p.tags.includes(tag)) &&
      (!q || `${p.name} ${p.goal ?? ''}`.toLowerCase().includes(q.toLowerCase())),
  );
  const columns = status ? [status as ProjectStatus] : [...PROJECT_STATUSES];
  const cur = display?.currency;

  return (
    <div>
      <PageHeader
        title="Projects"
        icon={Wrench}
        description="Goals, BOMs with purchase tracking, budgets, tasks, and installing what arrives into Inventory."
        actions={
          can('editor') ? (
            <Button onClick={() => setUrl({ project: 'new' })}>
              <Plus /> New project
            </Button>
          ) : null
        }
      />
      {projects.isLoading ? (
        <Spinner />
      ) : !all.length ? (
        <EmptyState title="No projects yet" icon={Wrench}>
          A project turns a plan into work: a BOM to buy, a budget, tasks, and an install step that adds what
          arrives to Inventory. Start one here, or send a Part Picker build to a project.
        </EmptyState>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-end gap-3">
            <div className="relative w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" />
              <Input
                aria-label="Search projects"
                placeholder="Search projects"
                className="pl-8"
                value={q}
                onChange={(e) => setUrl({ q: e.target.value || undefined })}
              />
            </div>
            <Select
              aria-label="Filter by status"
              className="w-44"
              value={status}
              onChange={(e) => setUrl({ status: e.target.value || undefined })}
            >
              <option value="">All statuses</option>
              {PROJECT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PROJECT_STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Filter by tag"
              className="w-44"
              value={tag}
              onChange={(e) => setUrl({ tag: e.target.value || undefined })}
            >
              <option value="">All tags</option>
              {tags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
            <SpendPerYear rows={spend.data ?? []} currency={cur} />
          </div>
          <ErrorBox error={move.error ? errorMessage(move.error) : null} />
          <div
            className="grid gap-3"
            style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(200px, 1fr))` }}
            data-testid="project-board"
          >
            {columns.map((col) => {
              const cards = shown.filter((p) => p.status === col);
              return (
                <section
                  key={col}
                  aria-label={PROJECT_STATUS_LABELS[col]}
                  onDragOver={(e) => dragging && can('editor') && e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const p = all.find((x) => x.id === dragging);
                    if (p && p.status !== col) move.mutate({ id: p.id, status: col });
                    setDragging(null);
                  }}
                  className={cn(
                    'min-h-40 rounded-lg border border-border bg-panel/40 p-2',
                    dragging && 'border-dashed',
                  )}
                >
                  <h3 className="mb-2 flex items-center justify-between px-1 text-xs font-semibold text-muted uppercase">
                    {PROJECT_STATUS_LABELS[col]}
                    <span className="tabular-nums">{cards.length}</span>
                  </h3>
                  <div className="space-y-2">
                    {cards.map((p) => (
                      <ProjectCard
                        key={p.id}
                        p={p}
                        currency={cur}
                        onOpen={() => setUrl({ project: p.id }, false)}
                        onMove={(s) => move.mutate({ id: p.id, status: s })}
                        draggable={can('editor')}
                        onDragStart={() => setDragging(p.id)}
                        onDragEnd={() => setDragging(null)}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function SpendPerYear({
  rows,
  currency,
}: {
  rows: Array<{ year: number; actualCents: number }>;
  currency?: string;
}) {
  if (!rows.length) return null;
  return (
    <Card className="ml-auto px-3 py-2" aria-label="Spend per year">
      <div className="text-[11px] text-muted">Spent per year</div>
      <div className="flex gap-4 text-sm">
        {rows.map((r) => (
          <span key={r.year} className="tabular-nums">
            <span className="text-muted">{r.year}</span>{' '}
            <span className="font-semibold">{formatMoney(r.actualCents, currency)}</span>
          </span>
        ))}
      </div>
    </Card>
  );
}

function ProjectCard({
  p,
  currency,
  onOpen,
  onMove,
  draggable,
  onDragStart,
  onDragEnd,
}: {
  p: ProjectListItem;
  currency?: string;
  onOpen: () => void;
  onMove: (s: ProjectStatus) => void;
  draggable: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const over = p.budgetCents != null && Math.max(p.actualCents, p.estimateCents) > p.budgetCents;
  return (
    <div
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className="rounded-md border border-border bg-panel p-2.5 shadow-sm"
    >
      <div className="flex items-start gap-1">
        <button onClick={onOpen} className="min-w-0 flex-1 text-left text-sm font-medium hover:underline">
          {p.name}
        </button>
        {draggable ? (
          <Menu>
            <MenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Move ${p.name}`}>
                <MoreHorizontal />
              </Button>
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>Move to</MenuLabel>
              {PROJECT_STATUSES.filter((s) => s !== p.status).map((s) => (
                <MenuItem key={s} onSelect={() => onMove(s)}>
                  {PROJECT_STATUS_LABELS[s]}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        ) : null}
      </div>
      {p.goal ? <p className="mt-0.5 line-clamp-2 text-xs text-muted">{p.goal}</p> : null}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted">
        <span className="tabular-nums">
          {formatMoney(p.actualCents, currency)}
          {p.budgetCents != null ? ` of ${formatMoney(p.budgetCents, currency)}` : ' spent'}
        </span>
        {over ? <Badge tone="danger">over budget</Badge> : null}
        {p.taskCount ? (
          <span>
            · {p.taskCount - p.openTasks}/{p.taskCount} tasks
          </span>
        ) : null}
        {p.dueDate ? <span>· due {p.dueDate}</span> : null}
      </div>
      {p.tags.length ? (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {p.tags.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Create or edit a project's header fields. */
export function ProjectDialog({
  project,
  onClose,
  onSaved,
}: {
  project: Project | null;
  onClose: () => void;
  onSaved?: (p: Project) => void;
}) {
  const siteId = useSiteId();
  const { display } = useApp();
  const [name, setName] = useState(project?.name ?? '');
  const [goal, setGoal] = useState(project?.goal ?? '');
  const [status, setStatus] = useState<ProjectStatus>(project?.status ?? 'idea');
  const [startDate, setStart] = useState(project?.startDate ?? '');
  const [dueDate, setDue] = useState(project?.dueDate ?? '');
  const [budget, setBudget] = useState<number | null>(project?.budgetCents ?? null);
  const [tags, setTags] = useState(project?.tags.join(', ') ?? '');
  const save = useProjectMutation(() => {
    const body = {
      name,
      goal: goal || null,
      status,
      startDate: startDate || null,
      dueDate: dueDate || null,
      budgetCents: budget,
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    };
    return project
      ? api.patch<Project>(`/projects/${project.id}`, body)
      : api.post<Project>('/projects', { ...body, siteId });
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={project ? 'Project details' : 'New project'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!name.trim() || save.isPending}
              onClick={() =>
                save.mutate(undefined, {
                  onSuccess: (p) => {
                    onClose();
                    onSaved?.(p);
                  },
                })
              }
            >
              {project ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="pj-name" className="sm:col-span-2">
            <Input id="pj-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Goal" htmlFor="pj-goal" className="sm:col-span-2">
            <Textarea id="pj-goal" rows={2} value={goal} onChange={(e) => setGoal(e.target.value)} />
          </Field>
          <Field label="Status" htmlFor="pj-status">
            <Select
              id="pj-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as ProjectStatus)}
            >
              {PROJECT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PROJECT_STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={`Budget (${display?.currency ?? 'USD'})`} htmlFor="pj-budget">
            <MoneyInput id="pj-budget" value={budget} onChange={setBudget} placeholder="No budget" />
          </Field>
          <Field label="Start" htmlFor="pj-start">
            <Input id="pj-start" type="date" value={startDate} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="Due" htmlFor="pj-due">
            <Input id="pj-due" type="date" value={dueDate} onChange={(e) => setDue(e.target.value)} />
          </Field>
          <Field label="Tags" htmlFor="pj-tags" hint="Comma-separated" className="sm:col-span-2">
            <Input id="pj-tags" value={tags} onChange={(e) => setTags(e.target.value)} />
          </Field>
        </div>
        <ErrorBox error={save.error ? errorMessage(save.error) : null} />
      </DialogContent>
    </Dialog>
  );
}
