import type { ReactNode } from 'react';
import {
  AlertTriangle,
  Box,
  Camera,
  CircleAlert,
  Cpu,
  HardDrive,
  Info,
  Lightbulb,
  Monitor,
  Network,
  Plug,
  Printer,
  Radio,
  Router,
  Server,
  Shield,
  Smartphone,
  Tv,
  Wifi,
  type LucideIcon,
} from 'lucide-react';
import {
  DEVICE_TYPE_LABELS,
  EXPOSURE_LABELS,
  type DeviceStatus,
  type DeviceType,
  type Exposure,
  type ImpactItem,
} from '@homenet/shared';
import { Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { errorMessage } from '@/lib/api';

export function PageHeader({
  title,
  description,
  actions,
  icon: Icon,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
          {Icon ? <Icon className="size-5 text-accent" /> : null}
          {title}
        </h1>
        {description ? <p className="mt-1 max-w-3xl text-sm text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  children,
  icon: Icon = Box,
}: {
  title: string;
  children?: ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border px-6 py-12 text-center">
      <Icon className="mb-3 size-8 text-muted" />
      <p className="font-medium">{title}</p>
      {children ? <div className="mt-1 max-w-md text-sm text-muted">{children}</div> : null}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <span>{errorMessage(error)}</span>
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
  className,
  htmlFor,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
  htmlFor?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-muted">
        {label}
      </label>
      {children}
      {hint ? <p className="text-[11px] text-muted/80">{hint}</p> : null}
    </div>
  );
}

const TYPE_ICONS: Partial<Record<DeviceType, LucideIcon>> = {
  modem: Router,
  ont: Router,
  router: Router,
  firewall: Shield,
  switch: Network,
  access_point: Wifi,
  server: Server,
  nas: HardDrive,
  hypervisor: Server,
  sbc: Cpu,
  mini_pc: Cpu,
  desktop: Monitor,
  laptop: Monitor,
  phone: Smartphone,
  tablet: Smartphone,
  tv: Tv,
  printer: Printer,
  camera: Camera,
  nvr: Camera,
  iot_hub: Radio,
  iot_device: Lightbulb,
  ups: Plug,
  pdu: Plug,
  patch_panel: Network,
  wall_plate: Plug,
  keystone: Plug,
};

export function DeviceIcon({ type, className }: { type: DeviceType | string; className?: string }) {
  const Icon = TYPE_ICONS[type as DeviceType] ?? Box;
  return <Icon className={cn('size-4 text-muted', className)} aria-hidden />;
}

export const typeLabel = (t: string) => DEVICE_TYPE_LABELS[t as DeviceType] ?? t;

const STATUS_TONE: Record<DeviceStatus, 'ok' | 'info' | 'neutral' | 'warn'> = {
  active: 'ok',
  planned: 'info',
  spare: 'warn',
  retired: 'neutral',
};

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status as DeviceStatus] ?? 'neutral'}>{status}</Badge>;
}

export function ExposureBadge({ exposure }: { exposure: string }) {
  const tone =
    exposure === 'internet'
      ? 'danger'
      : exposure === 'vlan'
        ? 'warn'
        : exposure === 'lan'
          ? 'info'
          : 'neutral';
  return <Badge tone={tone}>{EXPOSURE_LABELS[exposure as Exposure] ?? exposure}</Badge>;
}

export function ImpactList({ items }: { items: ImpactItem[] }) {
  return (
    <ul className="space-y-1.5" aria-label="Impact">
      {items.map((it, i) => {
        const Icon = it.severity === 'error' ? CircleAlert : it.severity === 'warning' ? AlertTriangle : Info;
        const color =
          it.severity === 'error' ? 'text-danger' : it.severity === 'warning' ? 'text-warn' : 'text-info';
        return (
          <li key={i} className="flex items-start gap-2 text-sm">
            <Icon className={cn('mt-0.5 size-4 shrink-0', color)} />
            <span>{it.message}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('font-mono text-[12.5px]', className)}>{children}</span>;
}

export function KeyValue({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[minmax(110px,max-content)_1fr] gap-x-4 gap-y-2 text-sm">
      {items.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words">{v ?? <span className="text-muted">—</span>}</dd>
        </div>
      ))}
    </dl>
  );
}
