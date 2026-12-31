/**
 * @homenet/extension-sdk: what an extension builds against.
 *
 * - The manifest format, permissions and settings schema (re-exported from @homenet/shared).
 * - Types for a backend module (`defineExtension`) and the `host` API it is handed.
 * - Types for the UI kit frames load from /ext-sdk/homenet-ui.js (`window.homenet`).
 *
 * See extensions/README.md for the guide and the three examples next to it.
 */
import type {
  ExtensionHighlight,
  ExtensionManifestInput,
  ExtensionPlanSnapshot,
  ExtensionUiContext,
  GeneratedFile,
  GeneratorOptions,
  IntegrationDataInput,
  LiveEvent,
  SettingsValues,
} from '@homenet/shared';

export * from '@homenet/shared';

/** A finding a lint rule returns; the app adds its key, link and suppression state. */
export interface ExtensionFinding {
  severity: 'error' | 'warning' | 'info';
  message: string;
  /** The thing it is about: { type: 'device' | 'subnet' | 'vlan' | …, id, label }. */
  entity?: { type: string; id: string; label?: string } | null;
  related?: Array<{ type: string; id: string; label?: string }>;
  fixHint?: string;
  /** Extra parts that keep the key stable when one entity has several findings of the rule. */
  keyParts?: string[];
}

export interface FetchResult {
  url: string;
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  /** The body as text, cut at 1 MB. */
  text: string;
  truncated: boolean;
}

/** What a backend can do. Each call is checked against the permissions approved at install. */
export interface HostApi {
  plan: {
    /** plan:read */
    sites(): Promise<Array<{ id: string; name: string }>>;
    /** plan:read: one site's plan (credential references are never included). */
    snapshot(siteId: string): Promise<ExtensionPlanSnapshot>;
    /** plan:write: through the app's own API, so it's validated and in the audit log. */
    create(
      entity: 'device' | 'service' | 'journal_entry' | 'wiki_page',
      data: Record<string, unknown>,
    ): Promise<unknown>;
    update(
      entity: 'device' | 'service' | 'journal_entry' | 'wiki_page',
      id: string,
      patch: Record<string, unknown>,
    ): Promise<unknown>;
  };
  catalog: {
    /** catalog:read */
    list(query?: { q?: string; category?: string; limit?: number }): Promise<
      Array<{
        id: string;
        category: string;
        vendor: string | null;
        model: string | null;
        name: string;
        prices: unknown[];
      }>
    >;
    /** catalog:write */
    addPrice(price: {
      itemId: string;
      store: string;
      priceCents: number;
      currency?: string;
      observedAt: string;
      url?: string | null;
    }): Promise<unknown>;
  };
  alerts: {
    /** alerts: one open alert per key; raising it again updates it. */
    raise(alert: {
      siteId: string;
      key: string;
      message: string;
      severity?: 'info' | 'warning' | 'critical';
    }): Promise<{ id: string }>;
    resolve(key: string): Promise<{ resolved: number }>;
  };
  /** The extension's own key/value store (no permission needed; at most 1000 keys of 256 KB). */
  storage: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<null>;
    delete(key: string): Promise<null>;
    keys(): Promise<string[]>;
  };
  /**
   * network: only to the hosts of the URLs in the setting the manifest's `networkSetting` names.
   * `credential` names one of the manifest's `credentials`: the server adds the key from its
   * environment to the request; the extension never sees it.
   */
  fetch(
    url: string,
    init?: {
      method?: 'GET' | 'HEAD' | 'POST';
      headers?: Record<string, string>;
      body?: string;
      credential?: string;
    },
  ): Promise<FetchResult>;
  /** The current settings (also passed to onSettings when they change). */
  settings(): SettingsValues;
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void; error(...a: unknown[]): void };
}

type Awaitable<T> = T | Promise<T>;

/** The default export of a backend module. Keys of each table match the ids in the manifest. */
export interface BackendExtension {
  setup?(host: HostApi): Awaitable<void>;
  onSettings?(settings: SettingsValues, host: HostApi): Awaitable<void>;
  /** With `contributes.eventHooks`: batches of committed changes on main. */
  onEvents?(events: LiveEvent[], host: HostApi): Awaitable<void>;
  lintRules?: Record<
    string,
    (snapshot: ExtensionPlanSnapshot, host: HostApi) => Awaitable<ExtensionFinding[]>
  >;
  exporters?: Record<
    string,
    (snapshot: ExtensionPlanSnapshot, options: GeneratorOptions, host: HostApi) => Awaitable<GeneratedFile[]>
  >;
  mapOverlays?: Record<
    string,
    (input: { snapshot: ExtensionPlanSnapshot; view: string }, host: HostApi) => Awaitable<ExtensionHighlight>
  >;
  /**
   * With `contributes.integrations`: turn the pasted responses (request id → text) into
   * IntegrationData (devices, links, services, networks…; see @homenet/shared integrations.ts).
   * The app validates it, then proposes changes against the plan like a built-in integration.
   */
  integrations?: Record<
    string,
    (bundle: Record<string, string>, host: HostApi) => Awaitable<IntegrationDataInput>
  >;
  jobs?: Record<string, (host: HostApi) => Awaitable<void>>;
  commands?: Record<
    string,
    (ctx: { siteId: string }, host: HostApi) => Awaitable<{ message?: string; navigate?: string } | void>
  >;
  /** Called by the extension's own frames with homenet.rpc(method, params). */
  rpc?: Record<string, (params: unknown, ctx: { siteId: string }, host: HostApi) => unknown>;
}

/** Identity helper for typed backends: `export default defineExtension({ … })`. */
export const defineExtension = (ext: BackendExtension): BackendExtension => ext;

/** Identity helper for a typed manifest (write it out as manifest.json). */
export const defineManifest = (m: ExtensionManifestInput): ExtensionManifestInput => m;

/** `window.homenet` in a frame that loads /ext-sdk/homenet-ui.js. */
export interface HomenetUi {
  /** Resolves with the context once the app has sent it. */
  ready: Promise<ExtensionUiContext>;
  context: ExtensionUiContext | null;
  on(event: 'context', fn: (ctx: ExtensionUiContext) => void): () => void;
  on(event: 'changed', fn: () => void): () => void;
  plan: { snapshot(): Promise<ExtensionPlanSnapshot> };
  catalog: { list(query?: { q?: string; category?: string; limit?: number }): Promise<unknown[]> };
  settings(): Promise<SettingsValues>;
  rpc<T = unknown>(method: string, params?: unknown): Promise<T>;
  /** location: where the browser is, rounded to about 110 m. Rejects if blocked or not HTTPS. */
  location(): Promise<{ lat: number; lng: number; accuracyM: number }>;
  navigate(path: string): void;
  resize(height?: number): void;
  /** Keep the frame as tall as its content. */
  autoResize(): void;
  /** Escape text for innerHTML. */
  esc(s: unknown): string;
}
