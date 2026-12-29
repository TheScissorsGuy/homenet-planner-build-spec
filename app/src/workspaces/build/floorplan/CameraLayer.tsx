/**
 * Floor Planner "Cameras" layer: each camera's view (its field of view stopped by walls) as a
 * translucent cone, and the parts of watched rooms no camera sees as small crosses. The numbers
 * behind it are on Security › Cameras.
 */
import { useQuery } from '@tanstack/react-query';
import type { CameraPlan } from '@homenet/shared';
import { api } from '@/lib/api';
import type { Palette } from './model';

export function useCameraLayer(siteId: string | undefined, on: boolean) {
  return useQuery({
    queryKey: ['cameras', siteId],
    queryFn: () => api.get<CameraPlan>('/cameras', { siteId }),
    enabled: !!siteId && on,
  });
}

export function CameraOverlay({
  plan,
  floorId,
  k,
  p,
}: {
  plan: CameraPlan;
  floorId: string;
  k: number;
  p: Palette;
}) {
  const cams = plan.cameras.filter((c) => c.floorId === floorId && c.polygon.length >= 3);
  const blind = plan.floors.find((f) => f.floorId === floorId)?.blind ?? [];
  const colour = p.device.cameras;
  const s = 90; // cross half-size, mm
  return (
    <g style={{ pointerEvents: 'none' }} data-testid="camera-layer">
      {cams.map((c) => (
        <polygon
          key={c.id}
          data-camera={c.name}
          points={c.polygon.map((q) => q.join(',')).join(' ')}
          fill={colour}
          fillOpacity={0.18}
          stroke={colour}
          strokeOpacity={0.7}
          strokeWidth={1.5 * k}
        />
      ))}
      <g data-testid="blind-spots" stroke={p.danger} strokeWidth={1.5 * k} strokeOpacity={0.8}>
        {blind.map(([x, y], i) => (
          <path key={i} d={`M${x - s} ${y - s}L${x + s} ${y + s}M${x - s} ${y + s}L${x + s} ${y - s}`} />
        ))}
      </g>
    </g>
  );
}
