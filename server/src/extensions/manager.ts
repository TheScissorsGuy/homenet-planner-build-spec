/**
 * The extension manager (§16): installs, approves, enables and runs extensions, and plugs their
 * contributions into the same registries the core uses.
 *
 * Where extensions come from:
 *  - installed: a zip or folder the user uploaded, copied into DATA_DIR/extensions/<id>;
 *  - bundled:   the examples shipped with the app, used in place and offered on the Extensions page;
 *  - dev:       EXTENSIONS_DEV_DIR, used in place and reloaded when a file changes.
 *
 * A backend runs in its own sandboxed process (process.ts). A crash disables the extension and
 * keeps the app running; a call that times out fails and restarts the process, and three timeouts
 * within ten minutes disable it. Permissions are approved all at once at install; an update that
 * asks for more waits for approval, disabled.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  EXTENSION_PERMISSIONS,
  allowedHostsOf,
  compareSemver,
  extContribId,
  hasRole,
  nowIso,
  settingsDefaults,
  validateSettings,
  zExtensionHighlight,
  zExtensionManifest,
  zIntegrationData,
  type ExtensionHighlight,
  type ExtensionInfo,
  type ExtensionLogLine,
  type ExtensionManifest,
  type ExtensionPermission,
  type ExtensionPlanSnapshot,
  type ExtensionSource,
  type ExtensionStaged,
  type ExtensionState,
  type GeneratedFile,
  type IntegrationData,
  type LiveEvent,
  type Role,
  type SettingsValues,
} from '@homenet/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { bus } from '../core/bus.js';
import { currentBranch, runWithDb } from '../core/dbctx.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../core/errors.js';
import type { LintEngine } from '../core/lint.js';
import { mutate, type Actor } from '../core/mutate.js';
import { serverRegistries, type LintFindingInput } from '../core/registry.js';
import { loadSnapshot, type SiteSnapshot } from '../core/snapshot.js';
import { unzip } from '../core/zip.js';
import { APP_VERSION } from '../modules/misc.js';
import { CallTimeoutError, ExtensionProcess } from './process.js';
import {
  ExtensionHost,
  alertSource,
  catalogList,
  planSnapshot,
  storageScope,
  toExtSnapshot,
  type HostCaller,
  type Inject,
} from './host.js';

type Row = typeof s.extensions.$inferSelect;

const STAGE_TTL_MS = 30 * 60_000;
const MAX_FILES = 500;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const LOG_LINES = 200;
const TIMEOUT_WINDOW_MS = 10 * 60_000;
const TIMEOUT_LIMIT = 3;
const FILE_RE = /^[A-Za-z0-9._@+-]+(\/[A-Za-z0-9._@+-]+)*$/;

interface Staged {
  token: string;
  manifest: ExtensionManifest;
  /** Uploaded files, or the folder of a bundled/dev extension used in place. */
  files: Map<string, Buffer> | null;
  dir: string | null;
  source: ExtensionSource;
  bytes: number;
  expires: number;
}

interface Available {
  dir: string;
  source: 'bundled' | 'dev';
  manifest: ExtensionManifest | null;
  error: string | null;
}

interface Runtime {
  id: string;
  caller: HostCaller;
  proc: ExtensionProcess | null;
  jobs: NodeJS.Timeout[];
  timeouts: number[];
  events: LiveEvent[];
  eventsTimer: NodeJS.Timeout | null;
}

const zFinding = z.object({
  severity: z.enum(['error', 'warning', 'info']),
  message: z.string().min(1).max(500),
  entity: z
    .object({ type: z.string().max(40), id: z.string().max(64), label: z.string().max(120).default('') })
    .nullish(),
  related: z
    .array(
      z.object({ type: z.string().max(40), id: z.string().max(64), label: z.string().max(120).default('') }),
    )
    .max(20)
    .optional(),
  fixHint: z.string().max(300).nullish(),
  keyParts: z.array(z.string().max(80)).max(5).optional(),
});
const zFindings = z.array(zFinding).max(500);
const zFiles = z
  .array(
    z.object({
      name: z.string().regex(FILE_RE).max(200),
      mime: z.string().max(100).default('text/plain'),
      content: z.string().max(5 * 1024 * 1024),
    }),
  )
  .max(50);
const zCommandResult = z
  .object({
    message: z.string().max(500).optional(),
    navigate: z
      .string()
      .regex(/^\/[A-Za-z0-9/_?=&.-]*$/)
      .optional(),
  })
  .nullish();

export interface ManagerDeps {
  /** Always main: management, and the backend's own reads and writes. */
  mainDb: Db;
  /** Follows the current request's branch (frames, exporters, overlays read the plan on screen). */
  db: Db;
  config: Config;
  lint: LintEngine;
  inject: Inject;
  log: (msg: string) => void;
}

export class ExtensionManager {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly staged = new Map<string, Staged>();
  private readonly logs = new Map<string, ExtensionLogLine[]>();
  private readonly revisions = new Map<string, number>();
  private readonly manifests = new Map<
    string,
    { manifest: ExtensionManifest | null; error: string | null }
  >();
  private readonly tokens = new Map<string, string>();
  private readonly lintCache = new Map<string, { fp: string; findings: LintFindingInput[] }>();
  private readonly snapCache = new WeakMap<SiteSnapshot, { snap: ExtensionPlanSnapshot; fp: string }>();
  private readonly inflight = new Set<Promise<unknown>>();
  private readonly busy = new Map<string, Promise<unknown>>();
  private available = new Map<string, Available>();
  private watcher: fs.FSWatcher | null = null;
  private reloadTimers = new Map<string, NodeJS.Timeout>();
  private closed = false;
  readonly host: ExtensionHost;
  private revisionSeed = Date.now() % 1_000_000;

  constructor(private readonly d: ManagerDeps) {
    this.host = new ExtensionHost(d.mainDb, d.inject);
  }

  // ------------------------------------------------------------------ lifecycle

  async start(): Promise<void> {
    fs.mkdirSync(this.d.config.extensionsDir, { recursive: true });
    this.scanAvailable();
    for (const row of this.rows()) {
      this.loadManifest(row);
      if (row.enabled && this.d.config.extensionsEnabled) await this.activateSafe(row.id);
    }
    this.watchDev();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.watcher?.close();
    for (const t of this.reloadTimers.values()) clearTimeout(t);
    for (const id of [...this.runtimes.keys()]) this.deactivate(id);
    await this.idle();
  }

  /** Resolves when background work (extension lint runs) has finished. For tests. */
  async idle(): Promise<void> {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  /** The extension an in-process API request token belongs to. */
  extensionForToken(token: string): { id: string; name: string } | null {
    const id = this.tokens.get(token);
    const rt = id ? this.runtimes.get(id) : undefined;
    return rt ? { id: rt.id, name: rt.caller.name } : null;
  }

  // ------------------------------------------------------------------ listing

  list(): ExtensionInfo[] {
    this.scanAvailable();
    const rows = this.rows();
    const out = rows.map((r) => this.info(r));
    for (const [id, a] of this.available) {
      if (rows.some((r) => r.id === id) || !a.manifest) continue;
      out.push(this.availableInfo(id, a));
    }
    return out.sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name));
  }

  get(id: string): ExtensionInfo {
    const row = this.row(id);
    if (row) return this.info(row);
    this.scanAvailable();
    const a = this.available.get(id);
    if (a?.manifest) return this.availableInfo(id, a);
    throw notFound('extension', id);
  }

  private info(row: Row): ExtensionInfo {
    const { manifest, error } = this.manifests.get(row.id) ?? this.loadManifest(row);
    const granted = (row.grantedPermissions as ExtensionPermission[]).filter((p) =>
      EXTENSION_PERMISSIONS.includes(p),
    );
    const pending = manifest ? manifest.permissions.filter((p) => !granted.includes(p)) : [];
    const settings = manifest ? this.settingsOf(row, manifest) : {};
    const avail = this.available.get(row.id);
    const availableVersion =
      row.source === 'installed' &&
      avail?.manifest &&
      manifest &&
      compareSemver(avail.manifest.version, manifest.version) > 0
        ? avail.manifest.version
        : null;
    return {
      id: row.id,
      name: manifest?.name ?? (row.manifest as { name?: string }).name ?? row.id,
      version: manifest?.version ?? row.version,
      description: manifest?.description ?? '',
      author: manifest?.author ?? null,
      source: row.source as ExtensionSource,
      installed: true,
      enabled: row.enabled && this.runtimes.has(row.id),
      state: this.stateOf(row, manifest, error, pending),
      error: error ?? row.lastError,
      manifest,
      grantedPermissions: granted,
      pendingPermissions: pending,
      settings,
      allowedHosts: manifest ? allowedHostsOf(manifest, settings) : [],
      revision: this.revision(row.id),
      availableVersion,
      logs: this.logs.get(row.id) ?? [],
    };
  }

  private availableInfo(id: string, a: Available): ExtensionInfo {
    const m = a.manifest!;
    return {
      id,
      name: m.name,
      version: m.version,
      description: m.description,
      author: m.author ?? null,
      source: a.source,
      installed: false,
      enabled: false,
      state: 'disabled',
      error: null,
      manifest: m,
      grantedPermissions: [],
      pendingPermissions: m.permissions,
      settings: settingsDefaults(m.settings),
      allowedHosts: [],
      revision: 0,
      availableVersion: null,
      logs: [],
    };
  }

  private stateOf(
    row: Row,
    manifest: ExtensionManifest | null,
    error: string | null,
    pending: ExtensionPermission[],
  ): ExtensionState {
    if (!manifest) return 'invalid';
    if (error) return 'invalid';
    if (compareSemver(APP_VERSION, manifest.minAppVersion) < 0) return 'incompatible';
    if (pending.length) return 'needs-approval';
    if (row.enabled && this.runtimes.has(row.id)) return 'enabled';
    if (row.lastError) return 'crashed';
    return 'disabled';
  }

  // ------------------------------------------------------------------ install

  /** Stage a zip upload. Nothing is installed until confirm(). */
  stageZip(buf: Buffer): ExtensionStaged {
    let files;
    try {
      files = unzip(buf, { maxFiles: MAX_FILES, maxTotalBytes: MAX_TOTAL_BYTES });
    } catch (e) {
      throw badRequest(`That isn't a readable zip file: ${(e as Error).message}`);
    }
    return this.stageFiles(
      files.filter((f) => !f.name.endsWith('/')).map((f) => ({ path: f.name, data: f.data })),
    );
  }

  /** Stage a folder picked in the browser (its files, with paths relative to the folder). */
  stageFiles(list: Array<{ path: string; data: Buffer }>): ExtensionStaged {
    if (!list.length) throw badRequest('No files');
    if (list.length > MAX_FILES) throw badRequest(`At most ${MAX_FILES} files`);
    let paths = list.map((f) => f.path.replace(/\\/g, '/').replace(/^\.?\//, ''));
    // A zip or folder holding one top folder: the extension is inside it.
    if (!paths.includes('manifest.json')) {
      const top = paths[0]!.split('/')[0]!;
      if (paths.every((p) => p.startsWith(`${top}/`)) && paths.includes(`${top}/manifest.json`))
        paths = paths.map((p) => p.slice(top.length + 1));
    }
    const files = new Map<string, Buffer>();
    let bytes = 0;
    paths.forEach((p, i) => {
      if (/(^|\/)(\.git|node_modules)(\/|$)/.test(p) || /(^|\/)\.DS_Store$/.test(p)) return;
      if (!FILE_RE.test(p) || p.split('/').some((seg) => seg === '..' || seg === '.'))
        throw badRequest(`"${p}" isn't an allowed file name`);
      bytes += list[i]!.data.length;
      files.set(p, list[i]!.data);
    });
    if (bytes > MAX_TOTAL_BYTES)
      throw badRequest(`An extension is at most ${MAX_TOTAL_BYTES / 1024 / 1024} MB`);
    const raw = files.get('manifest.json');
    if (!raw) throw badRequest('No manifest.json at the top of the extension');
    const manifest = parseManifest(raw.toString('utf8'));
    checkFiles(manifest, (p) => files.has(p));
    return this.stage({ manifest, files, dir: null, source: 'installed', bytes });
  }

  /** Stage a bundled or dev extension (used in place). */
  stageAvailable(id: string): ExtensionStaged {
    this.scanAvailable();
    const a = this.available.get(id);
    if (!a) throw notFound('extension', id);
    if (!a.manifest) throw badRequest(a.error ?? 'Its manifest is invalid');
    checkFiles(a.manifest, (p) => fs.existsSync(path.join(a.dir, p)));
    return this.stage({
      manifest: a.manifest,
      files: null,
      dir: a.dir,
      source: a.source,
      bytes: dirSize(a.dir),
    });
  }

  private stage(st: Omit<Staged, 'token' | 'expires'>): ExtensionStaged {
    for (const [t, v] of this.staged) if (v.expires < Date.now()) this.staged.delete(t);
    const m = st.manifest;
    if (compareSemver(APP_VERSION, m.minAppVersion) < 0)
      throw badRequest(
        `${m.name} needs HomeNet Planner ${m.minAppVersion} or later (this is ${APP_VERSION})`,
      );
    const row = this.row(m.id);
    const granted = new Set((row?.grantedPermissions ?? []) as string[]);
    const warnings: string[] = [];
    if (row && compareSemver(m.version, row.version) < 0)
      warnings.push(`This is an older version (${m.version}) than the one installed (${row.version}).`);
    if (row && row.source !== st.source) warnings.push(`This replaces the ${row.source} copy of ${m.name}.`);
    if (m.permissions.includes('network'))
      warnings.push(
        'It may reach the internet, but only the hosts of the addresses you type into its settings.',
      );
    if (m.credentials.length)
      warnings.push(
        `It sends ${m.credentials.map((c) => c.label).join(', ')} with its requests. The server reads it from a HOMENET_EXT_ environment variable named in its settings: it isn't stored here and the extension never sees it.`,
      );
    const token = crypto.randomBytes(16).toString('hex');
    this.staged.set(token, { ...st, token, expires: Date.now() + STAGE_TTL_MS });
    return {
      token,
      manifest: m,
      files: st.files ? st.files.size : countFiles(st.dir!),
      bytes: st.bytes,
      installedVersion: row?.version ?? null,
      newPermissions: m.permissions.filter((p) => !granted.has(p)),
      warnings,
    };
  }

  /** Install a staged extension, approving all of its permissions. */
  async confirm(token: string, approve: string[], actor: Actor): Promise<ExtensionInfo> {
    const st = this.staged.get(token);
    if (!st || st.expires < Date.now()) throw badRequest('That upload has expired: choose the file again');
    const m = st.manifest;
    const missing = m.permissions.filter((p) => !approve.includes(p));
    if (missing.length)
      throw badRequest(`Approve every permission it asks for (missing: ${missing.join(', ')})`);
    this.staged.delete(token);
    return this.exclusive(m.id, async () => {
      this.deactivate(m.id);
      let dir = st.dir!;
      if (st.files) {
        dir = path.join(this.d.config.extensionsDir, m.id);
        const tmp = `${dir}.tmp-${crypto.randomBytes(4).toString('hex')}`;
        for (const [p, data] of st.files) {
          const target = path.join(tmp, p);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, data);
        }
        fs.rmSync(dir, { recursive: true, force: true });
        fs.renameSync(tmp, dir);
      }
      const before = this.row(m.id);
      const keptId = `${storageScope(m.id)}:__settings`;
      const kept = before
        ? undefined
        : this.d.mainDb
            .select({ value: s.settings.value })
            .from(s.settings)
            .where(eq(s.settings.id, keptId))
            .get();
      const prevSettings = (before?.settings ?? kept?.value ?? {}) as Record<string, unknown>;
      if (kept) this.d.mainDb.delete(s.settings).where(eq(s.settings.id, keptId)).run();
      const settings = validateSettings(m.settings, prevSettings, credentialKeys(m)).values;
      const values = {
        version: m.version,
        enabled: true,
        manifest: m as unknown as Record<string, unknown>,
        settings,
        grantedPermissions: [...m.permissions],
        source: st.source,
        path: dir,
        lastError: null,
        updatedAt: nowIso(),
      };
      if (before) this.d.mainDb.update(s.extensions).set(values).where(eq(s.extensions.id, m.id)).run();
      else
        this.d.mainDb
          .insert(s.extensions)
          .values({ id: m.id, ...values, createdAt: nowIso() })
          .run();
      // An installed copy replaced by a bundled/dev one (or the other way): drop the old files.
      if (before?.source === 'installed' && st.source !== 'installed' && before.path)
        safeRemove(before.path, this.d.config.extensionsDir);
      this.audit(actor, m.id, before ? 'update' : 'create', before, this.row(m.id)!, m.name);
      this.loadManifest(this.row(m.id)!);
      this.log(m.id, 'info', `${before ? 'Updated' : 'Installed'} ${m.name} ${m.version}`);
      await this.activateSafe(m.id);
      this.changed(m.id);
      return this.get(m.id);
    });
  }

  /** Approve the permissions a new version asks for, and enable it. */
  async approve(id: string, actor: Actor): Promise<ExtensionInfo> {
    return this.exclusive(id, async () => {
      const row = this.requireRow(id);
      const { manifest } = this.loadManifest(row);
      if (!manifest) throw badRequest('Its manifest is invalid');
      this.d.mainDb
        .update(s.extensions)
        .set({
          grantedPermissions: [...manifest.permissions],
          enabled: true,
          lastError: null,
          updatedAt: nowIso(),
        })
        .where(eq(s.extensions.id, id))
        .run();
      this.audit(actor, id, 'update', row, this.row(id)!, manifest.name);
      await this.activateSafe(id);
      this.changed(id);
      return this.get(id);
    });
  }

  async setEnabled(id: string, enabled: boolean, actor: Actor): Promise<ExtensionInfo> {
    return this.exclusive(id, async () => {
      const row = this.requireRow(id);
      const { manifest } = this.loadManifest(row);
      if (enabled) {
        if (!manifest) throw badRequest('Its manifest is invalid');
        const pending = manifest.permissions.filter((p) => !(row.grantedPermissions as string[]).includes(p));
        if (pending.length) throw conflict('Approve its new permissions first');
        if (compareSemver(APP_VERSION, manifest.minAppVersion) < 0)
          throw conflict(`It needs HomeNet Planner ${manifest.minAppVersion} or later`);
      }
      this.d.mainDb
        .update(s.extensions)
        .set({ enabled, lastError: null, updatedAt: nowIso() })
        .where(eq(s.extensions.id, id))
        .run();
      this.audit(actor, id, 'update', row, this.row(id)!, manifest?.name ?? id);
      if (enabled) await this.activateSafe(id);
      else this.deactivate(id);
      this.log(id, 'info', enabled ? 'Enabled' : 'Disabled');
      this.changed(id);
      return this.get(id);
    });
  }

  async putSettings(id: string, input: Record<string, unknown>, actor: Actor): Promise<ExtensionInfo> {
    const row = this.requireRow(id);
    const { manifest } = this.loadManifest(row);
    if (!manifest) throw badRequest('Its manifest is invalid');
    const { values, errors } = validateSettings(manifest.settings, input, credentialKeys(manifest));
    if (errors.length)
      throw new AppError(
        400,
        'validation',
        'Some settings are invalid',
        errors.map((e) => ({ path: `/${e.key}`, message: e.message })),
      );
    this.d.mainDb
      .update(s.extensions)
      .set({ settings: values, updatedAt: nowIso() })
      .where(eq(s.extensions.id, id))
      .run();
    this.audit(actor, id, 'update', row, this.row(id)!, manifest.name);
    const rt = this.runtimes.get(id);
    if (rt) {
      rt.caller.settings = values;
      if (rt.proc)
        await this.callExt(rt, 'settings', { settings: values }).catch((e: Error) =>
          this.log(id, 'warn', `onSettings failed: ${e.message}`),
        );
    }
    this.changed(id);
    return this.get(id);
  }

  /** Remove an extension. keepData keeps its settings and stored data for a reinstall. */
  async uninstall(id: string, keepData: boolean, actor: Actor): Promise<void> {
    await this.exclusive(id, async () => {
      const row = this.requireRow(id);
      this.deactivate(id);
      this.d.mainDb.delete(s.extensions).where(eq(s.extensions.id, id)).run();
      if (row.source === 'installed' && row.path) safeRemove(row.path, this.d.config.extensionsDir);
      if (keepData) {
        // Settings survive in storage so a reinstall picks them up.
        const scope = storageScope(id);
        this.d.mainDb
          .insert(s.settings)
          .values({
            id: `${scope}:__settings`,
            scope,
            key: '__settings',
            value: row.settings,
            updatedAt: nowIso(),
          })
          .onConflictDoUpdate({ target: s.settings.id, set: { value: row.settings, updatedAt: nowIso() } })
          .run();
      } else {
        this.d.mainDb
          .delete(s.settings)
          .where(eq(s.settings.scope, storageScope(id)))
          .run();
        // Its open alerts go with it; resolved ones stay as history.
        const open = this.d.mainDb
          .select({ id: s.alerts.id, status: s.alerts.status, source: s.alerts.source })
          .from(s.alerts)
          .where(eq(s.alerts.source, alertSource(id)))
          .all()
          .filter((a) => a.status === 'open');
        if (open.length)
          mutate(this.d.mainDb, { actor }, (m) => {
            for (const a of open) m.update('alert', a.id, { status: 'resolved', resolvedAt: nowIso() });
          });
      }
      this.audit(actor, id, 'delete', row, null, (row.manifest as { name?: string }).name ?? id);
      this.manifests.delete(id);
      this.logs.delete(id);
      this.changed(id);
    });
  }

  // ------------------------------------------------------------------ calls from the app

  /** A call from one of the extension's sandboxed frames, relayed by the app. */
  async ui(
    id: string,
    method: string,
    params: unknown,
    ctx: { siteId: string; role: Role },
  ): Promise<unknown> {
    const rt = this.requireRuntime(id);
    const has = (p: ExtensionPermission) => rt.caller.granted.has(p);
    switch (method) {
      case 'plan.snapshot':
        if (!has('plan:read')) throw forbidden(`${rt.caller.name} was not given the "plan:read" permission`);
        return planSnapshot(this.d.db, ctx.siteId, currentBranch());
      case 'catalog.list':
        if (!has('catalog:read'))
          throw forbidden(`${rt.caller.name} was not given the "catalog:read" permission`);
        return catalogList(this.d.db, params);
      case 'settings.get':
        return rt.caller.settings;
      case 'rpc': {
        const p = z
          .object({ method: z.string().min(1).max(60), params: z.unknown().optional() })
          .parse(params ?? {});
        if (!rt.proc) throw badRequest(`${rt.caller.name} has no backend`);
        // A frame's call may change things through the backend: viewers can only read.
        if (this.canChange(rt) && !hasRole(ctx.role, 'editor')) throw forbidden('This needs the editor role');
        return this.callExt(
          rt,
          'rpc',
          { method: p.method, params: p.params ?? null, ctx: { siteId: ctx.siteId } },
          15_000,
        );
      }
      default:
        throw badRequest(`"${method}" isn't a bridge call the server answers`);
    }
  }

  async command(id: string, commandId: string, ctx: { siteId: string; role: Role }) {
    const rt = this.requireRuntime(id);
    const m = this.manifestOf(id);
    const cmd = m.contributes.commands.find((c) => c.id === commandId && c.handler);
    if (!cmd || !rt.proc) throw notFound('command', commandId);
    if (this.canChange(rt) && !hasRole(ctx.role, 'editor')) throw forbidden('This needs the editor role');
    const out = await this.callExt(rt, 'command', { commandId, ctx: { siteId: ctx.siteId } }, 30_000);
    return zCommandResult.parse(out) ?? {};
  }

  async overlay(id: string, overlayId: string, siteId: string, view: string): Promise<ExtensionHighlight> {
    const rt = this.requireRuntime(id);
    if (!this.manifestOf(id).contributes.mapOverlays.some((o) => o.id === overlayId) || !rt.proc)
      throw notFound('map overlay', overlayId);
    const snapshot = planSnapshot(this.d.db, siteId, currentBranch());
    const out = await this.callExt(rt, 'overlay', { overlayId, snapshot, view, graph: null }, 10_000);
    const parsed = zExtensionHighlight.safeParse(out ?? {});
    if (!parsed.success)
      throw new AppError(502, 'extension_output', `${rt.caller.name} returned an invalid overlay`);
    return parsed.data;
  }

  /** Integrations contributed by running extensions, as `ext:<extensionId>:<id>` kinds. */
  integrationKinds(): Array<{
    kind: string;
    extensionId: string;
    extensionName: string;
    label: string;
    description: string;
    requests: Array<{ id: string; label: string; hint: string; required: boolean }>;
  }> {
    const out = [];
    for (const [id, rt] of this.runtimes) {
      if (!rt.proc) continue;
      const m = this.manifestOf(id);
      for (const x of m.contributes.integrations)
        out.push({
          kind: `ext:${id}:${x.id}`,
          extensionId: id,
          extensionName: m.name,
          label: x.label,
          description: x.description,
          requests: x.requests,
        });
    }
    return out;
  }

  /** Run an extension's integration parser on pasted responses; the output is validated. */
  async parseIntegration(kind: string, bundle: Record<string, string>): Promise<IntegrationData> {
    const m = /^ext:([^:]+):([^:]+)$/.exec(kind);
    if (!m) throw badRequest(`Unknown integration kind "${kind}"`);
    const [, id, integrationId] = m as unknown as [string, string, string];
    const rt = this.runtimes.get(id);
    if (!rt?.proc || !this.manifestOf(id).contributes.integrations.some((x) => x.id === integrationId))
      throw badRequest(`The extension providing "${kind}" isn't enabled`);
    const out = await this.callExt(rt, 'integration', { integrationId, bundle }, 30_000);
    const parsed = zIntegrationData.safeParse(out ?? {});
    if (!parsed.success)
      throw new AppError(
        502,
        'extension_output',
        `${rt.caller.name} returned invalid integration data: ${parsed.error.issues[0]?.message ?? ''}`,
      );
    return parsed.data;
  }

  /** The file to serve at /ext/<id>/<rel>, or null. Only enabled extensions are served. */
  staticFile(id: string, rel: string): string | null {
    if (!this.runtimes.has(id)) return null;
    const row = this.row(id);
    if (!row?.path) return null;
    if (!FILE_RE.test(rel)) return null;
    const root = path.resolve(row.path);
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep)) return null;
    try {
      return fs.statSync(file).isFile() ? file : null;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ runtime

  private async activateSafe(id: string): Promise<void> {
    if (!this.d.config.extensionsEnabled || this.closed) return;
    try {
      await this.activate(id);
    } catch (e) {
      this.deactivate(id);
      const msg = (e as Error).message;
      this.log(id, 'error', `Could not start: ${msg}`);
      this.d.mainDb
        .update(s.extensions)
        .set({ enabled: false, lastError: `Could not start: ${msg}`.slice(0, 500), updatedAt: nowIso() })
        .where(eq(s.extensions.id, id))
        .run();
    }
  }

  private async activate(id: string): Promise<void> {
    this.deactivate(id);
    const row = this.requireRow(id);
    const { manifest, error } = this.loadManifest(row);
    if (!manifest) throw new Error(error ?? 'invalid manifest');
    const granted = new Set(
      (row.grantedPermissions as ExtensionPermission[]).filter((p) => manifest.permissions.includes(p)),
    );
    if (manifest.permissions.some((p) => !granted.has(p))) return; // needs approval
    if (compareSemver(APP_VERSION, manifest.minAppVersion) < 0) return;
    const token = crypto.randomBytes(24).toString('hex');
    const rt: Runtime = {
      id,
      caller: { id, name: manifest.name, manifest, granted, settings: this.settingsOf(row, manifest), token },
      proc: null,
      jobs: [],
      timeouts: [],
      events: [],
      eventsTimer: null,
    };
    if (manifest.backend) {
      rt.proc = this.spawn(rt, row.path!, manifest.backend);
      await rt.proc.start();
      await rt.proc.call('init', { settings: rt.caller.settings }, 10_000);
    }
    this.runtimes.set(id, rt);
    this.tokens.set(token, id);
    this.register(rt, manifest);
    this.bump(id);
    this.log(id, 'info', `Started ${manifest.name} ${manifest.version}`);
  }

  private spawn(rt: Runtime, dir: string, backend: string): ExtensionProcess {
    const proc: ExtensionProcess = new ExtensionProcess(dir, backend, {
      onHostCall: (method, args) => this.host.call(rt.caller, method, args),
      onLog: (level, message) => this.log(rt.id, level, message),
      onExit: (reason) => {
        if (this.runtimes.get(rt.id) === rt && rt.proc === proc)
          void this.fail(rt.id, `The backend stopped unexpectedly (${reason})`);
      },
    });
    return proc;
  }

  private deactivate(id: string): void {
    const rt = this.runtimes.get(id);
    serverRegistries.lintRules.unregisterSource(id);
    serverRegistries.exporters.unregisterSource(id);
    serverRegistries.eventHooks.unregisterSource(id);
    for (const k of [...this.lintCache.keys()]) if (k.startsWith(`${id}|`)) this.lintCache.delete(k);
    if (!rt) return;
    this.runtimes.delete(id);
    this.tokens.delete(rt.caller.token);
    for (const t of rt.jobs) clearInterval(t);
    if (rt.eventsTimer) clearTimeout(rt.eventsTimer);
    rt.proc?.stop();
    this.bump(id);
    if (rt.caller.manifest.contributes.lintRules.length && !this.closed) this.refreshLint();
  }

  /** Disable after a crash or repeated timeouts; the app keeps running. */
  private async fail(id: string, reason: string): Promise<void> {
    this.log(id, 'error', `${reason}. The extension was disabled.`);
    this.deactivate(id);
    try {
      this.d.mainDb
        .update(s.extensions)
        .set({ enabled: false, lastError: reason.slice(0, 500), updatedAt: nowIso() })
        .where(eq(s.extensions.id, id))
        .run();
    } catch {
      // Shutting down.
    }
    this.changed(id);
  }

  private async callExt<T = unknown>(
    rt: Runtime,
    method: string,
    args: unknown,
    timeoutMs?: number,
  ): Promise<T> {
    const proc = rt.proc;
    if (!proc) throw new Error(`${rt.caller.name} has no backend`);
    try {
      return await proc.call<T>(method, args, timeoutMs);
    } catch (e) {
      if (e instanceof CallTimeoutError && this.runtimes.get(rt.id) === rt && rt.proc === proc)
        await this.onTimeout(rt, e);
      if (e instanceof AppError) throw e;
      // The extension's own error, shown as its own (not as a server fault).
      throw new AppError(
        e instanceof CallTimeoutError ? 504 : 502,
        'extension_error',
        `${rt.caller.name}: ${(e as Error).message}`,
      );
    }
  }

  private async onTimeout(rt: Runtime, e: Error): Promise<void> {
    const now = Date.now();
    rt.timeouts = rt.timeouts.filter((t) => now - t < TIMEOUT_WINDOW_MS);
    rt.timeouts.push(now);
    this.log(rt.id, 'warn', e.message);
    if (rt.timeouts.length >= TIMEOUT_LIMIT) {
      await this.fail(rt.id, `It timed out ${TIMEOUT_LIMIT} times within 10 minutes`);
      return;
    }
    // Restart: a stuck backend shouldn't keep blocking later calls.
    const row = this.row(rt.id);
    const m = rt.caller.manifest;
    rt.proc?.stop();
    rt.proc = this.spawn(rt, row!.path!, m.backend!);
    try {
      await rt.proc.start();
      await rt.proc.call('init', { settings: rt.caller.settings }, 10_000);
      this.log(rt.id, 'info', 'Restarted the backend');
    } catch (err) {
      await this.fail(rt.id, `Could not restart: ${(err as Error).message}`);
    }
  }

  private canChange(rt: Runtime): boolean {
    return (['plan:write', 'catalog:write', 'alerts', 'network'] as const).some((p) =>
      rt.caller.granted.has(p),
    );
  }

  // ------------------------------------------------------------------ contributions

  private register(rt: Runtime, m: ExtensionManifest): void {
    const c = m.contributes;
    c.lintRules.forEach((rule, i) =>
      serverRegistries.lintRules.register({
        id: extContribId(rt.id, rule.id),
        source: rt.id,
        order: 1000 + i,
        title: rule.title,
        category: rule.category,
        description: rule.description ? `${rule.description} (from ${m.name})` : `From ${m.name}`,
        run: (ctx) => this.lintRun(rt, rule.id, ctx.db, ctx.siteId, ctx.snap),
      }),
    );
    c.exporters.forEach((ex, i) =>
      serverRegistries.exporters.register({
        id: extContribId(rt.id, ex.id),
        source: rt.id,
        order: 1000 + i,
        label: ex.label,
        description: ex.description ? `${ex.description} (from ${m.name})` : `From ${m.name}`,
        category: ex.category,
        options: ex.options,
        run: async ({ db, siteId, options }) => {
          const snapshot = toExtSnapshot(db, loadSnapshot(db, siteId), currentBranch());
          const out = await this.callExt(rt, 'export', { exporterId: ex.id, snapshot, options }, 15_000);
          const parsed = zFiles.safeParse(out);
          if (!parsed.success)
            throw new AppError(502, 'extension_output', `${m.name} returned invalid files`);
          return parsed.data as GeneratedFile[];
        },
      }),
    );
    if (c.eventHooks)
      serverRegistries.eventHooks.register({
        id: extContribId(rt.id, 'events'),
        source: rt.id,
        handle: (events) => this.queueEvents(rt, events),
      });
    for (const job of c.jobs) {
      const t = setInterval(() => {
        if (this.runtimes.get(rt.id) !== rt) return;
        this.callExt(rt, 'job', { jobId: job.id }, 60_000).catch((e: Error) =>
          this.log(rt.id, 'warn', `Job "${job.label}" failed: ${e.message}`),
        );
      }, job.everyMinutes * 60_000);
      t.unref();
      rt.jobs.push(t);
    }
    if (c.lintRules.length) this.refreshLint();
  }

  /** Change events on main, batched for a second, without the extension list's own events. */
  private queueEvents(rt: Runtime, events: LiveEvent[]): void {
    for (const e of events)
      if (e.type === 'entity' && !e.branch && e.entityType !== 'extension') rt.events.push(e);
    if (!rt.events.length || rt.eventsTimer) return;
    rt.eventsTimer = setTimeout(() => {
      rt.eventsTimer = null;
      const batch = rt.events.splice(0, 500);
      rt.events.length = 0;
      if (this.runtimes.get(rt.id) !== rt) return;
      this.callExt(rt, 'events', { events: batch }, 10_000).catch((e: Error) =>
        this.log(rt.id, 'warn', `onEvents failed: ${e.message}`),
      );
    }, 1000);
    rt.eventsTimer.unref();
  }

  /**
   * Lint rules run in the extension's process, so they're asynchronous while the engine is not.
   * The registered rule returns the findings for this exact plan if it has them (keyed by a hash of
   * the snapshot), else the last ones it had while it asks the extension; when the answer changes
   * the report, the engine refreshes and the counts update live.
   */
  private lintRun(
    rt: Runtime,
    ruleId: string,
    db: Db,
    siteId: string,
    snap: SiteSnapshot,
  ): LintFindingInput[] {
    const branch = currentBranch();
    if (branch.startsWith('@')) return []; // the past: not worth a run in the extension
    let ext = this.snapCache.get(snap);
    if (!ext) {
      const es = toExtSnapshot(db, snap, branch);
      ext = { snap: es, fp: crypto.createHash('sha1').update(JSON.stringify(es)).digest('hex') };
      this.snapCache.set(snap, ext);
    }
    const key = `${rt.id}|${branch}|${siteId}|${ruleId}`;
    const cached = this.lintCache.get(key);
    if (cached?.fp === ext.fp) return cached.findings;
    const running = `lint:${key}:${ext.fp}`;
    if (!this.busy.has(running)) {
      const fp = ext.fp;
      const snapshot = ext.snap;
      const p = (async () => {
        let findings: LintFindingInput[];
        try {
          const out = await this.callExt(rt, 'lint', { ruleId, snapshot }, 10_000);
          const parsed = zFindings.safeParse(out ?? []);
          findings = parsed.success
            ? parsed.data.map((f) => ({
                severity: f.severity,
                message: f.message,
                entity: f.entity ? { ...f.entity, label: f.entity.label } : null,
                related: f.related,
                fixHint: f.fixHint ?? undefined,
                keyParts: f.keyParts,
              }))
            : [
                {
                  severity: 'info',
                  message: `${rt.caller.name} returned invalid findings`,
                  keyParts: ['invalid'],
                },
              ];
        } catch (e) {
          if (this.runtimes.get(rt.id) !== rt) return;
          findings = [
            { severity: 'info', message: `Rule failed to run: ${(e as Error).message}`, keyParts: ['crash'] },
          ];
        }
        if (this.runtimes.get(rt.id) !== rt) return;
        const prev = this.lintCache.get(key);
        this.lintCache.set(key, { fp, findings });
        if (JSON.stringify(prev?.findings ?? []) !== JSON.stringify(findings)) {
          try {
            runWithDb({ db, branch, readOnly: false }, () => this.d.lint.refresh(siteId));
          } catch {
            // The database is closing.
          }
        }
      })().finally(() => {
        this.busy.delete(running);
        this.inflight.delete(p);
      });
      this.busy.set(running, p);
      this.inflight.add(p);
    }
    return cached?.findings ?? [];
  }

  private refreshLint(): void {
    try {
      this.d.lint.refreshAll();
    } catch {
      // The database is closing.
    }
  }

  // ------------------------------------------------------------------ dev folder & hot reload

  private watchDev(): void {
    const dir = this.d.config.devExtensionsDir;
    if (!dir || !fs.existsSync(dir)) return;
    try {
      this.watcher = fs.watch(dir, { recursive: true }, (_ev, file) => {
        if (!file) return;
        const top = String(file).split(path.sep)[0]!;
        const folder = path.join(dir, top);
        clearTimeout(this.reloadTimers.get(folder));
        this.reloadTimers.set(
          folder,
          setTimeout(() => {
            this.reloadTimers.delete(folder);
            void this.reloadFolder(folder);
          }, 300),
        );
      });
    } catch (e) {
      this.d.log(`[extensions] can't watch ${dir}: ${(e as Error).message}`);
    }
  }

  /** A file changed in a dev extension: reload it (manifest, backend, frames). */
  async reloadFolder(folder: string): Promise<void> {
    if (this.closed) return;
    this.scanAvailable();
    const row = this.rows().find(
      (r) => r.source === 'dev' && r.path && path.resolve(r.path) === path.resolve(folder),
    );
    if (!row) {
      bus.publish([extEvent('*')]);
      return;
    }
    await this.exclusive(row.id, async () => {
      this.loadManifest(row);
      if (row.enabled) await this.activateSafe(row.id);
      this.bump(row.id);
      this.log(row.id, 'info', 'Reloaded (a file changed)');
      this.changed(row.id);
    });
  }

  // ------------------------------------------------------------------ helpers

  private rows(): Row[] {
    return this.d.mainDb.select().from(s.extensions).all();
  }

  private row(id: string): Row | undefined {
    return this.d.mainDb.select().from(s.extensions).where(eq(s.extensions.id, id)).get();
  }

  private requireRow(id: string): Row {
    const r = this.row(id);
    if (!r) throw notFound('extension', id);
    return r;
  }

  private requireRuntime(id: string): Runtime {
    const rt = this.runtimes.get(id);
    if (!rt) throw new AppError(409, 'extension_disabled', 'That extension is not enabled');
    return rt;
  }

  private manifestOf(id: string): ExtensionManifest {
    const m = this.manifests.get(id)?.manifest;
    if (!m) throw notFound('extension', id);
    return m;
  }

  private settingsOf(row: Row, manifest: ExtensionManifest): SettingsValues {
    return validateSettings(
      manifest.settings,
      row.settings as Record<string, unknown>,
      credentialKeys(manifest),
    ).values;
  }

  /** Read the manifest from the extension's folder (the source of truth for in-place copies). */
  private loadManifest(row: Row): { manifest: ExtensionManifest | null; error: string | null } {
    let out: { manifest: ExtensionManifest | null; error: string | null };
    try {
      if (!row.path) throw new Error('Its folder is unknown');
      const raw = fs.readFileSync(path.join(row.path, 'manifest.json'), 'utf8');
      const m = parseManifest(raw);
      if (m.id !== row.id) throw new Error(`Its manifest now says id "${m.id}"`);
      checkFiles(m, (p) => fs.existsSync(path.join(row.path!, p)));
      out = { manifest: m, error: null };
    } catch (e) {
      out = {
        manifest: null,
        error: e instanceof AppError ? `${e.message}${detailText(e.details)}` : (e as Error).message,
      };
    }
    this.manifests.set(row.id, out);
    return out;
  }

  private scanAvailable(): void {
    const found = new Map<string, Available>();
    const scan = (root: string | null, source: 'bundled' | 'dev') => {
      if (!root || !fs.existsSync(root)) return;
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const dir = path.join(root, ent.name);
        const mf = path.join(dir, 'manifest.json');
        if (!fs.existsSync(mf)) continue;
        try {
          const m = parseManifest(fs.readFileSync(mf, 'utf8'));
          found.set(m.id, { dir, source, manifest: m, error: null });
        } catch (e) {
          found.set(`${source}:${ent.name}`, { dir, source, manifest: null, error: (e as Error).message });
        }
      }
    };
    scan(this.d.config.bundledExtensionsDir, 'bundled');
    scan(this.d.config.devExtensionsDir, 'dev'); // a dev copy wins over a bundled one
    this.available = found;
  }

  private exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.busy.get(`op:${id}`) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    this.busy.set(`op:${id}`, tail);
    void tail.then(() => {
      if (this.busy.get(`op:${id}`) === tail) this.busy.delete(`op:${id}`);
    });
    return next;
  }

  private log(id: string, level: ExtensionLogLine['level'], message: string): void {
    const list = this.logs.get(id) ?? [];
    list.push({ at: nowIso(), level, message: message.slice(0, 2000) });
    if (list.length > LOG_LINES) list.splice(0, list.length - LOG_LINES);
    this.logs.set(id, list);
    if (level === 'error') this.d.log(`[extension ${id}] ${message}`);
  }

  private revision(id: string): number {
    return this.revisions.get(id) ?? this.revisionSeed;
  }

  private bump(id: string): void {
    this.revisions.set(id, this.revision(id) + 1);
  }

  /** Tell open browsers the extension list changed (they re-read it and reload frames). */
  private changed(id: string): void {
    if (!this.closed) bus.publish([extEvent(id)]);
  }

  private audit(
    actor: Actor,
    id: string,
    op: 'create' | 'update' | 'delete',
    before: Row | undefined | null,
    after: Row | null,
    name: string,
  ): void {
    const strip = (r: Row | undefined | null) =>
      r ? { ...r, manifest: { id: r.id, version: r.version } } : null;
    mutate(this.d.mainDb, { actor }, (m) =>
      m.recordRaw({
        entityType: 'extension',
        entityId: id,
        op,
        siteId: null,
        before: strip(before),
        after: strip(after),
        label: `extension ${name}`,
      }),
    );
  }
}

function extEvent(id: string): LiveEvent {
  return { type: 'entity', entityType: 'extension', entityId: id, op: 'update', siteId: null };
}

function detailText(details: unknown): string {
  if (!Array.isArray(details) || !details.length) return '';
  return `: ${(details as Array<{ path: string; message: string }>).map((d) => `${d.path} ${d.message}`).join('; ')}`;
}

export function parseManifest(raw: string): ExtensionManifest {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    throw badRequest(`manifest.json isn't valid JSON: ${(e as Error).message}`);
  }
  const r = zExtensionManifest.safeParse(json);
  if (!r.success)
    throw badRequest(
      'manifest.json is invalid',
      r.error.issues.map((i) => ({ path: `/${i.path.join('/')}`, message: i.message })),
    );
  return r.data;
}

/** Every file the manifest names must be there. */
function checkFiles(m: ExtensionManifest, exists: (p: string) => boolean): void {
  const c = m.contributes;
  const need = [
    m.backend,
    ...c.pages.map((p) => p.entry),
    ...c.deviceTabs.map((p) => p.entry),
    ...c.widgets.map((p) => p.entry),
  ];
  const missing = [...new Set(need.filter((p): p is string => !!p && !exists(p)))];
  if (missing.length) throw badRequest(`Files named in manifest.json are missing: ${missing.join(', ')}`);
}

function dirSize(dir: string): number {
  let n = 0;
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (f.isFile()) n += fs.statSync(path.join(f.parentPath, f.name)).size;
  return n;
}

function countFiles(dir: string): number {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length;
}

/** rm -rf, but only inside the extensions data folder. */
function safeRemove(target: string, root: string): void {
  const t = path.resolve(target);
  if (t.startsWith(path.resolve(root) + path.sep)) fs.rmSync(t, { recursive: true, force: true });
}

/** The settings that name a credential's environment variable. */
function credentialKeys(m: ExtensionManifest): string[] {
  return m.credentials.map((c) => c.envSetting);
}
