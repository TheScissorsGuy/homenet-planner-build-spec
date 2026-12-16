/** One icon per drawing tool. */
import {
  AppWindow,
  ArrowUpDown,
  BrickWall,
  Cable,
  DoorOpen,
  MousePointer2,
  Pentagon,
  Plug,
  Route,
  Ruler,
  Spline,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { ToolId } from './model';

const ICONS: Record<ToolId, LucideIcon> = {
  select: MousePointer2,
  wall: BrickWall,
  room: Pentagon,
  door: DoorOpen,
  window: AppWindow,
  cable: Cable,
  conduit: Spline,
  riser: ArrowUpDown,
  power: Zap,
  ceiling: Route,
  outlet: Plug,
  calibrate: Ruler,
};

export function ToolIcon({ tool }: { tool: ToolId }) {
  const Icon = ICONS[tool];
  return <Icon className="size-4" />;
}
