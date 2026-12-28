/**
 * HomeNet Planner's desktop app: HomeNet in its own window, with a tray icon that keeps it running
 * for phones, agents and kiosks after the window is closed. The server is the portable app's,
 * started as a child process (see server.ts); the window only shows it.
 *
 * Local-first: the window talks to that server and nothing else. Links elsewhere open in the default
 * browser, other requests are cancelled, and the app has no auto-update or crash reporting.
 */
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeImage,
  Notification,
  screen,
  session,
  shell,
  Tray,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { HomeNetServer, ServerError, type ServerInfo } from './server.js';
import { allowRequest, classifyNavigation, restoreBounds, windowUrl, type Bounds } from './urls.js';

const PRODUCT = 'HomeNet Planner';
const startHidden = process.argv.includes('--hidden');
/** `HomeNet Planner.exe --quit` stops the running copy cleanly (for scripts and updates), then exits. */
const quitOnly = process.argv.includes('--quit');
const canStartAtLogin = process.platform === 'win32' || process.platform === 'darwin';

/** Small things the app remembers between runs (not HomeNet's data, which the server keeps). */
interface Prefs {
  bounds?: Partial<Bounds>;
  maximized?: boolean;
  trayHintShown?: boolean;
}
const prefsFile = () => path.join(app.getPath('userData'), 'desktop.json');
function readPrefs(): Prefs {
  try {
    return JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) as Prefs;
  } catch {
    return {};
  }
}
function writePrefs(p: Prefs): void {
  try {
    fs.mkdirSync(path.dirname(prefsFile()), { recursive: true });
    fs.writeFileSync(prefsFile(), JSON.stringify(p, null, 2));
  } catch {
    // Not worth bothering anyone about.
  }
}

/** The bundled server: next to the app when installed, or a portable build folder when developing. */
function bundleDir(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'homenet');
  const dir = process.env.HOMENET_BUNDLE;
  if (!dir) throw new Error('Set HOMENET_BUNDLE to a portable build folder (pnpm portable makes one).');
  return path.resolve(dir);
}
const asset = (name: string) => path.join(__dirname, name);

let win: BrowserWindow | undefined;
let tray: Tray | undefined;
let server: HomeNetServer | undefined;
let info: ServerInfo | undefined;
let origin: string | undefined;
let quitting = false;
let stopped = false;
let prefs: Prefs = {};

function showStatus(state: 'starting' | 'error', detail?: { message: string; log: string }): void {
  if (!win) return;
  const query: Record<string, string> = { state };
  if (detail) {
    query.message = detail.message;
    query.log = detail.log;
    query.logFile = server?.logFile ?? '';
  }
  void win.loadFile(asset('status.html'), { query });
}

async function startServer(): Promise<void> {
  info = undefined;
  origin = undefined;
  refreshMenus();
  showStatus('starting');
  try {
    server ??= new HomeNetServer(bundleDir(), path.join(app.getPath('logs'), 'server.log'));
    server.removeAllListeners('exit');
    server.on('exit', (code: number | null) => {
      info = undefined;
      origin = undefined;
      refreshMenus();
      showStatus('error', {
        message: `HomeNet stopped unexpectedly (exit code ${code}).`,
        log: server?.recentLog ?? '',
      });
      showWindow();
    });
    info = await server.start();
    const url = windowUrl(info.url);
    origin = new URL(url).origin;
    refreshMenus();
    await win?.loadURL(url);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showStatus('error', { message, log: err instanceof ServerError ? err.log : '' });
    showWindow();
  }
}

async function restartServer(): Promise<void> {
  await server?.stop();
  await startServer();
}

function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function openInBrowser(): void {
  if (info) void shell.openExternal(info.url);
}

function openPath(p: string | undefined): void {
  if (p) void shell.openPath(p);
}

/** Link and pop-up rules for a page: HomeNet stays in the app, other sites go to the browser. */
function guard(contents: WebContents): void {
  contents.on('will-navigate', (event, url) => {
    const nav = classifyNavigation(url, origin);
    if (nav.kind === 'app') return;
    event.preventDefault();
    if (nav.kind === 'external') void shell.openExternal(nav.url);
    if (nav.kind === 'command' && nav.command === 'restart') void restartServer();
    if (nav.kind === 'command' && nav.command === 'log') openPath(server?.logFile);
  });
  contents.setWindowOpenHandler(({ url }) => {
    const nav = classifyNavigation(url, origin);
    if (nav.kind === 'app')
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          icon: asset('icon.png'),
          webPreferences: webPrefs(),
        },
      };
    if (nav.kind === 'external') void shell.openExternal(nav.url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (child) => guard(child.webContents));
}

const webPrefs = () => ({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  // Linux would download dictionaries from Google; Windows and macOS use the system's.
  spellcheck: process.platform !== 'linux',
});

function createWindow(): void {
  const fallback = { width: 1280, height: 800 };
  const bounds = restoreBounds(
    prefs.bounds,
    screen.getAllDisplays().map((d) => d.workArea),
    fallback,
  );
  win = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: PRODUCT,
    icon: asset('icon.png'),
    backgroundColor: '#0b0f17',
    autoHideMenuBar: true,
    webPreferences: webPrefs(),
  });
  if (prefs.maximized) win.maximize();
  guard(win.webContents);
  win.once('ready-to-show', () => {
    if (!startHidden) win?.show();
  });

  const remember = () => {
    if (!win || win.isMinimized()) return;
    prefs.maximized = win.isMaximized();
    if (!prefs.maximized) prefs.bounds = win.getBounds();
  };
  win.on('resize', remember);
  win.on('move', remember);

  // Closing the window keeps HomeNet running in the tray, for the devices that use it.
  win.on('close', (event) => {
    remember();
    writePrefs(prefs);
    if (quitting || !tray) return;
    event.preventDefault();
    win?.hide();
    if (!prefs.trayHintShown && Notification.isSupported()) {
      new Notification({
        title: `${PRODUCT} is still running`,
        body: 'Phones and agents can still reach it. Use the tray icon to open it again or to quit.',
        icon: asset('icon.png'),
      }).show();
      prefs.trayHintShown = true;
      writePrefs(prefs);
    }
  });
}

function startsAtLogin(): boolean {
  return canStartAtLogin && app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
}
function setStartAtLogin(on: boolean): void {
  app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  refreshMenus();
}

function copyNetworkAddress(): void {
  const url = info?.lanUrls[0];
  if (url) clipboard.writeText(url);
}

function about(): void {
  void dialog.showMessageBox({
    type: 'info',
    title: `About ${PRODUCT}`,
    message: `${PRODUCT} ${app.getVersion()}`,
    detail: [
      info ? `Running at ${info.url}${info.external ? ' (started outside this app)' : ''}` : 'Not running',
      ...(info?.lanUrls.length ? [`On your network: ${info.lanUrls.join(', ')}`] : []),
      ...(info?.dataDir ? [`Data: ${info.dataDir}`] : []),
      `Electron ${process.versions.electron}, Chromium ${process.versions.chrome}`,
    ].join('\n'),
    icon: nativeImage.createFromPath(asset('icon.png')),
  });
}

function refreshMenus(): void {
  const ready = info !== undefined;
  const lan = info?.lanUrls[0];
  const homenet: MenuItemConstructorOptions[] = [
    { label: 'Open in browser', enabled: ready, click: openInBrowser },
    {
      label: lan ? `Copy network address (${lan})` : 'Copy network address',
      enabled: lan !== undefined,
      click: copyNetworkAddress,
    },
    { type: 'separator' },
    { label: 'Open data folder', enabled: info?.dataDir !== undefined, click: () => openPath(info?.dataDir) },
    {
      label: 'Open settings file',
      enabled: info?.envFile !== undefined,
      click: () => openPath(info?.envFile),
    },
    { label: 'Open server log', click: () => openPath(server?.logFile) },
  ];

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'HomeNet',
        submenu: [
          ...homenet,
          { type: 'separator' },
          { label: 'Restart HomeNet', enabled: !info?.external, click: () => void restartServer() },
          { type: 'separator' },
          { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          {
            label: 'Back',
            accelerator: 'Alt+Left',
            click: () => win?.webContents.navigationHistory.goBack(),
          },
          {
            label: 'Forward',
            accelerator: 'Alt+Right',
            click: () => win?.webContents.navigationHistory.goForward(),
          },
          { type: 'separator' },
          { role: 'reload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      { label: 'Help', submenu: [{ label: `About ${PRODUCT}`, click: about }] },
    ]),
  );

  if (!tray) return;
  tray.setToolTip(info ? `${PRODUCT}: ${info.url}` : `${PRODUCT}: not running`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${PRODUCT}`, click: showWindow },
      ...homenet.slice(0, 2),
      { type: 'separator' },
      ...(canStartAtLogin
        ? [
            {
              label: process.platform === 'win32' ? 'Start with Windows' : 'Open at login',
              type: 'checkbox' as const,
              checked: startsAtLogin(),
              click: (item: { checked: boolean }) => setStartAtLogin(item.checked),
            },
          ]
        : []),
      homenet[3]!,
      { type: 'separator' },
      { label: `Quit ${PRODUCT}`, click: () => app.quit() },
    ]),
  );
}

function createTray(): void {
  try {
    const image = nativeImage.createFromPath(asset('icon.png')).resize({ width: 32, height: 32 });
    tray = new Tray(image);
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
  } catch {
    // No tray on this desktop: closing the window quits instead.
    tray = undefined;
  }
}

/** The window may only talk to the HomeNet server, and only gets the permissions the app uses. */
function lockDownSession(): void {
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
    const ok = allowRequest(details.url, origin);
    if (!ok) console.warn(`Blocked a request to ${details.url}`);
    callback({ cancel: !ok });
  });
  // Clipboard for copy buttons, the camera for scanning QR codes, full screen for closet mode.
  const allowed = new Set([
    'clipboard-sanitized-write',
    'clipboard-read',
    'media',
    'fullscreen',
    'notifications',
  ]);
  const sameOrigin = (url: string | undefined) => !!url && !!origin && url.startsWith(`${origin}/`);
  ses.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(allowed.has(permission) && sameOrigin(details.requestingUrl)),
  );
  ses.setPermissionCheckHandler(
    (_wc, permission, requestingOrigin) => allowed.has(permission) && requestingOrigin === origin,
  );
}

if (!app.requestSingleInstanceLock({ quit: quitOnly }) || quitOnly) {
  // Another copy is running: it shows its window, or quits for --quit (second-instance below), and
  // this one leaves. With --quit and nothing running, there's nothing to do.
  app.quit();
} else {
  app.setAppUserModelId('net.homenet.planner');
  app.on('second-instance', (_event, argv, data) => {
    if ((data as { quit?: boolean } | null)?.quit || argv.includes('--quit')) app.quit();
    else showWindow();
  });

  app.on('before-quit', (event) => {
    quitting = true;
    if (stopped || !server?.running) return;
    // Stop the server cleanly first, then quit for real.
    event.preventDefault();
    void server.stop().finally(() => {
      stopped = true;
      app.quit();
    });
  });
  app.on('window-all-closed', () => app.quit());

  void app.whenReady().then(() => {
    prefs = readPrefs();
    lockDownSession();
    createWindow();
    createTray();
    refreshMenus();
    void startServer();
  });
}
