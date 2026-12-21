/**
 * Network Bible (§12): a plain-English emergency guide for whoever is home when the internet
 * dies — restart order, what each box does, Wi-Fi names, who to call. It's generated from the
 * plan on every request, so it's never out of date: print a fresh copy after big changes.
 */
import { useState } from 'react';
import { Download, LifeBuoy } from 'lucide-react';
import type { BibleBlock } from '@homenet/shared';
import { fetchBlob, saveBlob } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { Button } from '@/components/ui/button';
import { Checkbox, Select } from '@/components/ui/input';
import { Card, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, PageHeader } from '@/components/common/common';
import { useBible } from './data';

export default function BiblePage() {
  const siteId = useSiteId();
  const { site } = useApp();
  const [guest, setGuest] = useState(false);
  const [paper, setPaper] = useState<'letter' | 'a4'>('letter');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const q = useBible(siteId, guest);

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      const blob = await fetchBlob('GET', '/docs/bible.pdf', undefined, { siteId, guest, paper });
      saveBlob(blob, `${(site?.name ?? 'home').replace(/\W+/g, '-')}-network-guide.pdf`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Network Bible"
        icon={LifeBuoy}
        description="An emergency guide for a house-sitter or family member: what to try, in what order, and who to call. Rebuilt from the plan every time you open or print it."
        actions={
          <Button onClick={() => void download()} disabled={busy || !q.data} data-testid="bible-download">
            <Download /> {busy ? 'Preparing…' : 'Download PDF'}
          </Button>
        }
      />
      <Card className="mb-4 flex flex-wrap items-center gap-4 p-3 text-sm">
        <label className="flex items-center gap-2">
          <Checkbox checked={guest} onChange={(e) => setGuest(e.target.checked)} />
          Include guest Wi-Fi
        </label>
        <label className="flex items-center gap-2">
          Paper
          <Select
            className="h-8 w-32"
            value={paper}
            onChange={(e) => setPaper(e.target.value as 'letter' | 'a4')}
          >
            <option value="letter">Letter</option>
            <option value="a4">A4</option>
          </Select>
        </label>
        {q.data ? (
          <span className="ml-auto text-xs text-muted">
            Revision {q.data.revision} · {q.data.generatedOn}
          </span>
        ) : null}
      </Card>
      <ErrorBox error={q.error ?? error} />
      {!q.data ? (
        <Spinner />
      ) : (
        <Card className="mx-auto max-w-3xl p-6" data-testid="bible-preview">
          <h2 className="text-xl font-semibold">{q.data.title}</h2>
          <p className="mb-4 text-sm text-muted">{q.data.subtitle}</p>
          {q.data.sections.map((s) => (
            <section key={s.title} className="mb-6">
              <h3 className="mb-2 border-b border-border pb-1 font-semibold">{s.title}</h3>
              <div className="space-y-2 text-sm">
                {s.blocks.map((b, i) => (
                  <Block key={i} b={b} />
                ))}
              </div>
            </section>
          ))}
          <p className="text-xs text-muted">
            Wi-Fi passwords and device logins are never stored here; the printed guide leaves space to write
            the Wi-Fi passwords in by hand. Contacts come from Docs → Contacts, runbooks from Docs → Wiki.
          </p>
        </Card>
      )}
    </div>
  );
}

/** One block of a printed guide, as the page previews it (shared with the handover pack). */
export function Block({ b }: { b: BibleBlock }) {
  switch (b.kind) {
    case 'para':
      return <p>{b.text}</p>;
    case 'note':
      return <p className="rounded border-l-4 border-warn bg-panel-2 p-2">{b.text}</p>;
    case 'steps':
      return (
        <ol className="ml-5 list-decimal space-y-1">
          {b.items.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
      );
    case 'fill':
      return (
        <div className="flex items-end gap-2 text-muted">
          <span className="w-48">{b.label}</span>
          <span className="flex-1 border-b border-dashed border-border" />
        </div>
      );
    case 'figure':
      // Shown as an image: an SVG in <img> can't run scripts, whatever the room names say.
      return (
        <figure className="my-2">
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(b.svg)}`}
            width={b.w}
            height={b.h}
            alt={b.caption ?? 'Floor plan'}
            className="mx-auto h-auto max-w-full rounded border border-border"
          />
          {b.caption ? (
            <figcaption className="mt-1 text-center text-xs text-muted">{b.caption}</figcaption>
          ) : null}
        </figure>
      );
    case 'table':
      return (
        <Table>
          <thead>
            <tr>
              {b.head.map((h) => (
                <Th key={h}>{h}</Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {b.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <Td key={j} className="whitespace-pre-line">
                    {c}
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      );
  }
}
