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

test('phase 2 network: IP plan, policy matrix, faceplate VLANs, issues', async ({ page, baseURL }) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('dialog', (d) => void d.accept(d.type() === 'prompt' ? 'checked by e2e' : undefined));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // The seeded plan has exactly three planted findings, shown on Overview → Issues.
  await page.goto('/overview/issues');
  const findings = page.getByTestId('lint-findings').locator(':scope > li');
  await expect(findings).toHaveCount(3);
  await expect(findings.filter({ hasText: 'tagged VLANs differ' })).toHaveCount(1);

  // IP Plan: pick the Servers subnet and assign its next free address.
  await page.goto('/network/ip-plan');
  await page.getByRole('button', { name: /10\.0\.30\.0\/24/ }).click();
  await expect(page.getByTestId('address-grid')).toBeVisible();
  await page.getByRole('button', { name: 'Assign IP' }).click();
  await page.getByRole('button', { name: 'Next free' }).click();
  await expect(page.getByTestId('ip-status')).toHaveText(/^Free, in 10\.0\.30\.0\/24/);
  const address = await page.locator('#ip-address').inputValue();
  await page.locator('#ip-device').selectOption({ label: 'nas-01' });
  await page.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('cell', { name: address, exact: true })).toBeVisible();
  // Typing the same address again is flagged before saving.
  await page.getByRole('button', { name: 'Assign IP' }).click();
  await page.locator('#ip-address').fill(address);
  await expect(page.getByTestId('ip-status')).toHaveText(/Already assigned to nas-01/);
  await page.keyboard.press('Escape');

  // Policy matrix: Guest → Servers becomes "limited" to DNS.
  await page.goto('/network/vlans?tab=matrix');
  await page.getByRole('button', { name: /^60 Guest → 30 Servers/ }).click();
  await page.locator('#cell-action').selectOption('limited');
  await page.locator('#cell-ports').fill('53/udp, 53/tcp');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByRole('button', { name: /^60 Guest → 30 Servers: limited 53\/udp 53\/tcp/ }),
  ).toBeVisible();

  // Faceplate: tag Guest on ap-upstairs' uplink, which fixes the planted trunk mismatch.
  await page.goto('/network/vlans?tab=ports');
  await page.getByRole('button', { name: 'ap-upstairs' }).click();
  await page.getByRole('listbox', { name: 'Ports' }).getByRole('option').first().click();
  await page.getByRole('button', { name: /Set VLAN/ }).click();
  await page.getByRole('checkbox', { name: /60\s*Guest/ }).check();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.goto('/overview/issues');
  await expect(findings).toHaveCount(2);
  await expect(findings.filter({ hasText: 'tagged VLANs differ' })).toHaveCount(0);
  // Suppress one; it drops off the list and shows under "suppressed".
  await findings.filter({ hasText: 'DHCP pool' }).getByRole('button', { name: 'Suppress' }).click();
  await expect(findings).toHaveCount(1);
  await page.getByLabel(/Show suppressed/).check();
  await expect(findings).toHaveCount(2);

  // The device Access tab explains the TV's scheduled internet.
  await page.goto('/inventory/devices');
  await page.getByRole('link', { name: 'living-tv' }).first().click();
  await page.getByRole('tab', { name: 'Access' }).click();
  await expect(page.getByTestId('access-internet')).toContainText('scheduled');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 3 map: views, filters, collapse, path overlay, export', async ({ page, baseURL }) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // Top-down: internet at the top, one container per VLAN with its details.
  await page.goto('/network/map');
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas.locator('[data-node="Internet"]')).toBeVisible();
  await expect(canvas.locator('[data-testid=map-group][data-node="Servers"]')).toContainText('10.0.30.0/24');
  await expect(canvas.locator('[data-node="pihole"]')).toBeVisible();

  // Collapsing a container hides its devices and says how many.
  await page.getByRole('button', { name: 'Collapse Servers' }).click();
  await expect(canvas.locator('[data-node="pihole"]')).toHaveCount(0);
  await expect(canvas.locator('[data-testid=map-group][data-node="Servers"]')).toContainText('3 hidden');
  await page.getByRole('button', { name: 'Expand Servers' }).click();
  await expect(canvas.locator('[data-node="pihole"]')).toBeVisible();

  // VLAN filter.
  const cameras = await page
    .getByLabel('Filter by VLAN')
    .locator('option', { hasText: 'Cameras' })
    .getAttribute('value');
  await page.getByLabel('Filter by VLAN').selectOption(cameras!);
  await expect(canvas.locator('[data-node="cam-porch"]')).toBeVisible();
  await expect(canvas.locator('[data-node="pihole"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear' }).click();

  // Path overlay: camera → internet through the PoE switch, core switch and firewall.
  await page.getByRole('button', { name: 'Path' }).click();
  const pick = async (label: string, text: string) =>
    page
      .getByLabel(label)
      .selectOption(
        (await page.getByLabel(label).locator('option', { hasText: text }).first().getAttribute('value'))!,
      );
  await pick('Path from', 'cam-driveway');
  await pick('Path to', 'Internet');
  const path = page.getByTestId('map-path');
  for (const hop of ['sw-poe', 'sw-core', 'fw-01', 'ISP modem']) await expect(path).toContainText(hop);

  // Mermaid export downloads a flowchart.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByRole('button', { name: 'Export' }).click();
      await page.getByRole('menuitem', { name: /Mermaid/ }).click();
    })(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.mmd$/);
  const text = await (await download.createReadStream()).toArray();
  expect(Buffer.concat(text).toString('utf8')).toMatch(/^flowchart TB/);

  // The IoT view shows the multi-hop Zigbee route and the hub on top.
  await page.getByRole('tab', { name: 'IoT mesh' }).click();
  await expect(canvas.locator('[data-node="sensor-front-door"]')).toContainText('battery 87%');
  await expect(canvas.locator('[data-node="plug-coffee"]')).toContainText('relays for others');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 4 build: catalog item with price, build, totals, compatibility fix, export', async ({
  page,
  baseURL,
}) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // Catalog: add a PoE camera with specs, then record a price for it.
  const part = `E2E doorbell ${Date.now().toString(36)}`;
  await page.goto('/build/catalog?cat=camera');
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#ci-name').fill(part);
  await page.locator('#spec-poeIn').selectOption('af');
  await page.locator('#spec-poeInW').fill('6');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // Saving reopens the item, now with its price history.
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: part })).toBeVisible();
  await page.locator('#pr-store').fill('Local shop');
  await page.locator('#pr-amount').fill('129');
  await page.getByRole('button', { name: 'Add price' }).click();
  await expect(dialog.getByRole('cell', { name: /129\.00/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('row', { name: new RegExp(part) })).toContainText('129.00');

  // Part Picker: a new build with just the camera costs its price and needs PoE.
  await page.goto('/build/part-picker');
  await page.getByRole('button', { name: 'New build' }).click();
  await page.locator('#bd-name').fill('E2E porch');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'E2E porch' })).toBeVisible();
  await page.getByRole('button', { name: 'Add part' }).click();
  await page.getByLabel('Search the catalog').fill(part);
  await page.getByRole('button', { name: `Add ${part}` }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel(`Quantity of ${part}`)).toBeVisible();
  await expect(page.getByText('$129.00').first()).toBeVisible();
  const findings = page.getByRole('list', { name: 'Findings' });
  await expect(findings).toContainText('nothing in the build supplies it');

  // The finding's fix opens the picker on switches; adding a PoE switch clears it.
  await findings.getByRole('button', { name: 'Add a PoE switch' }).click();
  await page.getByRole('button', { name: 'Add Managed 8-port 1G PoE+ switch (120 W)' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Quantity of Managed 8-port 1G PoE+ switch (120 W)')).toBeVisible();
  await expect(page.getByText('nothing in the build supplies it')).toHaveCount(0);

  // CSV export lists both lines.
  await page.getByRole('button', { name: 'Build actions' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: 'Export CSV' }).click(),
  ]);
  const csv = Buffer.concat(await (await download.createReadStream()).toArray()).toString('utf8');
  expect(csv).toMatch(/^Category,Item,/);
  expect(csv).toContain(part);
  expect(csv).toContain('Managed 8-port 1G PoE+ switch (120 W)');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});
