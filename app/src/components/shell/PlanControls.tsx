/**
 * Top-bar controls for which version of the plan is on screen: the plan-branch switcher (with
 * "new branch"), the timeline scrubber (main as it was on a past day, read-only), and the banner
 * that says which one you're looking at.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Check, GitBranch, GitMerge, History, Plus, Undo2 } from 'lucide-react';
import type { BranchView } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { BRANCH_KEYS, useApiMutation, useProjects, useTimeline } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Tip,
} from '@/components/ui/menu';
import { ErrorBox, Field } from '@/components/common/common';

export function BranchSwitcher() {
  const app = useApp();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const label = app.branch?.name ?? 'main';
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button
            variant={app.branch ? 'secondary' : 'outline'}
            size="sm"
            aria-label={`Plan branch: ${label}`}
            className="max-w-44"
          >
            <GitBranch className={app.branch ? 'text-accent' : undefined} />
            <span className="truncate">{label}</span>
          </Button>
        </MenuTrigger>
        <MenuContent align="start" className="w-64">
          <MenuLabel>Plan branch</MenuLabel>
          <MenuItem onSelect={() => app.setBranchId(null)}>
            {app.branch ? <span className="size-4" /> : <Check />}
            main <span className="ml-auto text-xs text-muted">the real plan</span>
          </MenuItem>
          {app.branches.map((b) => (
            <MenuItem key={b.id} onSelect={() => app.setBranchId(b.id)}>
              {app.branch?.id === b.id ? <Check /> : <span className="size-4" />}
              <span className="truncate">{b.name}</span>
              {b.changes ? <span className="ml-auto text-xs text-muted">{b.changes}</span> : null}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem disabled={!app.can('editor')} onSelect={() => setCreating(true)}>
            <Plus />
            New branch…
          </MenuItem>
          <MenuItem onSelect={() => void navigate({ to: '/build/branches' })}>
            <GitMerge />
            Compare & merge…
          </MenuItem>
        </MenuContent>
      </Menu>
      <NewBranchDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}

export function NewBranchDialog({
  open,
  onOpenChange,
  projectId: fixedProject,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectId?: string;
}) {
  const app = useApp();
  const siteId = app.site?.id ?? '';
  const projects = useProjects(open && !fixedProject ? siteId : undefined);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState('');
  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setProjectId(fixedProject ?? '');
    }
  }, [open, fixedProject]);
  const create = useApiMutation(
    () =>
      api.post<BranchView>('/branches', {
        siteId,
        name,
        description: description || null,
        projectId: projectId || null,
      }),
    BRANCH_KEYS,
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="New plan branch"
        description="A copy of the whole plan to try changes on. Main isn't touched until you merge."
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              disabled={!name.trim() || create.isPending}
              onClick={() =>
                create.mutate(undefined, {
                  onSuccess: (b) => {
                    onOpenChange(false);
                    app.setBranchId(b.id);
                  },
                })
              }
            >
              Create and switch
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Name" htmlFor="branch-name">
            <Input
              id="branch-name"
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. IoT VLAN split"
            />
          </Field>
          <Field label="What it's for" htmlFor="branch-desc">
            <Textarea
              id="branch-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          {fixedProject ? null : (
            <Field
              label="Project"
              htmlFor="branch-project"
              hint="The project that will carry out these changes."
            >
              <Select id="branch-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">None</option>
                {(projects.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <ErrorBox error={create.error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

const DAY = 86_400_000;
const dayStart = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y!, m! - 1, d!).getTime();
};
/** The end of a local day, as the moment to show. */
const endOfDay = (t: number) => new Date(t + DAY - 1).toISOString();
const fmtDay = (t: number) =>
  new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function TimelineScrubber() {
  const app = useApp();
  const tl = useTimeline(app.site?.id);
  const today = useMemo(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  }, []);
  const first = tl.data?.first ? Math.min(dayStart(tl.data.first), today) : today;
  const span = Math.round((today - first) / DAY);
  const current = app.asOf ? Math.round((new Date(app.asOf).getTime() - (DAY - 1) - first) / DAY) : span + 1;
  const [value, setValue] = useState(current);
  useEffect(() => setValue(current), [current]);

  // Commit shortly after the slider stops moving: each moment is a fresh copy on the server.
  useEffect(() => {
    if (value === current) return;
    const t = setTimeout(() => app.setAsOf(value > span ? null : endOfDay(first + value * DAY)), 350);
    return () => clearTimeout(t);
  }, [value, current, span, first, app]);

  const disabled = !!app.branch || !tl.data?.first;
  const label = value > span ? 'Now' : fmtDay(first + value * DAY);
  const changes =
    value <= span ? tl.data?.days.find((d) => dayStart(d.day) === first + value * DAY)?.n : undefined;
  return (
    <Tip
      content={
        app.branch
          ? 'The timeline shows main. Switch to main to look back.'
          : 'Drag to see the plan as it was at the end of any past day.'
      }
    >
      <span className="hidden items-center gap-1.5 lg:flex">
        <History className={app.asOf ? 'size-4 text-warn' : 'size-4 text-muted'} />
        <input
          type="range"
          min={0}
          max={span + 1}
          value={Math.max(0, Math.min(value, span + 1))}
          disabled={disabled}
          onChange={(e) => setValue(Number(e.target.value))}
          aria-label="Timeline"
          aria-valuetext={label}
          className="w-28 accent-[var(--color-accent)] disabled:opacity-50"
        />
        <span className="w-28 truncate text-xs text-muted tabular-nums" aria-live="polite">
          {label}
          {changes ? ` · ${changes}` : ''}
        </span>
      </span>
    </Tip>
  );
}

/** Says which version of the plan is on screen when it isn't main as it is now. */
export function PlanBanner() {
  const app = useApp();
  if (app.asOf)
    return (
      <div
        role="status"
        className="flex flex-wrap items-center gap-2 border-b border-warn/40 bg-warn/10 px-4 py-2 text-sm print:hidden"
      >
        <History className="size-4 text-warn" />
        <span>
          Viewing the plan as it was at <strong>{new Date(app.asOf).toLocaleString()}</strong>. Read-only.
        </span>
        <Button size="sm" variant="secondary" className="ml-auto" onClick={() => app.setAsOf(null)}>
          <Undo2 />
          Back to now
        </Button>
      </div>
    );
  if (app.branch)
    return (
      <div
        role="status"
        className="flex flex-wrap items-center gap-2 border-b border-accent/40 bg-accent/10 px-4 py-2 text-sm print:hidden"
      >
        <GitBranch className="size-4 text-accent" />
        <span>
          Working on branch <strong>{app.branch.name}</strong>. Changes stay here until you merge them into
          main.
        </span>
        <span className="ml-auto flex gap-2">
          <Button size="sm" variant="secondary" asChild>
            <Link to="/build/branches" search={{ branch: app.branch.id }}>
              <GitMerge />
              Review & merge
            </Link>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => app.setBranchId(null)}>
            Back to main
          </Button>
        </span>
      </div>
    );
  return null;
}
