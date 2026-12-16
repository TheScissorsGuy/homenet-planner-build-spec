/** Part Picker → "Send to a project as BOM": pick a project (or create one) and add the build's lines to it. */
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { Build, Project } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useSiteId } from '@/lib/app-state';
import { useProjects } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { ErrorBox, Field } from '@/components/common/common';
import { useProjectMutation } from './common';

export function SendToProjectDialog({ build, onClose }: { build: Build; onClose: () => void }) {
  const siteId = useSiteId();
  const navigate = useNavigate();
  const projects = useProjects(siteId);
  const [target, setTarget] = useState('new');
  const [name, setName] = useState(build.name);
  const [mode, setMode] = useState<'replace' | 'append'>('replace');
  const send = useProjectMutation(async () => {
    const projectId =
      target === 'new'
        ? (
            await api.post<Project>('/projects', {
              siteId,
              name,
              status: 'planning',
              notes: build.notes ?? null,
            })
          ).id
        : target;
    await api.post(`/projects/${projectId}/from-build`, { buildId: build.id, mode });
    return projectId;
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Send to a project as BOM"
        description="Each part becomes a planned BOM line, priced at the catalog's latest price. Track orders, actual cost and installs there."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={send.isPending || (target === 'new' && !name.trim())}
              onClick={() =>
                send.mutate(undefined, {
                  onSuccess: (projectId) => {
                    onClose();
                    void navigate({ to: '/build/projects', search: { project: projectId } });
                  },
                })
              }
            >
              Send
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Project" htmlFor="sp-project">
            <Select id="sp-project" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="new">A new project…</option>
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          {target === 'new' ? (
            <Field label="New project name" htmlFor="sp-name">
              <Input id="sp-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          ) : (
            <fieldset className="space-y-1.5 text-sm">
              <legend className="mb-1 text-xs font-medium text-muted">
                If this build was sent there before
              </legend>
              <label className="flex items-center gap-2">
                <input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} />{' '}
                Replace its still-planned lines
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" checked={mode === 'append'} onChange={() => setMode('append')} /> Add the
                lines again
              </label>
            </fieldset>
          )}
          <ErrorBox error={send.error ? errorMessage(send.error) : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
