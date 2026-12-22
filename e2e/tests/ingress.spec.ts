/**
 * The Home Assistant add-on's sidebar panel. A stand-in for the Supervisor's ingress proxy serves
 * the second test server (which trusts 127.0.0.1 as its proxy) under /api/hassio_ingress/<token>/,
 * adding the headers the Supervisor adds: X-Ingress-Path and the signed-in HA user.
 */
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';

const TARGET = Number(process.env.E2E_PORT ?? 18090) + 1;
const PREFIX = '/api/hassio_ingress/e2eToken_123';
const HA_USER = {
  'x-ingress-path': PREFIX,
  'x-remote-user-id': '0123456789abcdef0123456789abcdef',
  'x-remote-user-name': 'robin',
  'x-remote-user-display-name': 'Robin',
};

/** Forward `PREFIX/…` to the server as `/…`, like the Supervisor; everything else is Home Assistant's 404. */
function startIngress(): Promise<{ origin: string; close: () => void }> {
  const strip = (url: string) => (url.startsWith(`${PREFIX}/`) ? url.slice(PREFIX.length) : null);
  const server = http.createServer((req, res) => {
    const path = strip(req.url ?? '');
    if (!path) return void res.writeHead(404).end('Home Assistant: not found');
    const up = http.request(
      {
        host: '127.0.0.1',
        port: TARGET,
        method: req.method,
        path,
        headers: { ...req.headers, host: `127.0.0.1:${TARGET}`, ...HA_USER },
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  server.on('upgrade', (req, socket, head) => {
    const path = strip(req.url ?? '');
    if (!path) return void socket.destroy();
    const up = net.connect(TARGET, '127.0.0.1', () => {
      const headers = { ...req.headers, host: `127.0.0.1:${TARGET}`, ...HA_USER };
      up.write(
        `${req.method} ${path} HTTP/1.1\r\n${Object.entries(headers)
          .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
          .join('\r\n')}\r\n\r\n`,
      );
      up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () => server.close(),
      }),
    ),
  );
}

test('home assistant sidebar: served under the ingress path, signed in as the HA user', async ({ page }) => {
  test.setTimeout(60_000);
  const ingress = await startIngress();
  try {
    // Every request the page makes must stay under the ingress path (anything else is Home Assistant's).
    const outside: string[] = [];
    page.on('request', (req) => {
      const u = new URL(req.url());
      if (u.protocol.startsWith('data') || u.protocol.startsWith('blob')) return;
      if (`${u.protocol === 'ws:' ? 'http:' : u.protocol}//${u.host}` !== ingress.origin)
        outside.push(req.url());
      else if (!u.pathname.startsWith(`${PREFIX}/`)) outside.push(req.url());
    });
    const consoleErrors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

    // No HomeNet login: Home Assistant signed Robin in, as an owner by default.
    const live = page.waitForEvent('websocket', (w) => w.url().endsWith(`${PREFIX}/ws`));
    await page.goto(`${ingress.origin}${PREFIX}/`);
    await expect(page).toHaveURL(new RegExp(`${PREFIX}/overview`));
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(page.getByRole('menu')).toContainText('Robin · owner');
    await expect(page.getByRole('menuitem', { name: 'Signed in by Home Assistant' })).toBeVisible();
    await page.keyboard.press('Escape');
    // Live updates connect through the proxy too, and stay connected.
    const ws = await live;
    await page.waitForTimeout(1_000);
    expect(ws.isClosed()).toBe(false);

    // In-app navigation and deep links keep the prefix.
    await page.getByRole('link', { name: 'Inventory' }).first().click();
    await expect(page).toHaveURL(new RegExp(`${PREFIX}/inventory`));
    await page.goto(`${ingress.origin}${PREFIX}/inventory/devices`);
    await page.getByRole('link', { name: 'fw-01', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${PREFIX}/inventory/devices/`));
    await expect(page.getByRole('heading', { name: /fw-01/ })).toBeVisible();

    // A change goes through (the Origin is Home Assistant's; the app's own header is what's checked).
    await page.goto(`${ingress.origin}${PREFIX}/network/wifi?tab=survey`);
    await page.getByTestId('survey-fit').getByRole('button', { name: 'Apply to predictions' }).click();
    await expect(page.getByTestId('survey-calibration')).toContainText(/Calibrated from \d+ readings/);

    // The audit log names the Home Assistant user.
    await page.goto(`${ingress.origin}${PREFIX}/settings/audit`);
    await expect(page.getByRole('main')).toContainText('Robin');

    expect(outside, 'requests outside the ingress path').toEqual([]);
    expect(consoleErrors, 'console errors').toEqual([]);
  } finally {
    ingress.close();
  }
});
