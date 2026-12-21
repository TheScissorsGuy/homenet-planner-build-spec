/**
 * App backups (§14, Phase 17): the whole database and the uploads folder, on a schedule or on
 * request, into a folder (mount a NAS share there), with retention and a restore test.
 *
 * A backup is one ZIP: `homenet.db` (an online SQLite backup, consistent while the app runs),
 * `uploads/…`, and `manifest.json` (app version, time, rows per table). The restore test unzips it
 * into a scratch folder (which checks every file's CRC), runs `PRAGMA integrity_check`, applies the
 * migrations to the copy as a real restore would, and compares rows per table with the manifest.
 * It never touches the live database. Restoring for real is a stop/replace/start, see README.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { desc, eq, inArray } from 'drizzle-orm';
import {
  backupDue,
  backupsToPrune,
  nowIso,
  uuidv7,
  zAppBackupSettings,
  type AppBackupSettings,
  type AppBackupView,
  type RestoreTestResult,
} from '@homenet/shared';
import type { Config } from '../config.js';
import { openDb, type Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { getSetting, putSetting, APP_VERSION } from '../modules/misc.js';
import { unzip, zip } from './zip.js';
import { ENCRYPTED_SUFFIX, decryptBackup, encryptBackup, isEncryptedBackup } from './backup-crypto.js';
import { badRequest, conflict, notFound } from './errors.js';

type Row = typeof s.appBackups.$inferSelect;

const MAX_ARCHIVE = 2 * 1024 * 1024 * 1024; // the ZIP writer uses 32-bit offsets

/** Tables a restore test compares (SQLite's and Drizzle's own bookkeeping left out). */
function userTables(sqlite: Database.Database): string[] {
  return (
    sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' AND name NOT LIKE '%_fts%' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((r) => r.name);
}

function rowCounts(sqlite: Database.Database): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of userTables(sqlite))
    out[t] = (
      sqlite.prepare(`SELECT count(*) AS n FROM "${t.replace(/"/g, '""')}"`).get() as { n: number }
    ).n;
  return out;
}

function walk(dir: string, base = dir): Array<{ rel: string; abs: string }> {
  if (!fs.existsSync(dir)) return [];
  const out: Array<{ rel: string; abs: string }> = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(abs, base));
    else if (e.isFile()) out.push({ rel: path.relative(base, abs).split(path.sep).join('/'), abs });
  }
  return out;
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');

export class AppBackupService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private onFinish: ((b: AppBackupView) => void) | null = null;

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly log: (m: string) => void = () => {},
  ) {}

  settings(): AppBackupSettings {
    return zAppBackupSettings.parse(getSetting(this.db, 'global', 'app-backup') ?? {});
  }

  putSettings(patch: Partial<AppBackupSettings>): AppBackupSettings {
    const next = zAppBackupSettings.parse({ ...this.settings(), ...patch });
    if (next.dir && !path.isAbsolute(next.dir))
      throw badRequest('The backup folder must be an absolute path');
    if (next.encrypt && !this.config.backupPassphrase)
      throw badRequest('Set BACKUP_PASSPHRASE in the compose file and restart before turning encryption on');
    putSetting(this.db, 'global', 'app-backup', next);
    return next;
  }

  dir(settings = this.settings()): string {
    return settings.dir || path.join(this.config.dataDir, 'backups');
  }

  /** Called when a backup finishes (webhooks announce it). */
  onFinished(fn: (b: AppBackupView) => void): void {
    this.onFinish = fn;
  }

  start(everyMs = 5 * 60_000): void {
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Run a scheduled backup if one is due. */
  async tick(now = new Date()): Promise<AppBackupView | null> {
    const st = this.settings();
    const last = this.db
      .select()
      .from(s.appBackups)
      .where(eq(s.appBackups.trigger, 'scheduled'))
      .orderBy(desc(s.appBackups.startedAt))
      .get();
    if (!backupDue(st, last?.startedAt ?? null, now) || this.running) return null;
    const b = await this.run('scheduled');
    if (b.status === 'ok' && st.testAfterBackup) return this.test(b.id);
    return b;
  }

  view(r: Row): AppBackupView {
    return {
      id: r.id,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      status: r.status as AppBackupView['status'],
      trigger: r.trigger as AppBackupView['trigger'],
      file: r.file,
      bytes: r.bytes,
      error: r.error,
      test: (r.test as RestoreTestResult | null) ?? null,
      present: !!r.file && fs.existsSync(r.file),
      encrypted: !!r.file?.endsWith(ENCRYPTED_SUFFIX),
    };
  }

  list(): AppBackupView[] {
    return this.db
      .select()
      .from(s.appBackups)
      .orderBy(desc(s.appBackups.startedAt))
      .limit(100)
      .all()
      .map((r) => this.view(r));
  }

  row(id: string): Row {
    const r = this.db.select().from(s.appBackups).where(eq(s.appBackups.id, id)).get();
    if (!r) throw notFound('backup', id);
    return r;
  }

  /** Take a backup now. Resolves when the file is written (or the run failed). */
  async run(trigger: 'manual' | 'scheduled'): Promise<AppBackupView> {
    if (this.running) throw conflict('A backup is already running');
    this.running = true;
    const st = this.settings();
    const id = uuidv7();
    const started = new Date();
    this.db
      .insert(s.appBackups)
      .values({ id, startedAt: started.toISOString(), status: 'running', trigger })
      .run();
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-backup-'));
    try {
      const dir = this.dir(st);
      const passphrase = this.config.backupPassphrase;
      if (st.encrypt && !passphrase)
        throw new Error(
          'Encryption is on but BACKUP_PASSPHRASE isn’t set; set it in the compose file and restart',
        );
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);

      // Online backup: consistent even while requests keep writing.
      const dbCopy = path.join(scratch, 'homenet.db');
      await this.db.$client.backup(dbCopy);
      // Count from the copy, so the counts describe exactly what's in the archive.
      const copy = new Database(dbCopy, { readonly: true });
      let counts: Record<string, number>;
      try {
        counts = rowCounts(copy);
      } finally {
        copy.close();
      }

      const files: Array<{ name: string; data: Uint8Array | string }> = [
        { name: 'homenet.db', data: fs.readFileSync(dbCopy) },
      ];
      let uploads = 0;
      if (st.includeUploads)
        for (const f of walk(this.config.uploadsDir)) {
          files.push({ name: `uploads/${f.rel}`, data: fs.readFileSync(f.abs) });
          uploads++;
        }
      files.push({
        name: 'manifest.json',
        data: JSON.stringify(
          {
            format: 'homenet-app-backup',
            version: 1,
            app: APP_VERSION,
            at: started.toISOString(),
            counts,
            uploads,
          },
          null,
          2,
        ),
      });
      const size = files.reduce(
        (n, f) => n + (typeof f.data === 'string' ? f.data.length : f.data.byteLength),
        0,
      );
      if (size > MAX_ARCHIVE)
        throw new Error('The database and uploads are over 2 GB; back up the data volume instead');

      const base = path.join(dir, `homenet-${stamp(started)}-${id.slice(-6)}.zip`);
      const file = st.encrypt ? base + ENCRYPTED_SUFFIX : base;
      const tmp = `${file}.part`;
      const archive = zip(files, started);
      fs.writeFileSync(tmp, st.encrypt ? encryptBackup(archive, passphrase!) : archive, { mode: 0o600 });
      fs.renameSync(tmp, file);
      const bytes = fs.statSync(file).size;
      this.db
        .update(s.appBackups)
        .set({ status: 'ok', finishedAt: nowIso(), file, bytes, counts })
        .where(eq(s.appBackups.id, id))
        .run();
      this.prune(st.keep);
    } catch (e) {
      const msg = (e as Error).message;
      this.log(`[app backup] ${msg}`);
      this.db
        .update(s.appBackups)
        .set({ status: 'failed', finishedAt: nowIso(), error: msg })
        .where(eq(s.appBackups.id, id))
        .run();
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
      this.running = false;
    }
    const out = this.view(this.row(id));
    this.onFinish?.(out);
    return out;
  }

  /** Delete old backups (files and rows) beyond the newest `keep` good ones. */
  prune(keep: number): string[] {
    const all = this.db.select().from(s.appBackups).all();
    const ids = backupsToPrune(all, keep);
    if (!ids.length) return [];
    for (const r of all.filter((x) => ids.includes(x.id)))
      if (r.file)
        try {
          fs.rmSync(r.file, { force: true });
        } catch (e) {
          this.log(`[app backup] could not delete ${r.file}: ${(e as Error).message}`);
        }
    this.db.delete(s.appBackups).where(inArray(s.appBackups.id, ids)).run();
    return ids;
  }

  /** Restore-test one backup in a scratch folder and record the result on it. */
  async test(id: string): Promise<AppBackupView> {
    const r = this.row(id);
    if (r.status !== 'ok' || !r.file) throw badRequest('Only a finished backup can be tested');
    const t0 = Date.now();
    const problems: string[] = [];
    const tables: RestoreTestResult['tables'] = [];
    let integrity = 'not run';
    let migrationsOk = false;
    let uploads: RestoreTestResult['uploads'] = null;
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-restore-'));
    try {
      if (!fs.existsSync(r.file)) throw new Error(`The file is gone: ${r.file}`);
      let archive: Buffer = fs.readFileSync(r.file);
      if (isEncryptedBackup(archive)) {
        if (!this.config.backupPassphrase)
          throw new Error('The backup is encrypted and BACKUP_PASSPHRASE isn’t set');
        archive = decryptBackup(archive, this.config.backupPassphrase);
      }
      const entries = unzip(archive, {
        maxFiles: 1_000_000,
        maxFileBytes: MAX_ARCHIVE,
        maxTotalBytes: MAX_ARCHIVE,
      });
      const dbEntry = entries.find((e) => e.name === 'homenet.db');
      if (!dbEntry) throw new Error('No homenet.db in the archive');
      const manifest = entries.find((e) => e.name === 'manifest.json');
      const expected =
        (manifest
          ? (JSON.parse(manifest.data.toString('utf8')) as { counts?: Record<string, number> }).counts
          : null) ??
        r.counts ??
        {};
      const up = entries.filter((e) => e.name.startsWith('uploads/'));
      uploads = { files: up.length, ok: true };
      for (const e of up) {
        // Unzipping checked each CRC; also refuse paths that would escape the folder on restore.
        if (e.name.includes('..') || path.isAbsolute(e.name.slice(8))) {
          uploads.ok = false;
          problems.push(`Unsafe path in uploads: ${e.name}`);
        }
      }

      const file = path.join(scratch, 'homenet.db');
      fs.writeFileSync(file, dbEntry.data);
      const raw = new Database(file);
      try {
        integrity = String((raw.pragma('integrity_check', { simple: true }) as string) ?? 'unknown');
        if (integrity !== 'ok') problems.push(`Integrity check: ${integrity}`);
        const got = rowCounts(raw);
        for (const [table, want] of Object.entries(expected)) {
          const have = got[table] ?? -1;
          tables.push({ table, backup: have, expected: want });
          if (have !== want)
            problems.push(`${table}: ${have < 0 ? 'missing' : `${have} rows, expected ${want}`}`);
        }
      } finally {
        raw.close();
      }
      // Apply this version's migrations to the copy, as starting the app on it would.
      try {
        const migrated = openDb(file, this.config.migrationsDir);
        migrated.$client.close();
        migrationsOk = true;
      } catch (e) {
        problems.push(`Migrations: ${(e as Error).message}`);
      }
    } catch (e) {
      problems.push((e as Error).message);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
    const result: RestoreTestResult = {
      ok: problems.length === 0,
      at: nowIso(),
      durationMs: Date.now() - t0,
      integrity,
      migrationsOk,
      tables,
      uploads,
      problems,
    };
    this.db
      .update(s.appBackups)
      .set({ test: result as unknown as Record<string, unknown> })
      .where(eq(s.appBackups.id, id))
      .run();
    return this.view(this.row(id));
  }

  /** Delete one backup (file and record). */
  remove(id: string): void {
    const r = this.row(id);
    if (r.status === 'running') throw conflict('That backup is still running');
    if (r.file) fs.rmSync(r.file, { force: true });
    this.db.delete(s.appBackups).where(eq(s.appBackups.id, id)).run();
  }
}
