/**
 * Tasks tab: a checklist (dependency order, reorderable) or a Kanban board (drag between columns, or use the
 * card's menu). Tasks have dependencies (the server refuses cycles), an assignee, dates, rollback notes and
 * links to devices, rooms, racks and cables. A task waiting on unfinished dependencies shows as blocked.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, Ban, ListChecks, MoreHorizontal, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  TASK_LINK_TYPES,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  blockedBy,
  type ProjectDetail,
  type ProjectTask,
  type TaskLinkType,
  type TaskStatus,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useDevices, useLinks, useRacks, useRooms, useUserDirectory } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from '@/components/ui/menu';
import { Badge, Card } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field } from '@/components/common/common';
import { todayIso, useProjectMutation } from './common';

const LINK_LABELS: Record<TaskLinkType, string> = {
  device: 'Device',
  room: 'Room',
  rack: 'Rack',
  link: 'Cable',
};

/** Names for linked entities, from the site's lists. */
function useLinkNames() {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const rooms = useRooms(siteId);
  const racks = useRacks(siteId);
  const links = useLinks(siteId);
  const options: Record<TaskLinkType, Array<{ id: string; name: string }>> = {
    device: (devices.data ?? []).map((d) => ({ id: d.id, name: d.name })),
    room: (rooms.data ?? []).map((r) => ({ id: r.id, name: r.name })),
    rack: (racks.data ?? []).map((r) => ({ id: r.id, name: r.name })),
    link: (links.data ?? []).map((l) => ({ id: l.id, name: l.label || `cable ${l.id.slice(-6)}` })),
  };
  const name = (t: TaskLinkType, id: string) =>
    options[t].find((o) => o.id === id)?.name ?? LINK_LABELS[t].toLowerCase();
  return { options, name };
}

export function TasksTab({ d }: { d: ProjectDetail }) {
  const { can } = useApp();
  const editable = can('editor');
  const [url, setUrl] = useUrlState();
  const view = url.view === 'board' ? 'board' : 'list';
  const [dialog, setDialog] = useState<{ task: ProjectTask | null } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const users = useUserDirectory();
  const { name } = useLinkNames();
  const blocked = blockedBy(d.tasks);
  const title = (id: string) => d.tasks.find((t) => t.id === id)?.title ?? 'a task';
  const userName = (id: string | null) => users.data?.find((u) => u.id === id)?.name;
  const update = useProjectMutation(({ id, ...patch }: { id: string; status?: TaskStatus }) =>
    api.patch(`/project-tasks/${id}`, patch),
  );
  const reorder = useProjectMutation((ids: string[]) =>
    api.post('/project-tasks/reorder', { projectId: d.project.id, ids }),
  );
  const move = (i: number, by: number) => {
    const ids = d.tasks.map((t) => t.id);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    reorder.mutate(ids);
  };

  const meta = (t: ProjectTask) => (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
      {blocked.has(t.id) ? (
        <Badge tone="warn">
          <Ban className="size-3" /> waiting on {blocked.get(t.id)!.map(title).join(', ')}
        </Badge>
      ) : null}
      {userName(t.assigneeUserId) ? <span>@{userName(t.assigneeUserId)}</span> : null}
      {t.dueDate ? (
        <span className={cn(t.status !== 'done' && t.dueDate < todayIso() && 'text-danger')}>
          due {t.dueDate}
        </span>
      ) : null}
      {t.links.map((k) =>
        k.entityType === 'device' ? (
          <Link key={k.entityId} to="/inventory/devices/$deviceId" params={{ deviceId: k.entityId }}>
            <Badge tone="accent">{name('device', k.entityId)}</Badge>
          </Link>
        ) : (
          <Badge key={k.entityId}>
            {LINK_LABELS[k.entityType]}: {name(k.entityType, k.entityId)}
          </Badge>
        ),
      )}
      {t.rollback ? <span title={t.rollback}>· has rollback notes</span> : null}
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div
          className="inline-flex rounded-md border border-border p-0.5"
          role="group"
          aria-label="Task view"
        >
          {(['list', 'board'] as const).map((v) => (
            <Button
              key={v}
              size="sm"
              variant={view === v ? 'secondary' : 'ghost'}
              aria-pressed={view === v}
              onClick={() => setUrl({ view: v === 'list' ? undefined : v })}
            >
              {v === 'list' ? 'Checklist' : 'Kanban'}
            </Button>
          ))}
        </div>
        {editable ? (
          <Button className="ml-auto" onClick={() => setDialog({ task: null })}>
            <Plus /> Add task
          </Button>
        ) : null}
      </div>
      <ErrorBox error={update.error || reorder.error ? errorMessage(update.error ?? reorder.error) : null} />
      {!d.tasks.length ? (
        <EmptyState title="No tasks yet" icon={ListChecks}>
          Break the work into steps. Tasks can wait on each other, and link to the devices, rooms and cables
          they touch.
        </EmptyState>
      ) : view === 'list' ? (
        <Card>
          <ol className="divide-y divide-border/60" aria-label="Tasks">
            {d.tasks.map((t, i) => (
              <li key={t.id} className="flex items-start gap-3 px-4 py-2.5">
                <Checkbox
                  className="mt-0.5"
                  aria-label={`Done: ${t.title}`}
                  checked={t.status === 'done'}
                  disabled={!editable}
                  onChange={(e) => update.mutate({ id: t.id, status: e.target.checked ? 'done' : 'todo' })}
                />
                <div className="min-w-0 flex-1">
                  <div className={cn('text-sm', t.status === 'done' && 'text-muted line-through')}>
                    {t.title}
                    {t.status === 'doing' ? (
                      <Badge tone="accent" className="ml-2">
                        doing
                      </Badge>
                    ) : null}
                  </div>
                  {meta(t)}
                </div>
                {editable ? (
                  <div className="flex gap-0.5">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${t.title} up`}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${t.title} down`}
                      disabled={i === d.tasks.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Edit ${t.title}`}
                      onClick={() => setDialog({ task: t })}
                    >
                      <Pencil />
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-3" data-testid="task-board">
          {TASK_STATUSES.map((col) => (
            <section
              key={col}
              aria-label={TASK_STATUS_LABELS[col]}
              onDragOver={(e) => dragging && editable && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const t = d.tasks.find((x) => x.id === dragging);
                if (t && t.status !== col) update.mutate({ id: t.id, status: col });
                setDragging(null);
              }}
              className={cn(
                'min-h-40 rounded-lg border border-border bg-panel/40 p-2',
                dragging && 'border-dashed',
              )}
            >
              <h3 className="mb-2 flex justify-between px-1 text-xs font-semibold text-muted uppercase">
                {TASK_STATUS_LABELS[col]}
                <span>{d.tasks.filter((t) => t.status === col).length}</span>
              </h3>
              <div className="space-y-2">
                {d.tasks
                  .filter((t) => t.status === col)
                  .map((t) => (
                    <div
                      key={t.id}
                      draggable={editable}
                      onDragStart={() => setDragging(t.id)}
                      onDragEnd={() => setDragging(null)}
                      className="rounded-md border border-border bg-panel p-2.5 text-sm shadow-sm"
                    >
                      <div className="flex items-start gap-1">
                        <button
                          className="min-w-0 flex-1 text-left hover:underline"
                          onClick={() => setDialog({ task: t })}
                        >
                          {t.title}
                        </button>
                        {editable ? (
                          <Menu>
                            <MenuTrigger asChild>
                              <Button variant="ghost" size="icon-sm" aria-label={`Move ${t.title}`}>
                                <MoreHorizontal />
                              </Button>
                            </MenuTrigger>
                            <MenuContent>
                              <MenuLabel>Move to</MenuLabel>
                              {TASK_STATUSES.filter((s) => s !== t.status).map((s) => (
                                <MenuItem key={s} onSelect={() => update.mutate({ id: t.id, status: s })}>
                                  {TASK_STATUS_LABELS[s]}
                                </MenuItem>
                              ))}
                            </MenuContent>
                          </Menu>
                        ) : null}
                      </div>
                      {meta(t)}
                    </div>
                  ))}
              </div>
            </section>
          ))}
        </div>
      )}
      {dialog ? <TaskDialog d={d} task={dialog.task} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

function TaskDialog({
  d,
  task,
  onClose,
}: {
  d: ProjectDetail;
  task: ProjectTask | null;
  onClose: () => void;
}) {
  const { can } = useApp();
  const editable = can('editor');
  const users = useUserDirectory();
  const { options, name } = useLinkNames();
  const [f, setF] = useState({
    title: task?.title ?? '',
    status: task?.status ?? ('todo' as TaskStatus),
    assigneeUserId: task?.assigneeUserId ?? '',
    startDate: task?.startDate ?? '',
    dueDate: task?.dueDate ?? '',
    rollback: task?.rollback ?? '',
    notes: task?.notes ?? '',
    dependsOn: task?.dependsOn ?? [],
    links: task?.links ?? [],
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const [linkType, setLinkType] = useState<TaskLinkType>('device');
  const [linkId, setLinkId] = useState('');
  const save = useProjectMutation(() => {
    const body = {
      ...f,
      assigneeUserId: f.assigneeUserId || null,
      startDate: f.startDate || null,
      dueDate: f.dueDate || null,
      rollback: f.rollback || null,
      notes: f.notes || null,
    };
    return task
      ? api.patch(`/project-tasks/${task.id}`, body)
      : api.post('/project-tasks', { ...body, projectId: d.project.id });
  });
  const remove = useProjectMutation(() => api.del(`/project-tasks/${task!.id}`));
  const others = d.tasks.filter((t) => t.id !== task?.id);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={task ? 'Task' : 'New task'}
        className="w-[min(720px,calc(100vw-2rem))]"
        footer={
          <>
            {task && editable ? (
              <Button
                variant="ghost"
                className="mr-auto text-danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(undefined, { onSuccess: onClose })}
              >
                <Trash2 /> Delete
              </Button>
            ) : null}
            <Button variant="ghost" onClick={onClose}>
              {editable ? 'Cancel' : 'Close'}
            </Button>
            {editable ? (
              <Button
                disabled={!f.title.trim() || save.isPending}
                onClick={() => save.mutate(undefined, { onSuccess: onClose })}
              >
                Save
              </Button>
            ) : null}
          </>
        }
      >
        <fieldset disabled={!editable} className="grid gap-3 sm:grid-cols-2">
          <Field label="Title" htmlFor="tk-title" className="sm:col-span-2">
            <Input id="tk-title" value={f.title} onChange={(e) => set('title', e.target.value)} />
          </Field>
          <Field label="Status" htmlFor="tk-status">
            <Select
              id="tk-status"
              value={f.status}
              onChange={(e) => set('status', e.target.value as TaskStatus)}
            >
              {TASK_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {TASK_STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Assignee"
            htmlFor="tk-assignee"
            hint={users.data?.length ? undefined : 'Assignees need local accounts (Settings → Users).'}
          >
            <Select
              id="tk-assignee"
              value={f.assigneeUserId}
              onChange={(e) => set('assigneeUserId', e.target.value)}
            >
              <option value="">Nobody</option>
              {(users.data ?? []).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Start" htmlFor="tk-start">
            <Input
              id="tk-start"
              type="date"
              value={f.startDate}
              onChange={(e) => set('startDate', e.target.value)}
            />
          </Field>
          <Field label="Due" htmlFor="tk-due">
            <Input
              id="tk-due"
              type="date"
              value={f.dueDate}
              onChange={(e) => set('dueDate', e.target.value)}
            />
          </Field>
          {others.length ? (
            <Field label="Waits on" className="sm:col-span-2">
              <div className="grid max-h-36 gap-1 overflow-y-auto rounded-md border border-border p-2 text-sm sm:grid-cols-2">
                {others.map((t) => (
                  <label key={t.id} className="flex items-center gap-2">
                    <Checkbox
                      checked={f.dependsOn.includes(t.id)}
                      onChange={(e) =>
                        set(
                          'dependsOn',
                          e.target.checked ? [...f.dependsOn, t.id] : f.dependsOn.filter((x) => x !== t.id),
                        )
                      }
                    />
                    <span className="truncate">{t.title}</span>
                  </label>
                ))}
              </div>
            </Field>
          ) : null}
          <Field label="Links" className="sm:col-span-2">
            <div className="flex flex-wrap gap-1.5">
              {f.links.map((k) => (
                <Badge key={`${k.entityType}:${k.entityId}`}>
                  {LINK_LABELS[k.entityType]}: {name(k.entityType, k.entityId)}
                  <button
                    type="button"
                    aria-label={`Remove link to ${name(k.entityType, k.entityId)}`}
                    onClick={() =>
                      set(
                        'links',
                        f.links.filter((x) => x !== k),
                      )
                    }
                  >
                    <X className="size-3" />
                  </button>
                </Badge>
              ))}
            </div>
            <div className="mt-1.5 flex gap-2">
              <Select
                aria-label="Link type"
                className="w-28"
                value={linkType}
                onChange={(e) => {
                  setLinkType(e.target.value as TaskLinkType);
                  setLinkId('');
                }}
              >
                {TASK_LINK_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {LINK_LABELS[t]}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Link to"
                className="flex-1"
                value={linkId}
                onChange={(e) => setLinkId(e.target.value)}
              >
                <option value="">Choose…</option>
                {options[linkType].map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
              <Button
                type="button"
                variant="secondary"
                disabled={!linkId || f.links.some((k) => k.entityId === linkId)}
                onClick={() => {
                  set('links', [...f.links, { entityType: linkType, entityId: linkId }]);
                  setLinkId('');
                }}
              >
                Link
              </Button>
            </div>
          </Field>
          <Field
            label="Rollback notes"
            htmlFor="tk-rollback"
            hint="How to undo this step if it goes wrong."
            className="sm:col-span-2"
          >
            <Textarea
              id="tk-rollback"
              rows={2}
              value={f.rollback}
              onChange={(e) => set('rollback', e.target.value)}
            />
          </Field>
          <Field label="Notes" htmlFor="tk-notes" className="sm:col-span-2">
            <Textarea id="tk-notes" rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} />
          </Field>
        </fieldset>
        <ErrorBox error={save.error || remove.error ? errorMessage(save.error ?? remove.error) : null} />
      </DialogContent>
    </Dialog>
  );
}
