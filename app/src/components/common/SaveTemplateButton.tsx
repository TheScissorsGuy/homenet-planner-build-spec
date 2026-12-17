import { useEffect, useState } from 'react';
import { BookmarkPlus } from 'lucide-react';
import { TEMPLATE_KIND_LABELS, type TemplateKind, type TemplateView } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { ErrorBox, Field } from './common';

/**
 * "Save as template" for a device, the site's VLANs, a rack, a build or a project. It reads the
 * thing from the branch on screen; the template itself is kept on main for every branch to use.
 */
export function SaveTemplateButton({
  kind,
  sourceId,
  defaultName,
  size = 'sm',
}: {
  kind: TemplateKind;
  sourceId: string;
  defaultName: string;
  size?: 'sm' | 'default';
}) {
  const { can } = useApp();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(defaultName);
  const [description, setDescription] = useState('');
  useEffect(() => {
    if (open) {
      setName(defaultName);
      setDescription('');
    }
  }, [open, defaultName]);
  const save = useApiMutation(
    () => api.post<TemplateView>('/templates', { kind, sourceId, name, description: description || null }),
    [['templates']],
  );
  if (!can('editor')) return null;
  return (
    <>
      <Button
        variant="secondary"
        size={size}
        onClick={() => {
          save.reset();
          setOpen(true);
        }}
      >
        <BookmarkPlus /> Save as template
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={`Save ${TEMPLATE_KIND_LABELS[kind].toLowerCase()} as a template`}
          description="Names, serials, MACs, places and purchase details are left out; the template keeps the shape."
          footer={
            <>
              <Button variant="ghost" onClick={() => setOpen(false)}>
                {save.data ? 'Close' : 'Cancel'}
              </Button>
              <Button
                disabled={!name.trim() || save.isPending || !!save.data}
                onClick={() => save.mutate(undefined)}
              >
                Save template
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label="Template name" htmlFor="save-tpl-name">
              <Input id="save-tpl-name" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Description" htmlFor="save-tpl-desc">
              <Textarea
                id="save-tpl-desc"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
            {save.data ? (
              <p role="status" className="text-sm text-ok">
                Saved: {save.data.summary}. Find it under Settings → Templates.
              </p>
            ) : null}
            <ErrorBox error={save.error} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
