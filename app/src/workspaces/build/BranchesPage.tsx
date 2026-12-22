/**
 * Branches (§10.2): what-if copies of the whole plan. Pick one to see what it changes against
 * main, settle conflicts row by row, merge it, or turn its diff into an ordered migration
 * checklist (with rollback steps) and push that into a project's tasks.
 */
import { useEffect, useState } from 'react';
import { GitBranch, GitMerge, Download, ListChecks, Plus, Trash2, Ban, ArrowRightLeft } from 'lucide-react';
import type { BranchChange, BranchView, MergeResult, Resolution, RowConflict } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import {
  BRANCH_KEYS,
  qk,
  useApiMutation,
  useBranchDiff,
  useBranches,
  useMigration,
  useProjects,
} from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { NewBranchDialog } from '@/components/shell/PlanControls';
import { cn } from '@/lib/utils';
import { withBase } from '@/lib/base';

/**
 * After a merge or abandon: the list and the projects that point at the branch, but not the
 * closed branch's own diff and plan (those would be asked for again and refused).
 */
const closeKeys = (siteId: string) => [qk.branches(siteId), ['projects'], ['project']];

const STATUS_TONE = { open: 'info', merged: 'ok', abandoned: 'neutral' } as const;
const OP_TONE = { create: 'ok', update: 'info', delete: 'danger' } as const;
const OP_LABEL = { create: 'Added', update: 'Changed', delete: 'Removed' } as const;
const CONFLICT_LABEL: Record<RowConflict['kind'], string> = {
  'both-edited': 'Both edited',
  'edited-here-deleted-on-main': 'Removed on main',
  'deleted-here-edited-on-main': 'Edited on main',
  'both-created': 'Added on both',
};

export default function BranchesPage() {
  const siteId = useSiteId();
  const app = useApp();
  const [url, setUrl] = useUrlState();
  const list = useBranches(siteId);
  const [creating, setCreating] = useState(false);
  const selectedId = url.branch != null ? String(url.branch) : (app.branch?.id ?? list.data?.[0]?.id);
  const selected = list.data?.find((b) => b.id === selectedId) ?? null;

  return (
    <div>
      <PageHeader
        title="Branches"
        icon={GitBranch}
        description="Try changes on a copy of the plan, compare it with main, then merge it or turn it into a migration checklist."
        actions={
          app.can('editor') ? (
            <Button onClick={() => setCreating(true)}>
              <Plus /> New branch
            </Button>
          ) : null
        }
      />
      {list.error ? <ErrorBox error={list.error} /> : null}
      {!list.data ? (
        <Spinner />
      ) : !list.data.length ? (
        <EmptyState title="No branches yet" icon={GitBranch}>
          A branch is a copy of the whole plan. Make one, switch to it from the top bar, and change anything;
          main stays as it is until you merge.
        </EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
          <Card className="h-fit p-1">
            <ul aria-label="Branches">
              {list.data.map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    onClick={() => setUrl({ branch: b.id, tab: undefined })}
                    aria-current={b.id === selected?.id ? 'true' : undefined}
                    className={cn(
                      'flex w-full flex-col gap-1 rounded-md px-3 py-2 text-left hover:bg-panel-2',
                      b.id === selected?.id && 'bg-panel-2',
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <span className="truncate font-medium">{b.name}</span>
                      {app.branch?.id === b.id ? <Badge tone="accent">current</Badge> : null}
                      <Badge tone={STATUS_TONE[b.status]} className="ml-auto">
                        {b.status}
                      </Badge>
                    </span>
                    <span className="text-xs text-muted">
                      {b.status === 'open'
                        ? `${b.changes ?? 0} change${b.changes === 1 ? '' : 's'}${b.conflicts ? ` · ${b.conflicts} conflict${b.conflicts === 1 ? '' : 's'}` : ''}`
                        : b.mergedAt
                          ? `Merged ${new Date(b.mergedAt).toLocaleDateString()}`
                          : `Made ${new Date(b.createdAt).toLocaleDateString()}`}
                      {b.projectName ? ` · ${b.projectName}` : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
          {selected ? <BranchDetail branch={selected} /> : null}
        </div>
      )}
      <NewBranchDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

function BranchDetail({ branch }: { branch: BranchView }) {
  const app = useApp();
  const [url, setUrl] = useUrlState();
  const tab = String(url.tab ?? 'changes');
  const abandon = useApiMutation(
    () => api.patch(`/branches/${branch.id}`, { status: 'abandoned' }),
    closeKeys(branch.siteId),
  );
  const remove = useApiMutation(() => api.del(`/branches/${branch.id}`), BRANCH_KEYS);
  const open = branch.status === 'open';
  // Kept here: merging closes the branch, which swaps the changes tab for the summary below.
  const [merged, setMerged] = useState<{
    id: string;
    result: MergeResult;
    labels: Map<string, string>;
  } | null>(null);
  const result = merged?.id === branch.id ? merged : null;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <GitBranch className="size-5 text-accent" />
              {branch.name}
            </h2>
            <p className="mt-1 text-sm text-muted">
              {branch.description ? `${branch.description} · ` : ''}
              Made {new Date(branch.createdAt).toLocaleString()}
              {branch.createdBy ? ` by ${branch.createdBy}` : ''}
              {branch.projectName ? ` · for ${branch.projectName}` : ''}
            </p>
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            {open && app.branch?.id !== branch.id ? (
              <Button variant="secondary" onClick={() => app.setBranchId(branch.id)}>
                <ArrowRightLeft /> Switch to it
              </Button>
            ) : null}
            {open && app.can('editor') ? (
              <Button
                variant="ghost"
                onClick={() => {
                  if (!confirm(`Abandon "${branch.name}"? Its changes are thrown away.`)) return;
                  if (app.branch?.id === branch.id) app.setBranchId(null);
                  abandon.mutate(undefined);
                }}
              >
                <Ban /> Abandon
              </Button>
            ) : null}
            {!open && app.can('editor') ? (
              <Button
                variant="ghost"
                onClick={() => remove.mutate(undefined, { onSuccess: () => setUrl({ branch: undefined }) })}
              >
                <Trash2 /> Delete
              </Button>
            ) : null}
          </div>
        </div>
        <ErrorBox error={abandon.error ?? remove.error} />
      </Card>
      {open ? (
        <Tabs value={tab} onValueChange={(v) => setUrl({ tab: v === 'changes' ? undefined : v })}>
          <TabsList className="mb-3">
            <TabsTrigger value="changes">Changes & merge</TabsTrigger>
            <TabsTrigger value="migration">Migration plan</TabsTrigger>
          </TabsList>
          <TabsContent value="changes">
            <ChangesTab
              branch={branch}
              onMerged={(r, labels) => setMerged({ id: branch.id, result: r, labels })}
            />
          </TabsContent>
          <TabsContent value="migration">
            <MigrationTab branch={branch} />
          </TabsContent>
        </Tabs>
      ) : (
        <Card className="p-4 text-sm text-muted">
          {result ? (
            <div role="status" className="mb-3 rounded-md border border-ok/40 bg-ok/10 px-3 py-2 text-fg">
              Merged {result.result.applied} change{result.result.applied === 1 ? '' : 's'}.
              {result.result.skipped.length ? (
                <ul className="mt-1 list-inside list-disc text-muted">
                  {result.result.skipped.map((s) => (
                    <li key={s.ref}>
                      {result.labels.get(s.ref) ?? s.ref}: {s.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {branch.status === 'merged'
            ? 'This branch was merged into main. Its changes are in the audit log.'
            : 'This branch was abandoned; its copy of the plan is gone.'}
        </Card>
      )}
    </div>
  );
}

const show = (v: unknown): string => {
  if (v == null || v === '') return '—';
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
};

function ChangesTab({
  branch,
  onMerged,
}: {
  branch: BranchView;
  onMerged: (r: MergeResult, labels: Map<string, string>) => void;
}) {
  const app = useApp();
  const diff = useBranchDiff(branch.id);
  const [resolutions, setResolutions] = useState<Record<string, Resolution>>({});
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setResolutions({}), [branch.id]);
  // Done inside the mutation: refreshing the list closes the branch and unmounts this tab, after
  // which a per-call onSuccess would never run.
  const merge = useApiMutation(async () => {
    const r = await api.post<MergeResult>(`/branches/${branch.id}/merge`, { resolutions });
    onMerged(r, new Map((diff.data?.changes ?? []).map((c) => [c.ref, `${c.typeLabel} ${c.label}`])));
    setConfirming(false);
    if (app.branch?.id === branch.id) app.setBranchId(null);
    return r;
  }, closeKeys(branch.siteId));
  if (diff.error) return <ErrorBox error={diff.error} />;
  if (!diff.data) return <Spinner />;
  const { changes, conflicts, mainChanges } = diff.data;
  const takeBranch = Object.values(resolutions).filter((r) => r === 'branch').length;

  return (
    <Card>
      <CardHeader
        title={`${changes.length} change${changes.length === 1 ? '' : 's'} on this branch`}
        action={
          app.can('editor') ? (
            <Button disabled={!changes.length || merge.isPending} onClick={() => setConfirming(true)}>
              <GitMerge /> Merge into main
            </Button>
          ) : null
        }
      />
      <p className="px-4 pt-2 text-xs text-muted">
        {`${mainChanges} row${mainChanges === 1 ? '' : 's'} changed on main since it was made`}
        {conflicts
          ? `; ${conflicts} conflict${conflicts === 1 ? '' : 's'} to settle (main wins unless you choose).`
          : '.'}
      </p>
      <div className="px-4 pb-2">
        <ErrorBox error={merge.error} />
      </div>
      {!changes.length ? (
        <p className="px-4 pb-4 text-sm text-muted">
          Nothing changed yet. Switch to this branch from the top bar and edit as usual.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <thead>
              <tr>
                <Th className="w-24">Change</Th>
                <Th>What</Th>
                <Th>Fields</Th>
                <Th className="w-64">Conflict</Th>
              </tr>
            </thead>
            <tbody>
              {changes.map((c) => (
                <ChangeRow
                  key={c.ref}
                  change={c}
                  resolution={resolutions[c.ref] ?? 'main'}
                  onResolve={(r) => setResolutions((cur) => ({ ...cur, [c.ref]: r }))}
                  canEdit={app.can('editor')}
                />
              ))}
            </tbody>
          </Table>
        </div>
      )}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent
          title={`Merge "${branch.name}" into main?`}
          description="Each change is replayed on main in one step, and recorded in the audit log."
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                disabled={merge.isPending}
                onClick={() => merge.mutate(undefined, { onError: () => setConfirming(false) })}
              >
                <GitMerge /> Merge
              </Button>
            </>
          }
        >
          <ul className="list-inside list-disc text-sm">
            <li>
              {changes.length} change{changes.length === 1 ? '' : 's'} from the branch
            </li>
            {conflicts ? (
              <li>
                {conflicts} conflict{conflicts === 1 ? '' : 's'}: {takeBranch} take the branch,{' '}
                {conflicts - takeBranch} keep main
              </li>
            ) : null}
            <li>The branch closes once merged.</li>
          </ul>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function ChangeRow({
  change: c,
  resolution,
  onResolve,
  canEdit,
}: {
  change: BranchChange;
  resolution: Resolution;
  onResolve: (r: Resolution) => void;
  canEdit: boolean;
}) {
  const [open, setOpen] = useState(!!c.conflict);
  const keys = c.op === 'create' ? [] : c.op === 'delete' ? [] : c.keys;
  const conflictKeys = new Set(c.conflict?.keys ?? []);
  return (
    <>
      <tr className={cn(c.conflict && 'bg-warn/5')}>
        <Td>
          <Badge tone={OP_TONE[c.op]}>{OP_LABEL[c.op]}</Badge>
        </Td>
        <Td>
          <span className="text-muted">{c.typeLabel}</span> <span className="font-medium">{c.label}</span>
        </Td>
        <Td>
          {keys.length ? (
            <button
              type="button"
              className="text-left text-xs text-accent hover:underline"
              onClick={() => setOpen(!open)}
            >
              {keys.join(', ')}
            </button>
          ) : (
            <span className="text-xs text-muted">{c.op === 'create' ? 'new' : 'removed'}</span>
          )}
        </Td>
        <Td>
          {c.conflict ? (
            <div className="flex flex-col gap-1">
              <Badge tone="warn" className="w-fit">
                {CONFLICT_LABEL[c.conflict.kind]}
              </Badge>
              <div role="radiogroup" aria-label={`Resolve ${c.label}`} className="flex gap-3 text-xs">
                {(['main', 'branch'] as const).map((r) => (
                  <label key={r} className="flex items-center gap-1">
                    <input
                      type="radio"
                      name={`res-${c.ref}`}
                      checked={resolution === r}
                      disabled={!canEdit}
                      onChange={() => onResolve(r)}
                    />
                    {r === 'main' ? 'Keep main' : 'Take branch'}
                  </label>
                ))}
              </div>
            </div>
          ) : (
            <span className="text-xs text-muted">—</span>
          )}
        </Td>
      </tr>
      {open && keys.length ? (
        <tr>
          <td colSpan={4} className="bg-bg/40 px-4 py-2">
            <table className="w-full text-xs">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 text-left font-medium">Field</th>
                  <th className="py-1 text-left font-medium">Was</th>
                  <th className="py-1 text-left font-medium">Branch</th>
                  <th className="py-1 text-left font-medium">Main now</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k} className={cn(conflictKeys.has(k) && 'text-warn')}>
                    <td className="py-0.5 pr-3">
                      <Mono>{k}</Mono>
                    </td>
                    <td className="max-w-48 truncate py-0.5 pr-3">{show(c.base?.[k])}</td>
                    <td className="max-w-48 truncate py-0.5 pr-3">{show(c.branch?.[k])}</td>
                    <td className="max-w-48 truncate py-0.5">{c.main ? show(c.main[k]) : 'removed'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      ) : null}
    </>
  );
}

function MigrationTab({ branch }: { branch: BranchView }) {
  const app = useApp();
  const siteId = useSiteId();
  const steps = useMigration(branch.id);
  const projects = useProjects(siteId);
  const [projectId, setProjectId] = useState(branch.projectId ?? '');
  useEffect(() => setProjectId(branch.projectId ?? ''), [branch.projectId]);
  const push = useApiMutation(
    () => api.post<{ tasks: number }>(`/branches/${branch.id}/migration/project`, { projectId }),
    BRANCH_KEYS,
  );
  if (steps.error) return <ErrorBox error={steps.error} />;
  if (!steps.data) return <Spinner />;
  const number = new Map(steps.data.map((s, i) => [s.id, i + 1]));
  let phase = '';
  return (
    <Card>
      <CardHeader
        title="Migration plan"
        action={
          <Button variant="secondary" asChild>
            <a href={withBase(`/api/v1/branches/${branch.id}/migration.md`)} download>
              <Download /> Markdown
            </a>
          </Button>
        }
      />
      <p className="px-4 py-2 text-xs text-muted">
        The branch&apos;s changes as an ordered checklist: what to do first, what depends on what, and how to
        undo each step.
      </p>
      {app.can('editor') && steps.data.length ? (
        <div className="flex flex-wrap items-end gap-2 border-b border-border px-4 pb-3">
          <Field label="Add as tasks to project" htmlFor="migration-project">
            <Select id="migration-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Choose a project…</option>
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Button disabled={!projectId || push.isPending} onClick={() => push.mutate(undefined)}>
            <ListChecks /> Add tasks
          </Button>
          {push.data ? (
            <span role="status" className="text-sm text-ok">
              Added {push.data.tasks} task{push.data.tasks === 1 ? '' : 's'}.
            </span>
          ) : null}
          <ErrorBox error={push.error} />
        </div>
      ) : null}
      {!steps.data.length ? (
        <p className="p-4 text-sm text-muted">No changes, so nothing to plan.</p>
      ) : (
        <ol className="flex flex-col gap-1 p-4" aria-label="Migration steps">
          {steps.data.map((s, i) => {
            const header = s.phase !== phase ? (phase = s.phase) : null;
            return (
              <li key={s.id}>
                {header ? (
                  <h3 className="mt-3 mb-1 text-xs font-semibold tracking-wide text-muted uppercase">
                    {header}
                  </h3>
                ) : null}
                <div className="rounded-md border border-border px-3 py-2">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="font-mono text-xs text-muted">{i + 1}.</span>
                    <span className="font-medium">{s.title}</span>
                    {s.after.length ? (
                      <span className="text-xs text-muted">
                        after {s.after.map((a) => `#${number.get(a)}`).join(', ')}
                      </span>
                    ) : null}
                  </div>
                  {s.detail ? <p className="mt-0.5 text-xs text-muted">{s.detail}</p> : null}
                  <p className="mt-0.5 text-xs">
                    <span className="text-muted">Rollback:</span> {s.rollback}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
