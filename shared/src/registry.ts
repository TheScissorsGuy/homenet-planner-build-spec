/**
 * Generic extension registry. The core app registers its own features through these same
 * registries (workspace pages, device tabs, lint rules, …) so built-ins are effectively
 * first-party extensions, and third-party extensions (Phase 13) plug in without special cases.
 */
export interface RegistryEntry {
  /** Unique id within the registry, e.g. "inventory.devices". */
  id: string;
  /** Lower sorts first. Defaults to 100. */
  order?: number;
  /** Which extension contributed this entry; "core" for built-ins. */
  source?: string;
}

export type Unregister = () => void;

export class Registry<T extends RegistryEntry> {
  private readonly entries = new Map<string, T>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(readonly name: string) {}

  register(entry: T): Unregister {
    if (this.entries.has(entry.id)) {
      throw new Error(`[registry:${this.name}] duplicate id "${entry.id}"`);
    }
    this.entries.set(entry.id, { source: 'core', ...entry });
    this.changed();
    return () => {
      if (this.entries.delete(entry.id)) this.changed();
    };
  }

  /** Remove every entry contributed by one extension (used when disabling it). */
  unregisterSource(source: string): void {
    let removed = false;
    for (const [id, e] of this.entries) {
      if (e.source === source) {
        this.entries.delete(id);
        removed = true;
      }
    }
    if (removed) this.changed();
  }

  get(id: string): T | undefined {
    return this.entries.get(id);
  }

  /** Entries sorted by `order`, then by registration order (stable). */
  list(filter?: (e: T) => boolean): T[] {
    const all = [...this.entries.values()];
    const filtered = filter ? all.filter(filter) : all;
    return filtered
      .map((e, i) => ({ e, i }))
      .sort((a, b) => (a.e.order ?? 100) - (b.e.order ?? 100) || a.i - b.i)
      .map((x) => x.e);
  }

  /** Subscribe to changes (useSyncExternalStore-compatible). */
  subscribe = (fn: () => void): Unregister => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;

  private changed(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }
}
