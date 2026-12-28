#!/usr/bin/env node
/**
 * Starts the packaged desktop app and checks it end to end:
 *
 *   node desktop/test/smoke.mjs <path to the app's executable>
 *
 * In throwaway user folders, so it never touches real data. Checks: the window shows HomeNet's
 * first-run page, the server answers and keeps its data where the portable app does, requests to
 * the internet are refused, a second start hands over to the running app, and `--quit` stops it and
 * its server. On Linux, run it under xvfb-run.
 *
 * The app is started as a person would start it, and the test looks at its window through
 * Chromium's remote-debugging port. (Playwright's Electron launcher attaches Node's debugger to the
 * main process, which crashes Electron on Windows.)
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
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
  LOCALAPPDATA: path.join(tmp, 'Local'),
  XDG_CONFIG_HOME: path.join(tmp, '.config'),
  XDG_DATA_HOME: path.join(tmp, '.local', 'share'),
  SEED_DEMO: 'false',
};
for (const d of [env.LOCALAPPDATA, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME])
  fs.mkdirSync(d, { recursive: true });
delete env.PORT;
delete env.DATA_DIR;
// The server finds its data folder from LOCALAPPDATA (Windows) or XDG_DATA_HOME (Linux).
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const health = async (origin) => {
  try {
    const res = await fetch(`${origin}/api/v1/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok ? await res.json() : undefined;
  } catch {
    return undefined;
  }
};
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
/** Run the app with extra arguments and wait for it to exit (a second start, or --quit). */
const runOnce = (extra) =>
  new Promise((resolve) => {
    const p = spawn(exe, [...args, ...extra], { env, stdio: 'ignore' });
    const timer = setTimeout(() => {
      p.kill();
      resolve('still running after 20 s');
    }, 20_000);
    p.on('exit', (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });

const debugPort = await freePort();
const app = spawn(exe, [...args, `--remote-debugging-port=${debugPort}`], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
app.stdout.on('data', (d) => (output += d));
app.stderr.on('data', (d) => (output += d));
const appExit = new Promise((resolve) => app.on('exit', (code) => resolve(code)));

let browser;
try {
  for (let i = 0; i < 60 && !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`).catch(() => undefined);
    if (!browser) await sleep(1000);
  }
  if (!browser) throw new Error('The app never opened its debugging port');

  let page;
  for (let i = 0; i < 90 && !page; i++) {
    page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()));
    if (!page) await sleep(1000);
  }
  if (!page) throw new Error('The window never showed HomeNet');
  const origin = new URL(page.url()).origin;
  check(true, `window opened HomeNet at ${origin}`);

  await page.getByText('Create the owner account').waitFor({ timeout: 30_000 });
  check(true, 'first-run page asks for the owner account');
  check((await page.title()).includes('HomeNet'), `window title is "${await page.title()}"`);

  const h = await health(origin);
  check(h?.ok === true, `server answers: ${JSON.stringify(h)}`);
  check(fs.existsSync(path.join(dataDir, 'homenet.db')), `data kept in ${dataDir}`);
  check(fs.existsSync(path.join(dataDir, 'homenet.env')), 'settings file created');

  const internet = await page.evaluate(() =>
    fetch('https://example.com/').then(
      () => 'reached',
      () => 'refused',
    ),
  );
  check(internet === 'refused', `a request to the internet was ${internet}`);

  await browser.close().catch(() => undefined);
  browser = undefined;

  // A second start finds this one (single-instance lock) and exits straight away.
  const second = await runOnce([]);
  check(second === 0, `a second start handed over and exited (${second})`);

  // --quit asks the running copy to quit, which stops the server cleanly.
  const quit = await runOnce(['--quit']);
  check(quit === 0, `--quit exited (${quit})`);
  const code = await Promise.race([appExit, sleep(30_000).then(() => 'still running after 30 s')]);
  check(code === 0, `the app quit (${code})`);
  let up = true;
  for (let i = 0; i < 20 && up; i++) {
    up = (await health(origin)) !== undefined;
    if (up) await sleep(500);
  }
  check(!up, 'quitting stopped the server');
} catch (err) {
  check(false, err instanceof Error ? err.message : String(err));
  console.log(`--- app output\n${output.slice(-4000)}`);
} finally {
  await browser?.close().catch(() => undefined);
  if (app.exitCode === null) app.kill();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(failed ? 1 : 0);
