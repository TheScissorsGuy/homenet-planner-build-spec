/** One project (§6.3): header, actions, and the BOM / Budget / Tasks / Timeline / Places / Notes tabs. */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, FileDown, GitBranch, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { formatMoney, type ProjectDetail } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useBranches, useProject } from '@/lib/queries';
import { NewBranchDialog } from '@/components/shell/PlanControls';
import { SaveTemplateButton } from '@/components/common/SaveTemplateButton';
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
import { withBase } from '@/lib/base';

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

/** The plan branch the project carries out (§10.2), or a way to start one. */
function ProjectBranch({
  projectId,
  siteId,
  branchId,
}: {
  projectId: string;
  siteId: string;
  branchId: string | null;
}) {
  const app = useApp();
  const branches = useBranches(siteId);
  const [creating, setCreating] = useState(false);
  const b = branchId ? branches.data?.find((x) => x.id === branchId) : undefined;
  if (b)
    return (
      <span className="inline-flex items-center gap-1">
        <GitBranch className="size-3.5" />
        <Link to="/build/branches" search={{ branch: b.id }} className="text-accent hover:underline">
          {b.name}
        </Link>
        {b.status !== 'open' ? <Badge>{b.status}</Badge> : null}
        {b.status === 'open' && app.branch?.id !== b.id ? (
          <button type="button" className="text-accent hover:underline" onClick={() => app.setBranchId(b.id)}>
            (switch to it)
          </button>
        ) : null}
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1">
      <GitBranch className="size-3.5" /> No plan branch
      {app.can('editor') ? (
        <>
          <button type="button" className="text-accent hover:underline" onClick={() => setCreating(true)}>
            (start one)
          </button>
          <NewBranchDialog open={creating} onOpenChange={setCreating} projectId={projectId} />
        </>
      ) : null}
    </span>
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
          <ProjectBranch projectId={p.id} siteId={p.siteId} branchId={p.branchId} />
          {p.tags.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </div>
        {p.status === 'done' ? (
          <p className="mt-2 text-xs text-muted">
            Done.{' '}
            {p.branchId
              ? 'If its plan branch is still open, merge it into main from Branches.'
              : 'Its changes are in the main plan.'}
          </p>
        ) : null}
      </div>
      <div className="flex gap-2">
        <SaveTemplateButton kind="project" sourceId={p.id} defaultName={p.name} size="default" />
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
              <a href={withBase(`/api/v1/projects/${p.id}/bom.csv`)} download>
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
