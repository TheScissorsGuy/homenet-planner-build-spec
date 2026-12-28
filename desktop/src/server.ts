/**
 * Runs the HomeNet server as a child process: the bundled Node.js running the portable launcher,
 * exactly as HomeNet.cmd does. The server stays on plain Node.js (not Electron's), so its native
 * modules are the same tested binaries as the portable zip. The launcher picks the data folder, port
 * and settings, and tells us over IPC when it's ready.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

export interface ServerInfo {
  url: string;
  lanUrls: string[];
  /** Unknown when we joined a copy that was already running (the portable app, say). */
  dataDir?: string;
  envFile?: string;
  /** Started outside this app: quitting the app leaves it running. */
  external: boolean;
}

type LauncherMessage =
  | { type: 'ready'; url: string; lanUrls: string[]; dataDir: string; envFile: string }
  | { type: 'already-running'; url: string }
  | { type: 'error'; message: string };

const LOG_TAIL = 40;
const STOP_TIMEOUT_MS = 10_000;

export class ServerError extends Error {
  constructor(
    message: string,
    readonly log: string,
  ) {
    super(message);
  }
}

/** Emits `exit` (code) when a server that was up stops without being asked to (a crash). */
export class HomeNetServer extends EventEmitter {
  private child: ChildProcess | undefined;
  private stopping = false;
  private up = false;
  private tail: string[] = [];

  constructor(
    private readonly bundleDir: string,
    readonly logFile: string,
  ) {
    super();
  }

  get running(): boolean {
    return this.child !== undefined;
  }

  /** The last lines the server printed, for the error page. */
  get recentLog(): string {
    return this.tail.join('\n');
  }

  start(): Promise<ServerInfo> {
    if (this.child) return Promise.reject(new Error('HomeNet is already starting'));
    const node = path.join(this.bundleDir, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
    const entry = path.join(this.bundleDir, 'app', 'server', 'dist', 'portable.js');
    for (const f of [node, entry])
      if (!fs.existsSync(f)) return Promise.reject(new ServerError(`Missing ${f}`, ''));

    fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
    const log = fs.createWriteStream(this.logFile, { flags: 'w' });
    this.tail = [];
    this.stopping = false;
    this.up = false;
    const env: NodeJS.ProcessEnv = { ...process.env, HOMENET_NO_BROWSER: '1' };
    delete env.ELECTRON_RUN_AS_NODE;

    const child = spawn(node, [entry], {
      cwd: this.bundleDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    this.child = child;
    const capture = (chunk: Buffer) => {
      log.write(chunk);
      for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line.trim()) this.tail.push(line);
      if (this.tail.length > LOG_TAIL) this.tail.splice(0, this.tail.length - LOG_TAIL);
    };
    child.stdout?.on('data', capture);
    child.stderr?.on('data', capture);

    return new Promise<ServerInfo>((resolve, reject) => {
      let settled = false;
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };
      child.on('message', (raw: unknown) => {
        const m = raw as LauncherMessage;
        if (m?.type === 'ready')
          settle(() => {
            this.up = true;
            resolve({
              url: m.url,
              lanUrls: m.lanUrls,
              dataDir: m.dataDir,
              envFile: m.envFile,
              external: false,
            });
          });
        else if (m?.type === 'already-running')
          // The launcher exits straight after; that exit is expected.
          settle(() => {
            this.stopping = true;
            resolve({ url: m.url, lanUrls: [], external: true });
          });
        else if (m?.type === 'error') settle(() => reject(new ServerError(m.message, this.recentLog)));
      });
      child.on('error', (err) => settle(() => reject(new ServerError(err.message, this.recentLog))));
      child.on('exit', (code) => {
        log.end();
        this.child = undefined;
        settle(() =>
          reject(new ServerError(`HomeNet stopped while starting (exit code ${code})`, this.recentLog)),
        );
        // A failed start is reported by start()'s rejection, with the launcher's reason.
        if (this.up && !this.stopping) this.emit('exit', code);
      });
    });
  }

  /** Ask the server to shut down cleanly (it closes the database), and kill it if it doesn't. */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    const exited = new Promise<void>((r) => child.once('exit', () => r()));
    if (child.connected) child.send({ type: 'shutdown' });
    else child.kill();
    const timer = setTimeout(() => child.kill(), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(timer);
  }
}
