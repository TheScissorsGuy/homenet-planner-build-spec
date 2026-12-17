/**
 * Import / Export (§13.2). Everything is previewed before it's downloaded or applied:
 * - Export: documentation, inventory and config generators (dnsmasq, Pi-hole, MikroTik …), each
 *   shown file by file with copy and download (several files download as a zip).
 * - Backup: a full JSON backup of one site or all, and a restore that always adds a site.
 * - Discovery: nmap XML and DHCP lease files matched against the plan, row by row.
 * - CSV: devices from a spreadsheet, with a column mapping and per-row errors.
 */
import { useMemo, useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { useApp, useSiteId } from '@/lib/app-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/common/common';
import { BackupPanel } from './BackupPanel';
import { CsvImportPanel } from './CsvImportPanel';
import { DiscoveryPanel } from './DiscoveryPanel';
import { ExportPanel } from './ExportPanel';

export default function ImportExportPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const editor = can('editor');
  const [tab, setTab] = useState('export');
  const tabs = useMemo(
    () => [
      { id: 'export', label: 'Export & configs' },
      ...(editor
        ? [
            { id: 'backup', label: 'Backup & restore' },
            { id: 'discovery', label: 'nmap & leases' },
            { id: 'csv', label: 'CSV devices' },
          ]
        : []),
    ],
    [editor],
  );
  return (
    <div>
      <PageHeader
        title="Import / Export"
        icon={ArrowLeftRight}
        description="Generate documentation and router configs from the plan, back it up, and bring devices in from nmap scans, DHCP leases or a spreadsheet. Nothing is downloaded or changed until you've seen a preview."
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id} data-testid={`io-tab-${t.id}`}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {siteId ? (
          <>
            <TabsContent value="export">
              <ExportPanel siteId={siteId} />
            </TabsContent>
            {editor ? (
              <>
                <TabsContent value="backup">
                  <BackupPanel siteId={siteId} />
                </TabsContent>
                <TabsContent value="discovery">
                  <DiscoveryPanel siteId={siteId} />
                </TabsContent>
                <TabsContent value="csv">
                  <CsvImportPanel siteId={siteId} />
                </TabsContent>
              </>
            ) : null}
          </>
        ) : null}
      </Tabs>
    </div>
  );
}
