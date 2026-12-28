/**
 * The portable app's entry (`HomeNet.cmd` on Windows, `homenet.sh` on Linux): HomeNet as a program
 * on a PC, with Node.js shipped next to it. It picks the data folder, reads optional settings from
 * `homenet.env` there, starts the server (or finds the copy already running) and opens the browser.
 * Closing the console window stops it. The helpers are exported for tests.
 *
 * The desktop app starts this file as a child process with an IPC channel. Then it also reports
 * what happened as a {@link LauncherMessage}, stops on a `{ type: 'shutdown' }` message, and stops
 * when the desktop app goes away (so a crash can't leave a server holding the port).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 8080;
/** Ports tried, in order, when 8080 is taken by something that isn't HomeNet. */
export const FALLBACK_PORTS = Array.from({ length: 19 }, (_, i) => DEFAULT_PORT + 1 + i);

export const ENV_FILE = 'homenet.env';

/** What the launcher tells a parent process (the desktop app) over IPC. */
export type LauncherMessage =
  | { type: 'ready'; url: string; lanUrls: string[]; dataDir: string; envFile: string }
  | { type: 'already-running'; url: string }
  | { type: 'error'; message: string };

function report(msg: LauncherMessage): void {
  process.send?.(msg);
}

/** With a parent on IPC: stop when it asks, or when it's gone. Before the server is up, just exit. */
function stopWithParent(): void {
  if (!process.send) return;
  const stop = () => {
    if (process.listenerCount('SIGTERM') > 0) process.emit('SIGTERM', 'SIGTERM');
    else process.exit(0);
  };
  process.on('message', (m: unknown) => {
    if (typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'shutdown') stop();
  });
  process.on('disconnect', stop);
}
const ENV_TEMPLATE = `# HomeNet Planner settings: one KEY=value per line; remove the # to use one.
# Every setting is in the README's Configuration table. Restart HomeNet after changing this file.

# The port HomeNet listens on (phones, agents and kiosks use it too).
# PORT=8080
# Only this PC can open HomeNet (no phones, agents or kiosks on your network).
# HOST=127.0.0.1
# Start with an empty plan instead of the demo house (only matters before the first start).
# SEED_DEMO=false
# Encrypts HomeNet's own scheduled backups. Keep a copy somewhere else.
# BACKUP_PASSPHRASE=
# Don't open the browser when HomeNet starts.
# HOMENET_NO_BROWSER=1
`;

/**
 * Where data lives. A `data` folder next to HomeNet.cmd makes it fully portable (a USB stick);
 * otherwise it's the user's own app-data folder, so replacing the program folder keeps the data.
 */
export function dataDirFor(opts: {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  programDir: string;
  exists?: (p: string) => boolean;
}): { dir: string; portable: boolean } {
  const exists = opts.exists ?? fs.existsSync;
  if (opts.env.DATA_DIR) return { dir: path.resolve(opts.env.DATA_DIR), portable: false };
  const beside = path.join(opts.programDir, 'data');
  if (exists(beside)) return { dir: beside, portable: true };
  const p = opts.platform === 'win32' ? path.win32 : path.posix;
  if (opts.platform === 'win32')
    return {
      dir: p.join(opts.env.LOCALAPPDATA ?? p.join(opts.home, 'AppData', 'Local'), 'HomeNet'),
      portable: false,
    };
  if (opts.platform === 'darwin')
    return { dir: p.join(opts.home, 'Library', 'Application Support', 'HomeNet'), portable: false };
  return {
    dir: p.join(opts.env.XDG_DATA_HOME || p.join(opts.home, '.local', 'share'), 'homenet'),
    portable: false,
  };
}

/** `KEY=value` lines; blank lines and `#` comments skipped, one pair of surrounding quotes removed. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, value] = m as unknown as [string, string, string];
    out[key] = /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value;
  }
  return out;
}

/** Whether a HomeNet health check answers on the port (any other answer, or none in time, is "no"). */
function isHomeNet(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/v1/health', timeout: 1500 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c.length + body.length > 4096 ? '' : c));
      res.on('end', () => {
        try {
          const j = JSON.parse(body) as { ok?: unknown; version?: unknown };
          resolve(res.statusCode === 200 && j.ok === true && typeof j.version === 'string');
        } catch {
          resolve(false);
        }
      });
      res.on('error', () => resolve(false));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

/** What's on a port: a HomeNet already running, nothing, or something else. */
export async function probePort(port: number, host: string): Promise<'homenet' | 'free' | 'busy'> {
  if (await isHomeNet(port)) return 'homenet';
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve('busy'));
    srv.listen(port, host, () => srv.close(() => resolve('free')));
  });
}

/** This PC's LAN addresses, for opening HomeNet from a phone. */
export function lanAddresses(ifaces = os.networkInterfaces()): string[] {
  return Object.values(ifaces)
    .flat()
    .filter((a): a is os.NetworkInterfaceInfo => !!a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
}

/** The command that opens a URL in the default browser. */
export function browserCommand(url: string, platform: NodeJS.Platform): [string, string[]] {
  // Node quotes an empty argument as "", which `start` takes as the window title.
  if (platform === 'win32') return ['cmd', ['/c', 'start', '', url]];
  if (platform === 'darwin') return ['open', [url]];
  return ['xdg-open', [url]];
}

function openBrowser(url: string): void {
  const [cmd, args] = browserCommand(url, process.platform);
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // No browser to open (a server without a desktop): the address is printed anyway.
  }
}

async function main(): Promise<void> {
  const dist = path.dirname(fileURLToPath(import.meta.url));
  // <program>/app/server/dist/portable.js
  const appDir = path.resolve(dist, '..', '..');
  const programDir = path.resolve(appDir, '..');
  const data = dataDirFor({ platform: process.platform, env: process.env, home: os.homedir(), programDir });
  fs.mkdirSync(data.dir, { recursive: true });

  const envPath = path.join(data.dir, ENV_FILE);
  if (!fs.existsSync(envPath)) fs.writeFileSync(envPath, ENV_TEMPLATE);
  const fileEnv = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
  // The real environment wins over the file, which wins over the defaults.
  const env: Record<string, string> = {
    NODE_ENV: 'production',
    LOG_LEVEL: 'warn',
    HOST: '0.0.0.0',
    STATIC_DIR: path.join(appDir, 'public'),
    ...fileEnv,
    ...(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<
      string,
      string
    >),
    DATA_DIR: data.dir,
  };

  const chosen = env.PORT !== undefined;
  let port = Number(env.PORT ?? DEFAULT_PORT);
  const state = await probePort(port, env.HOST!);
  const url = () => `http://localhost:${port}/`;
  const noBrowser = env.HOMENET_NO_BROWSER === '1' || process.argv.includes('--no-browser');
  if (state === 'homenet') {
    console.log(`HomeNet Planner is already running: ${url()}`);
    report({ type: 'already-running', url: url() });
    if (!noBrowser) openBrowser(url());
    return;
  }
  if (state === 'busy') {
    if (chosen) throw new Error(`Port ${port} is in use by another program. Change PORT in ${envPath}.`);
    let found: number | undefined;
    for (const p of FALLBACK_PORTS) {
      if ((await probePort(p, env.HOST!)) !== 'free') continue;
      found = p;
      break;
    }
    if (!found)
      throw new Error(
        `Ports ${DEFAULT_PORT}–${FALLBACK_PORTS.at(-1)} are all in use. Set PORT in ${envPath}.`,
      );
    console.log(`Port ${DEFAULT_PORT} is in use by another program, so HomeNet is using ${found}.`);
    port = found;
  }
  env.PORT = String(port);
  Object.assign(process.env, env);

  // Not bundled into this file: the server is its own entry next to it.
  await import(new URL('./index.js', import.meta.url).href);

  const lan = env.HOST === '127.0.0.1' || env.HOST === 'localhost' ? [] : lanAddresses();
  report({
    type: 'ready',
    url: url(),
    lanUrls: lan.map((a) => `http://${a}:${port}/`),
    dataDir: data.dir,
    envFile: envPath,
  });
  console.log(
    [
      '',
      `  HomeNet Planner is running: ${url()}`,
      ...lan.map((a) => `  On your network (phones, agents):  http://${a}:${port}/`),
      `  Data: ${data.dir}${data.portable ? ' (next to the program)' : ''}`,
      `  Settings: ${envPath}`,
      '',
      '  Leave this window open while you use HomeNet. Close it (or press Ctrl+C) to stop.',
      '',
    ].join('\n'),
  );
  if (!noBrowser) openBrowser(url());
}

if (path.basename(process.argv[1] ?? '') === 'portable.js') {
  stopWithParent();
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`\nHomeNet Planner could not start: ${message}\n`);
    report({ type: 'error', message });
    process.exit(1);
  });
}
