/**
 * VPN (WireGuard planner): remote access as part of the plan. Each tunnel has its subnet, server
 * and the VLAN that stands for it in the policy matrix; each peer (phone, laptop, another house)
 * lists the VLANs it should reach and runs a split or full tunnel. The checks compare that with the
 * firewall policy, and configs are generated with placeholders where the private keys go.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Download, FileText, KeyRound, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  VPN_PEER_KINDS,
  VPN_PEER_KIND_LABELS,
  VPN_TUNNEL_MODES,
  VPN_TUNNEL_MODE_LABELS,
  type VpnPeerKind,
  type VpnTunnelMode,
  type VpnView,
} from '@homenet/shared';
import { api, fetchBlob, saveBlob } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useDevices, useVlans } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, KeyValue, Mono, PageHeader } from '@/components/common/common';

type Tunnel = VpnView['tunnels'][number];
type Peer = Tunnel['peers'][number];

const VPN_KEYS = [['vpn'], ['lint']];
const useVpn = (siteId: string) =>
  useQuery({ queryKey: ['vpn', siteId], queryFn: () => api.get<VpnView>('/vpn', { siteId }) });

const SEV_TONE = { error: 'danger', warning: 'warn', info: 'info' } as const;
const splitList = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export default function VpnPage() {
  const siteId = useSiteId();
  const q = useVpn(siteId);
  const { can } = useApp();
  const [editTunnel, setEditTunnel] = useState<Tunnel | 'new' | null>(null);
  return (
    <div>
      <PageHeader
        title="VPN"
        icon={KeyRound}
        description="WireGuard remote access: the tunnel subnet, which networks each phone, laptop or other house can reach, split or full tunnel, checked against the firewall policy. Configs come with placeholders where private keys go; keys are never stored."
        actions={
          can('editor') ? (
            <Button onClick={() => setEditTunnel('new')}>
              <Plus /> Add tunnel
            </Button>
          ) : null
        }
      />
      <ErrorBox error={q.error} />
      {q.isLoading ? (
        <Spinner />
      ) : !q.data?.tunnels.length ? (
        <EmptyState title="No VPN planned" icon={KeyRound}>
          Add a WireGuard tunnel to plan remote access for phones, laptops or another house.
        </EmptyState>
      ) : (
        <div className="space-y-4">
          {q.data.tunnels.map((t) => (
            <TunnelCard key={t.id} t={t} onEdit={() => setEditTunnel(t)} />
          ))}
        </div>
      )}
      {editTunnel ? (
        <TunnelDialog tunnel={editTunnel === 'new' ? null : editTunnel} onClose={() => setEditTunnel(null)} />
      ) : null}
    </div>
  );
}

function TunnelCard({ t, onEdit }: { t: Tunnel; onEdit: () => void }) {
  const siteId = useSiteId();
  const { can } = useApp();
  const vlans = useVlans(siteId);
  const vname = (id: string) => vlans.data?.find((v) => v.id === id)?.name ?? '?';
  const [editPeer, setEditPeer] = useState<Peer | 'new' | null>(null);
  const [config, setConfig] = useState<{ path: string; title: string } | null>(null);
  const del = useApiMutation((id: string) => api.del(`/vpn/peers/${id}`), VPN_KEYS);
  const delTunnel = useApiMutation(() => api.del(`/vpn/tunnels/${t.id}`), VPN_KEYS);
  const zone = t.zoneVlanId ? vname(t.zoneVlanId) : null;
  return (
    <Card data-testid="vpn-tunnel">
      <CardHeader
        title={
          <span>
            {t.name} <Mono className="text-muted">{t.interfaceName}</Mono>
          </span>
        }
        action={
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                setConfig({ path: `/vpn/tunnels/${t.id}/config`, title: `${t.interfaceName}.conf` })
              }
            >
              <FileText /> Server config
            </Button>
            {can('editor') ? (
              <>
                <Button size="icon-sm" variant="ghost" onClick={onEdit} aria-label="Edit tunnel">
                  <Pencil />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Delete tunnel"
                  onClick={() => confirm(`Delete ${t.name} and its peers?`) && delTunnel.mutate(undefined)}
                >
                  <Trash2 />
                </Button>
              </>
            ) : null}
          </div>
        }
      />
      <div className="grid gap-4 p-4 lg:grid-cols-[320px_1fr]">
        <KeyValue
          items={[
            ['Server', t.serverName ?? '—'],
            ['Endpoint', <Mono>{`${t.endpoint ?? '(not set)'}:${t.listenPort}/udp`}</Mono>],
            ['Tunnel subnet', <Mono>{t.cidr}</Mono>],
            ['Server address', <Mono>{t.serverAddress ?? '—'}</Mono>],
            ['DNS for peers', t.dns.length ? <Mono>{t.dns.join(', ')}</Mono> : '—'],
            ['Policy VLAN', zone ?? 'none'],
            ['Server key kept in', t.credentialRef ?? '—'],
          ]}
        />
        <div className="space-y-2" data-testid="vpn-findings">
          {t.findings.length ? (
            t.findings.map((f, i) => (
              <div key={i} className="flex items-start gap-2 text-sm">
                <Badge tone={SEV_TONE[f.severity]}>{f.severity}</Badge>
                <span>{f.message}</span>
              </div>
            ))
          ) : (
            <p className="text-sm text-muted">The plan matches the firewall policy.</p>
          )}
          {zone ? (
            <p className="text-xs text-muted">
              What every peer can reach is set by the {zone} row of the{' '}
              <Link to="/network/vlans" search={{ tab: 'policy' }} className="text-accent">
                policy matrix
              </Link>
              .
            </p>
          ) : null}
        </div>
      </div>
      <Table>
        <thead>
          <tr>
            <Th>Peer</Th>
            <Th>Address</Th>
            <Th>Tunnel</Th>
            <Th>Reaches</Th>
            <Th>Routes into the tunnel</Th>
            <Th />
          </tr>
        </thead>
        <tbody>
          {t.peers.map((p) => (
            <tr key={p.id} className={p.enabled ? '' : 'opacity-50'}>
              <Td>
                <div className="font-medium">{p.name}</div>
                <div className="text-xs text-muted">
                  {VPN_PEER_KIND_LABELS[p.kind]}
                  {p.deviceName ? ` · ${p.deviceName}` : ''}
                  {p.enabled ? '' : ' · disabled'}
                </div>
              </Td>
              <Td>
                <Mono>{p.address}</Mono>
              </Td>
              <Td>
                <Badge tone={p.mode === 'full' ? 'accent' : 'neutral'}>{p.mode}</Badge>
              </Td>
              <Td>
                <div className="flex flex-wrap gap-1">
                  {p.reachVlanIds.map((v) => (
                    <Badge key={v}>{vname(v)}</Badge>
                  ))}
                  {p.remoteCidrs.map((c) => (
                    <Badge key={c} tone="info">
                      behind: {c}
                    </Badge>
                  ))}
                </div>
              </Td>
              <Td>
                <Mono className="text-xs">{p.allowedIps.join(', ')}</Mono>
              </Td>
              <Td className="whitespace-nowrap text-right">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Config for ${p.name}`}
                  onClick={() => setConfig({ path: `/vpn/peers/${p.id}/config`, title: `${p.name}.conf` })}
                >
                  <FileText />
                </Button>
                {can('editor') ? (
                  <>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Edit ${p.name}`}
                      onClick={() => setEditPeer(p)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete ${p.name}`}
                      onClick={() => confirm(`Delete ${p.name}?`) && del.mutate(p.id)}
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
      {can('editor') ? (
        <div className="p-3">
          <Button size="sm" variant="secondary" onClick={() => setEditPeer('new')}>
            <Plus /> Add peer
          </Button>
        </div>
      ) : null}
      <ErrorBox error={del.error ?? delTunnel.error} />
      {editPeer ? (
        <PeerDialog
          tunnel={t}
          peer={editPeer === 'new' ? null : editPeer}
          onClose={() => setEditPeer(null)}
        />
      ) : null}
      {config ? <ConfigDialog {...config} onClose={() => setConfig(null)} /> : null}
    </Card>
  );
}

function ConfigDialog({ path, title, onClose }: { path: string; title: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['vpn', 'config', path],
    queryFn: async () => (await fetchBlob('GET', path)).text(),
    gcTime: 0,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={title}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button
              disabled={!q.data}
              onClick={() =>
                saveBlob(new Blob([q.data!], { type: 'text/plain' }), title.replace(/[^\w.-]+/g, '-'))
              }
            >
              <Download /> Download
            </Button>
          </>
        }
      >
        <ErrorBox error={q.error} />
        {q.data ? (
          <pre data-testid="vpn-config" className="max-h-96 overflow-auto rounded bg-panel-2 p-3 text-xs">
            {q.data}
          </pre>
        ) : (
          <Spinner />
        )}
        <p className="mt-2 flex items-start gap-1.5 text-xs text-muted">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          Replace the &lt;placeholders&gt; with the keys from where they're kept (generate them with{' '}
          <Mono>wg genkey</Mono> on the device itself). Don't paste private keys into this app.
        </p>
      </DialogContent>
    </Dialog>
  );
}

function TunnelDialog({ tunnel, onClose }: { tunnel: Tunnel | null; onClose: () => void }) {
  const siteId = useSiteId();
  const vlans = useVlans(siteId);
  const devices = useDevices(siteId);
  const [f, setF] = useState({
    name: tunnel?.name ?? 'Home VPN',
    interfaceName: tunnel?.interfaceName ?? 'wg0',
    serverDeviceId: tunnel?.serverDeviceId ?? '',
    endpoint: tunnel?.endpoint ?? '',
    listenPort: String(tunnel?.listenPort ?? 51820),
    cidr: tunnel?.cidr ?? '10.8.0.0/24',
    dns: (tunnel?.dns ?? []).join(', '),
    zoneVlanId: tunnel?.zoneVlanId ?? '',
    publicKey: tunnel?.publicKey ?? '',
    credentialRef: tunnel?.credentialRef ?? '',
    notes: tunnel?.notes ?? '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const save = useApiMutation(() => {
    const body = {
      name: f.name,
      interfaceName: f.interfaceName,
      serverDeviceId: f.serverDeviceId || null,
      endpoint: f.endpoint.trim() || null,
      listenPort: Number(f.listenPort),
      cidr: f.cidr,
      dns: splitList(f.dns),
      zoneVlanId: f.zoneVlanId || null,
      publicKey: f.publicKey.trim() || null,
      credentialRef: f.credentialRef.trim() || null,
      notes: f.notes.trim() || null,
    };
    return tunnel
      ? api.patch(`/vpn/tunnels/${tunnel.id}`, body)
      : api.post('/vpn/tunnels', { siteId, ...body });
  }, VPN_KEYS);
  const servers = (devices.data ?? []).filter((d) =>
    ['firewall', 'router', 'server', 'hypervisor', 'sbc', 'mini_pc', 'nas'].includes(d.type),
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={tunnel ? `Edit ${tunnel.name}` : 'Add WireGuard tunnel'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!f.name.trim() || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="vt-name">
            <Input id="vt-name" value={f.name} onChange={set('name')} />
          </Field>
          <Field label="Interface" htmlFor="vt-if">
            <Input id="vt-if" value={f.interfaceName} onChange={set('interfaceName')} />
          </Field>
          <Field label="Runs on" htmlFor="vt-server">
            <Select id="vt-server" value={f.serverDeviceId} onChange={set('serverDeviceId')}>
              <option value="">— not chosen —</option>
              {servers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Policy VLAN"
            htmlFor="vt-zone"
            hint="The VLAN that stands for the tunnel in the policy matrix."
          >
            <Select id="vt-zone" value={f.zoneVlanId} onChange={set('zoneVlanId')}>
              <option value="">— none —</option>
              {(vlans.data ?? []).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.vid} {v.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Endpoint (DNS name or public address)" htmlFor="vt-endpoint">
            <Input
              id="vt-endpoint"
              value={f.endpoint}
              onChange={set('endpoint')}
              placeholder="vpn.example.net"
            />
          </Field>
          <Field label="Listen port (UDP)" htmlFor="vt-port">
            <Input id="vt-port" type="number" value={f.listenPort} onChange={set('listenPort')} />
          </Field>
          <Field label="Tunnel subnet" htmlFor="vt-cidr">
            <Input id="vt-cidr" value={f.cidr} onChange={set('cidr')} />
          </Field>
          <Field label="DNS servers for peers" htmlFor="vt-dns">
            <Input id="vt-dns" value={f.dns} onChange={set('dns')} placeholder="10.0.30.53" />
          </Field>
          <Field
            label="Server public key (optional)"
            htmlFor="vt-pub"
            hint="The public key only; it isn't secret."
          >
            <Input id="vt-pub" value={f.publicKey} onChange={set('publicKey')} />
          </Field>
          <Field
            label="Where the private key is kept"
            htmlFor="vt-cred"
            hint="A note such as “Bitwarden › wg0”; never the key."
          >
            <Input id="vt-cred" value={f.credentialRef} onChange={set('credentialRef')} />
          </Field>
        </div>
        <Field label="Notes" htmlFor="vt-notes" className="mt-3">
          <Textarea id="vt-notes" rows={2} value={f.notes} onChange={set('notes')} />
        </Field>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}

function PeerDialog({ tunnel, peer, onClose }: { tunnel: Tunnel; peer: Peer | null; onClose: () => void }) {
  const siteId = useSiteId();
  const vlans = useVlans(siteId);
  const devices = useDevices(siteId);
  const [name, setName] = useState(peer?.name ?? '');
  const [kind, setKind] = useState<VpnPeerKind>(peer?.kind ?? 'phone');
  const [mode, setMode] = useState<VpnTunnelMode>(peer?.mode ?? 'split');
  const [address, setAddress] = useState(peer?.address ?? '');
  const [deviceId, setDeviceId] = useState(peer?.deviceId ?? '');
  const [reach, setReach] = useState<string[]>(peer?.reachVlanIds ?? []);
  const [remote, setRemote] = useState((peer?.remoteCidrs ?? []).join(', '));
  const [keepalive, setKeepalive] = useState(peer?.keepalive != null ? String(peer.keepalive) : '');
  const [publicKey, setPublicKey] = useState(peer?.publicKey ?? '');
  const [credentialRef, setCredentialRef] = useState(peer?.credentialRef ?? '');
  const [enabled, setEnabled] = useState(peer?.enabled ?? true);
  const save = useApiMutation(() => {
    const body = {
      name,
      kind,
      mode,
      deviceId: deviceId || null,
      reachVlanIds: reach,
      remoteCidrs: splitList(remote),
      keepalive: keepalive ? Number(keepalive) : null,
      publicKey: publicKey.trim() || null,
      credentialRef: credentialRef.trim() || null,
      enabled,
      ...(address.trim() ? { address: address.trim() } : {}),
    };
    return peer
      ? api.patch(`/vpn/peers/${peer.id}`, body)
      : api.post('/vpn/peers', { tunnelId: tunnel.id, ...body });
  }, VPN_KEYS);
  const toggle = (id: string) =>
    setReach(reach.includes(id) ? reach.filter((x) => x !== id) : [...reach, id]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={peer ? `Edit ${peer.name}` : `Add a peer to ${tunnel.name}`}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!name.trim() || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="vp-name">
            <Input id="vp-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Kind" htmlFor="vp-kind">
            <Select id="vp-kind" value={kind} onChange={(e) => setKind(e.target.value as VpnPeerKind)}>
              {VPN_PEER_KINDS.map((k) => (
                <option key={k} value={k}>
                  {VPN_PEER_KIND_LABELS[k]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Tunnel" htmlFor="vp-mode">
            <Select id="vp-mode" value={mode} onChange={(e) => setMode(e.target.value as VpnTunnelMode)}>
              {VPN_TUNNEL_MODES.map((m) => (
                <option key={m} value={m}>
                  {VPN_TUNNEL_MODE_LABELS[m]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Tunnel address"
            htmlFor="vp-addr"
            hint={peer ? undefined : 'Leave empty for the next free one.'}
          >
            <Input
              id="vp-addr"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="auto"
            />
          </Field>
          <Field label="Inventory device (optional)" htmlFor="vp-dev">
            <Select id="vp-dev" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
              <option value="">— none —</option>
              {(devices.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Keepalive (seconds)"
            htmlFor="vp-ka"
            hint="25 for a peer behind NAT that must stay reachable."
          >
            <Input
              id="vp-ka"
              type="number"
              value={keepalive}
              onChange={(e) => setKeepalive(e.target.value)}
            />
          </Field>
        </div>
        <Field label="Should reach" className="mt-3">
          <div className="grid grid-cols-2 gap-1 text-sm sm:grid-cols-3">
            {(vlans.data ?? [])
              .filter((v) => v.id !== tunnel.zoneVlanId)
              .map((v) => (
                <label key={v.id} className="flex items-center gap-1.5">
                  <Checkbox checked={reach.includes(v.id)} onChange={() => toggle(v.id)} />
                  {v.vid} {v.name}
                </label>
              ))}
          </div>
        </Field>
        {kind === 'site' || kind === 'router' ? (
          <Field
            label="Networks behind it"
            htmlFor="vp-remote"
            className="mt-3"
            hint="e.g. 192.168.178.0/24 for a parent's router."
          >
            <Input id="vp-remote" value={remote} onChange={(e) => setRemote(e.target.value)} />
          </Field>
        ) : null}
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Public key (optional)" htmlFor="vp-pub">
            <Input id="vp-pub" value={publicKey} onChange={(e) => setPublicKey(e.target.value)} />
          </Field>
          <Field label="Where its private key is kept" htmlFor="vp-cred">
            <Input id="vp-cred" value={credentialRef} onChange={(e) => setCredentialRef(e.target.value)} />
          </Field>
        </div>
        <label className="mt-3 flex items-center gap-1.5 text-sm">
          <Checkbox checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Enabled
        </label>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}
