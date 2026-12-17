/**
 * Standards (§12): the house rules for the plan — how devices are named, the diagram legend
 * printed in every title block, cable colours, and free-form icon/drawing conventions. The
 * "Device name breaks the naming standard" check on the Issues page uses the naming rules here.
 */
import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Plus, Ruler, Save, Trash2 } from 'lucide-react';
import {
  DEFAULT_LEGEND,
  DEFAULT_NAME_PATTERN,
  NAME_PATTERN_TOKENS,
  DEVICE_TYPES,
  DEVICE_TYPE_LABELS,
  NAME_CASES,
  NAME_CASE_LABELS,
  checkName,
  type DeviceType,
  type LegendEntry,
  type NameCase,
  type Standards,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useDevices } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Card, CardHeader, Spinner } from '@/components/ui/misc';
import { ErrorBox, Field, PageHeader } from '@/components/common/common';
import { Markdown } from '@/components/common/Markdown';
import { DOCS_KEYS, useStandards } from './data';

/** Types people name on purpose; client gadgets are ignored by default. */
const PREFIX_TYPES: DeviceType[] = [
  'modem',
  'router',
  'firewall',
  'switch',
  'access_point',
  'server',
  'nas',
  'hypervisor',
  'sbc',
  'mini_pc',
  'camera',
  'nvr',
  'ups',
  'pdu',
  'patch_panel',
  'printer',
];

export default function StandardsPage() {
  const q = useStandards();
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  return <Editor initial={q.data} />;
}

function Editor({ initial }: { initial: Standards }) {
  const { can } = useApp();
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const editable = can('owner') || can('editor');
  const [s, setS] = useState<Standards>(initial);
  useEffect(() => setS(initial), [initial]);
  const dirty = JSON.stringify(s) !== JSON.stringify(initial);
  const save = useApiMutation(() => api.put<Standards>('/settings/standards', s), DOCS_KEYS);

  const naming = s.naming;
  const setNaming = (patch: Partial<Standards['naming']>) =>
    setS((x) => ({ ...x, naming: { ...x.naming, ...patch } }));
  const offenders = (devices.data ?? [])
    .filter((d) => d.status !== 'retired')
    .map((d) => ({ d, issues: checkName(d.name, d.type as DeviceType, { ...naming, enabled: true }) }))
    .filter((x) => x.issues.length);

  const legend = s.legend.length ? s.legend : [];
  const setLegend = (l: LegendEntry[]) => setS((x) => ({ ...x, legend: l }));
  const colors = Object.entries(s.cableColors);
  const setColors = (rows: Array<[string, string]>) =>
    setS((x) => ({ ...x, cableColors: Object.fromEntries(rows.filter(([k]) => k.trim())) }));

  return (
    <div>
      <PageHeader
        title="Standards"
        icon={Ruler}
        description="Your house rules: naming, the legend printed on every diagram, cable colours and drawing conventions."
        actions={
          editable ? (
            <Button
              disabled={!dirty || save.isPending}
              onClick={() => save.mutate(undefined)}
              data-testid="standards-save"
            >
              <Save /> Save
            </Button>
          ) : null
        }
      />
      <ErrorBox error={save.error} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Device naming" />
          <div className="space-y-3 p-4 pt-0">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={naming.enabled}
                disabled={!editable}
                onChange={(e) => setNaming({ enabled: e.target.checked })}
              />
              Check names on the Issues page
            </label>
            <Field label="Style" htmlFor="std-case">
              <Select
                id="std-case"
                disabled={!editable}
                value={naming.case}
                onChange={(e) => setNaming({ case: e.target.value as NameCase })}
              >
                {NAME_CASES.map((c) => (
                  <option key={c} value={c}>
                    {NAME_CASE_LABELS[c]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Pattern for new names"
              htmlFor="std-pattern"
              hint={`Used by "Suggest a name" when adding a device. Tokens: ${NAME_PATTERN_TOKENS.join(' ')}. Empty: ${DEFAULT_NAME_PATTERN}.`}
            >
              <Input
                id="std-pattern"
                disabled={!editable}
                value={naming.pattern}
                placeholder={DEFAULT_NAME_PATTERN}
                className="font-mono"
                onChange={(e) => setNaming({ pattern: e.target.value })}
              />
            </Field>
            <Field
              label="Required prefix by type"
              hint="Leave empty for no prefix, e.g. switch → sw-, access point → ap-."
            >
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3">
                {PREFIX_TYPES.map((t) => (
                  <label key={t} className="flex items-center gap-2 text-sm">
                    <span className="w-24 truncate text-muted">{DEVICE_TYPE_LABELS[t]}</span>
                    <Input
                      className="h-7 font-mono"
                      aria-label={`${DEVICE_TYPE_LABELS[t]} prefix`}
                      disabled={!editable}
                      value={naming.prefixes[t] ?? ''}
                      onChange={(e) => {
                        const next = { ...naming.prefixes };
                        if (e.target.value) next[t] = e.target.value;
                        else delete next[t];
                        setNaming({ prefixes: next });
                      }}
                    />
                  </label>
                ))}
              </div>
            </Field>
            <Field label="Don't check">
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                {DEVICE_TYPES.filter((t) => !PREFIX_TYPES.includes(t)).map((t) => (
                  <label key={t} className="flex items-center gap-1">
                    <Checkbox
                      disabled={!editable}
                      checked={naming.ignoreTypes.includes(t)}
                      onChange={(e) =>
                        setNaming({
                          ignoreTypes: e.target.checked
                            ? [...naming.ignoreTypes, t]
                            : naming.ignoreTypes.filter((x) => x !== t),
                        })
                      }
                    />
                    {DEVICE_TYPE_LABELS[t]}
                  </label>
                ))}
              </div>
            </Field>
            <div className="rounded-md border border-border p-2 text-sm" data-testid="naming-preview">
              {offenders.length ? (
                <>
                  <div className="mb-1 text-xs text-muted">
                    {offenders.length} device name{offenders.length === 1 ? '' : 's'} would be flagged
                    {naming.enabled ? '' : ' (checking is off)'}:
                  </div>
                  <ul className="max-h-40 space-y-0.5 overflow-y-auto">
                    {offenders.slice(0, 50).map(({ d, issues }) => (
                      <li key={d.id} className="flex gap-2">
                        <span className="font-mono">{d.name}</span>
                        <span className="text-muted">→</span>
                        <span className="font-mono text-ok">{issues[issues.length - 1]!.suggestion}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <span className="text-muted">Every device name follows these rules.</span>
              )}
            </div>
            <p className="text-xs text-muted">
              Findings appear on the{' '}
              <Link to="/overview/issues" className="text-accent hover:underline">
                Issues
              </Link>{' '}
              page after saving.
            </p>
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader
              title="Legend"
              action={
                editable ? (
                  <div className="flex gap-1">
                    {!legend.length ? (
                      <Button size="sm" variant="ghost" onClick={() => setLegend(DEFAULT_LEGEND)}>
                        Use defaults
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setLegend([...legend, { label: '', color: '#64748b', meaning: '' }])}
                    >
                      <Plus /> Add
                    </Button>
                  </div>
                ) : null
              }
            />
            <div className="space-y-1 p-4 pt-0">
              <p className="mb-2 text-xs text-muted">
                Printed beside the title block on diagrams.{' '}
                {legend.length ? '' : 'Empty: the default legend is used.'}
              </p>
              {legend.map((e, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="Colour"
                    disabled={!editable}
                    value={e.color}
                    onChange={(ev) =>
                      setLegend(legend.map((x, j) => (j === i ? { ...x, color: ev.target.value } : x)))
                    }
                    className="h-7 w-9 rounded border border-border bg-transparent"
                  />
                  <Input
                    className="h-7 w-36"
                    aria-label="Legend label"
                    disabled={!editable}
                    value={e.label}
                    onChange={(ev) =>
                      setLegend(legend.map((x, j) => (j === i ? { ...x, label: ev.target.value } : x)))
                    }
                  />
                  <Input
                    className="h-7"
                    aria-label="Meaning"
                    placeholder="What it means"
                    disabled={!editable}
                    value={e.meaning}
                    onChange={(ev) =>
                      setLegend(legend.map((x, j) => (j === i ? { ...x, meaning: ev.target.value } : x)))
                    }
                  />
                  {editable ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Remove legend entry"
                      onClick={() => setLegend(legend.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardHeader
              title="Cable colours"
              action={
                editable ? (
                  <Button size="sm" variant="secondary" onClick={() => setColors([...colors, ['', '']])}>
                    <Plus /> Add
                  </Button>
                ) : null
              }
            />
            <div className="space-y-1 p-4 pt-0">
              {!colors.length ? (
                <p className="text-sm text-muted">e.g. uplink → blue, PoE camera → yellow.</p>
              ) : null}
              {colors.map(([k, v], i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    className="h-7"
                    aria-label="Cable purpose"
                    placeholder="Purpose"
                    disabled={!editable}
                    value={k}
                    onChange={(e) => setColors(colors.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))}
                  />
                  <Input
                    className="h-7 w-40"
                    aria-label="Colour name"
                    placeholder="Colour"
                    disabled={!editable}
                    value={v}
                    onChange={(e) => setColors(colors.map((r, j) => (j === i ? [r[0], e.target.value] : r)))}
                  />
                  {editable ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Remove colour"
                      onClick={() => setColors(colors.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardHeader title="Icons and drawing conventions" />
            <div className="p-4 pt-0">
              {editable ? (
                <Textarea
                  aria-label="Conventions"
                  rows={6}
                  placeholder="Markdown, e.g. “Dashed lines are planned. Red outline = needs attention.”"
                  value={s.conventions}
                  onChange={(e) => setS((x) => ({ ...x, conventions: e.target.value }))}
                />
              ) : s.conventions ? (
                <Markdown>{s.conventions}</Markdown>
              ) : (
                <p className="text-sm text-muted">None written yet.</p>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
