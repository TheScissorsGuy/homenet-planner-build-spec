/**
 * "If I'm not around" handover pack: one printable guide for a partner or house-sitter, built from
 * the plan on every request (restart order from the power-loss playbook, floor-plan snippets, what
 * the lights mean, who to call, where the passwords are kept). The owner adds a note, says where
 * passwords live, and describes the lights of the key boxes here.
 */
import { useEffect, useState } from 'react';
import { Download, HandHeart, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  INFRA_TYPES,
  type Device,
  type DeviceLight,
  type DeviceType,
  type HandoverSettings,
} from '@homenet/shared';
import { api, fetchBlob, saveBlob } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useDevices } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field, PageHeader } from '@/components/common/common';
import { Block } from './BiblePage';
import { useHandover, useHandoverSettings } from './data';

const KEYS = [['handover'], ['devices'], ['device']];

export default function HandoverPage() {
  const siteId = useSiteId();
  const { site, can } = useApp();
  const q = useHandover(siteId);
  const [paper, setPaper] = useState<'letter' | 'a4'>('letter');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      const blob = await fetchBlob('GET', '/docs/handover.pdf', undefined, { siteId, paper });
      saveBlob(blob, `${(site?.name ?? 'home').replace(/\W+/g, '-')}-handover-pack.pdf`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Handover pack"
        icon={HandHeart}
        description="“If I'm not around”: one printable guide for a partner or house-sitter. How to restart the internet in the right order, where each box is, what the lights mean, who to call and where the passwords are kept (never the passwords). Rebuilt from the plan every time."
        actions={
          <>
            <Select
              className="h-9 w-28"
              aria-label="Paper"
              value={paper}
              onChange={(e) => setPaper(e.target.value as 'letter' | 'a4')}
            >
              <option value="letter">Letter</option>
              <option value="a4">A4</option>
            </Select>
            <Button
              onClick={() => void download()}
              disabled={busy || !q.data}
              data-testid="handover-download"
            >
              <Download /> {busy ? 'Preparing…' : 'Download PDF'}
            </Button>
          </>
        }
      />
      <ErrorBox error={q.error ?? error} />
      <div className="grid gap-4 xl:grid-cols-[1fr_420px]">
        <div>
          {!q.data ? (
            <Spinner />
          ) : (
            <Card className="mx-auto max-w-3xl p-6" data-testid="handover-preview">
              <h2 className="text-xl font-semibold">{q.data.title}</h2>
              <p className="mb-4 text-sm text-muted">{q.data.subtitle}</p>
              {q.data.sections.map((s) => (
                <section key={s.title} className="mb-6">
                  <h3 className="mb-2 border-b border-border pb-1 font-semibold">{s.title}</h3>
                  <div className="space-y-2 text-sm">
                    {s.blocks.map((b, i) => (
                      <Block key={i} b={b} />
                    ))}
                  </div>
                </section>
              ))}
            </Card>
          )}
        </div>
        <div className="space-y-4">
          {can('editor') ? <SettingsCard /> : null}
          <LightsCard editable={can('editor')} />
        </div>
      </div>
    </div>
  );
}

function SettingsCard() {
  const siteId = useSiteId();
  const q = useHandoverSettings(siteId);
  const [f, setF] = useState<HandoverSettings | null>(null);
  useEffect(() => {
    if (q.data && !f) setF(q.data);
  }, [q.data, f]);
  const save = useApiMutation(
    () =>
      api.put(`/docs/handover/settings?siteId=${encodeURIComponent(siteId)}`, {
        ...f,
        intro: f?.intro?.trim() || null,
        passwordsKeptIn: f?.passwordsKeptIn?.trim() || null,
        wifiPasswordsKeptIn: f?.wifiPasswordsKeptIn?.trim() || null,
        notes: f?.notes?.trim() || null,
      }),
    KEYS,
  );
  if (!f) return <Spinner />;
  const set =
    (k: 'intro' | 'passwordsKeptIn' | 'wifiPasswordsKeptIn' | 'notes') =>
    (e: { target: { value: string } }) =>
      setF({ ...f, [k]: e.target.value });
  return (
    <Card>
      <CardHeader title="Your notes" />
      <div className="space-y-3 p-4">
        <Field label="A note at the top" htmlFor="ho-intro">
          <Textarea id="ho-intro" rows={3} value={f.intro ?? ''} onChange={set('intro')} />
        </Field>
        <Field
          label="Where the passwords are kept"
          htmlFor="ho-pw"
          hint="A place, never a password: “Bitwarden family vault; emergency kit in the desk drawer”."
        >
          <Input id="ho-pw" value={f.passwordsKeptIn ?? ''} onChange={set('passwordsKeptIn')} />
        </Field>
        <Field
          label="Where the Wi-Fi passwords are (if different)"
          htmlFor="ho-wifi"
          hint="Leave both blank to print lines to write them in by hand."
        >
          <Input id="ho-wifi" value={f.wifiPasswordsKeptIn ?? ''} onChange={set('wifiPasswordsKeptIn')} />
        </Field>
        <Field
          label="Other notes"
          htmlFor="ho-notes"
          hint="Spare keys for the closet, the alarm company, the bins…"
        >
          <Textarea id="ho-notes" rows={3} value={f.notes ?? ''} onChange={set('notes')} />
        </Field>
        <label className="flex items-center gap-1.5 text-sm">
          <Checkbox
            checked={f.includeGuest}
            onChange={(e) => setF({ ...f, includeGuest: e.target.checked })}
          />
          Include the guest Wi-Fi
        </label>
        <ErrorBox error={save.error} />
        <Button disabled={save.isPending} onClick={() => save.mutate(undefined)}>
          Save notes
        </Button>
      </div>
    </Card>
  );
}

function LightsCard({ editable }: { editable: boolean }) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [edit, setEdit] = useState<Device | null>(null);
  const boxes = (devices.data ?? [])
    .filter((d) => d.status === 'active' && INFRA_TYPES.has(d.type as DeviceType))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Card>
      <CardHeader title="What the lights mean" />
      <p className="px-4 pt-3 text-xs text-muted">
        Describe the lights of the key boxes. Mark the look that means “all fine”: it becomes the “ready when”
        of the restart order. Boxes left blank get a typical description.
      </p>
      <Table>
        <tbody>
          {boxes.map((d) => (
            <tr key={d.id}>
              <Td className="font-medium">{d.name}</Td>
              <Td className="text-xs text-muted">
                {d.lights.length ? d.lights.map((l) => `${l.light}: ${l.looks}`).join('; ') : '—'}
              </Td>
              <Td className="text-right">
                {editable ? (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Lights of ${d.name}`}
                    onClick={() => setEdit(d)}
                  >
                    <Pencil />
                  </Button>
                ) : null}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {edit ? <LightsDialog device={edit} onClose={() => setEdit(null)} /> : null}
    </Card>
  );
}

const blank = (): DeviceLight => ({ light: '', looks: '', means: '', ok: false });

function LightsDialog({ device, onClose }: { device: Device; onClose: () => void }) {
  const [rows, setRows] = useState<DeviceLight[]>(device.lights.length ? device.lights : [blank()]);
  const save = useApiMutation(
    () =>
      api.patch(`/devices/${device.id}`, {
        lights: rows.filter((r) => r.light.trim() && r.looks.trim() && r.means.trim()),
      }),
    KEYS,
  );
  const put = (i: number, patch: Partial<DeviceLight>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Lights of ${device.name}`}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
              Save
            </Button>
          </>
        }
      >
        <Table>
          <thead>
            <tr>
              <Th>Light</Th>
              <Th>Looks like</Th>
              <Th>Means</Th>
              <Th>All fine</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <Td>
                  <Input
                    aria-label="Light"
                    value={r.light}
                    placeholder="Internet"
                    onChange={(e) => put(i, { light: e.target.value })}
                  />
                </Td>
                <Td>
                  <Input
                    aria-label="Looks like"
                    value={r.looks}
                    placeholder="solid white"
                    onChange={(e) => put(i, { looks: e.target.value })}
                  />
                </Td>
                <Td>
                  <Input
                    aria-label="Means"
                    value={r.means}
                    placeholder="Connected"
                    onChange={(e) => put(i, { means: e.target.value })}
                  />
                </Td>
                <Td className="text-center">
                  <Checkbox
                    aria-label="All fine"
                    checked={r.ok}
                    onChange={(e) => put(i, { ok: e.target.checked })}
                  />
                </Td>
                <Td>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Remove"
                    onClick={() => setRows(rows.filter((_, j) => j !== i))}
                  >
                    <Trash2 />
                  </Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <Button className="mt-2" size="sm" variant="secondary" onClick={() => setRows([...rows, blank()])}>
          <Plus /> Add a light
        </Button>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}
