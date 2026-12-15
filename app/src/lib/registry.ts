/**
 * Client-side extension registries. Built-in workspaces, pages, device tabs, dashboard widgets
 * and command-palette actions register here exactly as extensions will (Phase 13), so the shell
 * renders whatever is registered and has no hard-coded feature list.
 */
import { useSyncExternalStore, type ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Registry, type DeviceDetail, type RegistryEntry } from '@homenet/shared';

export interface WorkspaceDef extends RegistryEntry {
  label: string;
  icon: LucideIcon;
  description: string;
}

export interface PageDef extends RegistryEntry {
  workspace: string;
  slug: string;
  label: string;
  icon?: LucideIcon;
  description?: string;
  /** Page body. Omit for a stub; set `phase` to say when it lands. */
  component?: ComponentType;
  phase?: number;
  keywords?: string[];
}

export interface DeviceTabDef extends RegistryEntry {
  label: string;
  component?: ComponentType<{ detail: DeviceDetail }>;
  phase?: number;
  description?: string;
}

export interface WidgetDef extends RegistryEntry {
  title: string;
  component: ComponentType;
  /** Grid columns on wide screens (1–3). */
  span?: 1 | 2 | 3;
}

export interface CommandContext {
  navigate: (to: string) => void;
  toggleUnits: () => void;
  toggleCloset: () => void;
}

export interface CommandDef extends RegistryEntry {
  label: string;
  group: string;
  icon?: LucideIcon;
  keywords?: string[];
  shortcut?: string;
  run: (ctx: CommandContext) => void;
}

export const registries = {
  workspaces: new Registry<WorkspaceDef>('workspaces'),
  pages: new Registry<PageDef>('pages'),
  deviceTabs: new Registry<DeviceTabDef>('deviceTabs'),
  widgets: new Registry<WidgetDef>('widgets'),
  commands: new Registry<CommandDef>('commands'),
};

/** Re-render when a registry changes (e.g. an extension is enabled at runtime). */
export function useRegistry<T extends RegistryEntry>(r: Registry<T>, filter?: (e: T) => boolean): T[] {
  useSyncExternalStore(r.subscribe, r.getVersion);
  return r.list(filter);
}

export const pagePath = (p: Pick<PageDef, 'workspace' | 'slug'>) => `/${p.workspace}/${p.slug}`;
