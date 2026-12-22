/** Pieces shared by the project pages: the mutation hook, money input, status badges and attachment lists. */
import { useRef, useState } from 'react';
import { FileText, Paperclip, Trash2, Upload } from 'lucide-react';
import {
  BOM_STATUS_LABELS,
  PROJECT_STATUS_LABELS,
  type Attachment,
  type AttachmentOwner,
  type BomStatus,
  type ProjectStatus,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { PROJECT_KEYS, useApiMutation, useAttachments } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { ErrorBox } from '@/components/common/common';
import { withBase } from '@/lib/base';

export const useProjectMutation = <TVars, TResult = unknown>(fn: (vars: TVars) => Promise<TResult>) =>
  useApiMutation(fn, PROJECT_KEYS);

export const todayIso = (): string => new Date().toISOString().slice(0, 10);

type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'accent';
const PROJECT_TONE: Record<ProjectStatus, Tone> = {
  idea: 'neutral',
  planning: 'info',
  ordered: 'accent',
  in_progress: 'warn',
  done: 'ok',
};
const BOM_TONE: Record<BomStatus, Tone> = {
  planned: 'neutral',
  ordered: 'info',
  shipped: 'accent',
  received: 'warn',
  installed: 'ok',
  returned: 'danger',
};

export const ProjectStatusBadge = ({ status }: { status: ProjectStatus }) => (
  <Badge tone={PROJECT_TONE[status]}>{PROJECT_STATUS_LABELS[status]}</Badge>
);
export const BomStatusBadge = ({ status }: { status: BomStatus }) => (
  <Badge tone={BOM_TONE[status]}>{BOM_STATUS_LABELS[status]}</Badge>
);

/** "12.50" ↔ 1250 cents. Keeps what the user typed until it parses. */
export function MoneyInput({
  id,
  value,
  onChange,
  placeholder,
}: {
  id?: string;
  value: number | null;
  onChange: (cents: number | null) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState(value == null ? '' : (value / 100).toFixed(2));
  return (
    <Input
      id={id}
      inputMode="decimal"
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const t = e.target.value.replace(/[^\d.]/g, '');
        if (t === '') onChange(null);
        else if (Number.isFinite(Number(t))) onChange(Math.round(Number(t) * 100));
      }}
    />
  );
}

export const fileUrl = (a: Pick<Attachment, 'id'>) => withBase(`/api/v1/attachments/${a.id}/file`);
export const isImage = (a: Pick<Attachment, 'mime'>) => /^image\/(png|jpeg|gif|webp|avif)$/.test(a.mime);
const size = (b: number) =>
  b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`;

/** Upload button + list for one owner (receipts on a BOM line, files on a project). */
export function Attachments({
  ownerType,
  ownerId,
  label = 'Attach a file',
  onInsert,
}: {
  ownerType: AttachmentOwner;
  ownerId: string;
  label?: string;
  /** Offer "Insert" for images, e.g. to put them into markdown notes. */
  onInsert?: (a: Attachment) => void;
}) {
  const { can } = useApp();
  const list = useAttachments(ownerType, ownerId);
  const input = useRef<HTMLInputElement>(null);
  const upload = useProjectMutation((files: File[]) =>
    Promise.all(files.map((f) => api.upload<Attachment>('/attachments', f, { ownerType, ownerId }))),
  );
  const remove = useProjectMutation((id: string) => api.del(`/attachments/${id}`));
  const items = list.data ?? [];
  return (
    <div className="space-y-2">
      {items.length ? (
        <ul className="divide-y divide-border/60 rounded-md border border-border" aria-label="Attachments">
          {items.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              {isImage(a) ? (
                <img src={fileUrl(a)} alt="" className="size-9 rounded object-cover" />
              ) : (
                <FileText className="size-5 text-muted" />
              )}
              <a
                href={fileUrl(a)}
                target="_blank"
                rel="noopener"
                className="min-w-0 flex-1 truncate hover:underline"
              >
                {a.filename}
              </a>
              <span className="text-xs text-muted tabular-nums">{size(a.sizeBytes)}</span>
              {onInsert && isImage(a) ? (
                <Button variant="ghost" size="sm" onClick={() => onInsert(a)}>
                  Insert
                </Button>
              ) : null}
              {can('editor') ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete ${a.filename}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(a.id)}
                >
                  <Trash2 />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex items-center gap-1.5 text-sm text-muted">
          <Paperclip className="size-4" /> No files yet.
        </p>
      )}
      {can('editor') ? (
        <>
          <input
            ref={input}
            type="file"
            multiple
            className="hidden"
            aria-label={label}
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              if (files.length) upload.mutate(files);
            }}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={upload.isPending}
            onClick={() => input.current?.click()}
          >
            <Upload /> {upload.isPending ? 'Uploading…' : label}
          </Button>
        </>
      ) : null}
      <ErrorBox error={upload.error || remove.error ? errorMessage(upload.error ?? remove.error) : null} />
    </div>
  );
}
