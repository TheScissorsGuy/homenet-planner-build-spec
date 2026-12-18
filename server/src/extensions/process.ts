/**
 * One extension backend in its own Node process. The process runs under the permission model
 * (read access to its own folder and the bootstrap only) with a small heap; calls into it time out,
 * and an unexpected exit is reported so the manager can disable the extension. The host answers the
 * extension's own calls (plan, storage, fetch …) through `onHostCall`.
 */
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CALL_TIMEOUT_MS = 5_000;

/** The sandbox bootstrap: next to this file in the source tree, next to the bundle in dist/. */
export function bootstrapPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const p of [path.join(here, 'bootstrap.mjs'), path.join(here, 'extensions', 'bootstrap.mjs')]) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Extension bootstrap (bootstrap.mjs) not found next to the server');
}

type Msg =
  | { t: 'ready' }
  | { t: 'log'; level: 'info' | 'warn' | 'error'; message: string }
  | { t: 'result'; id: number; ok: boolean; value?: unknown; error?: string }
  | { t: 'call'; id: number; method: string; args: unknown };

export interface ProcessHooks {
  onHostCall: (method: string, args: unknown) => Promise<unknown>;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
  /** The process ended without being stopped (a crash, an out-of-memory, process.exit). */
  onExit: (reason: string) => void;
}

export class CallTimeoutError extends Error {}

export class ExtensionProcess {
  private child: ChildProcess | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private stopping = false;
  private ready: Promise<void> | null = null;

  constructor(
    private readonly dir: string,
    private readonly backend: string,
    private readonly hooks: ProcessHooks,
    private readonly opts: { heapMb?: number } = {},
  ) {}

  get running(): boolean {
    return !!this.child && this.child.exitCode === null && !this.stopping;
  }

  start(): Promise<void> {
    if (this.ready) return this.ready;
    const boot = bootstrapPath();
    const dir = path.resolve(this.dir);
    const child = fork(boot, [dir, this.backend], {
      execArgv: [
        '--permission',
        `--allow-fs-read=${boot}`,
        `--allow-fs-read=${dir}${path.sep}`,
        `--max-old-space-size=${this.opts.heapMb ?? 96}`,
      ],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { NODE_ENV: process.env.NODE_ENV ?? 'production' },
      serialization: 'advanced',
    });
    this.child = child;
    const lines = (level: 'info' | 'error') => (chunk: Buffer) => {
      for (const l of chunk.toString().split('\n')) if (l.trim()) this.hooks.onLog(level, l.slice(0, 2000));
    };
    child.stdout?.on('data', lines('info'));
    child.stderr?.on('data', lines('error'));
    this.ready = new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('The extension process did not start in time')), 10_000);
      child.once('message', (m: Msg) => {
        clearTimeout(t);
        if (m?.t === 'ready') resolve();
        else reject(new Error('The extension process sent an unexpected first message'));
      });
      child.once('exit', (code) => {
        clearTimeout(t);
        reject(new Error(`The extension process exited while starting (code ${code})`));
      });
    });
    child.on('message', (m: Msg) => void this.onMessage(m));
    child.on('exit', (code, signal) => {
      const reason = signal ? `stopped by ${signal}` : `exited with code ${code}`;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`The extension process ${reason}`));
      }
      this.pending.clear();
      if (!this.stopping)
        this.hooks.onExit(code === 134 || code === 9 ? `${reason} (out of memory?)` : reason);
    });
    return this.ready;
  }

  /** Call into the extension. Rejects on a thrown error, a timeout or the process ending. */
  async call<T = unknown>(method: string, args: unknown, timeoutMs = DEFAULT_CALL_TIMEOUT_MS): Promise<T> {
    await this.start();
    const child = this.child;
    if (!child || this.stopping) throw new Error('The extension is not running');
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new CallTimeoutError(`The extension took longer than ${timeoutMs / 1000}s to answer "${method}"`),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      child.send({ t: 'call', id, method, args });
    });
  }

  stop(): void {
    this.stopping = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('The extension was stopped'));
    }
    this.pending.clear();
    if (this.child && this.child.exitCode === null) this.child.kill('SIGKILL');
    this.child = null;
  }

  private async onMessage(m: Msg): Promise<void> {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'log') this.hooks.onLog(m.level, String(m.message));
    else if (m.t === 'result') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.value);
      else p.reject(new Error(m.error ?? 'The extension failed'));
    } else if (m.t === 'call') {
      let reply: Msg;
      try {
        reply = {
          t: 'result',
          id: m.id,
          ok: true,
          value: (await this.hooks.onHostCall(m.method, m.args)) ?? null,
        };
      } catch (e) {
        reply = { t: 'result', id: m.id, ok: false, error: (e as Error).message };
      }
      if (this.child && this.child.connected) this.child.send(reply);
    }
  }
}
