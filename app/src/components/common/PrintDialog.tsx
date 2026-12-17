/**
 * Print presets (§10.6): one dialog for every diagram and report. The browser hands over what it
 * drew (an SVG, or a table for reports); the server lays it out on the chosen paper with a title
 * block (title, site, date, plan revision) and the Standards legend, and returns a PDF.
 */
import { useState } from 'react';
import { Printer } from 'lucide-react';
import { PAPERS, PAPER_KEYS, type PaperKey, type PrintTableInput } from '@homenet/shared';
import { fetchBlob, saveBlob } from '@/lib/api';
import { useSiteId } from '@/lib/app-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { ErrorBox, Field } from '@/components/common/common';

export type PrintSource =
  | { kind: 'svg'; svg: () => Promise<string> | string }
  | { kind: 'table'; table: () => Pick<PrintTableInput, 'columns' | 'rows' | 'footer' | 'notes'> };

const LAST_PAPER = 'homenet.print.paper';
const fileName = (title: string) => `${title.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'print'}.pdf`;

export function PrintDialog({
  title: initialTitle,
  subtitle: initialSubtitle = '',
  source,
  defaultPaper,
  onClose,
}: {
  title: string;
  subtitle?: string;
  source: PrintSource;
  defaultPaper?: PaperKey;
  onClose: () => void;
}) {
  const siteId = useSiteId();
  const [paper, setPaper] = useState<PaperKey>(
    defaultPaper ?? ((localStorage.getItem(LAST_PAPER) as PaperKey | null) || 'letter'),
  );
  const [orientation, setOrientation] = useState<'auto' | 'portrait' | 'landscape'>('auto');
  const [legend, setLegend] = useState(source.kind === 'svg');
  const [title, setTitle] = useState(initialTitle);
  const [subtitle, setSubtitle] = useState(initialSubtitle);
  const [revision, setRevision] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      localStorage.setItem(LAST_PAPER, paper);
      const titleBlock = { title, subtitle: subtitle || undefined, revision: revision || undefined };
      const common = { siteId, paper, orientation, legend, titleBlock };
      const blob =
        source.kind === 'svg'
          ? await fetchBlob('POST', '/print/svg', { ...common, svg: await source.svg() })
          : await fetchBlob('POST', '/print/table', { ...common, ...source.table() });
      saveBlob(blob, fileName(title));
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Print to PDF"
        description="Laid out on the paper you choose, with a title block, date and plan revision."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => void go()} disabled={busy || !title.trim()} data-testid="print-go">
              <Printer /> {busy ? 'Preparing…' : 'Download PDF'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Paper" htmlFor="print-paper">
            <Select id="print-paper" value={paper} onChange={(e) => setPaper(e.target.value as PaperKey)}>
              {PAPER_KEYS.map((k) => (
                <option key={k} value={k}>
                  {PAPERS[k].label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Orientation" htmlFor="print-orient">
            <Select
              id="print-orient"
              value={orientation}
              onChange={(e) => setOrientation(e.target.value as typeof orientation)}
            >
              <option value="auto">Best fit</option>
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </Select>
          </Field>
          <Field label="Title" htmlFor="print-title">
            <Input id="print-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Subtitle" htmlFor="print-sub">
            <Input id="print-sub" value={subtitle} onChange={(e) => setSubtitle(e.target.value)} />
          </Field>
          <Field label="Revision" htmlFor="print-rev" hint="Leave empty to use the plan's revision number.">
            <Input
              id="print-rev"
              value={revision}
              onChange={(e) => setRevision(e.target.value)}
              placeholder="auto"
            />
          </Field>
          <label className="mt-6 flex items-center gap-2 text-sm">
            <Checkbox checked={legend} onChange={(e) => setLegend(e.target.checked)} />
            Include the legend (Docs → Standards)
          </label>
        </div>
        <ErrorBox error={error} />
      </DialogContent>
    </Dialog>
  );
}
