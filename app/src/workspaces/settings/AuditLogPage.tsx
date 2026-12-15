import { FileClock } from 'lucide-react';
import { useSiteId } from '@/lib/app-state';
import { useAudit } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Select } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { AuditTrail } from '@/components/common/AuditTrail';
import { ErrorBox, PageHeader } from '@/components/common/common';

const TYPES = [
  'site',
  'floor',
  'room',
  'rack',
  'device',
  'interface',
  'link',
  'service',
  'service_dep',
  'ip_assignment',
  'outlet',
  'user',
  'saved_view',
];

export default function AuditLogPage() {
  const siteId = useSiteId();
  const [url, setUrl] = useUrlState();
  const entityType = url.type ? String(url.type) : undefined;
  const limit = Number(url.limit ?? 200);
  const q = useAudit({ siteId, entityType, limit });
  return (
    <div>
      <PageHeader
        title="Audit Log"
        icon={FileClock}
        description="Every edit, by whom, with before/after values. It also powers the timeline scrubber (Phase 10)."
        actions={
          <Select
            className="w-auto"
            value={entityType ?? ''}
            onChange={(e) => setUrl({ type: e.target.value })}
            aria-label="Entity type"
          >
            <option value="">All changes</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t.replace('_', ' ')}
              </option>
            ))}
          </Select>
        }
      />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : (
        <AuditTrail events={q.data ?? []} showEntity />
      )}
      {q.data && q.data.length >= limit ? (
        <button
          type="button"
          className="mt-3 text-sm text-accent hover:underline"
          onClick={() => setUrl({ limit: limit + 200 })}
        >
          Show more
        </button>
      ) : null}
    </div>
  );
}
