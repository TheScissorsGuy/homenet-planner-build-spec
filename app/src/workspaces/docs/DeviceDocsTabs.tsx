/** Device Wiki and Journal tabs (§12): the runbooks and maintenance notes for one device. */
import { useState } from 'react';
import { BookOpen, FilePlus2, Plus } from 'lucide-react';
import type { DeviceDetail, DeviceType } from '@homenet/shared';
import { useApp } from '@/lib/app-state';
import { Button } from '@/components/ui/button';
import { Card, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox } from '@/components/common/common';
import { InternalLink } from '@/components/common/Markdown';
import { useJournal, useWikiList, type JournalView } from './data';
import { JournalDialog, JournalList } from './JournalPage';
import { NewPageDialog } from './WikiPage';
import { useNavigate } from '@tanstack/react-router';

export function DeviceWikiTab({ detail }: { detail: DeviceDetail }) {
  const d = detail.device;
  const { can } = useApp();
  const navigate = useNavigate();
  const pages = useWikiList(d.siteId, { entityType: 'device', entityId: d.id });
  const [creating, setCreating] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted">
          Pages that mention <code>[[device:{d.name}]]</code> or are linked to this device.
        </p>
        {can('editor') ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <FilePlus2 /> New runbook
          </Button>
        ) : null}
      </div>
      <ErrorBox error={pages.error} />
      {!pages.data ? (
        <Spinner />
      ) : !pages.data.length ? (
        <EmptyState title="No runbooks for this device" icon={BookOpen}>
          Start one from a template, e.g. “How to restore {d.name}” or “Replace {d.name}”.
        </EmptyState>
      ) : (
        <ul className="space-y-2" data-testid="device-wiki">
          {pages.data.map((p) => (
            <Card key={p.id} className="p-3">
              <InternalLink href={`/docs/wiki?page=${p.slug}`}>{p.title}</InternalLink>
              {p.excerpt ? <p className="mt-1 text-xs text-muted">{p.excerpt}</p> : null}
            </Card>
          ))}
        </ul>
      )}
      {creating ? (
        <NewPageDialog
          siteId={d.siteId}
          device={{ name: d.name, type: d.type as DeviceType }}
          onClose={() => setCreating(false)}
          onCreated={(p) => {
            setCreating(false);
            void navigate({ href: `/docs/wiki?page=${p.slug}` });
          }}
        />
      ) : null}
    </div>
  );
}

export function DeviceJournalTab({ detail }: { detail: DeviceDetail }) {
  const d = detail.device;
  const { can } = useApp();
  const list = useJournal(d.siteId, { deviceId: d.id });
  const [editing, setEditing] = useState<JournalView | 'new' | null>(null);
  return (
    <div className="space-y-3">
      {can('editor') ? (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus /> Add entry
          </Button>
        </div>
      ) : null}
      <JournalList entries={list.data} error={list.error} onEdit={setEditing} showDevice={false} />
      {editing ? (
        <JournalDialog
          siteId={d.siteId}
          entry={editing === 'new' ? null : editing}
          deviceId={d.id}
          lockDevice
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}
