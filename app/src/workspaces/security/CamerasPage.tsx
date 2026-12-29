/**
 * Cameras: how each camera is aimed and recorded, how much storage and bandwidth that takes on each
 * recorder, which parts of each room no camera sees, and whether each camera is on the camera VLAN
 * and fed by a PoE port. The views and blind spots are drawn on the Floor Planner's Cameras layer.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Cctv, HardDrive, Map as MapIcon, Pencil } from 'lucide-react';
import {
  CAMERA_CODECS,
  DEFAULT_CAMERA_VIEW,
  DRIVE_TB,
  displayToMm,
  estimateBitrateKbps,
  lengthUnitLabel,
  mmToDisplay,
  round,
  type CameraPlan,
  type CameraRow,
  type CameraView,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';

type Plan = CameraPlan & { recorderNames: Record<string, string> };
export const CAMERA_KEYS = [['cameras'], ['floorplan']];

export const useCameraPlan = (siteId?: string) =>
  useQuery({
    queryKey: ['cameras', siteId],
    queryFn: () => api.get<Plan>('/cameras', { siteId }),
    enabled: !!siteId,
  });

/** GB to a short size: 777 GB, 2.6 TB. */
export const size = (gb: number) => (gb >= 1000 ? `${round(gb / 1000, 1)} TB` : `${Math.round(gb)} GB`);

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );
}

function EditDialog({ cam, plan, onClose }: { cam: CameraRow; plan: Plan; onClose: () => void }) {
  const { units } = useApp();
  const [v, setV] = useState<CameraView>(cam.view);
  const save = useApiMutation(
    (body: Partial<CameraView>) => api.put(`/cameras/${cam.id}/view`, body),
    CAMERA_KEYS,
  );
  const set = <K extends keyof CameraView>(k: K, val: CameraView[K]) => setV((x) => ({ ...x, [k]: val }));
  const n = (s: string) => Number(s) || 0;
  const estimate = estimateBitrateKbps(v.resolutionMp, v.codec, v.fps);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`${cam.name}: view and recording`} className="w-[min(720px,calc(100vw-2rem))]">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Heading (°)" hint="0 = up the plan, 90 = right" htmlFor="cv-heading">
            <Input
              id="cv-heading"
              type="number"
              value={v.headingDeg}
              onChange={(e) => set('headingDeg', n(e.target.value))}
            />
          </Field>
          <Field label="Field of view (°)" htmlFor="cv-fov">
            <Input
              id="cv-fov"
              type="number"
              min={10}
              max={360}
              value={v.fovDeg}
              onChange={(e) => set('fovDeg', n(e.target.value))}
            />
          </Field>
          <Field
            label={`Range (${lengthUnitLabel(units)})`}
            hint="Where faces are still clear"
            htmlFor="cv-range"
          >
            <Input
              id="cv-range"
              type="number"
              min={1}
              value={round(mmToDisplay(v.rangeMm, units), 1)}
              onChange={(e) => set('rangeMm', Math.round(displayToMm(n(e.target.value), units)))}
            />
          </Field>
          <Field label="Resolution (MP)" htmlFor="cv-mp">
            <Input
              id="cv-mp"
              type="number"
              step={0.1}
              min={0.3}
              value={v.resolutionMp}
              onChange={(e) => set('resolutionMp', n(e.target.value))}
            />
          </Field>
          <Field label="Codec" htmlFor="cv-codec">
            <Select
              id="cv-codec"
              value={v.codec}
              onChange={(e) => set('codec', e.target.value as CameraView['codec'])}
            >
              {CAMERA_CODECS.map((c) => (
                <option key={c} value={c}>
                  {c.toUpperCase()}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Frames per second" htmlFor="cv-fps">
            <Input
              id="cv-fps"
              type="number"
              min={1}
              max={60}
              value={v.fps}
              onChange={(e) => set('fps', n(e.target.value))}
            />
          </Field>
          <Field label="Bitrate (kbps)" hint={`Empty = estimate (${estimate} kbps)`} htmlFor="cv-bitrate">
            <Input
              id="cv-bitrate"
              type="number"
              min={64}
              value={v.bitrateKbps ?? ''}
              placeholder={String(estimate)}
              onChange={(e) => set('bitrateKbps', e.target.value === '' ? null : n(e.target.value))}
            />
          </Field>
          <Field label="Record" htmlFor="cv-mode">
            <Select
              id="cv-mode"
              value={v.recordMode}
              onChange={(e) => set('recordMode', e.target.value as CameraView['recordMode'])}
            >
              <option value="continuous">All the time</option>
              <option value="motion">On motion only</option>
            </Select>
          </Field>
          {v.recordMode === 'motion' ? (
            <Field label="Motion (% of the day)" htmlFor="cv-motion">
              <Input
                id="cv-motion"
                type="number"
                min={1}
                max={100}
                value={v.motionPct}
                onChange={(e) => set('motionPct', n(e.target.value))}
              />
            </Field>
          ) : (
            <span />
          )}
          <Field label="Keep for (days)" htmlFor="cv-days">
            <Input
              id="cv-days"
              type="number"
              min={1}
              max={365}
              value={v.retentionDays}
              onChange={(e) => set('retentionDays', n(e.target.value))}
            />
          </Field>
          <Field label="Recorded by" htmlFor="cv-rec" className="sm:col-span-2">
            <Select
              id="cv-rec"
              value={v.recorderDeviceId ?? ''}
              onChange={(e) => set('recorderDeviceId', e.target.value || null)}
            >
              <option value="">Nothing yet</option>
              {plan.recorders.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {save.error ? <ErrorBox error={save.error} /> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate(v, { onSuccess: onClose })} disabled={save.isPending}>
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function CamerasPage() {
  const siteId = useSiteId();
  const { units, can } = useApp();
  const q = useCameraPlan(siteId);
  const [editing, setEditing] = useState<string | null>(null);
  const plan = q.data;
  const cam = plan?.cameras.find((c) => c.id === editing);
  const floorWithCams = plan?.cameras.find((c) => c.floorId)?.floorId;

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Cctv}
        title="Cameras"
        description="Where each camera looks, what no camera sees, how much storage the recordings need, and whether each camera sits on the camera VLAN with PoE."
        actions={
          floorWithCams ? (
            <Button variant="secondary" asChild>
              <Link to="/build/floor-planner" search={{ floor: floorWithCams, cameras: 1 }}>
                <MapIcon /> Show on the floor plan
              </Link>
            </Button>
          ) : null
        }
      />
      {q.error ? <ErrorBox error={q.error} /> : null}
      {q.isLoading ? <Spinner /> : null}
      {plan && !plan.cameras.length ? (
        <EmptyState icon={Cctv} title="No cameras yet">
          Add devices of type Camera in Inventory to plan them here.
        </EmptyState>
      ) : null}
      {plan && plan.cameras.length ? (
        <>
          <Card className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4" aria-label="Totals">
            <Stat label="Cameras" value={String(plan.totals.cameras)} />
            <Stat label="Recording bandwidth" value={`${plan.totals.ingestMbps} Mbps`} />
            <Stat label="Storage for the retention" value={size(plan.totals.storageGb)} />
            <Stat label="PoE draw" value={`${plan.totals.poeW} W`} />
          </Card>

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="recorders">
            {plan.recorders
              .filter((r) => r.cameras > 0)
              .map((r) => (
                <Card key={r.id} className="space-y-1 p-4 text-sm">
                  <div className="flex items-center gap-2 font-semibold">
                    <HardDrive className="size-4 text-muted" /> {r.name}
                  </div>
                  <div>
                    {r.cameras} camera{r.cameras === 1 ? '' : 's'} · {r.ingestMbps} Mbps in ·{' '}
                    {size(r.storageGb)}
                  </div>
                  <div className="text-xs text-muted">
                    About {r.drives} × {DRIVE_TB} TB drive{r.drives === 1 ? '' : 's'} (more for a mirror)
                  </div>
                  {r.warnings.map((w) => (
                    <div key={w} className="flex items-center gap-1 text-xs text-warn">
                      <AlertTriangle className="size-3" /> {w}
                    </div>
                  ))}
                </Card>
              ))}
            {plan.unassigned.cameras ? (
              <Card className="space-y-1 p-4 text-sm">
                <div className="font-semibold text-warn">Not recorded</div>
                <div>
                  {plan.unassigned.cameras} camera{plan.unassigned.cameras === 1 ? '' : 's'} ·{' '}
                  {size(plan.unassigned.storageGb)} needed
                </div>
              </Card>
            ) : null}
          </div>

          <Card>
            <CardHeader title="Cameras" />
            <Table>
              <thead>
                <tr>
                  <Th>Camera</Th>
                  <Th>Aim</Th>
                  <Th>Stream</Th>
                  <Th>Recording</Th>
                  <Th>Network</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {plan.cameras.map((c) => (
                  <tr key={c.id} data-camera={c.name}>
                    <Td>
                      <Link
                        to="/inventory/devices/$deviceId"
                        params={{ deviceId: c.id }}
                        className="font-medium hover:underline"
                      >
                        {c.name}
                      </Link>
                      <div className="text-xs text-muted">
                        {[c.model, c.roomName].filter(Boolean).join(' · ')}
                      </div>
                    </Td>
                    <Td className="text-xs whitespace-nowrap">
                      {c.hasView ? (
                        <>
                          {Math.round(c.view.headingDeg)}° · {c.view.fovDeg}° wide ·{' '}
                          {round(mmToDisplay(c.view.rangeMm, units), 0)} {lengthUnitLabel(units)}
                        </>
                      ) : (
                        <span className="text-muted">Not set</span>
                      )}
                    </Td>
                    <Td className="text-xs whitespace-nowrap">
                      {c.view.resolutionMp} MP {c.view.codec.toUpperCase()} {c.view.fps} fps
                      <div className="text-muted">
                        {round(c.bitrateKbps / 1000, 1)} Mbps{c.estimated ? ' (estimate)' : ''}
                      </div>
                    </Td>
                    <Td className="text-xs whitespace-nowrap">
                      {c.view.recordMode === 'motion' ? `Motion (~${c.view.motionPct}%)` : 'All the time'} ·{' '}
                      {c.view.retentionDays} days
                      <div className="text-muted">
                        {size(c.storageGb)} on{' '}
                        {c.recorderId ? plan.recorderNames[c.recorderId] : 'nothing yet'}
                      </div>
                    </Td>
                    <Td className="text-xs">
                      {c.vlan ? `VLAN ${c.vlan.vid} ${c.vlan.name}` : 'No address'}
                      <div className="text-muted">
                        {c.feed
                          ? `${c.feed.device} ${c.feed.port}${c.feed.poe ? ' (PoE)' : ''}`
                          : 'Not cabled'}
                        {c.poeDrawW ? ` · ${c.poeDrawW} W` : ''}
                      </div>
                      {c.warnings
                        .filter((w) => w.code !== 'no_view')
                        .map((w) => (
                          <div key={w.code} className="mt-0.5 flex items-start gap-1 text-warn">
                            <AlertTriangle className="mt-0.5 size-3 shrink-0" /> {w.message}
                          </div>
                        ))}
                    </Td>
                    <Td>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Edit ${c.name}`}
                        disabled={!can('editor')}
                        onClick={() => setEditing(c.id)}
                      >
                        <Pencil />
                      </Button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>

          <Card>
            <CardHeader title="Coverage" />
            <div className="space-y-2 p-4 text-sm" data-testid="camera-coverage">
              {plan.floors.flatMap((f) => f.rooms).filter((r) => r.pct > 0 || r.kind === 'outdoor').length ? (
                plan.floors
                  .flatMap((f) => f.rooms)
                  .filter((r) => r.pct > 0 || r.kind === 'outdoor')
                  .sort((a, b) => a.pct - b.pct)
                  .map((r) => (
                    <div key={r.roomId} className="flex items-center gap-3">
                      <span className="w-40 truncate">{r.name}</span>
                      <div className="h-2 flex-1 rounded bg-panel-2">
                        <div
                          className={
                            r.pct >= 80
                              ? 'h-2 rounded bg-ok'
                              : r.pct >= 40
                                ? 'h-2 rounded bg-warn'
                                : 'h-2 rounded bg-danger'
                          }
                          style={{ width: `${r.pct}%` }}
                        />
                      </div>
                      <span className="w-24 text-right text-xs text-muted">
                        {r.pct}% seen{r.pct === 0 ? ' (outdoors)' : ''}
                      </span>
                    </div>
                  ))
              ) : (
                <p className="text-muted">
                  Place cameras on the floor plan and draw the rooms to see coverage.
                </p>
              )}
              <p className="text-xs text-muted">
                From each camera's aim, field of view and range, stopped by walls and seen through doors and
                windows. Light, glare and mounting height aren't modelled.
              </p>
            </div>
          </Card>
          {cam ? <EditDialog cam={cam} plan={plan} onClose={() => setEditing(null)} /> : null}
        </>
      ) : null}
      {plan ? (
        <p className="text-xs text-muted">
          Defaults until a camera is set up: {DEFAULT_CAMERA_VIEW.fovDeg}° wide, recording all the time for{' '}
          {DEFAULT_CAMERA_VIEW.retentionDays} days.
        </p>
      ) : null}
    </div>
  );
}
