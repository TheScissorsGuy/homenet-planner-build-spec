/**
 * Journal (§12): every dated maintenance note in one place: site-wide entries ("power cut, 20
 * minutes"), device entries ("replaced disk 2") and project notes. The device Journal tab shows
 * the same entries filtered to that device.
 */
import { useState } from 'react';
import { NotebookPen, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { todayIso } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useDevices } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';
import { InternalLink, Markdown } from '@/components/common/Markdown';
import { DOCS_KEYS, useJournal, type JournalView } from './data';

export default function JournalPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const devices = useDevices(siteId);
  const [q, setQ] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [editing, setEditing] = useState<JournalView | 'new' | null>(null);
  const list = useJournal(siteId, { q: q.trim() || undefined, deviceId: deviceId || undefined });
  return (
    <div>
      <PageHeader
        title="Journal"
        icon={NotebookPen}
        description="What happened and when: fixes, outages, upgrades and project notes, newest first."
        actions={
          can('editor') ? (
            <Button onClick={() => setEditing('new')}>
              <Plus /> Add entry
            </Button>
          ) : null
        }
      />
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative w-64">
          <Search className="pointer-events-none absolute top-2.5 left-2 size-4 text-muted" />
          <Input
            className="pl-8"
            placeholder="Search entries"
            aria-label="Search entries"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Select
          className="w-56"
          aria-label="Filter by device"
          value={deviceId}
          onChange={(e) => setDeviceId(e.target.value)}
        >
          <option value="">All devices</option>
          {(devices.data ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </Select>
      </div>
      <JournalList entries={list.data} error={list.error} onEdit={setEditing} />
      {editing ? (
        <JournalDialog
          siteId={siteId}
          entry={editing === 'new' ? null : editing}
          deviceId={deviceId || undefined}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

export function JournalList({
  entries,
  error,
  onEdit,
  showDevice = true,
}: {
  entries: JournalView[] | undefined;
  error: unknown;
  onEdit: (e: JournalView) => void;
  showDevice?: boolean;
}) {
  const { can } = useApp();
  const remove = useApiMutation((id: string) => api.del(`/journal/${id}`), DOCS_KEYS);
  if (error) return <ErrorBox error={error} />;
  if (!entries) return <Spinner />;
  if (!entries.length)
    return (
      <EmptyState title="No entries" icon={NotebookPen}>
        Write down fixes and outages as they happen. Future you will thank you.
      </EmptyState>
    );
  return (
    <div className="space-y-2" data-testid="journal-list">
      <ErrorBox error={remove.error} />
      {entries.map((e) => (
        <Card key={e.id} className="p-3" data-entry={e.id}>
          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono font-medium">{e.date}</span>
            {showDevice && e.deviceName ? (
              <InternalLink href={`/inventory/devices/${e.deviceId}?tab=journal`}>
                {e.deviceName}
              </InternalLink>
            ) : null}
            {e.projectName ? (
              <Badge tone="info">
                <InternalLink href={`/build/projects?project=${e.projectId}&tab=notes`}>
                  {e.projectName}
                </InternalLink>
              </Badge>
            ) : null}
            {!e.deviceId && !e.projectId ? <Badge>site</Badge> : null}
            {can('editor') ? (
              <span className="ml-auto flex gap-1">
                <Button size="icon-sm" variant="ghost" aria-label="Edit entry" onClick={() => onEdit(e)}>
                  <Pencil />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Delete entry"
                  onClick={() => confirm('Delete this entry?') && remove.mutate(e.id)}
                >
                  <Trash2 />
                </Button>
              </span>
            ) : null}
          </div>
          <Markdown>{e.body}</Markdown>
        </Card>
      ))}
    </div>
  );
}

export function JournalDialog({
  siteId,
  entry,
  deviceId: presetDevice,
  lockDevice,
  onClose,
}: {
  siteId: string;
  entry: JournalView | null;
  deviceId?: string;
  lockDevice?: boolean;
  onClose: () => void;
}) {
  const devices = useDevices(siteId);
  const [date, setDate] = useState(entry?.date ?? todayIso());
  const [body, setBody] = useState(entry?.body ?? '');
  const [deviceId, setDeviceId] = useState(entry?.deviceId ?? presetDevice ?? '');
  const save = useApiMutation(async () => {
    if (entry) await api.patch(`/journal/${entry.id}`, { date, body, deviceId: deviceId || null });
    else await api.post('/journal', { siteId, date, body, deviceId: deviceId || null });
    onClose();
  }, DOCS_KEYS);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={entry ? 'Edit entry' : 'New journal entry'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!body.trim() || !date || save.isPending} onClick={() => save.mutate(undefined)}>
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date" htmlFor="journal-date">
            <Input id="journal-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          {!entry?.projectId && !lockDevice ? (
            <Field label="Device" htmlFor="journal-device">
              <Select id="journal-device" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                <option value="">— whole site —</option>
                {(devices.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field label="What happened" htmlFor="journal-body" className="sm:col-span-2" hint="Markdown">
            <Textarea
              id="journal-body"
              rows={6}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              autoFocus
            />
          </Field>
        </div>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}
