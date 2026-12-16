/** One project (§6.3): header, actions, and the BOM / Budget / Tasks / Timeline / Places / Notes tabs. */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, FileDown, GitBranch, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { formatMoney, type ProjectDetail } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useProject } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { Badge, Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ErrorBox } from '@/components/common/common';
import { ProjectStatusBadge, useProjectMutation } from './common';
import { ProjectDialog } from './ProjectsPage';
import { BomTab } from './BomTab';
import { BudgetTab, PlacesTab, TimelineTab } from './PlanTabs';
import { TasksTab } from './TasksTab';
import { NotesTab } from './NotesTab';

const TABS = [
  ['bom', 'BOM'],
  ['budget', 'Budget'],
  ['tasks', 'Tasks'],
  ['timeline', 'Timeline'],
  ['places', 'Floor plan & racks'],
  ['notes', 'Notes & journal'],
] as const;

export function ProjectPage({ projectId }: { projectId: string }) {
  const [url, setUrl] = useUrlState();
  const q = useProject(projectId);
  const tab = String(url.tab ?? 'bom');
  if (q.isLoading || !q.data) return q.error ? <ErrorBox error={q.error} /> : <Spinner />;
  const d = q.data;
  return (
    <div>
      <Button
        variant="link"
        className="mb-2 h-auto px-0"
        onClick={() => setUrl({ project: undefined, tab: undefined }, false)}
      >
        <ArrowLeft /> All projects
      </Button>
      <Header d={d} />
      <Tabs value={tab} onValueChange={(v) => setUrl({ tab: v === 'bom' ? undefined : v })}>
        <TabsList className="mb-4">
          {TABS.map(([id, label]) => (
            <TabsTrigger key={id} value={id}>
              {label}
              {id === 'bom' && d.lines.length ? (
                <span className="ml-1 text-muted">{d.lines.length}</span>
              ) : null}
              {id === 'tasks' && d.tasks.length ? (
                <span className="ml-1 text-muted">
                  {d.tasks.filter((t) => t.status === 'done').length}/{d.tasks.length}
                </span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="bom">
          <BomTab d={d} />
        </TabsContent>
        <TabsContent value="budget">
          <BudgetTab d={d} />
        </TabsContent>
        <TabsContent value="tasks">
          <TasksTab d={d} />
        </TabsContent>
        <TabsContent value="timeline">
          <TimelineTab d={d} />
        </TabsContent>
        <TabsContent value="places">
          <PlacesTab d={d} />
        </TabsContent>
        <TabsContent value="notes">
          <NotesTab d={d} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Header({ d }: { d: ProjectDetail }) {
  const { can, display } = useApp();
  const [, setUrl] = useUrlState();
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null);
  const p = d.project;
  const spent = d.lines.reduce(
    (s, l) => s + (l.status === 'returned' ? 0 : (l.actualCostCents ?? 0) * l.qty),
    0,
  );
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
          {p.name} <ProjectStatusBadge status={p.status} />
        </h1>
        {p.goal ? <p className="mt-1 max-w-3xl text-sm text-muted">{p.goal}</p> : null}
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          <span>
            {p.startDate ?? 'No start date'} → {p.dueDate ?? 'no due date'}
          </span>
          <span className="tabular-nums">
            {formatMoney(spent, display?.currency)} spent
            {p.budgetCents != null ? ` of ${formatMoney(p.budgetCents, display?.currency)}` : ''}
          </span>
          {d.builds.length ? (
            <span>
              From build:{' '}
              {d.builds.map((b) => (
                <Link
                  key={b.id}
                  to="/build/part-picker"
                  search={{ build: b.id }}
                  className="mr-2 text-accent hover:underline"
                >
                  {b.name}
                </Link>
              ))}
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1" title="Plan branches arrive in Phase 10">
            <GitBranch className="size-3.5" /> main
          </span>
          {p.tags.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </div>
        {p.status === 'done' ? (
          <p className="mt-2 text-xs text-muted">
            Done. Merging a project&apos;s plan branch into the main plan arrives with plan branches in Phase
            10.
          </p>
        ) : null}
      </div>
      <div className="flex gap-2">
        {can('editor') ? (
          <Button variant="secondary" onClick={() => setDialog('edit')}>
            <Pencil /> Edit
          </Button>
        ) : null}
        <Menu>
          <MenuTrigger asChild>
            <Button variant="secondary" size="icon" aria-label="Project actions">
              <MoreHorizontal />
            </Button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem asChild>
              <a href={`/api/v1/projects/${p.id}/bom.csv`} download>
                <FileDown /> Export BOM (CSV)
              </a>
            </MenuItem>
            {can('editor') ? (
              <>
                <MenuSeparator />
                <MenuItem className="text-danger" onSelect={() => setDialog('delete')}>
                  <Trash2 /> Delete project
                </MenuItem>
              </>
            ) : null}
          </MenuContent>
        </Menu>
      </div>
      {dialog === 'edit' ? <ProjectDialog project={p} onClose={() => setDialog(null)} /> : null}
      {dialog === 'delete' ? (
        <DeleteProjectDialog
          d={d}
          onClose={() => setDialog(null)}
          onDeleted={() => setUrl({ project: undefined, tab: undefined }, false)}
        />
      ) : null}
    </div>
  );
}

function DeleteProjectDialog({
  d,
  onClose,
  onDeleted,
}: {
  d: ProjectDetail;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const remove = useProjectMutation(() => api.del(`/projects/${d.project.id}`));
  const installed = d.lines.reduce((s, l) => s + l.installedDeviceIds.length, 0);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Delete “${d.project.name}”?`}
        description={`Its ${d.lines.length} BOM lines, ${d.tasks.length} tasks, journal and attached files go with it.${installed ? ` The ${installed} devices it installed stay in Inventory.` : ''}`}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() => remove.mutate(undefined, { onSuccess: onDeleted })}
            >
              Delete project
            </Button>
          </>
        }
      >
        <ErrorBox error={remove.error ? errorMessage(remove.error) : null} />
      </DialogContent>
    </Dialog>
  );
}
