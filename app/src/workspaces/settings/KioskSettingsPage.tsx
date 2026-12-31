/**
 * Settings › Kiosk & Family Page (§14): the read-only wall dashboard (/kiosk, opened with a kiosk
 * share link) and the no-login family page (/status) that says whether it's the internet, the
 * Wi-Fi or "your device". The family page is off until an owner turns it on.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, MonitorSmartphone } from 'lucide-react';
import type { StatusPageSettings } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useApiMutation, usePublicOrigin } from '@/lib/queries';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Card, CardHeader } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { ShareLinksPanel } from './ShareLinksPanel';
import { withBase } from '@/lib/base';

function FamilyCard({ s }: { s: StatusPageSettings }) {
  const app = useApp();
  const [d, setD] = useState(s);
  useEffect(() => setD(s), [s]);
  const save = useApiMutation(
    (b: StatusPageSettings) => api.put('/settings/status-page', b),
    [['status-page']],
  );
  const url = `${usePublicOrigin()}/status`;
  return (
    <Card className="mb-4">
      <CardHeader title="Family status page" />
      <div className="space-y-3 p-4">
        <p className="text-sm text-muted">
          A plain page anyone on your network can open without logging in: "Internet OK", "The internet
          provider is down", "Wi-Fi problem" or "It's your device". It shows no names, addresses or plan
          details. Bookmark <Mono>{url}</Mono> on the family's phones.
        </p>
        <ErrorBox error={save.error} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Site">
            <Select
              aria-label="Site"
              value={d.familySiteId ?? ''}
              onChange={(e) => setD({ ...d, familySiteId: e.target.value || null })}
            >
              <option value="">First site</option>
              {app.sites.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Who to ask" hint="Shown on the page, e.g. a name or a phone extension.">
            <Input
              aria-label="Who to ask"
              value={d.contact}
              placeholder="Alex"
              onChange={(e) => setD({ ...d, contact: e.target.value })}
            />
          </Field>
          <Field label="Refresh every (s)" hint="Also used by the kiosk.">
            <Input
              aria-label="Refresh every (s)"
              type="number"
              min={10}
              value={d.refreshSec}
              onChange={(e) => setD({ ...d, refreshSec: Number(e.target.value) || 60 })}
            />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-1.5 text-sm">
            <Checkbox
              checked={d.familyEnabled}
              onChange={(e) => setD({ ...d, familyEnabled: e.target.checked })}
            />
            Family page on
          </label>
          <label className="flex items-center gap-1.5 text-sm">
            <Checkbox
              checked={d.familyReports}
              onChange={(e) => setD({ ...d, familyReports: e.target.checked })}
            />
            Family can report problems (they become incidents)
          </label>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate(d, { onSuccess: () => toast('Saved') })}
          >
            Save
          </Button>
          {s.familyEnabled ? (
            <a
              className="inline-flex items-center gap-1 text-sm text-accent hover:underline"
              href={withBase('/status')}
              target="_blank"
              rel="noreferrer"
            >
              Open <ExternalLink className="size-3" />
            </a>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

export default function KioskSettingsPage() {
  const app = useApp();
  const owner = app.can('owner');
  const s = useQuery({
    queryKey: ['status-page'],
    queryFn: () => api.get<StatusPageSettings>('/settings/status-page'),
    enabled: owner,
  });
  return (
    <div>
      <PageHeader
        title="Kiosk & Family Page"
        icon={MonitorSmartphone}
        description="A read-only wall dashboard, and a no-login 'is it the internet?' page for the family."
        actions={
          <a
            className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-panel-2"
            href={withBase('/kiosk')}
            target="_blank"
            rel="noreferrer"
          >
            Preview kiosk <ExternalLink className="size-3" />
          </a>
        }
      />
      {!owner ? (
        <EmptyState title="Owners only">Ask an owner to set up the kiosk and the family page.</EmptyState>
      ) : (
        <>
          <ErrorBox error={s.error} />
          {s.data ? <FamilyCard s={s.data} /> : null}
          <ShareLinksPanel
            scopes={['kiosk']}
            title="Kiosk links"
            intro="Open a kiosk link on a wall tablet or e-ink panel: it shows internet, device, power and alert status and nothing else, and needs no login. Add ?eink=1 to the link for a black-and-white layout."
          />
        </>
      )}
    </div>
  );
}
