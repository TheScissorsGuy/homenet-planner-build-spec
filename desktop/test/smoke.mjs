#!/usr/bin/env node
/**
 * Starts the packaged desktop app and checks it end to end:
 *
 *   node desktop/test/smoke.mjs <path to the app's executable>
 *
 * In throwaway user folders, so it never touches real data. Checks: the window shows HomeNet's
 * first-run page, the server answers and keeps its data where the portable app does, requests to
 * the internet are refused, a second start hands over to the running app, and quitting stops the
 * server. On Linux, run it under xvfb-run.
 */
import { _electron as electron } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exe = process.argv[2];
if (!exe || !fs.existsSync(exe)) {
  console.error('usage: node desktop/test/smoke.mjs <app executable>');
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-desktop-'));
const env = {
  ...process.env,
  HOME: tmp,
  USERPROFILE: tmp,
  APPDATA: path.join(tmp, 'Roaming'),
  LOCALAPPDATA: path.join(tmp, 'Local'),
  XDG_CONFIG_HOME: path.join(tmp, '.config'),
  XDG_DATA_HOME: path.join(tmp, '.local', 'share'),
  SEED_DEMO: 'false',
};
for (const d of [env.APPDATA, env.LOCALAPPDATA, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME])
  fs.mkdirSync(d, { recursive: true });
delete env.PORT;
delete env.DATA_DIR;
const dataDir =
  process.platform === 'win32'
    ? path.join(env.LOCALAPPDATA, 'HomeNet')
    : path.join(env.XDG_DATA_HOME, 'homenet');
// Chromium won't start as root without this (only in containers and CI).
const args = process.getuid?.() === 0 ? ['--no-sandbox'] : [];

let failed = false;
const check = (ok, what) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failed = true;
};
const health = async (origin) => {
  try {
    const res = await fetch(`${origin}/api/v1/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok ? await res.json() : undefined;
  } catch {
    return undefined;
  }
};

const app = await electron.launch({ executablePath: exe, args, env, timeout: 60_000 });
try {
  const win = await app.firstWindow();
  await win.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: 90_000 });
  const origin = new URL(win.url()).origin;
  check(true, `window opened HomeNet at ${origin}`);

  await win.getByText('Create the owner account').waitFor({ timeout: 30_000 });
  check(true, 'first-run page asks for the owner account');
  check((await win.title()).includes('HomeNet'), `window title is "${await win.title()}"`);

  const h = await health(origin);
  check(h?.ok === true, `server answers: ${JSON.stringify(h)}`);
  check(fs.existsSync(path.join(dataDir, 'homenet.db')), `data kept in ${dataDir}`);
  check(fs.existsSync(path.join(dataDir, 'homenet.env')), 'settings file created');

  const internet = await win.evaluate(() =>
    fetch('https://example.com/').then(
      () => 'reached',
      () => 'refused',
    ),
  );
  check(internet === 'refused', `a request to the internet was ${internet}`);

  // A second start finds this one (single-instance lock) and exits straight away.
  const code = await new Promise((resolve) => {
    const second = spawn(exe, args, { env, stdio: 'ignore' });
    const timer = setTimeout(() => {
      second.kill();
      resolve('still running after 20 s');
    }, 20_000);
    second.on('exit', (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  check(code === 0, `a second start handed over and exited (${code})`);

  // Quit as the tray menu does, then the server must be gone.
  const closed = app.waitForEvent('close', { timeout: 30_000 });
  await app.evaluate(({ app: a }) => a.quit());
  await closed;
  let up = true;
  for (let i = 0; i < 20 && up; i++) {
    up = (await health(origin)) !== undefined;
    if (up) await new Promise((r) => setTimeout(r, 500));
  }
  check(!up, 'quitting stopped the server');
} catch (err) {
  check(false, err instanceof Error ? err.message : String(err));
  await app.close().catch(() => undefined);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(failed ? 1 : 0);
