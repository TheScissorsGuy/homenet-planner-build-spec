import { Construction } from 'lucide-react';
import type { PageDef } from '@/lib/registry';
import { PageHeader } from './common';

/** Placeholder for features that land in a later phase. It shows what's coming and when. */
export function StubPage({ page }: { page: PageDef }) {
  return (
    <div>
      <PageHeader title={page.label} description={page.description} icon={page.icon} />
      <div className="flex items-start gap-3 rounded-lg border border-dashed border-border bg-panel/50 p-6">
        <Construction className="mt-0.5 size-5 shrink-0 text-warn" />
        <div>
          <p className="font-medium">{page.phase ? `Coming in Phase ${page.phase}` : 'Coming later'}</p>
          <p className="mt-1 text-sm text-muted">
            This workspace is wired into navigation, search and the extension registry already; its feature
            set is built in the phase above. See <span className="font-mono">SPEC.md</span> §17 for the
            roadmap.
          </p>
        </div>
      </div>
    </div>
  );
}
