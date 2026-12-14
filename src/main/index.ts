import { autoSweepTestChannels } from './services/test-channels';
import { app, BrowserWindow, crashReporter, nativeImage, net, powerMonitor, screen, session, shell } from 'electron';
import path from 'node:path';
import { registerIpcHandlers } from './ipc';
import { guardIpc, guardPermissions } from './services/window-guard';
import { clearSecretClipboard } from './services/secret-clipboard';
import { fixedWindowSize } from './window-size';
import { attachGlobalHandlers, log, logDir } from './services/logger';
import { applySavedLogins } from './services/node-manager';
import { saveUsage, startBackground, stopBackground } from './services/background';
import { setHidden } from './services/scheduler';
import { stopNodesForQuit } from './services/quit';
import { autoDiscover, nameEarlierNodes } from './services/adopt';
import { readStore } from './services/store';
import { replayPendingSpecs } from './services/node-specs';
import { getWallet } from './services/wallet';
import { closeMetrics } from './services/metrics';
import { primeDeploySettings } from './services/deploy';
import { startUpdater } from './services/updater';
import { getSettings, onSettingsChanged } from './services/settings';
import { isCliServerRunning, startCliServer, stopCliServer } from './services/cli-server';
import { linuxPasswordStore } from './services/linux-keyring';
import type { AppSettings } from '../shared/types';
import {
  createAppTray,
  destroyAppTray,
  isQuittingForReal,
  isTrayActive,
  markQuittingForReal,
  maybeShowTrayHint,
} from './services/tray';

let lastInput = Date.now();
/** Seconds since anyone touched this computer. */
const idleSec = (): number => Math.min(powerMonitor.getSystemIdleTime(), (Date.now() - lastInput) / 1000);

function resolveAppIcon(): Electron.NativeImage | undefined {
  const candidates =
    process.platform === 'win32'
      ? ['icon.ico', 'icon.png']
      : process.platform === 'darwin'
        ? ['icon.icns', 'icon.png']
        : ['icon.png'];
  const roots = [
    path.join(process.resourcesPath ?? '', 'build'),
    path.join(app.getAppPath(), 'build'),
    path.join(__dirname, '..', '..', 'build'),
  ];
  for (const root of roots) {
    for (const name of candidates) {
      const p = path.join(root, name);
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) return img;
    }
  }
  return undefined;
}

// `__dirname` is available in CJS output.

attachGlobalHandlers();
crashReporter.start({
  productName: 'Sentinel Node Manager',
  submitURL: '',        // no remote submit; we store dumps locally
  uploadToServer: false,
  compress: true,
});

// Linux: use the running Secret Service on desktops Electron does not recognise
// (it must be set before the app is ready). See linux-keyring.ts.
const passwordStore = linuxPasswordStore(process.platform, process.env, process.argv);
if (passwordStore) app.commandLine.appendSwitch('password-store', passwordStore);

// Single-instance lock — avoids two app windows racing to manage the same node.
// A second launch (e.g. from the Start menu while hidden in the tray) re-shows the window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) {
      createWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

function createWindow(): BrowserWindow {
  const icon = resolveAppIcon();
  const win = new BrowserWindow({
    ...fixedWindowSize(screen.getPrimaryDisplay().workAreaSize),
    useContentSize: true,
    maximizable: false,
    fullscreenable: false,
    title: 'Sentinel Node Manager',
    icon,
    backgroundColor: '#0B1020',
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      // sandbox the renderer so a renderer compromise can't reach raw Node
      // APIs through the preload's CJS context. The preload itself runs in
      // a sandboxed context and only uses electron's contextBridge + ipcRenderer.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  win.on('ready-to-show', () => win.show());
  win.on('page-title-updated', (e) => e.preventDefault());
  // Nobody looks at a hidden window: the chain is read less often then.
  const seen = (): void => setHidden(win.isDestroyed() || !win.isVisible() || win.isMinimized());
  for (const ev of ['show', 'hide', 'minimize', 'restore', 'closed'] as const) win.on(ev as 'show', seen);

  // Some Linux desktops report a wrong idle time: what is done in this window always counts.
  win.webContents.on('input-event', () => {
    lastInput = Date.now();
  });
  win.on('focus', () => {
    lastInput = Date.now();
  });

  win.on('close', (e) => {
    if (isQuittingForReal()) return;
    if (!currentSettingsSnapshot?.minimizeToTrayOnClose) return;
    // If the tray failed to materialise (missing icon assets on an exotic
    // build), don't trap the user with a window they can't reopen.
    if (!isTrayActive()) return;
    e.preventDefault();
    win.hide();
    void maybeShowTrayHint();
    void getSettings().then((s) => {
      currentSettingsSnapshot = s;
    }).catch((err) => log.debug('refresh settings snapshot failed', { err: String(err) }));
  });

  // Only forward https/mailto links to the OS shell. Blocks file:, javascript:,
  // data:, and any custom-protocol vector that could pivot through the OS
  // handler chain. http:// is intentionally excluded — we never embed plain
  // http links and rejecting them surfaces accidents early.
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' || u.protocol === 'mailto:') {
        void shell.openExternal(url);
      } else {
        log.warn('blocked window-open with disallowed scheme', { protocol: u.protocol });
      }
    } catch (err) {
      log.warn('blocked window-open with malformed URL', { err: (err as Error).message });
    }
    return { action: 'deny' };
  });

  // Defence-in-depth: forbid in-window navigation to off-origin URLs.
  // Renderer should only ever load app:// (file://) or the dev server.
  win.webContents.on('will-navigate', (e, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (devUrl && url.startsWith(devUrl)) return;
    // Only the app's own page: any other file:// target would run with the preload bridge attached.
    if (url.startsWith('file://') && /\/renderer\/index\.html(?:[?#].*)?$/.test(url)) return;
    e.preventDefault();
    log.warn('blocked in-window navigation', { url });
  });

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return win;
}

let currentSettingsSnapshot: AppSettings | null = null;

function installContentSecurityPolicy(): void {
  // Defence-in-depth CSP injected as a response header — backstops anything
  // a future renderer change could introduce (inline <script>, dynamic eval,
  // off-origin fetch). The renderer never talks to the network directly:
  // all outbound traffic crosses the IPC bridge into main. So the policy is
  // strict in prod (self only) and slightly looser in dev to accommodate
  // Vite HMR (inline bootstrap script + ws: socket).
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  const isDev = !!devUrl;
  let devOrigin = '';
  let devWsOrigin = '';
  if (isDev) {
    try {
      const u = new URL(devUrl);
      devOrigin = `${u.protocol}//${u.host}`;
      devWsOrigin = `ws://${u.host} wss://${u.host}`;
    } catch (err) {
      log.warn('malformed ELECTRON_RENDERER_URL — using prod CSP', { err: (err as Error).message });
    }
  }
  const policy = isDev
    ? [
        `default-src 'self' ${devOrigin}`,
        `script-src 'self' ${devOrigin} 'unsafe-inline' 'unsafe-eval'`,
        `style-src 'self' ${devOrigin} 'unsafe-inline'`,
        `img-src 'self' ${devOrigin} data: blob:`,
        `font-src 'self' ${devOrigin} data:`,
        `connect-src 'self' ${devOrigin} ${devWsOrigin}`,
        `object-src 'none'`,
        `frame-src 'none'`,
        `base-uri 'self'`,
        `form-action 'none'`,
      ].join('; ')
    : [
        `default-src 'self'`,
        `script-src 'self'`,
        `style-src 'self' 'unsafe-inline'`, // many React style-prop usages emit inline styles
        `img-src 'self' data: blob:`,
        `font-src 'self' data:`,
        `connect-src 'self'`,
        `object-src 'none'`,
        `frame-src 'none'`,
        `base-uri 'self'`,
        `form-action 'none'`,
      ].join('; ');
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = details.responseHeaders ?? {};
    headers['Content-Security-Policy'] = [policy];
    callback({ responseHeaders: headers });
  });
}

app.whenReady().then(async () => {
  installContentSecurityPolicy();
  guardPermissions();
  guardIpc({ file: path.join(__dirname, '../renderer/index.html'), devUrl: process.env['ELECTRON_RENDERER_URL'] });
  log.info('app ready', {
    version: app.getVersion(),
    platform: process.platform,
    logs: logDir(),
  });

  try {
    await primeDeploySettings();
  } catch (err) {
    log.warn('primeDeploySettings failed', { err: String(err) });
  }
  try {
    currentSettingsSnapshot = await getSettings();
  } catch (err) {
    log.warn('initial getSettings failed', { err: String(err) });
  }
  await getWallet();
  registerIpcHandlers();
  // CLI auto-start is gated behind a token to avoid silent surface-area
  // increase. Setting SNM_AUTO_START_CLI=1 alone is no longer enough — the
  // user must also export SNM_AUTO_START_CLI_TOKEN with the literal value
  // "i-understand-this-opens-a-local-control-channel". Without the token
  // the env var is ignored and we log a one-line refusal.
  if (process.env.SNM_AUTO_START_CLI === '1') {
    const ACK = 'i-understand-this-opens-a-local-control-channel';
    if (process.env.SNM_AUTO_START_CLI_TOKEN === ACK) {
      try {
        await startCliServer();
        log.info('cli server auto-started via SNM_AUTO_START_CLI');
      } catch (err) {
        log.warn('cli auto-start failed', { err: String(err) });
      }
    } else {
      log.warn('SNM_AUTO_START_CLI set but SNM_AUTO_START_CLI_TOKEN missing — refusing to auto-start CLI');
    }
  }
  try {
    startUpdater();
  } catch (err) {
    log.warn('startUpdater failed', { err: String(err) });
  }
  try {
    await applySavedLogins();
  } catch (err) {
    log.warn('applySavedLogins failed', { err: String(err) });
  }
  void nameEarlierNodes().catch((err: unknown) => log.warn('wallets of earlier nodes not named', { err: String(err) }));
  // NM032: a wallet with an empty node list (first run after a lost store.json) looks for its nodes.
  try {
    const st = await readStore();
    if (st.wallet?.address && st.nodes.length === 0) autoDiscover('start-up with an empty node list');
  } catch (err) {
    log.warn('start-up node discovery check failed', { err: String(err) });
  }
  try {
    await startBackground({ online: () => net.isOnline(), idleSec });
  } catch (err) {
    log.warn('background refresh not started', { err: String(err) });
  }
  // Fix B: test escrow comes home without anyone remembering to sweep (no-op when nothing is due).
  // autoSweepTestChannels logs its own failure (deduplicated) and keeps it for the Wallet card.
  setInterval(() => void autoSweepTestChannels().catch((err: unknown) => log.debug('auto escrow sweep failed', { err: (err as Error).message })), 5 * 60_000).unref();

  // Best-effort retry for any node whose `specs:v1` publish didn't make
  // it through last session (RPC pool down, app killed mid-broadcast).
  // Sequential, gentle, fire-and-forget — UI doesn't wait on it.
  void replayPendingSpecs().catch((err) =>
    log.warn('replayPendingSpecs failed', { err: String(err) }),
  );

  const win = createWindow();
  try {
    createAppTray(() => BrowserWindow.getAllWindows()[0] ?? null);
  } catch (err) {
    log.warn('tray setup failed', { err: String(err) });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else BrowserWindow.getAllWindows()[0]?.show();
  });

  onSettingsChanged((next) => {
    currentSettingsSnapshot = next;
  });

  void win;
}).catch((err) => {
  log.error('whenReady init failed', { err: String(err) });
});

app.on('window-all-closed', () => {
  // With tray minimize enabled, the window can be hidden without the app
  // exiting — keep the poller alive so earnings/peers stay fresh. If the
  // user explicitly picks "Quit" from the tray we flip `isQuittingForReal`
  // and fall through to the normal cleanup.
  // Stay alive only when there is a tray icon to come back from; otherwise a
  // closed window would leave a headless process the user cannot reach.
  if (!isQuittingForReal() && currentSettingsSnapshot?.minimizeToTrayOnClose && isTrayActive()) return;
  if (process.platform !== 'darwin') app.quit();
});

/** Tray menu, closed window and system quit all come through here: nodes are stopped once, then the app goes. */
let quitStage: 'open' | 'finishing' | 'done' = 'open';

app.on('before-quit', (e) => {
  markQuittingForReal();
  if (quitStage === 'finishing') return e.preventDefault();
  if (quitStage === 'open') {
    e.preventDefault();
    quitStage = 'finishing';
    stopBackground();
    // Last, so a phrase copied while the nodes stop is cleared too. Electron does not wait for promises in 'will-quit'.
    void Promise.all([stopNodesForQuit(), saveUsage()]).finally(clearSecretClipboard).finally(() => {
      quitStage = 'done';
      app.quit();
    });
    return;
  }
  log.info('app quitting');
  closeMetrics();
  destroyAppTray();
  // The server lives in this process. Best-effort: close() runs to completion as the event loop drains.
  if (isCliServerRunning()) {
    void stopCliServer().catch((err) =>
      log.debug('stopCliServer on quit failed', { err: String(err) }),
    );
  }
});
