/**
 * Certificates & Firmware (§9). Certificates: public details only (names, issuer, validity,
 * fingerprint), typed in or read from a pasted PEM on this server; private keys are refused.
 * Firmware: what's installed (the device's firmware field) against the newest version, which you
 * type in. Nothing checks vendors online.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { FileKey2, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  CERT_STATE_LABELS,
  FIRMWARE_STATE_LABELS,
  type CertificateView,
  type FirmwareRow,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import {
  SECURITY_KEYS,
  useApiMutation,
  useCertificates,
  useDevices,
  useFirmware,
  useServices,
} from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DeviceIcon, EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { CERT_TONE, FIRMWARE_TONE } from './common';

export default function CertificatesPage() {
  const [url, setUrl] = useUrlState();
  const tab = String(url.tab ?? 'certificates');
  const { can } = useApp();
  const [editing, setEditing] = useState<CertificateView | 'new' | null>(null);
  return (
    <div>
      <PageHeader
        title="Certificates & Firmware"
        icon={FileKey2}
        description="Certificate expiry and firmware drift. Only public certificate details are kept; firmware versions are entered by hand."
        actions={
          tab === 'certificates' && can('editor') ? (
            <Button onClick={() => setEditing('new')}>
              <Plus /> Add certificate
            </Button>
          ) : null
        }
      />
      <Tabs value={tab} onValueChange={(v) => setUrl({ tab: v === 'certificates' ? undefined : v })}>
        <TabsList className="mb-4">
          <TabsTrigger value="certificates">Certificates</TabsTrigger>
          <TabsTrigger value="firmware">Firmware</TabsTrigger>
        </TabsList>
        <TabsContent value="certificates">
          <CertificatesTab onEdit={setEditing} />
        </TabsContent>
        <TabsContent value="firmware">
          <FirmwareTab />
        </TabsContent>
      </Tabs>
      {editing ? (
        <CertificateDialog cert={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

function CertificatesTab({ onEdit }: { onEdit: (c: CertificateView) => void }) {
  const siteId = useSiteId();
  const { can } = useApp();
  const q = useCertificates(siteId);
  const remove = useApiMutation((id: string) => api.del(`/certificates/${id}`), SECURITY_KEYS);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  if (!q.data.length)
    return (
      <EmptyState title="No certificates tracked" icon={FileKey2}>
        Add the certificates your services present to get a warning before they expire.
      </EmptyState>
    );
  return (
    <Card className="overflow-x-auto">
      <ErrorBox error={remove.error} />
      <Table data-testid="cert-table">
        <thead>
          <tr>
            <Th>Name</Th>
            <Th>Issuer</Th>
            <Th>Used by</Th>
            <Th>Expires</Th>
            <Th>State</Th>
            <Th />
          </tr>
        </thead>
        <tbody>
          {q.data.map((c) => (
            <tr key={c.id} data-cert={c.commonName}>
              <Td>
                <div className="font-medium">{c.commonName}</div>
                {c.sans.filter((x) => x !== c.commonName).length ? (
                  <div className="max-w-72 truncate text-xs text-muted">
                    {c.sans.filter((x) => x !== c.commonName).join(', ')}
                  </div>
                ) : null}
              </Td>
              <Td className="text-xs">{c.issuer ?? <span className="text-muted">—</span>}</Td>
              <Td className="text-xs">
                {c.deviceId ? (
                  <Link
                    to="/inventory/devices/$deviceId"
                    params={{ deviceId: c.deviceId }}
                    className="hover:text-accent"
                  >
                    {c.deviceName}
                  </Link>
                ) : null}
                {c.serviceName ? <div className="text-muted">{c.serviceName}</div> : null}
              </Td>
              <Td className="whitespace-nowrap">
                {c.notAfter ?? <span className="text-muted">—</span>}
                {c.daysLeft != null && c.daysLeft >= 0 ? (
                  <span className="ml-1 text-xs text-muted">({c.daysLeft} d)</span>
                ) : null}
              </Td>
              <Td>
                <Badge tone={CERT_TONE[c.state]}>{CERT_STATE_LABELS[c.state]}</Badge>
              </Td>
              <Td className="text-right whitespace-nowrap">
                {can('editor') ? (
                  <>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Edit ${c.commonName}`}
                      onClick={() => onEdit(c)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete ${c.commonName}`}
                      onClick={() => {
                        if (confirm(`Stop tracking ${c.commonName}?`)) remove.mutate(c.id);
                      }}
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
    </Card>
  );
}

interface ParsedCert {
  commonName: string;
  sans: string[];
  issuer: string | null;
  notBefore: string;
  notAfter: string;
  fingerprint: string;
}

function CertificateDialog({ cert: c, onClose }: { cert: CertificateView | null; onClose: () => void }) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const services = useServices(siteId);
  const [pem, setPem] = useState('');
  const [v, setV] = useState({
    commonName: c?.commonName ?? '',
    sans: c?.sans.join(', ') ?? '',
    issuer: c?.issuer ?? '',
    notBefore: c?.notBefore ?? '',
    notAfter: c?.notAfter ?? '',
    fingerprint: c?.fingerprint ?? '',
    deviceId: c?.deviceId ?? '',
    serviceId: c?.serviceId ?? '',
  });
  const set = (k: keyof typeof v, x: string) => setV((p) => ({ ...p, [k]: x }));
  const parse = useApiMutation(() => api.post<ParsedCert>('/certificates/parse', { pem }));
  const body = {
    commonName: v.commonName.trim(),
    sans: v.sans
      .split(/[,\s]+/)
      .map((x) => x.trim())
      .filter(Boolean),
    issuer: v.issuer.trim() || null,
    notBefore: v.notBefore || null,
    notAfter: v.notAfter || null,
    fingerprint: v.fingerprint.trim() || null,
    deviceId: v.deviceId || null,
    serviceId: v.serviceId || null,
  };
  const save = useApiMutation(
    () => (c ? api.patch(`/certificates/${c.id}`, body) : api.post('/certificates', { siteId, ...body })),
    SECURITY_KEYS,
  );
  const readPem = () =>
    parse.mutate(undefined, {
      onSuccess: (p) => {
        setV((cur) => ({
          ...cur,
          commonName: p.commonName,
          sans: p.sans.join(', '),
          issuer: p.issuer ?? '',
          notBefore: p.notBefore,
          notAfter: p.notAfter,
          fingerprint: p.fingerprint,
        }));
        setPem('');
      },
    });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={c ? `Edit ${c.commonName}` : 'Add certificate'}
        footer={
          <Button
            disabled={!body.commonName || save.isPending}
            onClick={() => save.mutate(undefined, { onSuccess: onClose })}
          >
            Save
          </Button>
        }
      >
        <div className="space-y-3">
          <Field
            label="Paste a certificate (optional)"
            htmlFor="cert-pem"
            hint="The public PEM block only. It's read on this server and not kept; anything with a private key is refused."
          >
            <Textarea
              id="cert-pem"
              rows={3}
              className="font-mono text-xs"
              placeholder="-----BEGIN CERTIFICATE-----"
              value={pem}
              onChange={(e) => setPem(e.target.value)}
            />
          </Field>
          <Button
            size="sm"
            variant="secondary"
            disabled={pem.length < 20 || parse.isPending}
            onClick={readPem}
          >
            Read certificate
          </Button>
          <ErrorBox error={parse.error} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Common name" htmlFor="cert-cn">
              <Input id="cert-cn" value={v.commonName} onChange={(e) => set('commonName', e.target.value)} />
            </Field>
            <Field label="Issuer" htmlFor="cert-issuer">
              <Input id="cert-issuer" value={v.issuer} onChange={(e) => set('issuer', e.target.value)} />
            </Field>
            <Field label="Other names (SANs)" htmlFor="cert-sans" className="sm:col-span-2">
              <Input id="cert-sans" value={v.sans} onChange={(e) => set('sans', e.target.value)} />
            </Field>
            <Field label="Valid from" htmlFor="cert-from">
              <Input
                id="cert-from"
                type="date"
                value={v.notBefore}
                onChange={(e) => set('notBefore', e.target.value)}
              />
            </Field>
            <Field label="Expires" htmlFor="cert-to">
              <Input
                id="cert-to"
                type="date"
                value={v.notAfter}
                onChange={(e) => set('notAfter', e.target.value)}
              />
            </Field>
            <Field label="Device" htmlFor="cert-dev">
              <Select id="cert-dev" value={v.deviceId} onChange={(e) => set('deviceId', e.target.value)}>
                <option value="">None</option>
                {(devices.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Service" htmlFor="cert-svc">
              <Select id="cert-svc" value={v.serviceId} onChange={(e) => set('serviceId', e.target.value)}>
                <option value="">None</option>
                {(services.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="SHA-256 fingerprint" htmlFor="cert-fp" className="sm:col-span-2">
              <Input
                id="cert-fp"
                className="font-mono text-xs"
                value={v.fingerprint}
                onChange={(e) => set('fingerprint', e.target.value)}
              />
            </Field>
          </div>
          <ErrorBox error={save.error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FirmwareTab() {
  const siteId = useSiteId();
  const q = useFirmware(siteId);
  const [show, setShow] = useState<'all' | 'outdated' | 'unknown'>('all');
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const rows = q.data.filter((r) => show === 'all' || r.state === show);
  const outdated = q.data.filter((r) => r.state === 'outdated').length;
  return (
    <div className="space-y-3">
      <Select
        className="h-8 w-56"
        value={show}
        onChange={(e) => setShow(e.target.value as typeof show)}
        aria-label="Show"
      >
        <option value="all">All devices ({q.data.length})</option>
        <option value="outdated">Update available ({outdated})</option>
        <option value="unknown">Versions not entered</option>
      </Select>
      <Card className="overflow-x-auto">
        <Table data-testid="firmware-table">
          <thead>
            <tr>
              <Th>Device</Th>
              <Th>Installed</Th>
              <Th>Latest</Th>
              <Th>State</Th>
              <Th>Notes</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <FirmwareRowView key={`${r.deviceId}:${r.current}:${r.latest}:${r.notes}`} r={r} />
            ))}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}

function FirmwareRowView({ r }: { r: FirmwareRow }) {
  const { can } = useApp();
  const [current, setCurrent] = useState(r.current ?? '');
  const [latest, setLatest] = useState(r.latest ?? '');
  const [notes, setNotes] = useState(r.notes ?? '');
  const put = useApiMutation(
    (patch: object) => api.put(`/security/firmware/${r.deviceId}`, patch),
    SECURITY_KEYS,
  );
  const editor = can('editor');
  const blur = (k: 'current' | 'latest' | 'notes', val: string, was: string | null) => {
    if (val.trim() !== (was ?? '')) put.mutate({ [k]: val.trim() || null });
  };
  return (
    <tr data-device={r.name}>
      <Td>
        <Link
          to="/inventory/devices/$deviceId"
          params={{ deviceId: r.deviceId }}
          className="flex items-center gap-2 hover:text-accent"
        >
          <DeviceIcon type={r.type} className="size-4 text-muted" />
          {r.name}
        </Link>
        {r.vendor || r.model ? (
          <div className="text-xs text-muted">{[r.vendor, r.model].filter(Boolean).join(' ')}</div>
        ) : null}
      </Td>
      <Td>
        {editor ? (
          <Input
            className="h-7 w-28 font-mono text-xs"
            aria-label={`Installed firmware on ${r.name}`}
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            onBlur={() => blur('current', current, r.current)}
          />
        ) : (
          <Mono>{r.current ?? ''}</Mono>
        )}
      </Td>
      <Td>
        {editor ? (
          <Input
            className="h-7 w-28 font-mono text-xs"
            aria-label={`Latest firmware for ${r.name}`}
            value={latest}
            onChange={(e) => setLatest(e.target.value)}
            onBlur={() => blur('latest', latest, r.latest)}
          />
        ) : (
          <Mono>{r.latest ?? ''}</Mono>
        )}
        {r.checkedAt ? <div className="text-[11px] text-muted">checked {r.checkedAt}</div> : null}
      </Td>
      <Td>
        <Badge tone={FIRMWARE_TONE[r.state]}>{FIRMWARE_STATE_LABELS[r.state]}</Badge>
        <ErrorBox error={put.error} />
      </Td>
      <Td>
        {editor ? (
          <Input
            className="h-7 min-w-40 text-xs"
            aria-label={`Firmware notes for ${r.name}`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => blur('notes', notes, r.notes)}
          />
        ) : (
          <span className="text-xs">{r.notes}</span>
        )}
      </Td>
    </tr>
  );
}
