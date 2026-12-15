import { expect, test, type Page } from '@playwright/test';

const OWNER = { user: 'owner', pass: 'correct horse battery' };
const WORKSPACES = [
  'Overview',
  'Build',
  'Network',
  'Inventory',
  'Security',
  'Operations',
  'Docs',
  'Connect',
  'Settings',
];

/** Collects every request that leaves the app's own origin (the local-first guarantee). */
function trackForeignRequests(page: Page, origin: string): string[] {
  const foreign: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (url.startsWith('data:') || url.startsWith('blob:')) return;
    const u = new URL(url);
    if (
      `${u.protocol === 'ws:' ? 'http:' : u.protocol === 'wss:' ? 'https:' : u.protocol}//${u.host}` !==
      origin
    )
      foreign.push(url);
  });
  return foreign;
}

test.describe.configure({ mode: 'serial' });

test('phase 1 smoke: setup, navigate, search, device lifecycle, audit', async ({ page, baseURL }) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  // First run: the app sends us to owner setup.
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await page.locator('#setup-user').fill(OWNER.user);
  await page.locator('#setup-pass').fill(OWNER.pass);
  await page.locator('#setup-confirm').fill(OWNER.pass);
  await page.getByRole('button', { name: /create/i }).click();
  await expect(page).toHaveURL(/\/overview/);
  await expect(page.getByText('Devices').first()).toBeVisible();

  // Every workspace opens.
  const nav = page.getByRole('navigation', { name: 'Workspaces' });
  for (const ws of WORKSPACES) {
    await nav.getByRole('link', { name: ws, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${ws.toLowerCase()}(/|$)`));
    await expect(page.locator('main h1').first()).toBeVisible();
  }

  // Ctrl+K finds a seeded device.
  await page.keyboard.press('Control+k');
  const palette = page.getByPlaceholder(/Search devices, services/);
  await palette.fill('pihole');
  await expect(page.getByRole('option', { name: /pihole/i }).first()).toBeVisible();
  await page.keyboard.press('Escape');

  // Create → move → decommission a device.
  const name = `e2e-switch-${Date.now().toString(36)}`;
  await page.goto('/inventory/devices');
  await page.getByRole('button', { name: /Add device/ }).click();
  await page.getByRole('option', { name: 'Switch', exact: true }).click();
  await page.locator('#dev-name').fill(name);
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: /^Next/ }).click();
  await page.getByRole('button', { name: /Create device/ }).click();
  await expect(page).toHaveURL(/\/inventory\/devices\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name })).toBeVisible();

  await page.getByRole('button', { name: 'Move', exact: true }).click();
  await page.getByLabel('Destination room').selectOption({ index: 2 });
  await page.getByRole('button', { name: 'Move device' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /Decommission/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Decommission' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText('retired').first()).toBeVisible();

  // The audit log shows all three.
  await page.goto('/settings/audit');
  const rows = page.locator('main').getByText(name);
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(3);

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});
