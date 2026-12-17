/**
 * Network → IP Plan: subnets with utilization, a per-subnet address grid, DHCP pools and
 * assignments, plus a subnet calculator, a carving planner and the IPv6 readiness checklist.
 * The calculator and planner run entirely in the browser on the shared IPAM library.
 */
import { useMemo, useState } from 'react';
import { CheckCircle2, Network, Pencil, Plus, Trash2, Wand2, XCircle } from 'lucide-react';
import {
  carve,
  cidrContains,
  cidrInfo,
  cidrOverlaps,
  compareCidrs,
  compareIps,
  formatIp,
  normalizeIp,
  parseCidr,
  rangeContains,
  type CarveRequest,
  type DhcpRange,
  type IpRow,
  type SubnetSummary,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useDevices, useIpv6, useSubnetDetail, useSubnets, useVlans } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Field, KeyValue, Mono, PageHeader } from '@/components/common/common';
import { IpDialog } from './IpDialog';
import { useNetMutation, VlanChip } from './common';

export default function IpPlanPage() {
  const [url, setUrl] = useUrlState();
  const tab = String(url.tab ?? 'subnets');
  const { can } = useApp();
  const [editing, setEditing] = useState<SubnetSummary | 'new' | null>(null);
  return (
    <div>
      <PageHeader
        title="IP Plan"
        icon={Network}
        description="Subnets, DHCP pools and every assigned address. Conflicts are blocked on save and reported in Issues."
        actions={
          can('editor') ? (
            <Button size="sm" onClick={() => setEditing('new')}>
              <Plus /> Add subnet
            </Button>
          ) : null
        }
      />
      <Tabs value={tab} onValueChange={(v) => setUrl({ tab: v === 'subnets' ? undefined : v })}>
        <TabsList className="mb-4">
          <TabsTrigger value="subnets">Subnets</TabsTrigger>
          <TabsTrigger value="calc">Calculator</TabsTrigger>
          <TabsTrigger value="carve">Carving planner</TabsTrigger>
          <TabsTrigger value="ipv6">IPv6 readiness</TabsTrigger>
        </TabsList>
        <TabsContent value="subnets">
          <SubnetsTab onEdit={setEditing} />
        </TabsContent>
        <TabsContent value="calc">
          <CalculatorTab />
        </TabsContent>
        <TabsContent value="carve">
          <CarveTab />
        </TabsContent>
        <TabsContent value="ipv6">
          <Ipv6Tab active={tab === 'ipv6'} />
        </TabsContent>
      </Tabs>
      {editing ? (
        <SubnetDialog
          subnet={editing === 'new' ? null : editing}
          onClose={(id) => {
            setEditing(null);
            if (id) setUrl({ subnet: id, tab: undefined });
          }}
        />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------- subnets tab

function UtilBar({ value }: { value: number | null }) {
  if (value == null) return <span className="text-xs text-muted">IPv6</span>;
  const pct = Math.round(value * 100);
  const tone = value >= 0.9 ? 'bg-danger' : value >= 0.75 ? 'bg-warn' : 'bg-accent';
  return (
    <span className="flex items-center gap-2" title={`${pct}% allocated (assignments + DHCP pools)`}>
      <span className="h-1.5 w-16 rounded bg-panel-2">
        <span className={cn('block h-1.5 rounded', tone)} style={{ width: `${Math.max(pct, 2)}%` }} />
      </span>
      <span className="w-8 text-right text-xs tabular-nums text-muted">{pct}%</span>
    </span>
  );
}

function SubnetsTab({ onEdit }: { onEdit: (s: SubnetSummary) => void }) {
  const siteId = useSiteId();
  const subnets = useSubnets(siteId);
  const vlans = useVlans(siteId);
  const [url, setUrl] = useUrlState();
  if (subnets.isLoading) return <Spinner />;
  if (subnets.error) return <ErrorBox error={subnets.error} />;
  const list = [...(subnets.data ?? [])].sort((a, b) => compareCidrs(a.cidr, b.cidr));
  if (!list.length)
    return (
      <EmptyState title="No subnets yet">Add one, or plan a whole layout in the carving planner.</EmptyState>
    );
  const selected = list.find((s) => s.id === url.subnet) ?? list[0]!;
  const vlanOf = (id: string | null) => vlans.data?.find((v) => v.id === id);

  return (
    <div className="grid gap-4 xl:grid-cols-[360px_1fr]">
      <Card className="self-start">
        <ul className="divide-y divide-border/60" aria-label="Subnets">
          {list.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => setUrl({ subnet: s.id })}
                aria-current={s.id === selected.id}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left hover:bg-panel-2',
                  s.id === selected.id && 'bg-panel-2',
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-sm">{s.cidr}</div>
                  <VlanChip vlan={vlanOf(s.vlanId)} className="text-xs" />
                </div>
                <div className="flex flex-col items-end gap-1">
                  <UtilBar value={s.utilization} />
                  <span className="text-[11px] text-muted">
                    {s.assigned} /{' '}
                    {s.usable.length > 9 ? '2^' + Math.round(Math.log2(Number(s.usable))) : s.usable}
                  </span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <SubnetPanel key={selected.id} summary={selected} onEdit={() => onEdit(selected)} />
    </div>
  );
}

function SubnetPanel({ summary, onEdit }: { summary: SubnetSummary; onEdit: () => void }) {
  const siteId = useSiteId();
  const { can } = useApp();
  const detail = useSubnetDetail(summary.id);
  const [ipDialog, setIpDialog] = useState<{ ip?: IpRow; address?: string } | null>(null);
  const del = useNetMutation(() => api.del(`/subnets/${summary.id}`));
  const info = cidrInfo(summary.cidr);
  const d = detail.data;

  return (
    <div className="min-w-0 space-y-4">
      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-3">
              <Mono className="text-base">{summary.cidr}</Mono>
              <VlanChip vlan={d?.vlan} />
            </span>
          }
          action={
            can('editor') ? (
              <div className="flex gap-1">
                <Button size="sm" onClick={() => setIpDialog({})}>
                  <Wand2 /> Assign IP
                </Button>
                <Button size="icon-sm" variant="ghost" onClick={onEdit} aria-label="Edit subnet">
                  <Pencil />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Delete subnet"
                  onClick={() => {
                    if (
                      confirm(
                        `Delete ${summary.cidr}? Its ${summary.assigned} address rows are kept but unlinked, and its DHCP pools are removed.`,
                      )
                    )
                      del.mutate(undefined);
                  }}
                >
                  <Trash2 />
                </Button>
              </div>
            ) : null
          }
        />
        <div className="grid gap-4 p-4 md:grid-cols-2">
          <KeyValue
            items={[
              ['Gateway', summary.gateway ? <Mono key="g">{summary.gateway}</Mono> : null],
              ['DNS', summary.dns.length ? <Mono key="d">{summary.dns.join(', ')}</Mono> : null],
              ['NTP', summary.ntp.length ? <Mono key="t">{summary.ntp.join(', ')}</Mono> : null],
              ['Domain', summary.domain ? <Mono key="dm">{summary.domain}</Mono> : null],
              ['Usable', summary.usable],
              ['Assigned', String(summary.assigned)],
              ['In DHCP pools', summary.pooled],
              ['Next free', summary.nextFree ? <Mono key="n">{summary.nextFree}</Mono> : 'none'],
            ]}
          />
          {info ? (
            <KeyValue
              items={[
                ['Network', <Mono key="n">{info.network}</Mono>],
                ['Broadcast', info.broadcast ? <Mono key="b">{info.broadcast}</Mono> : null],
                ['Hosts', <Mono key="h">{`${info.firstHost} – ${info.lastHost}`}</Mono>],
                ['Netmask', info.netmask ? <Mono key="m">{info.netmask}</Mono> : null],
                ['Reverse zone', <Mono key="r">{info.reverseZone}</Mono>],
                ['Scope', info.scope],
              ]}
            />
          ) : null}
        </div>
        {summary.notes ? (
          <p className="px-4 pb-4 text-sm whitespace-pre-wrap text-muted">{summary.notes}</p>
        ) : null}
        <div className="px-4 pb-3">
          <ErrorBox error={del.error ? errorMessage(del.error) : null} />
        </div>
      </Card>

      {detail.isLoading ? <Spinner /> : null}
      {d ? (
        <>
          {d.subnet.family === 4 && Number(cidrInfo(d.subnet.cidr)?.size ?? 0) <= 1024 ? (
            <AddressGrid
              summary={d.subnet}
              ips={d.ips}
              onPick={(address, ip) => can('editor') && setIpDialog(ip ? { ip } : { address })}
            />
          ) : null}
          <PoolsCard subnet={d.subnet} />
          <IpTable ips={d.ips} onEdit={(ip) => setIpDialog({ ip })} />
        </>
      ) : null}

      {ipDialog ? (
        <IpDialog
          siteId={siteId}
          ip={ipDialog.ip}
          defaults={{ address: ipDialog.address, subnetId: summary.id }}
          onClose={() => setIpDialog(null)}
        />
      ) : null}
    </div>
  );
}

const CELL = {
  reserved: 'bg-border/50 text-muted/60',
  gateway: 'bg-fg/70 text-bg',
  static: 'bg-accent/80 text-accent-fg',
  reservation: 'bg-ok/70 text-white',
  dynamic: 'bg-ok/35',
  pool: 'bg-ok/10 border border-ok/30',
  free: 'bg-panel-2 hover:bg-border',
} as const;

/** One square per address (IPv4 up to /22). Click a free square to assign it, a used one to edit. */
function AddressGrid({
  summary,
  ips,
  onPick,
}: {
  summary: SubnetSummary;
  ips: IpRow[];
  onPick: (address: string, ip?: IpRow) => void;
}) {
  const cells = useMemo(() => {
    const c = parseCidr(summary.cidr)!;
    const info = cidrInfo(c)!;
    const byAddr = new Map(ips.map((ip) => [ip.address, ip]));
    const size = Number(info.size);
    const out: Array<{ address: string; kind: keyof typeof CELL; ip?: IpRow }> = [];
    for (let i = 0; i < size; i++) {
      const address = formatIp(c.network + BigInt(i), 4);
      const ip = byAddr.get(address);
      const reserved = (address === info.network || address === info.broadcast) && size > 2;
      const kind: keyof typeof CELL = reserved
        ? 'reserved'
        : address === summary.gateway
          ? 'gateway'
          : ip
            ? ip.kind
            : summary.ranges.some((r) => rangeContains(r, address))
              ? 'pool'
              : 'free';
      out.push({ address, kind, ip });
    }
    return out;
  }, [summary, ips]);

  return (
    <Card>
      <CardHeader
        title="Address map"
        action={
          <div className="flex flex-wrap gap-2 text-[11px] text-muted">
            {(['gateway', 'static', 'reservation', 'dynamic', 'pool', 'free'] as const).map((k) => (
              <span key={k} className="flex items-center gap-1">
                <span className={cn('size-2.5 rounded-sm', CELL[k])} /> {k}
              </span>
            ))}
          </div>
        }
      />
      <div
        className="grid gap-[3px] p-3"
        style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(26px, 1fr))' }}
        data-testid="address-grid"
      >
        {cells.map((c) => {
          const last = c.address.split('.').pop();
          const label = c.ip
            ? `${c.address} · ${c.ip.kind}${c.ip.deviceName ? ` · ${c.ip.deviceName}` : ''}`
            : `${c.address} · ${c.kind}`;
          return (
            <button
              key={c.address}
              type="button"
              title={label}
              aria-label={label}
              disabled={c.kind === 'reserved' || c.kind === 'gateway'}
              onClick={() => onPick(c.address, c.ip)}
              className={cn(
                'flex h-6 cursor-pointer items-center justify-center rounded-sm font-mono text-[9px] disabled:cursor-default',
                CELL[c.kind],
              )}
            >
              {last}
            </button>
          );
        })}
      </div>
    </Card>
  );
}

function PoolsCard({ subnet }: { subnet: SubnetSummary }) {
  const { can } = useApp();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const add = useNetMutation(() => api.post('/dhcp-ranges', { subnetId: subnet.id, start, end }));
  const del = useNetMutation((id: string) => api.del(`/dhcp-ranges/${id}`));
  const ranges = [...subnet.ranges].sort((a, b) => compareIps(a.start, b.start));
  return (
    <Card>
      <CardHeader title="DHCP pools" />
      <ul className="divide-y divide-border/60">
        {ranges.map((r: DhcpRange) => (
          <li key={r.id} className="flex items-center gap-3 px-4 py-2 text-sm">
            <Mono>
              {r.start} – {r.end}
            </Mono>
            {can('editor') ? (
              <Button
                size="icon-sm"
                variant="ghost"
                className="ml-auto"
                aria-label={`Delete pool ${r.start}–${r.end}`}
                onClick={() => del.mutate(r.id)}
              >
                <Trash2 />
              </Button>
            ) : null}
          </li>
        ))}
        {!ranges.length ? (
          <li className="px-4 py-2 text-sm text-muted">No pools: every address is static.</li>
        ) : null}
      </ul>
      {can('editor') ? (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(undefined, {
              onSuccess: () => {
                setStart('');
                setEnd('');
              },
            });
          }}
        >
          <Field label="Start" className="w-40">
            <Input value={start} onChange={(e) => setStart(e.target.value)} className="font-mono" />
          </Field>
          <Field label="End" className="w-40">
            <Input value={end} onChange={(e) => setEnd(e.target.value)} className="font-mono" />
          </Field>
          <Button type="submit" variant="secondary" disabled={!start || !end || add.isPending}>
            <Plus /> Add pool
          </Button>
          <div className="w-full">
            <ErrorBox
              error={add.error ? errorMessage(add.error) : del.error ? errorMessage(del.error) : null}
            />
          </div>
        </form>
      ) : null}
    </Card>
  );
}

function IpTable({ ips, onEdit }: { ips: IpRow[]; onEdit: (ip: IpRow) => void }) {
  const { can } = useApp();
  const del = useNetMutation((id: string) => api.del(`/ips/${id}`));
  const rows = [...ips].sort((a, b) => compareIps(a.address, b.address));
  return (
    <Card className="overflow-x-auto">
      <CardHeader title={`Assignments (${rows.length})`} />
      {rows.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Address</Th>
              <Th>Kind</Th>
              <Th>Device</Th>
              <Th>Interface</Th>
              <Th>MAC</Th>
              <Th>DNS name</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {rows.map((ip) => (
              <tr key={ip.id}>
                <Td className="font-mono">{ip.address}</Td>
                <Td>
                  <Badge>{ip.kind}</Badge>
                </Td>
                <Td>{ip.deviceName ?? <span className="text-muted">—</span>}</Td>
                <Td className="font-mono text-xs text-muted">{ip.interfaceName ?? '—'}</Td>
                <Td className="font-mono text-xs text-muted">{ip.mac ?? '—'}</Td>
                <Td className="font-mono text-xs">{ip.dnsName ?? '—'}</Td>
                <Td className="text-right whitespace-nowrap">
                  {can('editor') ? (
                    <>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Edit ${ip.address}`}
                        onClick={() => onEdit(ip)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Release ${ip.address}`}
                        onClick={() => del.mutate(ip.id)}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <p className="px-4 py-3 text-sm text-muted">Nothing assigned in this subnet yet.</p>
      )}
    </Card>
  );
}

function SubnetDialog({ subnet, onClose }: { subnet: SubnetSummary | null; onClose: (id?: string) => void }) {
  const siteId = useSiteId();
  const vlans = useVlans(siteId);
  const [cidr, setCidr] = useState(subnet?.cidr ?? '');
  const [vlanId, setVlanId] = useState(subnet?.vlanId ?? '');
  const [gateway, setGateway] = useState(subnet?.gateway ?? '');
  const [dns, setDns] = useState(subnet?.dns.join(', ') ?? '');
  const [ntp, setNtp] = useState(subnet?.ntp.join(', ') ?? '');
  const [dhcpServerId, setDhcpServerId] = useState(subnet?.dhcpServerId ?? '');
  const [domain, setDomain] = useState(subnet?.domain ?? '');
  const devices = useDevices(siteId);
  const [notes, setNotes] = useState(subnet?.notes ?? '');
  const parsed = parseCidr(cidr.trim());
  const info = parsed ? cidrInfo(parsed) : null;
  const hostBits = parsed && info && normalizeIp(cidr.split('/')[0]!.trim()) !== info.network;
  const save = useNetMutation(() => {
    const body = {
      cidr: cidr.trim(),
      vlanId: vlanId || null,
      gateway: gateway.trim() || null,
      dns: dns
        .split(/[\s,]+/)
        .map((x) => x.trim())
        .filter(Boolean),
      ntp: ntp
        .split(/[\s,]+/)
        .map((x) => x.trim())
        .filter(Boolean),
      dhcpServerId: dhcpServerId || null,
      domain: domain.trim() || null,
      notes: notes.trim() || null,
    };
    return subnet
      ? api.patch<{ id: string }>(`/subnets/${subnet.id}`, body)
      : api.post<{ id: string }>('/subnets', { siteId, ...body });
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={subnet ? `Edit ${subnet.cidr}` : 'Add a subnet'}
        footer={
          <>
            <Button variant="ghost" onClick={() => onClose()}>
              Cancel
            </Button>
            <Button
              disabled={!parsed || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: (r) => onClose(r.id) })}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="CIDR"
            htmlFor="sn-cidr"
            hint={
              hostBits && info
                ? `Host bits are set: did you mean ${info.cidr}?`
                : info
                  ? `${info.usable} usable · ${info.firstHost} – ${info.lastHost}`
                  : 'e.g. 10.0.20.0/24 or fd00:20::/64'
            }
          >
            <Input
              id="sn-cidr"
              value={cidr}
              onChange={(e) => setCidr(e.target.value)}
              className="font-mono"
              autoFocus
            />
          </Field>
          <Field label="VLAN" htmlFor="sn-vlan">
            <Select id="sn-vlan" value={vlanId} onChange={(e) => setVlanId(e.target.value)}>
              <option value="">— none —</option>
              {(vlans.data ?? []).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.vid} · {v.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Gateway"
            htmlFor="sn-gw"
            hint={info && !gateway ? `Usually ${info.firstHost}` : undefined}
          >
            <Input
              id="sn-gw"
              value={gateway}
              onChange={(e) => setGateway(e.target.value)}
              className="font-mono"
            />
          </Field>
          <Field label="DNS servers" htmlFor="sn-dns" hint="Comma-separated">
            <Input id="sn-dns" value={dns} onChange={(e) => setDns(e.target.value)} className="font-mono" />
          </Field>
          <Field label="NTP servers" htmlFor="sn-ntp" hint="Comma-separated; often the gateway">
            <Input id="sn-ntp" value={ntp} onChange={(e) => setNtp(e.target.value)} className="font-mono" />
          </Field>
          <Field label="DHCP server" htmlFor="sn-dhcp" hint="Empty: the gateway is assumed">
            <Select id="sn-dhcp" value={dhcpServerId} onChange={(e) => setDhcpServerId(e.target.value)}>
              <option value="">— the gateway —</option>
              {(devices.data ?? [])
                .filter((d) => d.status !== 'retired')
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field
            label="DNS domain"
            htmlFor="sn-domain"
            hint="Empty: the site's domain"
            className="sm:col-span-2"
          >
            <Input
              id="sn-domain"
              value={domain}
              placeholder="iot.home.arpa"
              onChange={(e) => setDomain(e.target.value)}
              className="font-mono"
            />
          </Field>
          <Field label="Notes" htmlFor="sn-notes" className="sm:col-span-2">
            <Textarea id="sn-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <div className="mt-3">
          <ErrorBox error={save.error ? errorMessage(save.error) : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------- calculator

function CalculatorTab() {
  const [cidr, setCidr] = useState('192.168.1.0/24');
  const [probe, setProbe] = useState('');
  const parsed = parseCidr(cidr.trim());
  const info = parsed ? cidrInfo(parsed) : null;
  const probeIp = normalizeIp(probe.trim());
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Subnet calculator" />
        <div className="space-y-3 p-4">
          <Field
            label="Address / prefix"
            htmlFor="calc-cidr"
            hint="IPv4 or IPv6. A bare address means /32 or /128."
          >
            <Input
              id="calc-cidr"
              value={cidr}
              onChange={(e) => setCidr(e.target.value)}
              className="font-mono"
            />
          </Field>
          <Field label="Does it contain…" htmlFor="calc-probe">
            <Input
              id="calc-probe"
              value={probe}
              onChange={(e) => setProbe(e.target.value)}
              placeholder="an address"
              className="font-mono"
            />
          </Field>
          {info && probeIp ? (
            <p className={cn('text-sm', cidrContains(info.cidr, probeIp) ? 'text-ok' : 'text-warn')}>
              {probeIp} is {cidrContains(info.cidr, probeIp) ? 'inside' : 'outside'} {info.cidr}.
            </p>
          ) : null}
        </div>
      </Card>
      <Card>
        <CardHeader title="Result" />
        <div className="p-4" data-testid="calc-result">
          {info ? (
            <KeyValue
              items={[
                ['Network', <Mono key="c">{info.cidr}</Mono>],
                ['First host', <Mono key="f">{info.firstHost}</Mono>],
                ['Last host', <Mono key="l">{info.lastHost}</Mono>],
                ['Broadcast', info.broadcast ? <Mono key="b">{info.broadcast}</Mono> : null],
                ['Netmask', info.netmask ? <Mono key="m">{info.netmask}</Mono> : null],
                ['Wildcard', info.wildcard ? <Mono key="w">{info.wildcard}</Mono> : null],
                ['Addresses', info.size],
                ['Usable hosts', info.usable],
                ['Scope', info.scope],
                ['Reverse zone', <Mono key="r">{info.reverseZone}</Mono>],
              ]}
            />
          ) : (
            <p className="text-sm text-danger">Not a valid address or prefix.</p>
          )}
        </div>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------------- carving planner

interface CarveRow {
  name: string;
  hosts: string;
}

/** Plan child subnets inside a block, around existing subnets, and optionally create them. */
function CarveTab() {
  const siteId = useSiteId();
  const { can } = useApp();
  const subnets = useSubnets(siteId);
  const [parent, setParent] = useState('10.0.0.0/16');
  const [rows, setRows] = useState<CarveRow[]>([
    { name: 'Lab', hosts: '50' },
    { name: 'Kids', hosts: '30' },
    { name: 'VPN', hosts: '10' },
  ]);
  const [created, setCreated] = useState<string[]>([]);
  const used = useMemo(
    () =>
      (subnets.data ?? [])
        .filter((s) => parseCidr(parent) && cidrOverlaps(parent, s.cidr))
        .map((s) => s.cidr),
    [subnets.data, parent],
  );
  const plan = useMemo(() => {
    if (!parseCidr(parent.trim())) return null;
    const reqs: CarveRequest[] = rows
      .filter((r) => r.name.trim() && Number(r.hosts) > 0)
      .map((r) => ({ name: r.name.trim(), hosts: Number(r.hosts) }));
    return carve(parent.trim(), reqs, used);
  }, [parent, rows, used]);
  const create = useNetMutation(async () => {
    const ok = plan?.results.filter((r) => r.cidr) ?? [];
    const done: string[] = [];
    for (const r of ok) {
      await api.post('/subnets', { siteId, cidr: r.cidr, notes: `Planned for ${r.name}` });
      done.push(r.cidr!);
    }
    setCreated(done);
    return done;
  });

  const pInfo = cidrInfo(parent.trim());
  // Zoom the bar to the smallest aligned block that holds everything used or planned, so a few
  // /26s inside a /16 are still visible.
  const view = useMemo(() => {
    const p = parseCidr(parent.trim());
    if (!p || !plan) return null;
    const blocks = [...used, ...plan.results.flatMap((r) => (r.cidr ? [r.cidr] : []))];
    let prefix = p.family === 4 ? 32 : 128;
    const bits = prefix;
    for (const b of blocks) {
      const c = parseCidr(b)!;
      const end = c.network - p.network + (1n << BigInt(bits - c.prefix));
      while (prefix > p.prefix && 1n << BigInt(bits - prefix) < end) prefix--;
    }
    prefix = Math.max(p.prefix, Math.min(prefix, bits - 4));
    return {
      start: p.network,
      size: Number(1n << BigInt(bits - prefix)),
      cidr: `${formatIp(p.network, p.family)}/${prefix}`,
    };
  }, [parent, plan, used]);
  const offset = (c: string) => {
    const x = parseCidr(c)!;
    const size = Number(cidrInfo(x)!.size);
    const left = Number(x.network - view!.start) / view!.size;
    return { left: Math.min(left, 1), width: Math.min(size / view!.size, 1 - Math.min(left, 1)) };
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,420px)_1fr]">
      <Card>
        <CardHeader title="Requirements" />
        <div className="space-y-3 p-4">
          <Field label="Carve inside" htmlFor="carve-parent">
            <Input
              id="carve-parent"
              value={parent}
              onChange={(e) => setParent(e.target.value)}
              className="font-mono"
            />
          </Field>
          {rows.map((r, i) => (
            <div key={i} className="flex gap-2">
              <Input
                aria-label="Name"
                value={r.name}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
              />
              <Input
                aria-label="Hosts"
                type="number"
                min={1}
                value={r.hosts}
                className="w-28"
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, hosts: e.target.value } : x)))}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Remove row"
                onClick={() => setRows(rows.filter((_, j) => j !== i))}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
          <Button variant="secondary" size="sm" onClick={() => setRows([...rows, { name: '', hosts: '' }])}>
            <Plus /> Add row
          </Button>
          <p className="text-xs text-muted">
            Largest blocks are placed first at the lowest aligned free address, around the {used.length}{' '}
            existing subnet(s) inside this block.
          </p>
        </div>
      </Card>
      <Card>
        <CardHeader
          title="Plan"
          action={
            can('editor') && plan?.results.some((r) => r.cidr) ? (
              <Button size="sm" onClick={() => create.mutate(undefined)} disabled={create.isPending}>
                Create these subnets
              </Button>
            ) : null
          }
        />
        {plan && pInfo && view ? (
          <div className="space-y-4 p-4">
            <div className="flex justify-between text-[11px] text-muted">
              <span>
                Showing <Mono>{view.cidr}</Mono>
                {view.cidr !== pInfo.cidr ? <> of {pInfo.cidr}</> : null}
              </span>
              <span className="flex gap-3">
                <span className="flex items-center gap-1">
                  <span className="size-2.5 rounded-sm bg-muted/50" /> existing
                </span>
                <span className="flex items-center gap-1">
                  <span className="size-2.5 rounded-sm bg-accent/70" /> planned
                </span>
              </span>
            </div>
            <div className="relative h-8 overflow-hidden rounded bg-panel-2" aria-label="Address space">
              {used.map((c) => (
                <span
                  key={c}
                  title={`${c} (existing)`}
                  className="absolute inset-y-0 border-x border-panel bg-muted/50"
                  style={{ left: `${offset(c).left * 100}%`, width: `max(2px, ${offset(c).width * 100}%)` }}
                />
              ))}
              {plan.results
                .filter((r) => r.cidr)
                .map((r) => (
                  <span
                    key={r.cidr}
                    title={`${r.name}: ${r.cidr}`}
                    className="absolute inset-y-0 border-x border-panel bg-accent/70"
                    style={{
                      left: `${offset(r.cidr!).left * 100}%`,
                      width: `max(2px, ${offset(r.cidr!).width * 100}%)`,
                    }}
                  />
                ))}
            </div>
            <Table>
              <thead>
                <tr>
                  <Th>Name</Th>
                  <Th>Subnet</Th>
                  <Th>Usable</Th>
                </tr>
              </thead>
              <tbody>
                {plan.results.map((r, i) => (
                  <tr key={i}>
                    <Td>{r.name}</Td>
                    <Td className="font-mono">{r.cidr ?? <span className="text-danger">{r.error}</span>}</Td>
                    <Td className="tabular-nums">{r.cidr ? cidrInfo(r.cidr)?.usable : '—'}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div className="text-xs text-muted">
              Free afterwards: <Mono>{plan.free.slice(0, 6).join(', ') || 'none'}</Mono>
              {plan.free.length > 6 ? ` and ${plan.free.length - 6} more` : ''}
            </div>
            {created.length ? <p className="text-sm text-ok">Created {created.join(', ')}.</p> : null}
            <ErrorBox error={create.error ? errorMessage(create.error) : null} />
          </div>
        ) : (
          <p className="p-4 text-sm text-danger">Enter a valid parent block.</p>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------- IPv6 readiness

function Ipv6Tab({ active }: { active: boolean }) {
  const siteId = useSiteId();
  const q = useIpv6(siteId, active);
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const Ok = ({ ok }: { ok: boolean }) =>
    ok ? (
      <CheckCircle2 className="size-4 shrink-0 text-ok" aria-label="ok" />
    ) : (
      <XCircle className="size-4 shrink-0 text-warn" aria-label="missing" />
    );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Per VLAN" />
        <ul className="divide-y divide-border/60">
          {q.data.vlans.map((v) => (
            <li key={v.vlanId} className="px-4 py-2.5">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Ok ok={v.ready} /> {v.vid} · {v.name}
              </div>
              <ul className="mt-1 space-y-0.5 pl-6 text-xs text-muted">
                {v.items.map((it) => (
                  <li key={it.id} className="flex items-center gap-1.5">
                    <Ok ok={it.ok} /> {it.label}
                    {it.detail ? <span className="text-muted/80">· {it.detail}</span> : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </Card>
      <Card className="self-start overflow-x-auto">
        <CardHeader title="Devices" />
        <Table>
          <thead>
            <tr>
              <Th />
              <Th>Device</Th>
              <Th>IPv4</Th>
              <Th>IPv6</Th>
            </tr>
          </thead>
          <tbody>
            {q.data.devices.map((d) => (
              <tr key={d.deviceId} title={d.detail}>
                <Td>
                  <Ok ok={d.ready} />
                </Td>
                <Td>{d.name}</Td>
                <Td className="font-mono text-xs">{d.v4.join(', ') || '—'}</Td>
                <Td className="font-mono text-xs">{d.v6.join(', ') || '—'}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
