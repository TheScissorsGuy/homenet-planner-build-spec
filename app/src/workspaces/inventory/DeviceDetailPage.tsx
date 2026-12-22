import { Link, useParams } from '@tanstack/react-router';
import { ChevronLeft, Construction } from 'lucide-react';
import { useDevice } from '@/lib/queries';
import { registries, useRegistry } from '@/lib/registry';
import { useUrlState } from '@/lib/url-state';
import { Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DeviceIcon, ErrorBox, PageHeader, StatusBadge, typeLabel } from '@/components/common/common';
import { IssuesBanner } from '@/workspaces/network/common';
import { DeviceActions } from './DeviceActions';
import { SaveTemplateButton } from '@/components/common/SaveTemplateButton';

export default function DeviceDetailPage() {
  const { deviceId } = useParams({ strict: false }) as { deviceId: string };
  const q = useDevice(deviceId);
  const allTabs = useRegistry(registries.deviceTabs);
  const [url, setUrl] = useUrlState();
  const tab = String(url.tab ?? 'overview');

  if (q.isLoading) return <Spinner />;
  if (!q.data && q.fetchStatus === 'paused')
    return <ErrorBox error="You're offline, and this device isn't in the offline copy saved here." />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? 'Device not found'} />;
  const { device } = q.data;
  const tabs = allTabs.filter((t) => !t.deviceTypes || t.deviceTypes.includes(device.type));

  return (
    <div>
      <Link
        to="/inventory/devices"
        className="mb-2 inline-flex items-center gap-1 text-xs text-muted hover:text-fg"
      >
        <ChevronLeft className="size-3.5" /> Devices
      </Link>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <DeviceIcon type={device.type} className="size-5 text-accent" />
            {device.name}
            <StatusBadge status={device.status} />
          </span>
        }
        description={[typeLabel(device.type), device.vendor, device.model].filter(Boolean).join(' · ')}
        actions={
          <>
            <SaveTemplateButton
              kind="device"
              sourceId={device.id}
              defaultName={[device.vendor, device.model].filter(Boolean).join(' ') || device.name}
            />
            <DeviceActions device={device} variant="buttons" />
          </>
        }
      />
      <IssuesBanner siteId={device.siteId} entityId={device.id} />
      <Tabs value={tab} onValueChange={(v) => setUrl({ tab: v === 'overview' ? undefined : v })}>
        <TabsList className="mb-4">
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id} className={t.component ? undefined : 'text-muted/60'}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {tabs.map((t) => (
          <TabsContent key={t.id} value={t.id}>
            {t.component ? (
              <t.component detail={q.data} />
            ) : (
              <div className="flex items-start gap-3 rounded-lg border border-dashed border-border p-5 text-sm">
                <Construction className="size-5 shrink-0 text-warn" />
                <div>
                  <p className="font-medium">Coming in Phase {t.phase}</p>
                  <p className="text-muted">{t.description}</p>
                </div>
              </div>
            )}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
