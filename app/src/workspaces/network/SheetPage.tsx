/**
 * Network Sheet (§7.1): the whole network on one page, for the wall of the network closet or the
 * handover folder. Devices grouped by VLAN with their address, model and services, plus panels for
 * the internet connection, core services, Wi-Fi and remote access. No passwords on it.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileDown, FileText, Printer } from 'lucide-react';
import { buildNetworkSheet, networkSheetSvg, type NetworkSheetInput } from '@homenet/shared';
import { api } from '@/lib/api';
import { useSiteId } from '@/lib/app-state';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/input';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { Spinner } from '@/components/ui/misc';
import { ErrorBox, PageHeader } from '@/components/common/common';
import { PrintDialog } from '@/components/common/PrintDialog';
import { download, slug, svgToPng } from './map/exporting';

export default function SheetPage() {
  const siteId = useSiteId();
  const q = useQuery({
    queryKey: ['network-sheet', siteId],
    queryFn: () => api.get<NetworkSheetInput>('/network-sheet', { siteId }),
    enabled: !!siteId,
  });
  const [planned, setPlanned] = useState(true);
  const [services, setServices] = useState(true);
  const [printing, setPrinting] = useState(false);

  const sheet = useMemo(
    () => (q.data ? buildNetworkSheet(q.data, { planned, services }) : null),
    [q.data, planned, services],
  );
  // The page shows the light version too: it's what gets printed, and it reads like paper.
  const svg = useMemo(() => (sheet ? networkSheetSvg(sheet) : ''), [sheet]);
  const name = slug(q.data?.siteName ?? 'network') + '-network-sheet';

  return (
    <div>
      {printing && sheet ? (
        <PrintDialog
          title={sheet.title}
          subtitle="Network sheet"
          source={{ kind: 'svg', svg: () => svg }}
          onClose={() => setPrinting(false)}
        />
      ) : null}
      <PageHeader
        icon={FileText}
        title="Network Sheet"
        description="Everything about the network on one page: each VLAN with its devices, addresses and services, plus the internet connection, DNS and DHCP, Wi-Fi and remote access. No passwords are included."
        actions={
          <>
            <label className="flex items-center gap-1.5 text-sm">
              <Checkbox checked={planned} onChange={(e) => setPlanned(e.target.checked)} /> Planned devices
            </label>
            <label className="flex items-center gap-1.5 text-sm">
              <Checkbox checked={services} onChange={(e) => setServices(e.target.checked)} /> Services
            </label>
            <Menu>
              <MenuTrigger asChild>
                <Button variant="secondary" disabled={!sheet}>
                  <Download /> Export
                </Button>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem onSelect={() => download(`${name}.svg`, svg, 'image/svg+xml')}>
                  <FileDown /> SVG
                </MenuItem>
                <MenuItem onSelect={async () => download(`${name}.png`, await svgToPng(svg, 2))}>
                  <FileDown /> PNG
                </MenuItem>
              </MenuContent>
            </Menu>
            <Button onClick={() => setPrinting(true)} disabled={!sheet}>
              <Printer /> Print
            </Button>
          </>
        }
      />
      {q.error ? <ErrorBox error={q.error} /> : null}
      {q.isLoading ? <Spinner /> : null}
      {svg ? (
        <div
          data-testid="network-sheet"
          className="overflow-auto rounded-lg border border-border bg-white [&>svg]:h-auto [&>svg]:w-full [&>svg]:min-w-[900px]"
          // Built by networkSheetSvg, which escapes every value it writes.
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : null}
    </div>
  );
}
