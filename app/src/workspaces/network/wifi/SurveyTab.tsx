/**
 * Wi-Fi survey: real readings taken around the house next to what the model predicts, a fit that
 * adjusts the wall losses to match them (applied only when someone says so), a CSV import from a phone
 * app such as WiFiman (previewed first) and readings typed in per room.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { FileUp, Plus, RotateCcw, Trash2, Wand2 } from 'lucide-react';
import {
  WALL_LOSS_DB,
  WALL_MATERIAL_LABELS,
  WIFI_BANDS,
  WIFI_BAND_LABELS,
  polygonCentroid,
  type ParsedSurvey,
  type SurveyView,
  type WallMaterial,
  type WifiBand,
  type WifiCalibration,
  type WifiView,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useFloors } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field } from '@/components/common/common';

const KEYS = [['wifi']];
const surveyKey = (siteId: string) => ['wifi', 'survey', siteId];
const signed = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x)}`;
const pctChange = (f: number) => `${signed(Math.round(f * 100))}%`;

export function SurveyTab({ v }: { v: WifiView }) {
  const siteId = useSiteId();
  const q = useQuery({
    queryKey: surveyKey(siteId),
    queryFn: () => api.get<SurveyView>('/wifi/survey', { siteId }),
    enabled: !!siteId,
  });
  if (!q.data) return q.error ? <ErrorBox error={q.error} /> : <Spinner />;
  return (
    <div className="space-y-4">
      <CalibrationCard s={q.data} />
      <div className="grid gap-4 xl:grid-cols-2">
        <ImportCard />
        <ManualCard v={v} />
      </div>
      <ReadingsCard s={q.data} />
    </div>
  );
}

function FactorTable({ c, title }: { c: WifiCalibration; title: string }) {
  const materials = Object.keys(c.wallFactor) as WallMaterial[];
  return (
    <div>
      <div className="mb-1 font-medium">{title}</div>
      {materials.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Wall</Th>
              <Th className="text-right">Table loss (5 GHz)</Th>
              <Th className="text-right">Learned</Th>
            </tr>
          </thead>
          <tbody>
            {materials.map((m) => {
              const f = c.wallFactor[m]!;
              const base = WALL_LOSS_DB[m][1];
              return (
                <tr key={m} data-material={m}>
                  <Td>{WALL_MATERIAL_LABELS[m]}</Td>
                  <Td className="text-right">{base} dB</Td>
                  <Td className="text-right">
                    {Math.round(base * (1 + f) * 10) / 10} dB{' '}
                    <span className="text-muted">({pctChange(f)})</span>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      ) : (
        <p className="text-sm text-muted">No wall had enough readings behind it to adjust.</p>
      )}
      <p className="mt-2 text-sm text-muted">
        Band offset (AP power, antennas, the phone):{' '}
        {WIFI_BANDS.filter((b) => c.offsetDb[b] != null)
          .map((b) => `${WIFI_BAND_LABELS[b]} ${signed(c.offsetDb[b]!)} dB`)
          .join(' · ') || 'none'}
      </p>
    </div>
  );
}

function CalibrationCard({ s }: { s: SurveyView }) {
  const siteId = useSiteId();
  const { can } = useApp();
  const apply = useApiMutation(
    () => api.put(`/wifi/calibration?siteId=${encodeURIComponent(siteId)}`, {}),
    KEYS,
  );
  const reset = useApiMutation(() => api.del(`/wifi/calibration?siteId=${encodeURIComponent(siteId)}`), KEYS);
  const fit = s.fit.calibration;
  const same =
    !!fit &&
    !!s.calibration &&
    JSON.stringify([fit.wallFactor, fit.offsetDb]) ===
      JSON.stringify([s.calibration.wallFactor, s.calibration.offsetDb]);
  return (
    <Card data-testid="survey-calibration">
      <CardHeader
        title="Wall losses from your survey"
        action={
          <Button variant="secondary" size="sm" asChild>
            <Link to="/build/floor-planner" search={{ heatmap: '5' } as never}>
              Readings on the heatmap
            </Link>
          </Button>
        }
      />
      <div className="grid gap-6 p-4 lg:grid-cols-2">
        <div className="space-y-2 text-sm">
          <div className="flex items-center gap-2">
            <span className="font-medium">In use:</span>
            {s.calibration ? (
              <Badge tone="ok">Calibrated from {s.calibration.readings} readings</Badge>
            ) : (
              <Badge>Published table values</Badge>
            )}
          </div>
          {s.calibration ? (
            <>
              <FactorTable c={s.calibration} title="Applied" />
              {can('editor') ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => reset.mutate(undefined)}
                  disabled={reset.isPending}
                >
                  <RotateCcw /> Back to the table values
                </Button>
              ) : null}
            </>
          ) : (
            <p className="text-muted">
              The heatmap uses rough published losses per wall material. Readings from around the house let it
              learn how your walls really behave.
            </p>
          )}
        </div>
        <div className="space-y-2 text-sm" data-testid="survey-fit">
          <div className="font-medium">Fit from the {s.readings.length} readings</div>
          {fit ? (
            <>
              <p>
                Predictions off by <strong>{fit.rmsBefore} dB</strong> on average with the table values,{' '}
                <strong>{fit.rmsAfter} dB</strong> with the fit.
              </p>
              <FactorTable c={fit} title="Learned" />
              {can('editor') ? (
                <Button onClick={() => apply.mutate(undefined)} disabled={apply.isPending || same}>
                  <Wand2 /> {same ? 'Applied' : 'Apply to predictions'}
                </Button>
              ) : null}
            </>
          ) : (
            <p className="text-muted">{s.fit.reason}</p>
          )}
          <ErrorBox error={apply.error ?? reset.error} />
        </div>
      </div>
    </Card>
  );
}

function ImportCard() {
  const siteId = useSiteId();
  const { can } = useApp();
  const floors = useFloors(siteId);
  const [csv, setCsv] = useState('');
  const [floorId, setFloorId] = useState('');
  const [label, setLabel] = useState(`Walkthrough ${new Date().toISOString().slice(0, 10)}`);
  const [parsed, setParsed] = useState<ParsedSurvey | null>(null);
  const parse = useApiMutation(
    () => api.post<ParsedSurvey>('/wifi/survey/parse', { siteId, csv, floorId: floorId || null }),
    [],
  );
  const ok = parsed?.rows.filter((r) => !r.problems.length) ?? [];
  const save = useApiMutation(
    () =>
      api.post('/wifi/survey/import', {
        siteId,
        label,
        readings: ok.map((r) => ({
          floorId: r.floorId,
          roomId: r.roomId,
          x: r.x,
          y: r.y,
          band: r.band,
          dbm: r.dbm,
          apId: r.apId,
          ssid: r.ssid,
          bssid: r.bssid,
          takenAt: r.takenAt,
          source: 'csv',
        })),
      }),
    KEYS,
  );
  if (!can('editor')) return null;
  return (
    <Card>
      <CardHeader title="Import readings (CSV)" />
      <div className="space-y-3 p-4 text-sm">
        <p className="text-muted">
          A CSV from a phone app such as WiFiman: a signal column in dBm, a room or location name (or x/y on
          the plan in metres) and a band, frequency or channel. A BSSID column picks out the AP. Nothing is
          saved until you import.
        </p>
        <Input
          type="file"
          accept=".csv,text/csv,text/plain"
          aria-label="CSV file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void f.text().then((t) => (setCsv(t), setParsed(null)));
          }}
        />
        <Textarea
          id="survey-csv"
          rows={4}
          aria-label="CSV text"
          placeholder="Or paste it here"
          value={csv}
          onChange={(e) => (setCsv(e.target.value), setParsed(null))}
        />
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Floor, when the file doesn't say" htmlFor="survey-floor">
            <Select id="survey-floor" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">Lowest floor</option>
              {floors.data?.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            variant="secondary"
            disabled={!csv.trim() || parse.isPending}
            onClick={() => parse.mutate(undefined, { onSuccess: setParsed })}
          >
            <FileUp /> Read file
          </Button>
        </div>
        <ErrorBox error={parse.error ?? save.error} />
        {parsed ? (
          <div className="space-y-2" data-testid="survey-preview">
            <p>
              {ok.length} of {parsed.rows.length} rows can be imported
              {parsed.units ? ` (positions in ${parsed.units})` : ''}.
            </p>
            {parsed.rows
              .filter((r) => r.problems.length)
              .slice(0, 8)
              .map((r) => (
                <p key={r.line} className="text-warn">
                  Line {r.line}: {r.problems.join('; ')}
                </p>
              ))}
            <div className="flex items-end gap-2">
              <Field label="Survey name" htmlFor="survey-label">
                <Input id="survey-label" value={label} onChange={(e) => setLabel(e.target.value)} />
              </Field>
              <Button
                disabled={!ok.length || !label.trim() || save.isPending}
                onClick={() =>
                  save.mutate(undefined, {
                    onSuccess: () => {
                      setParsed(null);
                      setCsv('');
                    },
                  })
                }
              >
                Import {ok.length} reading{ok.length === 1 ? '' : 's'}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function ManualCard({ v }: { v: WifiView }) {
  const siteId = useSiteId();
  const { can } = useApp();
  const placed = useMemo(
    () => v.scene.rooms.slice().sort((a, b) => a.name.localeCompare(b.name)),
    [v.scene.rooms],
  );
  const [roomId, setRoomId] = useState('');
  const [band, setBand] = useState<WifiBand>('5');
  const [dbm, setDbm] = useState('');
  const [apId, setApId] = useState('');
  const room = placed.find((r) => r.id === roomId);
  const add = useApiMutation(() => {
    const [x, y] = polygonCentroid(room!.polygon);
    return api.post('/wifi/readings', {
      siteId,
      floorId: room!.floorId,
      roomId: room!.id,
      x: Math.round(x),
      y: Math.round(y),
      band,
      dbm: -Math.abs(Number(dbm)),
      apId: apId || null,
      label: 'Typed in',
      source: 'manual',
    });
  }, KEYS);
  if (!can('editor')) return null;
  const valid = !!room && dbm.trim() !== '' && Number.isFinite(Number(dbm)) && Math.abs(Number(dbm)) <= 110;
  return (
    <Card>
      <CardHeader title="Type in a reading" />
      <div className="space-y-3 p-4 text-sm">
        <p className="text-muted">
          Stand in the middle of a room, read the signal off your phone (in dBm) and add it here.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Room" htmlFor="reading-room">
            <Select id="reading-room" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              <option value="">Pick a room</option>
              {placed.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Band" htmlFor="reading-band">
            <Select id="reading-band" value={band} onChange={(e) => setBand(e.target.value as WifiBand)}>
              {WIFI_BANDS.map((b) => (
                <option key={b} value={b}>
                  {WIFI_BAND_LABELS[b]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Signal (dBm)" htmlFor="reading-dbm">
            <Input
              id="reading-dbm"
              inputMode="numeric"
              placeholder="-62"
              value={dbm}
              onChange={(e) => setDbm(e.target.value)}
            />
          </Field>
          <Field label="AP heard (if you know)" htmlFor="reading-ap">
            <Select id="reading-ap" value={apId} onChange={(e) => setApId(e.target.value)}>
              <option value="">The strongest</option>
              {v.aps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <ErrorBox error={add.error} />
        <Button
          disabled={!valid || add.isPending}
          onClick={() => add.mutate(undefined, { onSuccess: () => setDbm('') })}
        >
          <Plus /> Add reading
        </Button>
      </div>
    </Card>
  );
}

function ReadingsCard({ s }: { s: SurveyView }) {
  const siteId = useSiteId();
  const { can } = useApp();
  const clear = useApiMutation(
    (label: string | null) => api.post('/wifi/survey/clear', { siteId, label }),
    KEYS,
  );
  const remove = useApiMutation((id: string) => api.del(`/wifi/readings/${id}`), KEYS);
  return (
    <Card data-testid="survey-readings-table">
      <CardHeader
        title={`Readings ${s.readings.length}`}
        action={
          can('editor') && s.labels.length ? (
            <div className="flex flex-wrap gap-1">
              {s.labels.map((l) => (
                <Button
                  key={l}
                  variant="ghost"
                  size="sm"
                  onClick={() => clear.mutate(l)}
                  aria-label={`Delete survey ${l}`}
                >
                  <Trash2 /> {l}
                </Button>
              ))}
            </div>
          ) : null
        }
      />
      {!s.readings.length ? (
        <div className="p-4">
          <EmptyState title="No readings yet">
            Import a CSV from your phone or type readings in per room.
          </EmptyState>
        </div>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Where</Th>
              <Th>Band</Th>
              <Th>AP</Th>
              <Th className="text-right">Measured</Th>
              <Th className="text-right">Predicted</Th>
              <Th className="text-right">Difference</Th>
              <Th>Survey</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {s.readings.map((r) => {
              const diff = r.predicted == null ? null : Math.round(r.dbm - r.predicted);
              return (
                <tr key={r.id} data-room={r.roomName ?? ''}>
                  <Td>{r.roomName ?? `${(r.at[0] / 1000).toFixed(1)}, ${(r.at[1] / 1000).toFixed(1)} m`}</Td>
                  <Td>{WIFI_BAND_LABELS[r.band]}</Td>
                  <Td>{r.apName ?? '—'}</Td>
                  <Td className="text-right">{r.dbm} dBm</Td>
                  <Td className="text-right">
                    {r.predicted == null ? '—' : `${Math.round(r.predicted)} dBm`}
                  </Td>
                  <Td className={`text-right ${diff != null && Math.abs(diff) >= 6 ? 'text-warn' : ''}`}>
                    {diff == null ? '—' : `${signed(diff)} dB`}
                  </Td>
                  <Td className="text-muted">{r.label ?? ''}</Td>
                  <Td>
                    {can('editor') ? (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Delete reading"
                        onClick={() => remove.mutate(r.id)}
                      >
                        <Trash2 />
                      </Button>
                    ) : null}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
