/**
 * Bring in what's really on the network: an nmap XML scan or a DHCP lease file (dnsmasq, ISC,
 * Kea, or "MAC IP name" lines). Each host is matched to a device by MAC, then IP, then name;
 * pick per row whether to update the match, create a device, or skip.
 */
import { useState } from 'react';
import { Radar, Upload } from 'lucide-react';
import {
  DEVICE_TYPES,
  DEVICE_TYPE_LABELS,
  DISCOVERY_FORMATS,
  type DeviceType,
  type DiscoveryApplyResult,
  type DiscoveryRow,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { NET_KEYS, SECURITY_KEYS, useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field, Mono } from '@/components/common/common';

type Action = 'create' | 'update' | 'skip';
interface Pick {
  action: Action;
  name: string;
  type: DeviceType;
}

const FORMAT_LABELS: Record<string, string> = {
  auto: 'Detect automatically',
  nmap: 'nmap XML (-oX)',
  dnsmasq: 'dnsmasq leases',
  isc: 'ISC dhcpd.leases',
  kea: 'Kea lease CSV',
  generic: 'Lines of MAC, IP, name',
};

export function DiscoveryPanel({ siteId }: { siteId: string }) {
  const [text, setText] = useState('');
  const [format, setFormat] = useState<string>('auto');
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [sightings, setSightings] = useState(true);

  const preview = useApiMutation(() =>
    api.post<{ format: string; rows: DiscoveryRow[] }>('/io/discover/preview', { siteId, text, format }),
  );
  const apply = useApiMutation(
    () =>
      api.post<DiscoveryApplyResult>('/io/discover/apply', {
        siteId,
        text,
        format,
        recordSightings: sightings,
        picks: Object.entries(picks).map(([key, p]) => ({
          key,
          action: p.action,
          ...(p.action === 'create' ? { name: p.name, type: p.type } : {}),
        })),
      }),
    [...NET_KEYS, ...SECURITY_KEYS],
  );

  const runPreview = async () => {
    apply.reset();
    const r = await preview.mutateAsync(undefined);
    setPicks(
      Object.fromEntries(
        r.rows.map((row) => [
          row.key,
          {
            action: row.action,
            name: row.proposed?.name ?? row.match?.name ?? '',
            type: row.proposed?.type ?? 'other',
          },
        ]),
      ),
    );
  };
  const onFile = async (file: File | undefined) => {
    if (file) setText(await file.text());
  };
  const set = (key: string, patch: Partial<Pick>) =>
    setPicks({ ...picks, [key]: { ...picks[key]!, ...patch } });

  const rows = preview.data?.rows ?? [];
  const counts = Object.values(picks).reduce<Record<Action, number>>(
    (acc, p) => ({ ...acc, [p.action]: acc[p.action] + 1 }),
    { create: 0, update: 0, skip: 0 },
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Scan or lease file" />
        <div className="grid gap-3 p-4 md:grid-cols-[1fr_16rem]">
          <Textarea
            rows={8}
            value={text}
            placeholder={'Paste nmap -oX output or a lease file, or choose a file.'}
            onChange={(e) => setText(e.target.value)}
            className="font-mono text-xs"
            data-testid="discovery-text"
          />
          <div className="space-y-3">
            <Field label="File">
              <Input
                type="file"
                accept=".xml,.leases,.csv,.txt"
                onChange={(e) => void onFile(e.target.files?.[0])}
              />
            </Field>
            <Field label="Format">
              <Select value={format} onChange={(e) => setFormat(e.target.value)}>
                {['auto', ...DISCOVERY_FORMATS].map((f) => (
                  <option key={f} value={f}>
                    {FORMAT_LABELS[f] ?? f}
                  </option>
                ))}
              </Select>
            </Field>
            <Button
              onClick={() => void runPreview().catch(() => {})}
              disabled={!text.trim() || preview.isPending}
              data-testid="discovery-preview"
            >
              <Radar /> Preview
            </Button>
          </div>
        </div>
      </Card>
      <ErrorBox error={preview.error ?? apply.error} />

      {preview.data ? (
        <Card className="overflow-x-auto">
          <CardHeader
            title={
              <>
                {rows.length} hosts{' '}
                <Badge data-testid="discovery-format">
                  {FORMAT_LABELS[preview.data.format] ?? preview.data.format}
                </Badge>
              </>
            }
            action={
              <div className="flex items-center gap-3 text-sm">
                <label className="flex items-center gap-2">
                  <Checkbox checked={sightings} onChange={(e) => setSightings(e.target.checked)} />
                  Record MACs as sightings
                </label>
                <Button
                  size="sm"
                  onClick={() => apply.mutate(undefined)}
                  disabled={apply.isPending || (!counts.create && !counts.update && !sightings)}
                  data-testid="discovery-apply"
                >
                  <Upload /> Apply: {counts.create} new, {counts.update} updates
                </Button>
              </div>
            }
          />
          <Table data-testid="discovery-table">
            <thead>
              <tr>
                <Th>Host</Th>
                <Th>Seen</Th>
                <Th>In the plan</Th>
                <Th>Action</Th>
                <Th>Name / type</Th>
                <Th>Changes</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const p = picks[row.key];
                if (!p) return null;
                const h = row.host;
                return (
                  <tr key={row.key} data-testid="discovery-row">
                    <Td>
                      <div>{h.hostname ?? <span className="text-muted">no name</span>}</div>
                      <Mono className="text-xs text-muted">{h.ips.join(', ')}</Mono>
                    </Td>
                    <Td className="text-xs">
                      {h.mac ? <Mono>{h.mac}</Mono> : null}
                      {h.vendor ? <div className="text-muted">{h.vendor}</div> : null}
                      {h.ports.length ? (
                        <div className="text-muted">
                          {h.ports.map((x) => `${x.port}/${x.protocol}`).join(' ')}
                        </div>
                      ) : null}
                    </Td>
                    <Td>
                      {row.match ? (
                        <>
                          {row.match.name} <Badge>by {row.match.by}</Badge>
                        </>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </Td>
                    <Td>
                      <Select
                        value={p.action}
                        onChange={(e) => set(row.key, { action: e.target.value as Action })}
                      >
                        {row.match ? (
                          <option value="update">Update</option>
                        ) : (
                          <option value="create">Create</option>
                        )}
                        <option value="skip">Skip</option>
                      </Select>
                    </Td>
                    <Td>
                      {p.action === 'create' ? (
                        <div className="flex gap-1">
                          <Input
                            value={p.name}
                            className="w-40"
                            onChange={(e) => set(row.key, { name: e.target.value })}
                          />
                          <Select
                            value={p.type}
                            onChange={(e) => set(row.key, { type: e.target.value as DeviceType })}
                          >
                            {DEVICE_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {DEVICE_TYPE_LABELS[t]}
                              </option>
                            ))}
                          </Select>
                        </div>
                      ) : null}
                    </Td>
                    <Td className="text-xs">
                      {row.changes.map((c) => (
                        <div key={c}>{c}</div>
                      ))}
                      {row.warnings.map((w) => (
                        <div key={w} className="text-warn">
                          {w}
                        </div>
                      ))}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      ) : null}

      {apply.data ? (
        <div
          className="rounded-md border border-ok/40 bg-ok/10 px-3 py-2 text-sm"
          data-testid="discovery-result"
        >
          <p className="font-medium">
            {apply.data.created} created, {apply.data.updated} updated, {apply.data.skipped} skipped,{' '}
            {apply.data.sightings} MAC sightings recorded.
          </p>
          {apply.data.warnings.map((w) => (
            <p key={w} className="text-xs text-warn">
              {w}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
