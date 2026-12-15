/**
 * A switch/router faceplate: one tile per port, colored by its untagged VLAN, with link state,
 * PoE draw and the far-end device traced through patch panels. Select ports (click, Shift-click
 * for a range, Ctrl/Cmd-click to toggle) and set their VLANs in one change.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Zap } from 'lucide-react';
import { PORT_MODES, vlanColor, type FaceplatePort, type VlanSummary } from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useFaceplate, useVlans } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { ErrorBox, Field, KeyValue, Mono } from '@/components/common/common';
import { useNetMutation, VlanChip } from './common';

/** "ether12" → "12", "sfp-plus1" → "sfp+1", "Gi1/0/3" → "3": enough to read on a tile. */
const shortPort = (name: string) =>
  name.replace(/^(port|ether|eth|ge-\d+\/\d+\/|gi\d+\/\d+\/|lan)(?=\d)/i, '').replace(/^sfp-?plus/i, 'sfp+');

const LINK_STYLE: Record<FaceplatePort['linkState'], string> = {
  installed: 'border-solid',
  planned: 'border-dashed',
  dark: 'border-dotted',
  none: 'border-solid opacity-50',
};

export function Faceplate({ deviceId, siteId }: { deviceId: string; siteId: string }) {
  const { can } = useApp();
  const fp = useFaceplate(deviceId);
  const vlans = useVlans(siteId);
  const [sel, setSel] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const vlanById = useMemo(() => new Map((vlans.data ?? []).map((v) => [v.id, v])), [vlans.data]);

  if (fp.isLoading) return <Spinner />;
  if (fp.error || !fp.data) return <ErrorBox error={fp.error} />;
  const { ports, poeBudgetW, poeUsedW } = fp.data;
  if (!ports.length) return null;

  const click = (i: number, e: React.MouseEvent) => {
    const id = ports[i]!.interfaceId;
    if (e.shiftKey && anchor != null) {
      const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
      setSel(ports.slice(a, b + 1).map((p) => p.interfaceId));
    } else if (e.ctrlKey || e.metaKey) {
      setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
      setAnchor(i);
    } else {
      setSel(sel.length === 1 && sel[0] === id ? [] : [id]);
      setAnchor(i);
    }
  };
  const focus = sel.length === 1 ? ports.find((p) => p.interfaceId === sel[0]) : undefined;
  const poePct = poeBudgetW ? Math.min(poeUsedW / poeBudgetW, 1) : null;

  return (
    <Card>
      <CardHeader
        title={`${fp.data.deviceName} ports`}
        action={
          <div className="flex items-center gap-3">
            {poeBudgetW ? (
              <span className="flex items-center gap-2 text-xs text-muted" title="PoE draw vs budget">
                <Zap className="size-3.5" /> {Math.round(poeUsedW)} / {poeBudgetW} W
                <span className="h-1.5 w-20 rounded bg-panel-2">
                  <span
                    className={cn('block h-1.5 rounded', poePct! >= 0.9 ? 'bg-danger' : 'bg-accent')}
                    style={{ width: `${poePct! * 100}%` }}
                  />
                </span>
              </span>
            ) : null}
            {can('editor') ? (
              <Button size="sm" variant="secondary" disabled={!sel.length} onClick={() => setEditing(true)}>
                Set VLAN{sel.length > 1 ? ` (${sel.length} ports)` : ''}
              </Button>
            ) : null}
          </div>
        }
      />
      <div className="overflow-x-auto p-4">
        {/* Two rows like a real faceplate: odd ports on top, even below. */}
        <div
          className="grid w-max grid-flow-col grid-rows-2 gap-1.5 rounded-md border border-border bg-bg p-2"
          role="listbox"
          aria-multiselectable
          aria-label="Ports"
        >
          {ports.map((p, i) => {
            const v = p.nativeVlanId ? vlanById.get(p.nativeVlanId) : undefined;
            const color = v ? vlanColor(v.vid, v.color) : undefined;
            const selected = sel.includes(p.interfaceId);
            const peer = p.peer?.deviceName ?? (p.linkState === 'dark' ? 'dark jack' : 'empty');
            return (
              <button
                key={p.interfaceId}
                type="button"
                role="option"
                aria-selected={selected}
                aria-label={`${p.name}: ${v ? `VLAN ${v.vid}` : p.mode}, ${peer}`}
                title={`${p.name} · ${p.mode}${v ? ` · VLAN ${v.vid} ${v.name}` : ''}${p.taggedVlanIds.length ? ` + ${p.taggedVlanIds.length} tagged` : ''} · ${peer}`}
                onClick={(e) => click(i, e)}
                className={cn(
                  'relative flex h-11 w-12 cursor-pointer flex-col items-center justify-center rounded border-2 font-mono text-[10px] leading-tight',
                  LINK_STYLE[p.linkState],
                  selected ? 'ring-2 ring-accent ring-offset-1 ring-offset-bg' : '',
                )}
                style={{
                  borderColor: color ?? 'var(--hn-border)',
                  background: color ? `color-mix(in srgb, ${color} 22%, transparent)` : undefined,
                }}
              >
                <span className="max-w-full truncate px-0.5">{shortPort(p.name)}</span>
                <span className="text-muted">{v ? v.vid : p.mode === 'trunk' ? 'T' : '–'}</span>
                {p.mode === 'trunk' ? (
                  <span className="absolute top-0.5 left-0.5 size-1.5 rounded-full bg-fg/70" aria-hidden />
                ) : null}
                {p.poeDrawW ? (
                  <Zap className="absolute top-0.5 right-0.5 size-2.5 text-warn" aria-hidden />
                ) : null}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-[11px] text-muted">
          Fill = untagged VLAN · dot = trunk · solid / dashed / dotted border = installed / planned / dark run
          · Shift-click selects a range.
        </p>
      </div>
      {focus ? <PortDetail port={focus} vlanById={vlanById} /> : null}
      {editing ? (
        <VlanBulkDialog
          ports={ports.filter((p) => sel.includes(p.interfaceId))}
          vlans={vlans.data ?? []}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </Card>
  );
}

function PortDetail({ port: p, vlanById }: { port: FaceplatePort; vlanById: Map<string, VlanSummary> }) {
  return (
    <div className="border-t border-border p-4">
      <KeyValue
        items={[
          [
            'Port',
            <Mono key="p">{`${p.name} · ${p.media}${p.speedMbps ? ` · ${p.speedMbps >= 1000 ? `${p.speedMbps / 1000} G` : `${p.speedMbps} M`}` : ''}`}</Mono>,
          ],
          ['Mode', p.mode],
          ['Untagged', p.nativeVlanId ? <VlanChip key="n" vlan={vlanById.get(p.nativeVlanId)} /> : null],
          [
            'Tagged',
            p.taggedVlanIds.length ? (
              <span key="t" className="flex flex-wrap gap-2">
                {p.taggedVlanIds.map((id) => (
                  <VlanChip key={id} vlan={vlanById.get(id)} />
                ))}
              </span>
            ) : null,
          ],
          [
            'Connected to',
            p.peer ? (
              <span key="c">
                <Link
                  to="/inventory/devices/$deviceId"
                  params={{ deviceId: p.peer.deviceId }}
                  className="text-accent hover:underline"
                >
                  {p.peer.deviceName}
                </Link>{' '}
                <Mono className="text-muted">{p.peer.interfaceName}</Mono>
              </span>
            ) : (
              p.linkState
            ),
          ],
          ['Via', p.via.length ? p.via.join(' → ') : null],
          [
            'Link',
            <Badge key="l" tone={p.linkState === 'installed' ? 'ok' : 'neutral'}>
              {p.linkState}
            </Badge>,
          ],
          ['PoE', p.poeCapable ? `${p.poeStandard}${p.poeDrawW ? ` · drawing ${p.poeDrawW} W` : ''}` : null],
        ]}
      />
    </div>
  );
}

function VlanBulkDialog({
  ports,
  vlans,
  onClose,
}: {
  ports: FaceplatePort[];
  vlans: VlanSummary[];
  onClose: () => void;
}) {
  const first = ports[0]!;
  const same = ports.every(
    (p) =>
      p.mode === first.mode &&
      p.nativeVlanId === first.nativeVlanId &&
      p.taggedVlanIds.join() === first.taggedVlanIds.join(),
  );
  const [mode, setMode] = useState(same ? first.mode : 'access');
  const [native, setNative] = useState(same ? (first.nativeVlanId ?? '') : '');
  const [tagged, setTagged] = useState<string[]>(same ? first.taggedVlanIds : []);
  const save = useNetMutation(() =>
    api.post('/interfaces/vlan-bulk', {
      interfaceIds: ports.map((p) => p.interfaceId),
      config: { mode, nativeVlanId: native || null, taggedVlanIds: mode === 'trunk' ? tagged : [] },
    }),
  );
  const carriesVlans = mode === 'access' || mode === 'trunk';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={ports.length === 1 ? `VLANs on ${first.name}` : `VLANs on ${ports.length} ports`}
        description={ports.length > 1 ? ports.map((p) => p.name).join(', ') : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
              Apply
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Mode" htmlFor="pv-mode">
            <Select id="pv-mode" value={mode} onChange={(e) => setMode(e.target.value)}>
              {PORT_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          </Field>
          {carriesVlans ? (
            <Field label={mode === 'trunk' ? 'Native (untagged) VLAN' : 'Access VLAN'} htmlFor="pv-native">
              <Select id="pv-native" value={native} onChange={(e) => setNative(e.target.value)}>
                <option value="">— none —</option>
                {vlans.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.vid} · {v.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
        </div>
        {mode === 'trunk' ? (
          <fieldset className="mt-4">
            <legend className="mb-2 text-xs font-medium text-muted">Tagged VLANs</legend>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {vlans
                .filter((v) => v.id !== native)
                .map((v) => (
                  <label key={v.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      checked={tagged.includes(v.id)}
                      onChange={(e) =>
                        setTagged(e.target.checked ? [...tagged, v.id] : tagged.filter((x) => x !== v.id))
                      }
                    />
                    <VlanChip vlan={v} />
                  </label>
                ))}
            </div>
            <Button
              variant="link"
              size="sm"
              className="mt-2"
              onClick={() => setTagged(vlans.filter((v) => v.id !== native).map((v) => v.id))}
            >
              Tag all
            </Button>
          </fieldset>
        ) : null}
        {!same ? (
          <p className="mt-3 text-xs text-warn">
            The selected ports differ today; Apply sets all of them to this.
          </p>
        ) : null}
        <div className="mt-3">
          <ErrorBox error={save.error ? errorMessage(save.error) : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
