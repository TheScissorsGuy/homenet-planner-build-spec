import crypto from 'node:crypto';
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

  // The seeded plan has exactly twenty-nine planted findings (four network/cabling, five from Phase 7's
  // racks, power, spares and lifecycle, two from Phase 8's Wi-Fi, four from Phase 9's security, two from
  // Phase 11's contract renewal and naming standard, two from Phase 12's Core Services, five from the
  // mesh health checks, two from the VPN planner, three subscription reminders), shown on Overview → Issues.
  await page.goto('/overview/issues');
  const findings = page.getByTestId('lint-findings').locator(':scope > li');
  await expect(findings).toHaveCount(29);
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

  // Faceplate: tag Guest on ap-upstairs' uplink, which fixes the planted trunk mismatch (and the Guest SSID
  // that ap-upstairs broadcasts without its VLAN).
  await page.goto('/network/vlans?tab=ports');
  await page.getByRole('button', { name: 'ap-upstairs' }).click();
  await page.getByRole('listbox', { name: 'Ports' }).getByRole('option').first().click();
  await page.getByRole('button', { name: /Set VLAN/ }).click();
  await page.getByRole('checkbox', { name: /60\s*Guest/ }).check();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.goto('/overview/issues');
  await expect(findings).toHaveCount(27);
  await expect(findings.filter({ hasText: 'tagged VLANs differ' })).toHaveCount(0);
  // Suppress one; it drops off the list and shows under "suppressed".
  await findings.filter({ hasText: 'DHCP pool' }).getByRole('button', { name: 'Suppress' }).click();
  await expect(findings).toHaveCount(26);
  await page.getByLabel(/Show suppressed/).check();
  await expect(findings).toHaveCount(27);

  // The device Access tab explains the TV's scheduled internet.
  await page.goto('/inventory/devices');
  await page.getByRole('link', { name: 'living-tv' }).first().click();
  await page.getByRole('tab', { name: 'Access' }).click();
  await expect(page.getByTestId('access-internet')).toContainText('scheduled');

  // VPN planner: the policy lets the VPN reach IoT, which the phone's plan doesn't list.
  await page.goto('/network/vpn');
  await expect(page.getByTestId('vpn-findings')).toContainText(
    "sam-phone can reach IoT (policy VPN → IoT: allow), but its plan doesn't list it. Is that intended?",
  );
  await page.getByRole('button', { name: 'Config for sam-phone' }).click();
  const conf = page.getByTestId('vpn-config');
  await expect(conf).toContainText('Endpoint = vpn.example.net:51820');
  await expect(conf).toContainText('PrivateKey = <sam-phone private key');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  // Adding a peer hands out the next free tunnel address; one that lists everything the VPN can
  // reach (and its DNS server's network) raises no questions.
  await page.getByRole('button', { name: 'Add peer' }).click();
  await page.locator('#vp-name').fill('e2e-tablet');
  await page.getByRole('checkbox', { name: /20\s*Trusted/ }).check();
  await page.getByRole('checkbox', { name: /30\s*Servers/ }).check();
  await page.getByRole('checkbox', { name: /40\s*IoT$/ }).check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('row', { name: /e2e-tablet/ })).toContainText('10.0.80.4');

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

test('phase 5 projects: send build, BOM status and cost, receipt, install, tasks, budget, timeline', async ({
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

  // Part Picker: send the seeded garage build to a new project.
  const project = `E2E garage ${Date.now().toString(36)}`;
  await page.goto('/build/part-picker');
  await page
    .getByRole('navigation', { name: 'Builds' })
    .getByRole('button', { name: /Garage cameras/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Garage cameras' })).toBeVisible();
  await page.getByRole('button', { name: 'Build actions' }).click();
  await page.getByRole('menuitem', { name: 'Send to a project as BOM' }).click();
  await page.locator('#sp-project').selectOption('new');
  await page.locator('#sp-name').fill(project);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page).toHaveURL(/\/build\/projects\?project=/);
  await expect(page.getByRole('heading', { name: project })).toBeVisible();

  // BOM: every build line arrives as planned; mark the cameras received with an actual cost.
  const cam = 'PoE bullet camera, 8 MP';
  const bom = page.getByRole('table', { name: 'BOM' });
  await expect(bom.getByRole('row', { name: new RegExp(cam) })).toBeVisible();
  await page.getByLabel(`Status of ${cam}`).selectOption('received');
  await expect(page.getByLabel(`Status of ${cam}`)).toHaveValue('received');
  await page.getByRole('button', { name: `Edit ${cam}` }).click();
  await page.locator('#bl-act').fill('80');
  await page.locator('#bl-vendor').fill('E2E Supply');
  // A receipt goes up as an attachment on the line.
  await page.getByLabel('Attach a receipt').setInputFiles({
    name: 'receipt.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Order 123: 4 cameras'),
  });
  await expect(page.getByRole('list', { name: 'Attachments' })).toContainText('receipt.txt');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(bom.getByRole('row', { name: new RegExp(cam) })).toContainText('$80.00');
  await expect(bom.getByRole('row', { name: new RegExp(cam) })).toContainText('E2E Supply');

  // Install 3 cameras into Inventory; the fourth goes to Spares.
  const camRow = bom.getByRole('row', { name: new RegExp(cam) });
  await camRow.getByRole('button', { name: 'Install' }).click();
  await page.locator('#in-qty').fill('3');
  const names = [1, 2, 3].map((i) => `${project.replace(/\s+/g, '-').toLowerCase()}-cam-${i}`);
  for (const [i, n] of names.entries()) await page.getByLabel(`Name of device ${i + 1}`).fill(n);
  await page.getByLabel('Move to Spares').check();
  await page.getByRole('button', { name: 'Install 3' }).click();
  await expect(page.getByTestId('install-result')).toContainText('Added 3 device(s) to Inventory.');
  await expect(page.getByTestId('install-result')).toContainText('1 moved to Spares.');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByLabel(`Status of ${cam}`)).toHaveValue('installed');

  // Tasks: two tasks, the second waiting on the first, then the Kanban board.
  await page.getByRole('tab', { name: /Tasks/ }).click();
  await page.getByRole('button', { name: 'Add task' }).click();
  await page.locator('#tk-title').fill('E2E pull cable');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Add task' }).click();
  await page.locator('#tk-title').fill('E2E mount cameras');
  await page.locator('#tk-due').fill('2030-01-15');
  await page.getByRole('dialog').getByLabel('E2E pull cable').check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const tasks = page.getByRole('list', { name: 'Tasks' });
  await expect(tasks).toContainText('waiting on E2E pull cable');
  await page.getByRole('button', { name: 'Kanban' }).click();
  await expect(page.getByTestId('task-board')).toContainText('E2E mount cameras');

  // Budget reflects the actual cost; the timeline draws the dated task.
  await page.getByRole('tab', { name: 'Budget' }).click();
  await expect(page.getByText('$320.00').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await expect(page.getByTestId('timeline')).toContainText('E2E mount cameras');

  // The installed camera is a real Inventory device, pre-filled from the catalog.
  await page.goto(`/inventory/devices?q=${names[0]}`);
  await expect(page.getByRole('link', { name: names[0] })).toBeVisible();

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 6 floor planner: draw, place, route a cable, schedule, take-off to BOM, export', async ({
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

  await page.goto('/build/floor-planner');
  const canvas = page.getByTestId('plan-canvas');
  await expect(canvas.locator('svg')).toBeVisible();
  const siteId = (await (await page.request.get('/api/v1/sites')).json())[0].id as string;
  const plan = async () => (await page.request.get(`/api/v1/floorplan?siteId=${siteId}`)).json();
  const p0 = await plan();
  const garage = p0.rooms.find((r: { name: string }) => r.name === 'Garage');
  const rack = p0.racks[0];
  const spare = p0.devices.find((d: { name: string }) => d.name === 'sw-spare-8p');
  expect(spare.at).toBeNull();

  // Screen position of a point given as a fraction of the garage outline.
  const garageBox = (await canvas.locator(`[data-sel="room:${garage.id}"]`).boundingBox())!;
  const canvasBox = (await canvas.boundingBox())!;
  const inGarage = (fx: number, fy: number) => ({
    x: garageBox.x + garageBox.width * fx,
    y: garageBox.y + garageBox.height * fy,
  });

  // Seeded runs are measured from the plan; the warning on R-01 is shown in the schedule.
  // (R-05 and R-08 start here and climb the riser, so all nine show on the ground floor.)
  await expect(canvas.locator('[data-sel^="run:"]')).toHaveCount(9);

  // Drag the spare switch from the palette into the garage.
  const drop = inGarage(0.64, 0.75);
  await page
    .getByTestId('palette-device-sw-spare-8p')
    .dragTo(canvas, { targetPosition: { x: drop.x - canvasBox.x, y: drop.y - canvasBox.y } });
  await expect(canvas.locator(`[data-sel="device:${spare.id}"]`)).toBeVisible();
  const placed = (await plan()).devices.find((d: { id: string }) => d.id === spare.id);
  expect(placed.roomId).toBe(garage.id);

  // Draw a wall: two clicks and a double-click to finish.
  await page.getByRole('button', { name: 'Wall', exact: true }).click();
  const wallDone = page.waitForResponse((r) => r.url().includes('/walls/batch') && r.status() === 201);
  const w1 = inGarage(0.1, 0.4);
  const w2 = inGarage(0.35, 0.4);
  await page.mouse.click(w1.x, w1.y);
  await page.mouse.dblclick(w2.x, w2.y);
  await wallDone;

  // Route a cable: rack → a bend in the garage → the switch, then pick the panel port.
  await page.getByRole('button', { name: 'Cable run' }).click();
  await canvas.locator(`[data-sel="rack:${rack.id}"]`).click();
  await expect(page.getByTestId('cable-draft')).toBeVisible();
  const bend = inGarage(0.73, 0.33);
  await page.mouse.click(bend.x, bend.y);
  await canvas.locator(`[data-sel="device:${spare.id}"]`).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('New cable run');
  await dialog.getByLabel('From port').selectOption({ label: 'pp-01 · 10 (rear)' });
  await dialog.getByLabel('Cable label').fill('R-10');
  await dialog.getByRole('button', { name: 'Add run' }).click();
  await expect(page.getByTestId('inspector-title')).toHaveText('R-10');
  await expect(page.getByTestId('run-length')).toContainText(/Computed\s*\d+ ft/);
  await expect(page.getByTestId('run-length')).toContainText('Drops');

  // Record the measured length, then check the schedule.
  await page.getByLabel('Actual (measured)').fill('48');
  await page.getByLabel('Actual (measured)').press('Enter');
  await page.getByRole('tab', { name: /Cable schedule/ }).click();
  const schedule = page.getByTestId('cable-schedule');
  const row = schedule.locator('tr', { hasText: 'R-10' });
  await expect(row).toContainText('sw-spare-8p');
  await expect(row.getByLabel('Actual length of R-10')).toHaveValue('48');
  await expect(
    schedule.locator('tr', { hasText: 'R-01' }).locator('[title^="Runs alongside a power line"]'),
  ).toBeVisible();
  const csv = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV' }).click();
  expect((await csv).suggestedFilename()).toBe('cable-schedule.csv');

  // Take-off: the two planned runs (seeded R-09 and our R-10) go to a new project BOM.
  await page.getByRole('tab', { name: 'Materials take-off' }).click();
  await expect(page.getByTestId('takeoff')).toContainText('Cat6 bulk cable');
  await expect(page.getByTestId('takeoff')).toContainText('2 runs');
  await page.getByRole('button', { name: 'Send to project BOM' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('takeoff-sent')).toContainText(/\d+ added, 0 updated, 0 removed/);
  await page.getByRole('button', { name: 'Done' }).click();

  // Export the plan as SVG.
  await page.getByRole('tab', { name: 'Plan' }).click();
  await page.getByRole('button', { name: 'Export' }).click();
  const svg = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'SVG' }).click();
  const file = await svg;
  expect(file.suggestedFilename()).toBe('floor-plan-ground-floor.svg');
  const text = await (await file.createReadStream()).toArray();
  expect(Buffer.concat(text).toString()).toContain('sw-spare-8p');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 7 rack, cabling, power, spares, lifecycle', async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('dialog', (d) => void d.accept());

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // Rack Builder: the seeded closet rack is full; take the vent out and drag the spare switch into its slot.
  await page.goto('/build/racks');
  const totals = page.getByTestId('rack-totals');
  await expect(totals).toContainText('12 / 12 U');
  const elevation = page.getByTestId('rack-elevation');
  const vent = elevation.locator('g[data-occupant]').filter({ hasText: /^Vent$/ });
  const ventBox = (await vent.boundingBox())!;
  const elevBox = (await elevation.boundingBox())!;
  await vent.click();
  await page.getByTestId('rack-inspector').getByRole('button', { name: 'Remove' }).click();
  await expect(totals).toContainText('11 / 12 U');
  await page.locator('[data-palette="sw-spare-8p"]').dragTo(elevation, {
    targetPosition: { x: ventBox.x - elevBox.x + 40, y: ventBox.y - elevBox.y + ventBox.height / 2 },
  });
  await expect(totals).toContainText('12 / 12 U');
  await expect(elevation.locator('g[data-occupant]').filter({ hasText: /^sw-spare-8p/ })).toHaveCount(1);

  // Patch panel mapper: port 01 runs from the office desk through the panel to sw-poe.
  await elevation
    .locator('g[data-occupant]')
    .filter({ hasText: /^pp-01/ })
    .click();
  const port01 = page.getByTestId('patch-map').locator('tr[data-port="01"]');
  await expect(port01).toContainText('R-01');
  await expect(port01).toContainText('sw-poe');
  await expect(port01).toContainText('office-desktop');

  // Cabling: the one-ended cable is flagged; relabel a patch cord.
  await page.goto('/inventory/cabling');
  const cables = page.getByTestId('cable-table');
  await expect(cables.locator('tr[data-cable="R-08"]')).toContainText('one end open');
  const label = cables.locator('tr[data-cable="P-01"]').getByRole('textbox');
  await label.fill('P-01A');
  await label.press('Enter');
  await expect(cables.locator('tr[data-cable="P-01A"]')).toHaveCount(1);

  // Power: ha-green is critical on a surge-only outlet; moving it onto battery clears the warning.
  await page.goto('/inventory/power');
  await expect(page.getByTestId('unprotected')).toContainText('ha-green');
  const ups = page.getByTestId('ups-card');
  await expect(ups.getByTestId('ups-runtime')).toContainText('min');
  const loadBefore = await ups.getByTestId('ups-load').innerText();
  const surge = ups.locator('tr[data-outlet="UPS-8 (surge)"]').getByRole('checkbox');
  await surge.click(); // controlled by the saved outlet, so it flips once the server answers
  await expect(surge).toBeChecked();
  await expect(page.getByTestId('unprotected')).toBeHidden();
  await expect(ups.getByTestId('ups-load')).not.toHaveText(loadBefore);

  // Spares: the patch cords are low; restock to the minimum.
  await page.goto('/inventory/spares');
  const cords = page.getByTestId('spares-table').locator('tr[data-spare="Cat6 patch cord, 1 ft"]');
  await expect(cords).toContainText('low');
  for (let i = 0; i < 3; i++) await cords.getByRole('button', { name: /^One more/ }).click();
  await expect(cords.getByTestId('spare-qty')).toHaveText('6');
  await expect(cords).not.toContainText('low');

  // Lifecycle: the ISP modem is past EOL; add its replacement to a project BOM (twice is a no-op).
  await page.goto('/inventory/lifecycle');
  const modem = page.getByTestId('lifecycle-table').locator('tr[data-device="ISP modem"]');
  await expect(modem).toContainText('EOL');
  for (const expected of ['1 added, 0 already on that BOM', '0 added, 1 already on that BOM']) {
    await modem.getByRole('checkbox').check();
    await page.getByRole('button', { name: /^Add 1 to a project/ }).click();
    await page.locator('#replace-project').selectOption({ label: 'Garage cameras' });
    await page.getByRole('button', { name: 'Add to BOM' }).click();
    await expect(page.getByRole('status')).toContainText(expected);
    await page.getByRole('button', { name: 'Done' }).click();
  }

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 8 wi-fi: SSIDs, channel plan, guest QR card, heatmap, 3D view', async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  // The guest passphrase is typed at print time and must never leave the browser.
  const leaked: string[] = [];
  page.on('request', (r) => {
    if (`${r.url()} ${r.postData() ?? ''}`.includes('e2e-guest-pass')) leaked.push(r.url());
  });

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // The three seeded networks; Phase 2 already fixed Guest's missing VLAN, so only the planted
  // co-channel pair needs attention.
  await page.goto('/network/wifi');
  const ssids = page.getByTestId('ssid-table');
  for (const name of ['Home', 'Home-IoT', 'Guest'])
    await expect(ssids.locator(`tr[data-ssid="${name}"]`)).toHaveCount(1);
  await expect(ssids).not.toContainText('VLAN missing');
  const conflicts = page.getByTestId('wifi-conflicts');
  await expect(conflicts).toContainText('ap-living and ap-upstairs share a channel on 5 GHz');

  // Plan channels for 5 GHz and apply: the overlap goes away.
  await conflicts.getByRole('button', { name: 'Plan channels' }).click();
  await expect(page.getByTestId('channel-plan').locator('tr[data-ap="ap-upstairs"]')).toBeVisible();
  await page.getByRole('button', { name: /^Apply \d+ changes?$/ }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(conflicts).toBeHidden();
  await page.goto('/overview/issues');
  await expect(page.getByTestId('lint-findings')).not.toContainText('share 5 GHz channel');

  // Add a network.
  await page.goto('/network/wifi');
  await page.getByRole('button', { name: 'Add SSID' }).click();
  await page.locator('#ssid-name').fill('Lab');
  await page.locator('#ssid-vlan').selectOption({ label: '30 Servers' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(ssids.locator('tr[data-ssid="Lab"]')).toContainText('30 Servers');

  // Guest QR card: drawn in the browser; the passphrase isn't sent anywhere.
  await page.getByRole('button', { name: 'Guest QR card' }).click();
  await page.locator('#qr-ssid').selectOption({ label: 'Guest' });
  await page.locator('#qr-pass').fill('e2e-guest-pass');
  const card = page.getByTestId('qr-card');
  await expect(card.locator('svg').first()).toBeVisible();
  await expect(card).toContainText('e2e-guest-pass');
  await page.keyboard.press('Escape');

  // Floor Planner heatmap: coverage per room on the ground floor.
  await page.goto('/build/floor-planner?heatmap=5');
  await expect(page.getByTestId('heatmap')).toBeVisible();
  const panel = page.getByTestId('heatmap-panel');
  await expect(panel.locator('li[data-room="Living room"]')).toContainText('%');
  await panel.getByRole('button', { name: '2.4 GHz' }).click();
  await expect(panel.getByRole('button', { name: '2.4 GHz' })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: 'Hide heatmap' }).click();
  await expect(page.getByTestId('heatmap')).toHaveCount(0);

  // The optional 3D view loads (or explains that WebGL is unavailable).
  await page.getByRole('tab', { name: '3D' }).click();
  await expect(page.getByTestId('view-3d')).toBeVisible();
  await expect(page.getByTestId('view-3d').locator('canvas, p').first()).toBeVisible();

  expect(leaked, 'guest passphrase left the browser').toEqual([]);
  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

// A self-signed public certificate (CN test.home.arpa); its private key was thrown away.
const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIB1TCCAXygAwIBAgIUduMxvdypjobgLf9awPZrf6LRz3owCgYIKoZIzj0EAwIw
MDEVMBMGA1UECgwMSG9tZU5ldCBUZXN0MRcwFQYDVQQDDA50ZXN0LmhvbWUuYXJw
YTAeFw0yNjEyMTcxMjA5NDRaFw0zNjEyMTQxMjA5NDRaMDAxFTATBgNVBAoMDEhv
bWVOZXQgVGVzdDEXMBUGA1UEAwwOdGVzdC5ob21lLmFycGEwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAARH5+svQd13CVuFgWqahIVnY7xLJb5DCvNjmvALYGMm/XcO
3SNV2QQp/TBM9zRGmXTBnMJMCR5Nicfgcrd/8kumo3QwcjAdBgNVHQ4EFgQUk1KT
PZNWamMPB8ci0GaVHJd50OIwHwYDVR0jBBgwFoAUk1KTPZNWamMPB8ci0GaVHJd5
0OIwDwYDVR0TAQH/BAUwAwEB/zAfBgNVHREEGDAWgg50ZXN0LmhvbWUuYXJwYYcE
CgAeYzAKBggqhkjOPQQDAgNHADBEAiB1amoY2hA+CX6J8BHIj6EcBlshNrQ8DiMB
fniAo4nfwwIgfF2ySnfSOS2Pkkya3uX+ooKA8fT7kRuAtXrELTtUdPU=
-----END CERTIFICATE-----`;

test('phase 9 security: exposure review, access paths, hardening, certificates, firmware, MACs, alerts, compliance', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);
  await expect(page.getByTestId('security-card')).toBeVisible();

  // Exposure: the overdue port forward is marked reviewed; UPnP still lacks an owner.
  await page.goto('/security/exposure');
  const exposures = page.getByTestId('exposure-table');
  const traefik = exposures.locator('tr[data-exposure="443/tcp → pve-01 (Traefik)"]');
  await expect(traefik).toContainText('Review overdue');
  await traefik.getByRole('button', { name: /reviewed$/ }).click();
  await expect(traefik).not.toContainText('Review overdue');
  await expect(traefik.locator('td').nth(5)).toHaveText('Reviewed');
  await expect(exposures.locator('tr[data-exposure="UPnP on fw-01"]')).toContainText('Missing: owner');

  // Access paths: who can reach nas-01 on SMB? Trusted can; IoT is limited to other ports.
  await page.goto('/security/access-paths');
  await page.locator('#ap-device').selectOption({ label: 'nas-01' });
  await expect(page.getByTestId('access-summary')).toContainText('Not reachable from the internet');
  await page.locator('#ap-port').fill('445');
  const paths = page.getByTestId('access-paths');
  await expect(paths.locator('tr[data-source="VLAN 20 Trusted"]')).toContainText('Can reach');
  await expect(paths.locator('tr[data-source="VLAN 40 IoT"]')).toHaveCount(0);
  await page.getByLabel(/Show blocked sources/).check();
  await expect(paths.locator('tr[data-source="VLAN 40 IoT"]')).toContainText('Blocked');

  // Hardening: tick a manual check on nas-01.
  await page.goto('/security/hardening');
  await page.getByTestId('device-scores').locator('button[data-device="nas-01"]').click();
  const ssh = page.getByTestId('checklist').locator('li[data-check="ssh_keys_only"]');
  await ssh.getByRole('radio', { name: 'Done', exact: true }).click();
  await expect(ssh.getByRole('radio', { name: 'Done', exact: true })).toHaveAttribute('aria-checked', 'true');

  // Certificates: a private key is refused; a pasted public certificate fills the form.
  await page.goto('/security/certificates');
  await page.getByRole('button', { name: 'Add certificate' }).click();
  const marker = ['PRIVATE', 'KEY'].join(' ');
  await page.locator('#cert-pem').fill(`-----BEGIN ${marker}-----\nnot-a-key\n-----END ${marker}-----`);
  await page.getByRole('button', { name: 'Read certificate' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('private key');
  await page.locator('#cert-pem').fill(TEST_CERT);
  await page.getByRole('button', { name: 'Read certificate' }).click();
  await expect(page.locator('#cert-cn')).toHaveValue('test.home.arpa');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByTestId('cert-table').locator('tr[data-cert="test.home.arpa"]')).toContainText(
    'Valid',
  );

  // Firmware: sw-poe is behind; recording the update clears it.
  await page.getByRole('tab', { name: 'Firmware' }).click();
  const swPoe = page.getByTestId('firmware-table').locator('tr[data-device="sw-poe"]');
  await expect(swPoe).toContainText('Update available');
  await swPoe.getByLabel('Installed firmware on sw-poe').fill('7.16.1');
  await swPoe.getByLabel('Installed firmware on sw-poe').blur();
  await expect(swPoe).toContainText('Current');

  // Alerts: the unknown MAC raised one; approving the MAC resolves it.
  await page.getByRole('button', { name: 'Alerts' }).click();
  const alerts = page.getByTestId('alerts-panel');
  await expect(alerts).toContainText('Unknown device on the network: 24:0a:c4:5e:77:10');
  const cert = alerts.locator('li', { hasText: 'vault.home.arpa' });
  await cert.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(cert).toContainText('acknowledged');
  await page.keyboard.press('Escape');
  await page.goto('/security/hardening?tab=macs');
  const mac = page.getByTestId('mac-table').locator('tr[data-mac="24:0a:c4:5e:77:10"]');
  await expect(mac).toContainText('Unknown');
  await mac.getByRole('button', { name: /^Approve/ }).click();
  await expect(mac).toContainText('Approved');
  await page.getByRole('button', { name: 'Alerts' }).click();
  await expect(alerts).toBeVisible();
  await expect(alerts).not.toContainText('24:0a:c4:5e:77:10');
  await page.keyboard.press('Escape');

  // Compliance: a custom control, then the report as Markdown.
  await page.goto('/security/compliance');
  await expect(page.locator('[data-framework="Home baseline"]')).toBeVisible();
  await page.getByRole('button', { name: 'Add control' }).click();
  await page.locator('#ctl-fw').fill('Household');
  await page.locator('#ctl-key').fill('HH-1');
  await page.locator('#ctl-title').fill('Router admin password is in the safe');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  const household = page.locator('[data-framework="Household"]');
  await household.getByLabel('Status of HH-1').selectOption('pass');
  await expect(household.getByTestId('framework-progress')).toHaveText('1 of 1 met');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Markdown' }).click();
  const file = await (await download).path();
  const { readFile } = await import('node:fs/promises');
  const md = await readFile(file, 'utf8');
  expect(md).toContain('Home baseline');
  expect(md).toContain('HH-1');

  // The device page has the same checklist and score.
  await page.goto('/inventory/devices');
  await page.getByRole('link', { name: 'nas-01' }).first().click();
  await page.getByRole('tab', { name: 'Security' }).click();
  await expect(page.getByTestId('device-security')).toContainText('nas-01.home.arpa');

  expect(foreign, 'requests left the app origin').toEqual([]);
  // The one 400 is the private key being refused on purpose; the browser logs every failed request.
  expect(
    consoleErrors.filter((e) => !e.includes('status of 400')),
    'console errors',
  ).toEqual([]);
  expect(consoleErrors.length, 'only the refused private key failed').toBeLessThanOrEqual(1);
});

test('phase 10 branches & time: branch, edit, diff, migration plan, merge, timeline, templates', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // Make a branch from the top bar and switch to it.
  await page.getByRole('button', { name: 'Plan branch: main' }).click();
  await page.getByRole('menuitem', { name: /New branch/ }).click();
  await page.locator('#branch-name').fill('Printer move');
  await page.getByRole('button', { name: 'Create and switch' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Working on branch Printer move' })).toBeVisible();

  // Rename the printer on the branch.
  await page.goto('/inventory/devices');
  await page.getByRole('link', { name: 'office-printer', exact: true }).first().click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.locator('#dev-name').fill('office-printer-2');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('main h1')).toContainText('office-printer-2');

  // Main still has the old name.
  await page.getByRole('button', { name: 'Back to main' }).click();
  await expect(page.locator('main h1')).toContainText('office-printer');
  await expect(page.locator('main h1')).not.toContainText('office-printer-2');

  // The diff, the migration plan (pushed to a project), then the merge.
  await page.goto('/build/branches');
  await page.getByRole('button', { name: /Printer move/ }).click();
  await expect(page.getByRole('cell', { name: /office-printer-2/ })).toBeVisible();
  await page.getByRole('tab', { name: 'Migration plan' }).click();
  const steps = page.getByRole('list', { name: 'Migration steps' });
  await expect(steps).toContainText('Change device office-printer-2');
  await expect(steps).toContainText('Rollback: Set back name to office-printer');
  await page.locator('#migration-project').selectOption({ label: 'Garage cameras' });
  await page.getByRole('button', { name: 'Add tasks' }).click();
  await expect(page.getByText('Added 1 task.')).toBeVisible();
  await page.getByRole('tab', { name: 'Changes & merge' }).click();
  await page.getByRole('button', { name: 'Merge into main' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Merge' }).click();
  await expect(page.getByText('Merged 1 change.')).toBeVisible();
  await page.goto('/inventory/devices');
  await expect(page.getByRole('link', { name: 'office-printer-2', exact: true })).toBeVisible();

  // The timeline: a month ago there was no backyard camera, and nothing can be edited.
  await expect(page.getByRole('link', { name: 'cam-backyard', exact: true })).toBeVisible();
  await page.getByRole('slider', { name: 'Timeline' }).focus();
  await page.keyboard.press('Home');
  await expect(page.getByRole('status').filter({ hasText: 'Viewing the plan as it was' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'office-printer', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'cam-backyard', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Add device' })).toBeHidden();
  await page.getByRole('button', { name: 'Back to now' }).click();
  await expect(page.getByRole('link', { name: 'cam-backyard', exact: true })).toBeVisible();

  // Templates: save the printer, then make another one from it.
  await page.getByRole('link', { name: 'office-printer-2', exact: true }).click();
  await page.getByRole('button', { name: 'Save as template' }).click();
  await page.locator('#save-tpl-name').fill('Office printer');
  await page.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByText(/Saved: printer, \d+ ports?/)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.goto('/settings/templates');
  const row = page.getByRole('row', { name: /Office printer/ });
  await row.getByRole('button', { name: 'Use' }).click();
  await page.locator('#tpl-name').fill('upstairs-printer');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(/\/inventory\/devices\/[\w-]+$/);
  await expect(page.locator('main h1')).toContainText('upstairs-printer');
  await expect(page.locator('main h1')).toContainText('planned');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 11 docs: wiki links and backlinks, journal, contacts, standards, Bible, labels, print preset', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  const pdfFrom = async (click: () => Promise<void>) => {
    const dl = page.waitForEvent('download');
    await click();
    const file = await (await dl).path();
    const fs = await import('node:fs');
    return fs.readFileSync(file!);
  };

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // A runbook for the NAS from its device page; the [[device:]] ref links it back.
  await page.goto('/inventory/devices');
  await page.getByRole('link', { name: 'nas-01', exact: true }).click();
  await page.getByRole('tab', { name: 'Wiki' }).click();
  await expect(page.getByTestId('device-wiki')).toContainText('How to restore nas-01');
  await page.getByRole('button', { name: 'New runbook' }).click();
  await page.getByRole('button', { name: /Replace nas-01/ }).click();
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(/\/docs\/wiki\?page=replace-nas-01/);
  await expect(page.getByTestId('wiki-page')).toContainText('Label every cable');

  // Edit it to link another page, then follow the link and see the backlink.
  await page.getByRole('button', { name: 'Edit' }).click();
  const body = page.getByRole('textbox', { name: 'Page text' });
  await body.fill(`${await body.inputValue()}\nIf the network is down too, see [[Internet is down]].`);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByTestId('wiki-page').getByRole('link', { name: 'Internet is down' }).click();
  await expect(page).toHaveURL(/page=internet-is-down/);
  await expect(page.getByTestId('wiki-backlinks')).toContainText('Replace nas-01');
  await page.getByRole('textbox', { name: 'Search pages' }).fill('hyper backup');
  await expect(page.getByTestId('wiki-list').getByRole('button')).toHaveCount(1);

  // Journal: a site-wide entry shows up in the global list.
  await page.goto('/docs/journal');
  await page.getByRole('button', { name: 'Add entry' }).click();
  await page.locator('#journal-body').fill('Swapped the **ISP modem** power brick.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('journal-list')).toContainText('Swapped the ISP modem power brick.');
  await expect(page.getByTestId('journal-list')).toContainText('Replaced it with the spare 8 TB drive');

  // Contacts refuse a password and keep a reference.
  await page.goto('/docs/contacts');
  await page.getByRole('button', { name: 'Add contact' }).click();
  await page.locator('#ct-name').fill('CloudCam support');
  await page.locator('#ct-kind').selectOption('vendor');
  await page.locator('#ct-acct').fill('password: hunter2');
  const before = consoleErrors.length;
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/never a password or key/)).toBeVisible();
  // The browser logs the refused save (400); that one is expected.
  expect(consoleErrors.splice(before)).toEqual([expect.stringContaining('400')]);
  await page.locator('#ct-acct').fill('CC-1188');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('contacts-table')).toContainText('CC-1188');
  await expect(page.getByTestId('contacts-table').getByRole('row', { name: /FiberNet/ })).toContainText(
    /in \d+ d/,
  );

  // Standards: a stricter rule flags more names; the Issues page picks it up after saving.
  await page.goto('/docs/standards');
  await expect(page.getByTestId('naming-preview')).toContainText('ISP modem');
  await page.getByRole('textbox', { name: 'NAS prefix' }).fill('storage-');
  await expect(page.getByTestId('naming-preview')).toContainText('storage-nas-01');
  await page.getByTestId('standards-save').click();
  await expect(page.getByTestId('standards-save')).toBeDisabled();
  await page.goto('/overview/issues');
  await expect(page.getByText(/nas-01: nas names should start with "storage-"/)).toBeVisible();

  // Network Bible: preview and PDF.
  await page.goto('/docs/bible');
  await expect(page.getByTestId('bible-preview')).toContainText('Restart order');
  await expect(page.getByTestId('bible-preview')).toContainText('FiberNet');
  await expect(page.getByTestId('bible-preview')).not.toContainText('Guest');
  await page.getByLabel('Include guest Wi-Fi').check();
  await expect(page.getByTestId('bible-preview')).toContainText('Guest');
  const bible = await pdfFrom(() => page.getByTestId('bible-download').click());
  expect(bible.subarray(0, 5).toString()).toBe('%PDF-');

  // Handover pack: built from the plan, with where the passwords are kept but never a password.
  await page.goto('/docs/handover');
  const pack = page.getByTestId('handover-preview');
  await expect(pack).toContainText('Where the equipment is');
  await expect(pack).toContainText('Online: solid white');
  await expect(pack).toContainText('Vaultwarden family vault');
  await page.locator('#ho-notes').fill('Spare fuses are in the blue box.');
  await page.getByRole('button', { name: 'Save notes' }).click();
  await expect(pack).toContainText('Spare fuses are in the blue box.');
  await page.getByRole('button', { name: 'Lights of fw-01' }).click();
  await page.getByRole('button', { name: 'Add a light' }).click();
  await page.getByLabel('Light', { exact: true }).last().fill('WAN');
  await page.getByLabel('Looks like').last().fill('solid green');
  await page.getByLabel('Means', { exact: true }).last().fill('Connected to the internet');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(pack).toContainText('Connected to the internet');
  const handover = await pdfFrom(() => page.getByTestId('handover-download').click());
  expect(handover.subarray(0, 5).toString()).toBe('%PDF-');

  // Labels: asset QR sheet, then a guest Wi-Fi card with a password typed for this print only.
  await page.goto('/docs/labels');
  await expect(page.getByTestId('labels-summary')).toContainText(/\d+ labels on \d+ sheets?/);
  await page.getByRole('textbox', { name: 'Filter devices' }).fill('nas-01');
  await page.getByRole('checkbox', { name: 'nas-01' }).check();
  // One label in the last slot of a 30-label sheet; a second copy spills onto a new sheet.
  await page.locator('#label-skip').fill('29');
  await expect(page.getByTestId('labels-summary')).toHaveText('1 label on 1 sheet.');
  await page.locator('#label-copies').fill('2');
  await expect(page.getByTestId('labels-summary')).toHaveText('2 labels on 2 sheets.');
  const labels = await pdfFrom(() => page.getByTestId('labels-print').click());
  expect(labels.subarray(0, 5).toString()).toBe('%PDF-');
  await page.getByRole('tab', { name: 'Guest Wi-Fi card' }).click();
  await expect(page.getByTestId('labels-print')).toBeDisabled();
  await page.locator('#label-pass').fill('welcome-guests-2026');
  const card = await pdfFrom(() => page.getByTestId('labels-print').click());
  expect(card.subarray(0, 5).toString()).toBe('%PDF-');

  // Print preset from the rack builder.
  await page.goto('/build/racks');
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: /Print to PDF/ }).click();
  await expect(page.locator('#print-paper')).toHaveValue('tape');
  const rack = await pdfFrom(() => page.getByTestId('print-go').click());
  expect(rack.subarray(0, 5).toString()).toBe('%PDF-');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 12 import/export: core services, config generators, backup and restore, nmap/leases, CSV, name suggestion', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  const download = async (click: () => Promise<void>) => {
    const dl = page.waitForEvent('download');
    await click();
    const d = await dl;
    return { name: d.suggestedFilename(), path: (await d.path())! };
  };

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // Core Services: Pi-hole answers DNS for most subnets, isn't on a UPS, and much depends on it.
  await page.goto('/network/core-services');
  const pihole = page.getByTestId('core-provider').filter({ hasText: 'Pi-hole' });
  await expect(pihole).toContainText('DNS');
  await expect(pihole).toContainText('no UPS');
  await pihole.getByRole('button', { name: 'What breaks' }).click();
  await expect(page.getByTestId('core-breaks')).toContainText('If Pi-hole stops');
  await expect(page.getByTestId('core-subnets')).toContainText(
    'The policy blocks this VLAN from reaching its DNS server',
  );

  // Config generators: preview, change an option, download one file and a zip.
  await page.goto('/connect/import-export');
  await page.getByTestId('exporter-dnsmasq').click();
  await expect(page.getByTestId('export-preview')).toContainText('domain=home.arpa');
  await page.getByTestId('export-opt-domain').fill('lab.test');
  await page.getByTestId('export-opt-domain').press('Enter');
  await expect(page.getByTestId('export-preview')).toContainText('domain=lab.test');
  expect((await download(() => page.getByTestId('export-download').click())).name).toBe(
    'homenet-dnsmasq.conf',
  );
  await page.getByTestId('exporter-netbox').click();
  await expect(page.getByTestId('export-file-tab').first()).toBeVisible();
  expect(await page.getByTestId('export-file-tab').count()).toBeGreaterThan(5);
  expect((await download(() => page.getByTestId('export-download').click())).name).toBe('netbox.zip');

  // Backup, then restore it: it comes back beside the original as a copy.
  await page.getByTestId('io-tab-backup').click();
  const backup = await download(() => page.getByTestId('backup-download').click());
  expect(backup.name).toMatch(/^homenet-Home-\d{4}-\d\d-\d\d\.json$/);
  await page.getByTestId('restore-file').setInputFiles(backup.path);
  await expect(page.getByTestId('restore-summary')).toContainText('Home (restored)');
  await page.getByTestId('restore-apply').click();
  await expect(page.getByTestId('restore-result')).toContainText('Restored Home (restored)');

  // DHCP leases: one new host to create, one known camera matched by MAC.
  await page.getByTestId('io-tab-discovery').click();
  await page.getByTestId('discovery-text').fill('1767225600 de:ad:be:ef:12:34 10.0.40.240 garage-sensor *\n');
  await page.getByTestId('discovery-preview').click();
  await expect(page.getByTestId('discovery-row')).toHaveCount(1);
  await expect(page.getByTestId('discovery-format')).toHaveText('dnsmasq leases');
  await page.getByTestId('discovery-apply').click();
  await expect(page.getByTestId('discovery-result')).toContainText('1 created');

  // CSV: the columns are guessed; a row with no name is reported, the rest import.
  await page.getByTestId('io-tab-csv').click();
  await page.getByTestId('csv-file').setInputFiles({
    name: 'assets.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Device Name,Kind,Serial No,Price\nups-garage,UPS,SN-E2E-1,$129.00\n,Server,,\n'),
  });
  await expect(page.getByTestId('csv-mapping').locator('select').first()).toHaveValue('name');
  await expect(page.getByTestId('csv-rows')).toContainText('no name');
  await page.getByTestId('csv-apply').click();
  await expect(page.getByTestId('csv-result')).toContainText('1 created');
  await expect(page.getByTestId('csv-result')).toContainText('Line 3: no name');

  // The new devices are in the inventory.
  await page.goto('/inventory/devices');
  await expect(page.getByRole('link', { name: 'garage-sensor', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'ups-garage', exact: true })).toBeVisible();

  // Add-device wizard: suggest a name from the naming standard.
  await page.getByRole('button', { name: /Add device/ }).click();
  await page.getByRole('option', { name: 'Camera', exact: true }).click();
  await page.getByTestId('suggest-name').click();
  await expect(page.locator('#dev-name')).toHaveValue(/^cam-\d+$/);

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 13 extensions: install with approval, sandboxed widget and page, command, disable, uninstall', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // The examples are offered, not installed.
  await page.goto('/connect/extensions');
  const widget = page.getByTestId('ext-homenet.vlan-devices');
  const dns = page.getByTestId('ext-homenet.dns-hygiene');
  const price = page.getByTestId('ext-homenet.price-lookup');
  for (const card of [widget, dns, price]) await expect(card).toContainText('Not installed');

  // Install with the permissions shown first.
  await widget.getByTestId('ext-install').click();
  await expect(page.getByTestId('perm-plan:read')).toContainText('Read your plan');
  await page.getByTestId('approve-install').click();
  await expect(widget.getByTestId('ext-state')).toHaveText('Enabled');

  // Its widget runs in a sandboxed frame on Overview and reads the plan through the bridge.
  await page.goto('/overview');
  const frame = page.frameLocator('[data-testid="ext-frame-homenet.vlan-devices-per-vlan"]');
  await expect(frame.locator('.row').first()).toBeVisible();
  await expect(frame.locator('body')).toContainText('No address');
  await expect(page.getByTestId('ext-frame-homenet.vlan-devices-per-vlan')).toHaveAttribute(
    'sandbox',
    'allow-scripts',
  );
  // A click in the frame asks the app to navigate.
  await frame.locator('.row').first().click();
  await expect(page).toHaveURL(/\/network\/vlans/);

  // The price lookup asks to reach the internet: shown as high risk. Its page works with nothing set.
  await page.goto('/connect/extensions');
  await price.getByTestId('ext-install').click();
  await expect(page.getByTestId('perm-network')).toContainText('high');
  await page.getByTestId('approve-install').click();
  await expect(price.getByTestId('ext-state')).toHaveText('Enabled');
  await page.goto('/build/homenet-price-lookup-status');
  const pf = page.frameLocator('[data-testid="ext-frame-homenet.price-lookup-status"]');
  await expect(pf.locator('#rows')).toContainText('No product pages yet');

  // DNS hygiene: a command in the palette, and its generator on Import / Export.
  await page.goto('/connect/extensions');
  await dns.getByTestId('ext-install').click();
  await page.getByTestId('approve-install').click();
  await expect(dns.getByTestId('ext-state')).toHaveText('Enabled');
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder(/Search devices, services/).fill('Open DNS issues');
  await page.getByRole('option', { name: /Open DNS issues/ }).click();
  await expect(page).toHaveURL(/\/overview\/issues/);

  // Disable: the widget goes away. Uninstall deleting its data.
  await page.goto('/connect/extensions');
  await widget.getByTestId('ext-disable').click();
  await expect(widget.getByTestId('ext-state')).toHaveText('Disabled');
  await page.goto('/overview');
  await expect(page.getByTestId('ext-frame-homenet.vlan-devices-per-vlan')).toHaveCount(0);
  await page.goto('/connect/extensions');
  await dns.getByTestId('ext-uninstall').click();
  await page.getByLabel(/Keep its settings/).uncheck();
  await page.getByTestId('confirm-uninstall').click();
  await expect(dns).toContainText('Not installed');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 14 agents: auto-fill, pairing, signed report, live monitor, WAN, overlays, alerts settings, revoke', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const origin = new URL(baseURL!).origin;
  const foreign = trackForeignRequests(page, origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // The demo agents, and the differences pve-01 reports against the plan: approve them all.
  await page.goto('/connect/agents');
  await expect(page.getByTestId('agent-row')).toHaveCount(2);
  await page.getByTestId('agent-row').filter({ hasText: 'pve-01' }).click();
  await expect(page.getByTestId('autofill-item').first()).toBeVisible();
  await expect(page.getByTestId('autofill')).toContainText('enp2s0f1np1');
  await page.getByTestId('autofill-apply').click();
  await expect(page.getByTestId('autofill-empty')).toBeVisible();
  await expect(page.getByTestId('agent-downloads')).toBeVisible();

  // Pair a new agent for nas-01: the dialog shows a one-time code and install commands for this server.
  await page.getByTestId('pair-agent').click();
  const dev = page.getByLabel('Device', { exact: true });
  await dev.selectOption((await dev.locator('option', { hasText: 'nas-01' }).getAttribute('value'))!);
  await page.getByTestId('pair-create').click();
  const code = (await page.getByTestId('pair-code').textContent())!.trim();
  await expect(page.getByTestId('cmd-linux')).toContainText(`--server ${origin} --code ${code}`);
  await expect(page.getByTestId('cmd-windows')).toContainText(`-Code ${code}`);
  await page.getByRole('button', { name: 'Done' }).click();

  // The agent side, done here with the real protocol: pair with an Ed25519 key, then a signed report.
  const keys = crypto.generateKeyPairSync('ed25519');
  const pub = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  const paired = await page.request.post('/api/v1/agent/pair', {
    data: { code, publicKey: pub, hostname: 'nas-01', platform: 'linux', arch: 'amd64', version: '0.1.0' },
  });
  expect(paired.status()).toBe(200);
  const agentId = (await paired.json()).agentId as string;
  const signed = (path: string, payload: unknown) => {
    const body = JSON.stringify(payload);
    const ts = String(Date.now());
    const hash = crypto.createHash('sha256').update(body).digest('hex');
    const sig = crypto
      .sign(null, Buffer.from(`HOMENET-AGENT-1\nPOST\n${path}\n${ts}\n${hash}`), keys.privateKey)
      .toString('base64');
    return page.request.post(path, {
      headers: {
        'content-type': 'application/json',
        'x-homenet-agent': agentId,
        'x-homenet-ts': ts,
        'x-homenet-sig': sig,
      },
      data: body,
    });
  };
  const report = await signed('/api/v1/agent/report', {
    ts: new Date().toISOString(),
    system: {
      hostname: 'nas-01',
      os: 'DSM',
      osVersion: '7.2',
      platform: 'linux',
      arch: 'amd64',
      agentVersion: '0.1.0',
    },
    metrics: {
      cpuPct: 31,
      memUsedPct: 44,
      disks: [{ mount: '/volume1', totalBytes: 8e12, usedBytes: 5e12 }],
      nets: [{ name: 'LAN 1', rxBps: 720e6, txBps: 90e6 }],
    },
    interfaces: [
      { name: 'LAN 1', mac: '00:11:32:aa:bb:01', up: true, speedMbps: 1000, addrs: ['10.0.30.20/24'] },
    ],
  });
  expect(report.status()).toBe(200);
  expect(report.headers()['x-homenet-sig']).toBeTruthy();

  await page.reload();
  const nasRow = page.getByTestId('agent-row').filter({ hasText: 'nas-01' });
  await expect(nasRow.getByTestId('agent-status')).toHaveText('Online');

  // Live Monitor: agents, charts, alerts panel.
  await page.goto('/operations/monitor');
  await expect(page.getByTestId('monitor-agent')).toHaveCount(3);
  await expect(page.getByTestId('chart-cpu')).toBeVisible();

  // WAN: the seeded outage and the latency chart.
  await page.goto('/operations/wan');
  await expect(page.getByTestId('outages').locator('tbody tr')).toHaveCount(1);
  await expect(page.getByTestId('wan-chart')).toBeVisible();

  // Map overlays: the measured cable is 72% busy; nas-01 is up; the seeded tests draw paths.
  await page.goto('/network/map?overlay=utilization');
  await expect(page.getByTestId('map-utilization')).toContainText('72%');
  await page.goto('/network/map?overlay=status');
  await expect(page.getByTestId('map-status')).toContainText(/[1-9]\d* up/);
  await page.goto('/network/map?overlay=traceroute');
  await expect(page.getByTestId('map-traceroute')).toContainText('ha-green');
  await page.goto('/network/map?overlay=throughput');
  await expect(page.getByTestId('map-throughput')).toContainText('Received');

  // The device page: live status, charts, nothing left to approve on what was just applied.
  await page.goto('/inventory/devices');
  await page.getByRole('link', { name: 'nas-01' }).first().click();
  await page.getByRole('tab', { name: 'Monitoring' }).click();
  await expect(page.getByTestId('device-live')).toHaveText('Up');
  await expect(page.getByTestId('agent-charts')).toBeVisible();

  // Alert channels: tokens are named environment variables, never stored values.
  await page.goto('/settings/monitoring');
  await page.getByLabel('Enable ntfy').check();
  await page.getByLabel('ntfy URL').fill('http://ntfy.lan/homenet');
  await page.getByTestId('notify-ntfy').getByPlaceholder('e.g. NTFY_TOKEN').fill('NTFY_TOKEN');
  await page.getByTestId('notify-save').click();
  await expect(page.getByTestId('notify-ntfy')).toContainText("NTFY_TOKEN isn't set on the server");

  // Revoke: the key stops working at once.
  await page.goto('/connect/agents');
  await page.getByTestId('agent-row').filter({ hasText: 'nas-01' }).click();
  await page.getByRole('button', { name: 'Revoke' }).click();
  await page.getByTestId('confirm-agent').click();
  await expect(nasRow.getByTestId('agent-status')).toHaveText('Revoked');
  expect((await signed('/api/v1/agent/poll', {})).status()).toBeGreaterThanOrEqual(400);

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 15 ops: config diffs, maintenance, incidents, 3-2-1 backups, actions, discovery, playbook', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const origin = new URL(baseURL!).origin;
  const foreign = trackForeignRequests(page, origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // Config backups: the seeded switch has three versions; the newest changed outside a window.
  await page.goto('/operations/config-backups');
  await expect(page.getByTestId('config-target-row')).toHaveCount(2);
  await page.getByTestId('config-target-row').filter({ hasText: 'sw-core' }).click();
  await expect(page.getByTestId('config-version')).toHaveCount(3);
  await expect(page.getByTestId('config-version').first()).toContainText('unplanned');
  await expect(page.getByTestId('config-version').nth(1)).toContainText('planned');
  await expect(page.getByTestId('config-diff')).toContainText('set winbox address=10.0.0.0/8');
  // Secrets were masked before they were stored.
  await expect(page.getByTestId('config-diff')).not.toContainText('password=');

  // Maintenance and incidents.
  await page.goto('/operations/incidents');
  // The demo's two incidents, plus the one its family reports opened.
  await expect(page.getByTestId('incident-row')).toHaveCount(3);
  await page.getByTestId('add-window').click();
  await page.getByLabel('Title').fill('Swap the PoE switch');
  await page.getByTestId('save-window').click();
  await expect(page.getByTestId('window-row').filter({ hasText: 'Swap the PoE switch' })).toContainText(
    'Whole site',
  );
  await page.getByTestId('add-incident').click();
  await page.getByLabel('Title').fill('Wi-Fi drops upstairs');
  await page.getByLabel('Cause').fill('AP firmware bug');
  await page.getByTestId('save-incident').click();
  await expect(page.getByTestId('incident-row')).toHaveCount(4);
  await expect(page.getByTestId('incident-stats')).toContainText('Ongoing1');

  // Backups: 3-2-1 coverage with gaps; add a plan for the Pi-hole.
  await page.goto('/operations/backups');
  await expect(page.getByTestId('coverage-summary')).toContainText('Coverage');
  const piRow = page.getByTestId('coverage-row').filter({ hasText: 'pihole' });
  await expect(piRow).toContainText('No backup');
  await page.getByTestId('add-backup-plan').click();
  await page.getByLabel('Name').fill('Teleporter export');
  const subject = page.getByLabel('Subject', { exact: true });
  await subject.selectOption((await subject.locator('option', { hasText: 'pihole' }).getAttribute('value'))!);
  await page.getByLabel('Copy 1 location').fill('nas-01 /backups/pihole');
  await page.getByLabel('Copy 1 media').selectOption('nas');
  await page.getByLabel('Last run').fill('2026-01-01T02:00');
  await page.getByTestId('save-backup-plan').click();
  await expect(page.getByTestId('backup-plans')).toContainText('Teleporter export');
  await expect(piRow).not.toContainText('No backup');

  // A new agent whose host allows one script and discovery (its actions.json, reported by name).
  const siteId = (await (await page.request.get('/api/v1/sites')).json())[0].id as string;
  const pairing = await page.request.post('/api/v1/agents/pairings', { data: { siteId, name: 'ops-box' } });
  const code = (await pairing.json()).code as string;
  const keys = crypto.generateKeyPairSync('ed25519');
  const pub = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  const paired = await page.request.post('/api/v1/agent/pair', {
    data: { code, publicKey: pub, hostname: 'ops-box', platform: 'linux', arch: 'arm64', version: '0.1.0' },
  });
  const agentId = (await paired.json()).agentId as string;
  const signed = (path: string, payload: unknown) => {
    const body = JSON.stringify(payload);
    const ts = String(Date.now());
    const hash = crypto.createHash('sha256').update(body).digest('hex');
    const sig = crypto
      .sign(null, Buffer.from(`HOMENET-AGENT-1\nPOST\n${path}\n${ts}\n${hash}`), keys.privateKey)
      .toString('base64');
    return page.request.post(path, {
      headers: {
        'content-type': 'application/json',
        'x-homenet-agent': agentId,
        'x-homenet-ts': ts,
        'x-homenet-sig': sig,
      },
      data: body,
    });
  };
  const report = await signed('/api/v1/agent/report', {
    ts: new Date().toISOString(),
    system: { hostname: 'ops-box', os: 'Debian', platform: 'linux', arch: 'arm64', agentVersion: '0.1.0' },
    controls: { scripts: [{ id: 'hello', label: 'Say hello' }], discovery: true },
  });
  expect(report.status()).toBe(200);
  const nextJob = async () => {
    const poll = await signed('/api/v1/agent/poll', {});
    const jobs = (await poll.json()).jobs as Array<{ id: string; params: Record<string, unknown> }>;
    expect(jobs).toHaveLength(1);
    return jobs[0]!;
  };

  // Control is off until an owner turns it on; then only the allowlisted script is offered.
  await page.goto('/connect/agents');
  await page.getByTestId('agent-row').filter({ hasText: 'ops-box' }).click();
  await page.getByRole('tab', { name: 'Actions' }).click();
  await expect(page.getByTestId('agent-controls')).toContainText('Scripts hello');
  await expect(page.getByTestId('run-script')).toHaveCount(0);
  // A controlled checkbox: it flips once the server has saved the change.
  await page.getByTestId('control-enabled').click();
  await expect(page.getByTestId('control-enabled')).toBeChecked();
  await page.getByLabel('Script').selectOption('hello');
  await page.getByTestId('run-script').click();
  const action = await nextJob();
  expect(action.params).toMatchObject({ kind: 'action', action: 'script', target: 'hello' });
  await signed(`/api/v1/agent/jobs/${action.id}/result`, { ok: true, output: 'hello from ops-box' });
  await expect(page.getByTestId('action-jobs')).toContainText('hello from ops-box');

  // Discovery: a sweep from this agent; an unknown host lands in the queue and is approved.
  await page.getByTestId('sweep-cidrs').fill('10.0.20.0/24');
  await page.getByTestId('start-sweep').click();
  const sweep = await nextJob();
  expect(sweep.params).toMatchObject({ kind: 'discovery', cidrs: ['10.0.20.0/24'] });
  await signed(`/api/v1/agent/jobs/${sweep.id}/result`, {
    ok: true,
    hosts: [{ ip: '10.0.20.77', mac: '02:42:ac:11:00:77', hostname: 'kitchen-tablet.local', services: [] }],
  });
  await page.goto('/connect/discovery');
  const found = page.getByTestId('discovered-host').filter({ hasText: '10.0.20.77' });
  await expect(found).toBeVisible();
  await found.getByTestId('approve-host').click();
  await expect(page.getByLabel('Name')).toHaveValue('kitchen-tablet');
  await page.getByLabel('Type').selectOption('tablet');
  await page.getByTestId('confirm-approve').click();
  await expect(found).toHaveCount(0);
  await page.goto('/inventory/devices');
  await expect(page.getByRole('link', { name: 'kitchen-tablet' })).toBeVisible();

  // Power-loss playbook: a checklist run, one step ticked off by hand, then cancelled.
  await page.goto('/operations/power-playbook');
  await expect(page.getByTestId('playbook-shutdown')).toContainText('pve-01');
  await page.getByTestId('start-run').click();
  await expect(page.getByTestId('playbook-run')).toContainText('running');
  await page.getByTestId('step-done').first().click();
  await expect(page.getByTestId('run-step').first()).toContainText('done');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('playbook-run')).toHaveCount(0);

  // The device page's Backups tab.
  await page.goto('/inventory/devices');
  await page.getByRole('link', { name: 'sw-core' }).first().click();
  await page.getByRole('tab', { name: 'Backups' }).click();
  await expect(page.getByTestId('device-backups')).toContainText('sw-core export');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 16 integrations: proposals with approval, drift, paste, live data, blast radius', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const origin = new URL(baseURL!).origin;
  const foreign = trackForeignRequests(page, origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // The seeded OPNsense paste proposes a Lab VLAN, subnet and pool, and its IoT rule drifts.
  await page.goto('/connect/integrations');
  await expect(page.getByTestId('integration-row')).toHaveCount(3);
  await page.getByTestId('integration-row').filter({ hasText: 'OPNsense' }).click();
  const detail = page.getByTestId('integration-detail');
  await expect(detail).toBeVisible();
  const pool = page.getByTestId('proposal').filter({ hasText: '10.0.77.100' });
  await expect(pool).toBeVisible();
  // Ticking the pool ticks the VLAN and subnet it needs.
  await pool.locator('input[type=checkbox]').check();
  await page.getByTestId('apply-proposals').click();
  await expect(page.getByTestId('apply-result')).toContainText('3');
  await page.goto('/network/vlans');
  await expect(page.getByText('10.0.77.0/24').first()).toBeVisible();

  await page.goto('/connect/integrations');
  await page.getByTestId('integration-row').filter({ hasText: 'OPNsense' }).click();
  await page.getByRole('tab', { name: /Drift/ }).click();
  await expect(page.getByTestId('integration-drift')).toContainText('Allow IoT to anything');

  // Home Assistant: a new motion sensor to propose, and batteries in the data.
  await page.getByTestId('integration-row').filter({ hasText: 'Home Assistant' }).click();
  await page.getByRole('tab', { name: /Proposals/ }).click();
  await expect(
    page.getByTestId('proposal').filter({ hasText: 'Add Hallway motion sensor' }).first(),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Data' }).click();
  await expect(page.getByTestId('integration-data')).toContainText('Night mode');

  // A paste-only integration from scratch: Pi-hole stats pasted by hand.
  await page.getByTestId('add-integration').click();
  await page.getByLabel('Kind').selectOption('pihole');
  await page.getByLabel('Name').fill('Pi-hole (pasted)');
  await page.getByTestId('save-integration').click();
  await page.getByTestId('integration-row').filter({ hasText: 'Pi-hole (pasted)' }).click();
  await page.getByTestId('paste-integration').click();
  await page
    .getByTestId('paste-clients')
    .fill(JSON.stringify({ clients: [{ ip: '10.0.20.50', name: 'office-desktop', count: 4200 }] }));
  await page.getByTestId('paste-integration-submit').click();
  await page.getByRole('tab', { name: 'Data' }).click();
  await expect(page.getByTestId('integration-data')).toContainText('4200');

  // The device page's Live data tab shows the battery from Home Assistant.
  await page.goto('/inventory/devices');
  await page.getByRole('link', { name: 'sensor-front-door' }).first().click();
  await page.getByRole('tab', { name: 'Live data' }).click();
  await expect(page.getByTestId('device-integration-facts')).toContainText('18%');
  // Link history: the sensor's link through the bedroom bulb has been getting worse all week.
  const links = page.getByTestId('radio-links');
  await expect(links).toContainText('bedroom-lamp');
  await expect(links).toContainText('worse');

  // The map's blast radius: the Home Assistant hub takes its automations with it.
  await page.goto('/network/map?overlay=blast');
  const pick = page.getByLabel('Blast radius device');
  await pick.selectOption((await pick.locator('option', { hasText: 'ha-green' }).getAttribute('value'))!);
  await expect(page.getByTestId('blast-radius')).toContainText('Night mode');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('phase 17: API tokens + MCP, AI assistant, app backup, share links, kiosk, family page, closet', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const origin = new URL(baseURL!).origin;
  const foreign = trackForeignRequests(page, origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  // A fake OpenAI-compatible model on loopback: tool calls first, then an answer.
  const http = await import('node:http');
  const llm = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url?.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: 'fake' }] }));
      const body = JSON.parse(raw) as { messages: Array<{ role: string; content: string | null }> };
      const asked = body.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '';
      const toolDone = body.messages.at(-1)?.role === 'tool';
      const call = (name: string, args: unknown) =>
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    { id: 't1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
                  ],
                },
              },
            ],
          }),
        );
      const say = (content: string) =>
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
      if (asked.includes('NAS'))
        return toolDone
          ? say('If **nas-01** dies, its shares and backups go with it.')
          : call('blast_radius', { device: 'nas-01' });
      if (asked.includes('camera VLAN'))
        return toolDone
          ? say('I put a Cameras VLAN on a branch for you to review.')
          : call('propose_changes', {
              title: 'Camera VLAN (AI)',
              summary: 'Cameras on their own VLAN without internet.',
              changes: [
                { op: 'create', type: 'vlan', values: { vid: 160, name: 'Cameras-AI', internet: 'deny' } },
              ],
            });
      return say('I can only answer about the plan.');
    });
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  const llmUrl = `http://127.0.0.1:${(llm.address() as { port: number }).port}/v1`;

  try {
    await page.goto('/login');
    await page.locator('#login-user').fill(OWNER.user);
    await page.locator('#login-pass').fill(OWNER.pass);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/overview/);

    // ---- API token with the MCP scope, used against /mcp ----
    await page.goto('/connect/api');
    await page.getByLabel('Name', { exact: true }).first().fill('Claude Desktop');
    await page.getByRole('checkbox', { name: 'MCP' }).check();
    await page.getByRole('button', { name: 'Create token' }).click();
    const token = (await page.getByTestId('new-token').textContent())!.trim();
    expect(token).toMatch(/^hnp_/);
    const tools = await page.request.post('/mcp', {
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect((await tools.json()).result.tools).toHaveLength(9);
    await expect(page.getByRole('heading', { name: 'MCP server' })).toBeVisible();

    // ---- AI assistant against the fake model ----
    await page.goto('/connect/assistant');
    await page.getByLabel('Base URL').fill(llmUrl);
    await page.getByLabel('Model', { exact: true }).fill('fake');
    await page.getByRole('checkbox', { name: 'Assistant on' }).check();
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'What breaks if the NAS dies?' }).click();
    const answer = page.getByTestId('assistant-answer').first();
    await expect(answer).toContainText('its shares and backups');
    await expect(answer.getByRole('link', { name: 'nas-01' })).toBeVisible();
    await expect(answer).toContainText('blast_radius');
    await page.getByLabel('Message').fill('Plan a camera VLAN and give me a parts list.');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByTestId('assistant-answer').nth(1)).toContainText('Camera VLAN (AI)');
    await page.getByRole('button', { name: 'Review branch' }).click();
    await expect(page).toHaveURL(/\/build\/branches/);
    await expect(page.getByText('Camera VLAN (AI)').first()).toBeVisible();
    // Back to main: the proposal never touched it.
    const vlans = await page.request.get(`/api/v1/vlans?siteId=${await siteIdOf(page)}`);
    expect(JSON.stringify(await vlans.json())).not.toContain('Cameras-AI');

    // ---- App backup + restore test ----
    await page.goto('/settings/backup');
    await page.getByRole('button', { name: 'Back up now' }).click();
    await page.getByRole('button', { name: 'Restore test' }).first().click();
    await expect(page.getByText('restores').first()).toBeVisible({ timeout: 30_000 });

    // ---- A read-only share link for the racks view, opened with no login ----
    await page.goto('/settings/users');
    await page.getByLabel('Name', { exact: true }).last().fill('For the electrician');
    await page.getByLabel('Shows').selectOption('racks');
    await page.getByRole('button', { name: 'Create link' }).click();
    const shareUrl = (await page.getByTestId('share-url').textContent())!.trim();
    expect(shareUrl).toContain('/build/racks?share=');
    const guest = await browser.newContext();
    const gp = await guest.newPage();
    const guestForeign = trackForeignRequests(gp, origin);
    const guestErrors: string[] = [];
    gp.on('console', (m) => m.type() === 'error' && guestErrors.push(m.text()));
    gp.on('response', (r) => r.status() >= 400 && guestErrors.push(`${r.status()} ${r.url()}`));
    await gp.goto(shareUrl);
    await expect(gp.getByText('Read-only shared view')).toBeVisible();
    await expect(gp).toHaveURL(/\/build\/racks$/);
    await expect(gp.getByRole('img', { name: 'Closet rack elevation' })).toBeVisible();
    // Guests get only what works for them: no write buttons, and only exports made in the browser.
    await expect(gp.getByRole('button', { name: 'New rack' })).toHaveCount(0);
    await expect(gp.getByRole('button', { name: /Save as template/ })).toHaveCount(0);
    await gp.getByRole('main').getByRole('button', { name: 'Export' }).click();
    await expect(gp.getByRole('menuitem', { name: 'SVG' })).toBeVisible();
    await expect(gp.getByRole('menuitem', { name: /Print to PDF/ })).toHaveCount(0);
    await gp.keyboard.press('Escape');
    // Anything outside the link is refused by the server, whatever the UI does.
    const share = shareUrl.split('share=')[1]!;
    expect((await gp.request.get('/api/v1/users', { headers: { 'x-homenet-share': share } })).status()).toBe(
      403,
    );

    // ---- Kiosk link and the family page ----
    await page.goto('/settings/kiosk');
    await page.getByRole('checkbox', { name: 'Family page on' }).check();
    await page.getByLabel('Who to ask').fill('Alex');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).last().fill('Hallway tablet');
    await page.getByRole('button', { name: 'Create link' }).click();
    const kioskUrl = (await page.getByTestId('share-url').textContent())!.trim();
    expect(kioskUrl).toContain('/kiosk?share=');
    await gp.goto(kioskUrl);
    await expect(gp.getByTestId('kiosk')).toBeVisible();
    await expect(gp.getByTestId('kiosk')).toContainText('Devices');
    const family = await browser.newContext();
    const fp = await family.newPage();
    await fp.goto('/status');
    await expect(fp.getByTestId('family-status')).toContainText('Alex');
    expect(guestForeign, 'share pages left the origin').toEqual([]);
    // Only the deliberate /users probe above is refused; the shared pages ask for nothing else they can't have.
    expect(guestErrors.filter((e) => !e.includes('/api/v1/users'))).toEqual([]);
    await guest.close();
    await family.close();

    // ---- Closet: find a switch, look up a port, leave a note ----
    await page.goto('/inventory/closet');
    await page.getByLabel('Find a device').fill('sw-core');
    await page.getByRole('button', { name: /^sw-core/ }).click();
    await page.getByLabel('Port').fill('sfp-plus1');
    await expect(page.getByRole('listitem').filter({ hasText: 'sfp-plus1' })).toContainText(
      /fw-01|pve-01|sw-poe/,
    );
    await page.getByLabel('Notes').fill('Checked in closet mode');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Notes saved')).toBeVisible();
    await page.getByRole('button', { name: 'Closet mode' }).click(); // back to normal targets
  } finally {
    llm.close();
  }

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('new-device checklist: VLAN, fixed address, cloud, password, firmware as approved plan changes', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const origin = new URL(baseURL!).origin;
  const foreign = trackForeignRequests(page, origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // The seeded camera Home Assistant reported: suggestions put it on the Cameras VLAN with a reservation.
  await page.goto('/inventory/new-devices');
  await expect(page.getByTestId('onboarding-list')).toContainText('cam-backyard');
  await expect(page.getByTestId('onboarding-list')).toContainText('from Home Assistant');
  // Devices approved from discovery and integrations earlier in this run are waiting too.
  await page
    .getByTestId('onboarding-list')
    .getByRole('button', { name: /cam-backyard/ })
    .click();
  await expect(page.getByTestId('onboarding-checklist')).toContainText('cam-backyard');
  const changes = page.getByTestId('onboarding-changes');
  await expect(changes).toContainText('Move to Cameras (VLAN 50)');
  await expect(changes).toContainText(/Give it 10\.0\.50\.\d+ on 10\.0\.50\.0\/24 as a DHCP reservation/);
  await page.locator('#ob-password').selectOption('yes');
  await page.getByLabel('Login kept in').fill('Vaultwarden: cam-backyard admin');
  await page.getByLabel('Installed firmware').fill('5.7.1');
  await page.getByLabel('Newest firmware').fill('5.7.1');
  await expect(changes).toContainText('Login kept in: Vaultwarden: cam-backyard admin');
  await expect(changes).toContainText('Firmware 5.7.1 is current');
  await page.getByRole('button', { name: 'Apply 4 changes' }).click();
  await expect(page.getByTestId('onboarding-list')).not.toContainText('cam-backyard');
  const site = await siteIdOf(page);
  const devices = (await (await page.request.get(`/api/v1/devices?siteId=${site}`)).json()) as Array<{
    id: string;
    name: string;
    credentialRef: string | null;
  }>;
  const cam = devices.find((d) => d.name === 'cam-backyard')!;
  expect(cam.credentialRef).toBe('Vaultwarden: cam-backyard admin');
  const ips = (await (await page.request.get(`/api/v1/ips?siteId=${site}`)).json()) as Array<{
    address: string;
    kind: string;
    deviceId: string | null;
  }>;
  expect(ips.filter((ip) => ip.deviceId === cam.id).map((ip) => ip.kind)).toEqual(['reservation']);

  // Any device can be put through the checklist from its action menu.
  await page.goto('/inventory/devices');
  await page.getByRole('button', { name: 'Actions for living-tv' }).click();
  await page.getByRole('menuitem', { name: 'New-device checklist' }).click();
  await expect(page).toHaveURL(/\/inventory\/new-devices\?device=/);
  await expect(page.getByTestId('onboarding-checklist')).toContainText('living-tv');
  await expect(page.getByTestId('onboarding-list')).toContainText('living-tv');
  await page.getByRole('button', { name: 'Close checklist' }).click();
  await expect(page.getByTestId('onboarding-list')).not.toContainText('living-tv');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('wi-fi survey: imported readings on the plan and calibrated wall losses', async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const origin = new URL(baseURL!).origin;
  const foreign = trackForeignRequests(page, origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // The seeded walkthrough reads weaker than predicted through drywall: the fit says so.
  await page.goto('/network/wifi?tab=survey');
  await expect(page.getByTestId('survey-readings-table')).toContainText('Walkthrough 2026-12-14');
  const fit = page.getByTestId('survey-fit');
  await expect(fit).toContainText(/drywall/i);
  await fit.getByRole('button', { name: 'Apply to predictions' }).click();
  await expect(page.getByTestId('survey-calibration')).toContainText(/Calibrated from \d+ readings/);

  // A pasted CSV is previewed, then imported.
  await page.locator('#survey-csv').fill('Location,Signal (dBm),Frequency (MHz)\nOffice,-58,5180\n');
  await page.getByRole('button', { name: 'Read file' }).click();
  await expect(page.getByTestId('survey-preview')).toContainText('1 of 1 rows can be imported');
  await page.getByRole('button', { name: 'Import 1 reading' }).click();
  await expect(page.getByTestId('survey-preview')).toHaveCount(0);
  await expect(page.getByTestId('survey-readings-table')).toContainText('-58');

  // The readings sit next to the predicted heatmap on the floor plan.
  await page.goto('/build/floor-planner?heatmap=5');
  await expect(page.getByTestId('heatmap')).toBeVisible();
  await expect(page.getByTestId('survey-readings')).toBeAttached();
  await expect(page.getByTestId('survey-summary')).toContainText(/survey readings? here/);

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('network sheet: VLAN cards, panels, options, PNG and PDF', async ({ page, baseURL }) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  await page.goto('/network/sheet');
  const sheet = page.getByTestId('network-sheet');
  await expect(sheet).toContainText('VLAN 30 · Servers');
  await expect(sheet).toContainText('10.0.30.53');
  await expect(sheet).toContainText('Core services');
  await expect(sheet).toContainText('Pi-hole');
  await expect(sheet).toContainText('ap-garage (planned)');
  await page.getByLabel('Planned devices').uncheck();
  await expect(sheet).not.toContainText('ap-garage');

  const png = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: 'PNG' }).click();
  expect((await png).suggestedFilename()).toMatch(/network-sheet\.png$/);

  const pdf = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Print' }).click();
  await page.getByTestId('print-go').click();
  const fs = await import('node:fs');
  expect(
    fs
      .readFileSync((await (await pdf).path())!)
      .subarray(0, 5)
      .toString(),
  ).toBe('%PDF-');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('guided first plan: answers, live plan, budget, create VLANs and a build', async ({ page, baseURL }) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  await page.goto('/build/first-plan');
  const plan = page.getByTestId('first-plan');
  await expect(plan).toContainText('Networks (VLANs)');
  await expect(plan).not.toContainText('Cameras');
  await page.getByLabel('Cameras').fill('3');
  await expect(plan).toContainText('PoE camera, 8 MP');
  await expect(plan).toContainText('8-channel recorder (NVR)');
  await expect(plan.getByRole('row', { name: /50 Cameras/ })).toContainText('exists');

  await page.getByLabel('Floors').fill('2');
  await expect(plan).toContainText('Upstairs: 2 APs');
  await page.getByLabel('Budget (USD)').fill('500');
  await expect(page.getByTestId('first-plan-budget')).toContainText('over your budget');
  await expect(page.getByTestId('first-plan-budget')).toContainText('Leave out');

  await page.getByRole('button', { name: 'Create this plan' }).click();
  await expect(page.getByRole('status')).toContainText('Added 0 VLANs');
  await page.getByRole('link', { name: 'Open the build' }).click();
  await expect(page).toHaveURL(/\/build\/part-picker\?build=/);
  await expect(page.getByText('PoE bullet camera, 8 MP').first()).toBeVisible();

  // The answers are kept for next time.
  await page.goto('/build/first-plan');
  await expect(page.getByLabel('Cameras')).toHaveValue('3');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('cameras: storage per recorder, coverage, edit a view, floor plan layer', async ({ page, baseURL }) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  await page.goto('/security/cameras');
  const recorders = page.getByTestId('recorders');
  await expect(recorders).toContainText('nas-01');
  await expect(recorders).toContainText('2 cameras');
  await expect(page.getByTestId('camera-coverage')).toContainText('Garage');
  const porch = page.locator('tr[data-camera="cam-porch"]');
  await expect(porch).toContainText('Motion');
  await expect(porch).toContainText('VLAN 50');

  // Keep the porch recordings for 7 days, all the time: 8 Mbps × 7 days ≈ 605 GB.
  await porch.getByRole('button', { name: 'Edit cam-porch' }).click();
  await page.locator('#cv-mode').selectOption('continuous');
  await page.locator('#cv-days').fill('7');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(porch).toContainText('All the time · 7 days');
  await expect(porch).toContainText('605 GB');

  // The views and blind spots on the floor plan.
  await page.getByRole('link', { name: 'Show on the floor plan' }).click();
  await expect(page).toHaveURL(/cameras=1/);
  const layer = page.getByTestId('camera-layer');
  await expect(layer.locator('polygon[data-camera="cam-driveway"]')).toHaveCount(1);
  await expect(layer.locator('polygon[data-camera="cam-porch"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Camera views' }).click();
  await expect(page.getByTestId('camera-layer')).toHaveCount(0);

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('bandwidth: internet, cables, access points, and a slow TV port after a profile change', async ({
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

  await page.goto('/network/bandwidth');
  await expect(page.getByTestId('bandwidth-wan')).toContainText('FiberNet');
  const links = page.getByTestId('bandwidth-links');
  await expect(links.locator('tr[data-link="sw-core"]')).toContainText('fw-01');
  await expect(links.locator('tr[data-link="cam-driveway"]')).toContainText('↑ 8 Mbps');
  await expect(page.getByTestId('bandwidth-aps')).toContainText('ap-living');
  await expect(page.getByLabel('Phones not in the inventory')).toHaveValue('4');

  // A TV that pulls 90 Mbps fills its 100 Mbps port.
  await page.getByLabel('TV / Media peak down').fill('90');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(links.locator('tr[data-link="living-tv"]')).toContainText('90%');
  await expect(page.getByTestId('bandwidth-warnings')).toContainText('living-tv at 90% of 100 Mbps');

  // Back to the defaults.
  await page.getByRole('button', { name: 'Defaults' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(links.locator('tr[data-link="living-tv"]')).toContainText('25%');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('backup internet: scenarios, switching the 5G backup to automatic, and the playbook card', async ({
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

  await page.goto('/network/backup-internet');
  await expect(page.locator('[data-wan="FiberNet"]')).toContainText('ISP modem');
  await expect(page.locator('[data-wan="5G backup"]')).toContainText('switched by hand');
  const isp = page.locator('[data-scenario="isp"]');
  await expect(isp).toContainText('Needs someone to switch');
  await expect(page.locator('[data-scenario="power"]')).toContainText('DNS on pihole (no UPS)');
  await expect(page.getByTestId('backup-recommendations')).toContainText('fail over to 5G backup by itself');

  // The router fails over by itself: an ISP outage no longer needs anyone home.
  await page.getByRole('button', { name: 'Edit 5G backup' }).click();
  await page.locator('#wl-failover').selectOption('automatic');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(isp).toContainText('Online');
  await expect(page.locator('[data-wan="5G backup"]')).toContainText('switches over by itself');
  await expect(page.getByTestId('backup-recommendations')).not.toContainText('by itself, so nobody');

  // Back as it was.
  await page.getByRole('button', { name: 'Edit 5G backup' }).click();
  await page.locator('#wl-failover').selectOption('manual');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(isp).toContainText('Needs someone to switch');

  await page.goto('/operations/power-playbook');
  await expect(page.getByTestId('playbook-internet')).toContainText('Internet during a power cut');
  await expect(page.getByTestId('playbook-internet')).toContainText('pihole');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('subscriptions: totals, reminders and checks, and adding, cancelling and deleting one', async ({
  page,
  baseURL,
}) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('dialog', (d) => d.accept());

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  await page.goto('/docs/subscriptions');
  const totals = page.getByTestId('sub-totals');
  await expect(totals).toContainText('$283.14');
  const attention = page.getByTestId('sub-attention');
  await expect(attention).toContainText('VPN: the free trial ends in 3 days');
  await expect(attention).toContainText('Family domain name expires in 20 days');
  await expect(attention).toContainText('Router security add-on is for old-router, which is retired');
  await expect(attention).toContainText('2 cloud storage plans');
  await expect(page.locator('tr[data-sub="FiberNet"]')).toContainText('$70.00/mo');
  await expect(page.locator('tr[data-sub="Smart home remote access"]')).toContainText('$5.42/mo');

  // A new monthly plan adds to the total.
  await page.getByRole('button', { name: 'Add a subscription' }).click();
  await page.locator('#sub-name').fill('Local newspaper');
  await page.locator('#sub-category').selectOption('other');
  await page.locator('#sub-cost').fill('10');
  await page.locator('#sub-paid').fill('Joint Visa');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(totals).toContainText('$293.14');
  await expect(page.locator('tr[data-sub="Local newspaper"]')).toContainText('Joint Visa');

  // Cancelled plans stay listed but leave the total.
  await page.getByRole('button', { name: 'Edit Local newspaper' }).click();
  await page.locator('#sub-status').selectOption('cancelled');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(totals).toContainText('$283.14');
  await expect(page.locator('tr[data-sub="Local newspaper"]')).toContainText('Cancelled');

  await page.getByRole('button', { name: 'Delete Local newspaper' }).click();
  await expect(page.locator('tr[data-sub="Local newspaper"]')).toHaveCount(0);

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('deals: price watches with history, and offers checked against the bills', async ({ page, baseURL }) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('dialog', (d) => d.accept());

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // Price checks start off; the demo prices were typed in. (Nothing here turns them on: the
  // demo shops are example.com addresses.)
  await page.goto('/build/deals');
  await expect(page.getByTestId('deal-settings')).toContainText('Price checks are off. Nothing is fetched.');
  const drive = page.locator('[data-watch="WD Red Plus 8 TB"]');
  await expect(drive).toContainText('$159.99');
  await expect(drive).toContainText('Lowest seen');
  await expect(drive).toContainText('$30.00 since the last price');
  await expect(drive.getByRole('button', { name: 'Check now' })).toBeDisabled();

  // A target at or above today's price marks it.
  await page.getByRole('button', { name: 'Edit WD Red Plus 8 TB watch' }).click();
  await page.locator('#pw-target').fill('160');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(drive).toContainText('At target');

  // Bill check: the demo offers against the subscriptions and the internet bill.
  await page.getByRole('tab', { name: 'Bill check' }).click();
  await expect(page).toHaveURL(/tab=bills/);
  const summary = page.getByTestId('bill-summary');
  await expect(summary).toContainText('$80.00');
  await expect(page.locator('tr[data-offer="4 lines, unlimited data"]')).toContainText('Family phone plan');
  await expect(page.locator('tr[data-offer="Cable 300 intro deal"]')).toContainText(
    'Slower: 300 Mbps against 1000 Mbps now.',
  );
  await expect(page.locator('tr[data-offer="Music duo plan"]')).toContainText('Expired');

  await page.getByRole('button', { name: 'Add an offer' }).click();
  await page.locator('#of-name').fill('Prepaid 5G');
  await page.locator('#of-category').selectOption('mobile');
  await page.locator('#of-monthly').fill('90');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(summary).toContainText('$90.00');
  await page.getByRole('button', { name: 'Delete Prepaid 5G' }).click();
  await expect(page.locator('tr[data-offer="Prepaid 5G"]')).toHaveCount(0);
  await expect(summary).toContainText('$80.00');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('insurance report: totals, gaps, a receipt making an item claim-ready, and the PDF', async ({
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

  await page.goto('/docs/insurance');
  // Earlier tests add devices and spares, so the figures come from the API rather than the seed.
  const siteId = (await (await page.request.get('/api/v1/sites')).json())[0].id as string;
  const report = async () =>
    (await (await page.request.get(`/api/v1/docs/insurance?siteId=${siteId}`)).json()).report as {
      totals: { items: number; valueCents: number; paidCents: number };
      readyPct: number;
    };
  const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
  const before = await report();
  expect(before.totals.valueCents).toBeGreaterThanOrEqual(519397);
  const totals = page.getByTestId('ins-totals');
  await expect(totals).toContainText(usd(before.totals.valueCents));
  await expect(totals).toContainText(usd(before.totals.paidCents));
  await expect(totals).toContainText(`${before.readyPct}%`);
  await expect(page.locator('#ins-policy')).toHaveValue('HO-DEMO-000000');
  const ap = page.locator('tr[data-item="ap-living"]');
  await expect(ap).toContainText('U6P-DEMO-1A2B');
  await expect(ap).toContainText('catalog price');
  await expect(page.locator('tr[data-item="pp-01"]')).toHaveCount(0);

  // A receipt on the TV: it was the only thing missing.
  const tv = page.locator('tr[data-item="living-tv"]');
  await expect(tv).toContainText('Receipt');
  await page.getByRole('button', { name: 'Receipts for living-tv' }).click();
  await page.getByLabel('Add a receipt or photo').setInputFiles({
    name: 'tv-receipt.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 receipt'),
  });
  await expect(page.getByRole('dialog')).toContainText('tv-receipt.pdf');
  await page.keyboard.press('Escape');
  await expect(tv).toContainText('Ready');
  const after = await report();
  expect(after.readyPct).toBe(Math.round((100 * 1) / after.totals.items));
  await expect(totals).toContainText(`${after.readyPct}%`);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('ins-pdf').click()]);
  expect(download.suggestedFilename()).toMatch(/insurance-inventory\.pdf$/);

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

test('offline: installable, and device, rack and patch-panel pages readable with no connection', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const origin = new URL(baseURL!).origin;
  const foreign = trackForeignRequests(page, origin);
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // Installable: a manifest with icons, and a service worker that keeps the app.
  const manifest = (await (await page.request.get('/manifest.webmanifest')).json()) as {
    display: string;
    icons: Array<{ src: string }>;
  };
  expect(manifest.display).toBe('standalone');
  for (const icon of manifest.icons) expect((await page.request.get(icon.src)).ok()).toBe(true);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));

  // Keeping a copy is off in a plain browser tab until asked for; turning it on fetches the site.
  await page.goto('/settings/offline');
  const copy = page.getByTestId('offline-copy');
  await copy.getByLabel('Keep a copy on this device').check();
  await expect(copy).toContainText(/\d+ devices, \d+ racks, [1-9]\d* patch panels/);
  await expect(copy.getByRole('button', { name: 'Update copy now' })).toBeEnabled();

  const site = await siteIdOf(page);
  const devices = (await (await page.request.get(`/api/v1/devices?siteId=${site}`)).json()) as Array<{
    id: string;
    name: string;
    type: string;
  }>;
  const fw = devices.find((d) => d.name === 'fw-01')!;
  const panel = devices.find((d) => d.name === 'pp-01')!;
  const detail = (await (await page.request.get(`/api/v1/devices/${fw.id}`)).json()) as {
    interfaces: Array<{ name: string }>;
  };
  const racks = (await (await page.request.get(`/api/v1/racks?siteId=${site}`)).json()) as Array<{
    id: string;
    name: string;
  }>;

  // No connection: the app opens from the service worker and the pages from the copy, read-only.
  await context.setOffline(true);
  await page.goto(`/inventory/devices/${fw.id}?tab=ports`);
  await expect(page.getByTestId('offline-chip')).toBeVisible();
  await expect(page.getByRole('heading', { name: /fw-01/ })).toBeVisible();
  await expect(page.getByRole('main')).toContainText(detail.interfaces[0]!.name);
  await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);

  await page.goto(`/build/racks?rack=${racks[0]!.id}`);
  await expect(page.getByRole('main')).toContainText(racks[0]!.name);
  await expect(page.getByTestId('offline-chip')).toBeVisible();

  await page.goto(`/inventory/cabling?tab=panels&panel=${panel.id}`);
  await expect(page.getByRole('main')).toContainText('pp-01');

  // Back online: the chip goes and editing comes back.
  await context.setOffline(false);
  await page.goto(`/inventory/devices/${fw.id}`);
  await expect(page.getByTestId('offline-chip')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit' })).toBeVisible();

  // Turning it off deletes the copy.
  await page.goto('/settings/offline');
  await copy.getByLabel('Keep a copy on this device').uncheck();
  await expect(copy).not.toContainText('Holds');

  expect(foreign, 'requests left the app origin').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

async function siteIdOf(page: Page): Promise<string> {
  const sites = (await (await page.request.get('/api/v1/sites')).json()) as Array<{ id: string }>;
  return sites[0]!.id;
}

test('family problem report: sent from the status page, lands on an incident with an alert', async ({
  page,
  browser,
  baseURL,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);
  const put = await page.request.put('/api/v1/settings/status-page', {
    data: { familyEnabled: true, familyReports: true },
  });
  expect(put.ok()).toBe(true);

  // Someone in the house, not signed in.
  const family = await browser.newContext();
  const fp = await family.newPage();
  const foreign = trackForeignRequests(fp, new URL(baseURL!).origin);
  await fp.goto('/status');
  await fp.getByRole('button', { name: /Something not working/ }).click();
  const form = fp.getByTestId('report-form');
  await form.getByLabel("It's really slow").check();
  await form.getByLabel(/Where are you/).fill('Den');
  await form.getByLabel(/Your name/).fill('Robin');
  await form.getByLabel(/Anything else/).fill('Streaming keeps buffering');
  await form.getByRole('button', { name: 'Send' }).click();
  await expect(fp.getByTestId('report-sent')).toContainText('has been told');
  expect(foreign, 'family page left the origin').toEqual([]);
  await family.close();

  // The owner sees it under the bell and on the incident.
  const siteId = await siteIdOf(page);
  const alerts = (await (await page.request.get(`/api/v1/alerts?siteId=${siteId}`)).json()) as Array<{
    source: string;
    message: string;
    status: string;
  }>;
  expect(alerts.find((a) => a.source === 'family:report' && a.status === 'open')?.message).toBe(
    'Robin reports slow internet in Den.',
  );
  await page.goto('/operations/incidents');
  const row = page.getByTestId('incident-row').filter({ hasText: 'Family report: slow internet (Den)' });
  await expect(row.getByTestId('family-reports')).toContainText('Robin');
  await expect(row.getByTestId('family-reports')).toContainText('Streaming keeps buffering');
  // The demo's joined reports from last week show under their own incident.
  await expect(
    page
      .getByTestId('incident-row')
      .filter({ hasText: 'Wi-Fi weak or dropping' })
      .getByTestId('family-reports'),
  ).toContainText('Sam');

  // Closing the incident clears the alert.
  await row.getByRole('button', { name: 'Resolved now' }).click();
  await expect(row.getByRole('button', { name: 'Resolved now' })).toHaveCount(0);
  const after = (await (await page.request.get(`/api/v1/alerts?siteId=${siteId}`)).json()) as Array<{
    source: string;
    status: string;
  }>;
  expect(after.filter((a) => a.source === 'family:report' && a.status === 'open')).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('security advisories: matches, dismissing one, a CSV import and the device tab', async ({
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

  await page.goto('/security/advisories');
  const rows = page.getByTestId('advisory-rows');
  const swCore = rows.locator('tr[data-device="sw-core"][data-advisory="DEMO-2026-0001"]');
  await expect(swCore).toContainText('Affected');
  await expect(swCore).toContainText('in the affected range');
  await expect(page.getByTestId('advisory-stats')).toContainText('Affected');
  // The KEV download is off until the owner turns it on.
  await expect(page.getByTestId('advisory-sources')).toContainText('Demo: 4 advisories');
  await expect(page.getByRole('button', { name: 'Download now' })).toHaveCount(0);

  // Dismiss the vendor-wide TP-Link notice on the spare switch.
  const spare = rows.locator('tr[data-device="sw-spare-8p"][data-advisory="DEMO-2026-0004"]');
  await spare.getByRole('button', { name: 'Dismiss' }).click();
  const dialog = page.getByTestId('dismiss-dialog');
  await dialog.getByLabel('Not affected').check();
  await dialog.getByLabel('Note').fill('TL-SG108E is not in the bulletin');
  await dialog.getByRole('button', { name: 'Dismiss' }).click();
  await expect(spare).toHaveCount(0); // hidden under "Not dismissed"
  await page.getByLabel('Show').selectOption('dismissed');
  await expect(spare).toContainText('TL-SG108E is not in the bulletin');
  await page.getByLabel('Show').selectOption('open');

  // A vendor CSV with versions: the NAS is past the fix, the printer isn't.
  await page.getByTestId('advisory-file').setInputFiles({
    name: 'vendor.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'id,vendor,product,affected,fixed,severity\n' +
        'PSA-E2E-1,Synology,DSM,< 7.2.2-72806,7.2.2-72806,high\n' +
        'PSA-E2E-2,Brother,HL-L2350DW,<= 1.70,1.71,medium\n',
    ),
  });
  await expect(page.getByTestId('import-result')).toContainText('CSV: 2 added');
  await expect(rows.locator('tr[data-advisory="PSA-E2E-1"]')).toHaveCount(0);
  // (Earlier tests leave two copies of the printer; both match.)
  await expect(rows.locator('tr[data-advisory="PSA-E2E-2"]').first()).toContainText(
    'No installed version recorded',
  );

  // The device's own Security tab lists what hits it.
  await swCore.getByRole('link', { name: 'sw-core' }).click();
  await expect(page.getByTestId('device-advisories')).toContainText('DEMO-2026-0001');

  const siteId = await siteIdOf(page);
  const alerts = (await (await page.request.get(`/api/v1/alerts?siteId=${siteId}`)).json()) as Array<{
    source: string;
    message: string;
  }>;
  expect(alerts.filter((a) => a.source === 'advisories').map((a) => a.message)).toContain(
    'sw-core is affected by a security advisory: DEMO-2026-0001.',
  );
  expect(foreign, 'advisories page left the origin').toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('gas prices extension: location through the app, the key message, and the price log', async ({
  page,
  baseURL,
}) => {
  const foreign = trackForeignRequests(page, new URL(baseURL!).origin);
  await page.context().grantPermissions(['geolocation'], { origin: new URL(baseURL!).origin });
  await page.context().setGeolocation({ latitude: 39.7512345, longitude: -104.9912345 });
  await page.goto('/login');
  await page.locator('#login-user').fill(OWNER.user);
  await page.locator('#login-pass').fill(OWNER.pass);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/overview/);

  // Offered, not installed. The review shows the location permission and where the key comes from.
  await page.goto('/connect/extensions');
  const card = page.getByTestId('ext-homenet.fuel-prices');
  await expect(card).toContainText('Not installed');
  await card.getByTestId('ext-install').click();
  await expect(page.getByTestId('perm-location')).toContainText('Your location');
  await expect(page.getByTestId('perm-network')).toContainText('high');
  await expect(page.getByText(/HOMENET_EXT_ environment variable/)).toBeVisible();
  await page.getByTestId('approve-install').click();
  await expect(card.getByTestId('ext-state')).toHaveText('Enabled');

  await page.goto('/build/homenet-fuel-prices-prices');
  const f = page.frameLocator('[data-testid="ext-frame-homenet.fuel-prices-prices"]');
  await expect(f.locator('#rows')).toContainText('No search yet');

  // The app gets the position for the sandboxed frame; with no key set, nothing is sent and it says why.
  await f.locator('#locate').click();
  await expect(f.locator('#msg')).toContainText(
    "set HOMENET_EXT_GOOGLE_PLACES_KEY in the server's environment",
  );
  await f.locator('#place').fill('80202');
  await f.locator('#search').click();
  await expect(f.locator('#msg')).toContainText('HOMENET_EXT_GOOGLE_PLACES_KEY');

  // The log needs no key.
  await expect(f.locator('#log-rows')).toContainText('No prices logged yet');
  await f.locator('#l-station').fill('Corner Shell');
  await f.locator('#l-price').fill('3.19 9/10');
  await f.locator('#l-add').click();
  await expect(f.locator('#cheapest')).toContainText('Regular: $3.199 at Corner Shell');
  await f.locator('#l-station').fill('Gas-N-Go');
  await f.locator('#l-grade').selectOption('diesel');
  await f.locator('#l-price').fill('$3.89');
  await f.locator('#l-add').click();
  await expect(f.locator('#cheapest')).toContainText('Diesel: $3.890 at Gas-N-Go');
  await f.locator('#l-station').fill('Typo Fuel');
  await f.locator('#l-price').fill('99');
  await f.locator('#l-add').click();
  await expect(f.locator('#log-msg')).toContainText('price per gallon');
  await f.locator('#log-rows tr', { hasText: 'Gas-N-Go' }).getByRole('button', { name: 'Delete' }).click();
  await expect(f.locator('#log-rows')).not.toContainText('Gas-N-Go');
  await expect(f.locator('#log-rows tr')).toHaveCount(1);
  expect(foreign, 'gas prices page left the origin').toEqual([]);
});
