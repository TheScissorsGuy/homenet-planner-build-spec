/**
 * Notes & journal tab: the project's markdown notes (with photos and files attached to the project; an image
 * can be inserted into the notes), and dated journal entries.
 */
import { useState } from 'react';
import { BookOpen, Pencil, Trash2 } from 'lucide-react';
import type { Attachment, JournalEntry, ProjectDetail } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Card, CardHeader } from '@/components/ui/misc';
import { ErrorBox } from '@/components/common/common';
import { Markdown } from '@/components/common/Markdown';
import { Attachments, fileUrl, todayIso, useProjectMutation } from './common';

const imageMd = (a: Attachment) => `![${a.filename.replace(/[[\]]/g, '')}](${fileUrl(a)})`;

export function NotesTab({ d }: { d: ProjectDetail }) {
  const { can } = useApp();
  const editable = can('editor');
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(d.project.notes ?? '');
  const save = useProjectMutation(() => api.patch(`/projects/${d.project.id}`, { notes: text || null }));
  const insert = (a: Attachment) => {
    setText((t) => `${t}${t && !t.endsWith('\n') ? '\n\n' : ''}${imageMd(a)}\n`);
    setEditing(true);
  };
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
      <div className="space-y-4">
        <Card>
          <CardHeader
            title="Notes"
            action={
              editable && !editing ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setText(d.project.notes ?? '');
                    setEditing(true);
                  }}
                >
                  <Pencil /> Edit
                </Button>
              ) : null
            }
          />
          <div className="p-4">
            {editing ? (
              <div className="space-y-2">
                <Textarea
                  aria-label="Project notes (Markdown)"
                  rows={12}
                  className="font-mono text-xs"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                  <Button
                    disabled={save.isPending}
                    onClick={() => save.mutate(undefined, { onSuccess: () => setEditing(false) })}
                  >
                    Save notes
                  </Button>
                </div>
                <ErrorBox error={save.error ? errorMessage(save.error) : null} />
              </div>
            ) : d.project.notes ? (
              <Markdown>{d.project.notes}</Markdown>
            ) : (
              <p className="text-sm text-muted">
                No notes yet. Markdown works, and photos attached here can go inline.
              </p>
            )}
          </div>
        </Card>
        <Journal d={d} />
      </div>
      <Card>
        <CardHeader title="Photos and files" />
        <div className="p-4">
          <Attachments ownerType="project" ownerId={d.project.id} onInsert={editable ? insert : undefined} />
        </div>
      </Card>
    </div>
  );
}

function Journal({ d }: { d: ProjectDetail }) {
  const { can } = useApp();
  const editable = can('editor');
  const [date, setDate] = useState(todayIso());
  const [body, setBody] = useState('');
  const add = useProjectMutation(() => api.post('/journal', { projectId: d.project.id, date, body }));
  const remove = useProjectMutation((id: string) => api.del(`/journal/${id}`));
  const entries = [...d.journal].reverse();
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-1.5">
            <BookOpen className="size-4" /> Journal
          </span>
        }
      />
      {editable ? (
        <div className="space-y-2 border-b border-border p-4">
          <div className="flex gap-2">
            <Input
              aria-label="Journal date"
              type="date"
              className="w-40"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <span className="self-center text-xs text-muted">What happened? Markdown works.</span>
          </div>
          <Textarea
            aria-label="Journal entry"
            rows={3}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <div className="flex justify-end">
            <Button
              disabled={!body.trim() || !date || add.isPending}
              onClick={() => add.mutate(undefined, { onSuccess: () => setBody('') })}
            >
              Add entry
            </Button>
          </div>
          <ErrorBox error={add.error || remove.error ? errorMessage(add.error ?? remove.error) : null} />
        </div>
      ) : null}
      {entries.length ? (
        <ol className="divide-y divide-border/60" aria-label="Journal entries">
          {entries.map((e: JournalEntry) => (
            <li key={e.id} className="flex gap-3 px-4 py-3">
              <time className="w-24 shrink-0 text-xs text-muted tabular-nums">{e.date}</time>
              <Markdown className="min-w-0 flex-1">{e.body}</Markdown>
              {editable ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Delete entry"
                  onClick={() => remove.mutate(e.id)}
                >
                  <Trash2 />
                </Button>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="px-4 py-3 text-sm text-muted">No entries yet.</p>
      )}
    </Card>
  );
}
