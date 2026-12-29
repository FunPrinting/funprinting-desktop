'use strict';
/**
 * FunPrinting desktop (customers): a hardened Electron shell around the FunPrinting website.
 *
 * The main window loads the website (FUNPRINTING_WEB_URL) so every page works exactly as in a
 * browser, and new website features reach the app without a desktop release. The shell adds
 * native extras: Google sign-in through the system browser (lib/auth-bridge.js),
 * funprinting-desktop:// deep links, tray, app menu, notification clicks, drag and drop to
 * /order, auto-update (lib/updater.js), remembered window size, offline page, single
 * instance and --self-test.
 *
 * Security model: see README.md ("Security model").
 */
const fs = require('node:fs');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  screen,
  session,
  shell,
} = require('electron');
const policy = require('./lib/url-policy');
const { createAuthBridge, deviceNameFor } = require('./lib/auth-bridge');
const { trayTemplate, appMenuTemplate, closeAction } = require('./lib/menus');
const { createUpdater } = require('./lib/updater');
const { allowPermissionRequest, allowPermissionCheck } = require('./lib/permissions');
const { restoreBounds, serializeState, MIN_SIZE } = require('./lib/window-state');
const { runChecks, APP_ID } = require('./lib/self-test');

const SELF_TEST = process.argv.includes('--self-test');
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';

// ─── Self-test (no window, no lock, no network) ────────────────────────────

function runSelfTestAndExit() {
  const report = runChecks({
    envWebUrl: process.env.FUNPRINTING_WEB_URL,
    appDir: __dirname,
    version: app.getVersion(),
    packaged: app.isPackaged,
    versions: { electron: process.versions.electron, chrome: process.versions.chrome },
    fileExists: (p) => fs.existsSync(p),
    resolveModule: (name) => require.resolve(name),
  });
  const line = `${JSON.stringify(report)}\n`;
  try {
    process.stdout.write(line);
  } catch {
    // no console (Windows GUI build): the --self-test-out file below still has the report
  }
  const out = process.argv.find((a) => a.startsWith('--self-test-out='));
  if (out) {
    try {
      fs.writeFileSync(out.slice('--self-test-out='.length), line);
    } catch {
      // ignore
    }
  }
  app.exit(report.ok ? 0 : 1);
}

if (SELF_TEST) {
  runSelfTestAndExit();
} else {
  startApp();
}

function startApp() {
  // ─── Configuration ───────────────────────────────────────────────────────

  let WEB_ORIGIN;
  try {
    WEB_ORIGIN = policy.resolveWebOrigin(process.env.FUNPRINTING_WEB_URL);
  } catch (err) {
    dialog.showErrorBox('FunPrinting', String(err && err.message ? err.message : err));
    app.exit(1);
    return;
  }

  // Local pages are served from a private, privileged scheme instead of file://.
  const LOCAL_SCHEME = 'fp-shell';
  const LOCAL_HOST = 'local';
  const OFFLINE_URL = `${LOCAL_SCHEME}://${LOCAL_HOST}/offline.html`;
  const LOCAL_FILES = {
    '/offline.html': { file: 'offline.html', type: 'text/html; charset=utf-8' },
    '/offline.js': { file: 'offline.js', type: 'text/javascript; charset=utf-8' },
    '/icon.png': { file: path.join('assets', 'icon.png'), type: 'image/png' },
  };
  const LOCAL_CSP =
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

  const ICON_PATH = path.join(__dirname, 'assets', 'icon.png');

  // Chromium network errors that mean "can't reach the server" (net/base/net_error_list.h).
  // -3 ABORTED (a newer navigation replaced this one) and -20 BLOCKED_BY_CLIENT (our own
  // blocks) are deliberately not here.
  const OFFLINE_ERRORS = new Set([-7, -21, -100, -101, -102, -103, -104, -105, -106, -109, -118, -130, -137, -324]);

  /** @type {BrowserWindow | null} */
  let mainWindow = null;
  /** @type {Tray | null} */
  let tray = null;
  let quitting = false;
  /** @type {string | null} */
  let lastAppUrl = null;
  /** @type {ReturnType<typeof createAuthBridge> | null} */
  let auth = null;
  /** @type {ReturnType<typeof createUpdater> | null} */
  let updates = null;
  /** @type {string[]} */
  const pendingDeepLinks = [];

  // ─── Small prefs file in userData ────────────────────────────────────────

  const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');

  function readPrefs() {
    try {
      const parsed = JSON.parse(fs.readFileSync(prefsFile(), 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writePrefs(patch) {
    try {
      const file = prefsFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...readPrefs(), ...patch }), 'utf8');
      fs.renameSync(`${file}.tmp`, file);
    } catch (err) {
      console.warn('[prefs] write failed:', err && err.message);
    }
  }

  // ─── Window helpers ──────────────────────────────────────────────────────

  function liveWindow() {
    return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  }

  function showMainWindow() {
    const win = liveWindow() || createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    updateTrayMenu();
    return win;
  }

  function toggleMainWindow() {
    const win = liveWindow();
    if (win && win.isVisible() && !win.isMinimized()) {
      win.hide();
      updateTrayMenu();
    } else {
      showMainWindow();
    }
  }

  function focusWindow(win) {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    updateTrayMenu();
  }

  /** Load a website URL in the main window (validated here). */
  function openAppUrl(url) {
    if (!policy.isAppUrl(url, WEB_ORIGIN)) return;
    const win = showMainWindow();
    void win.loadURL(url).catch(() => {});
  }

  function openAppPath(rawPath) {
    const url = policy.appUrlForPath(rawPath, WEB_ORIGIN);
    if (url) openAppUrl(url);
    else console.warn('[nav] refused path:', String(rawPath).slice(0, 200));
  }

  function openExternalSafe(url) {
    if (policy.isSafeExternalUrl(url)) void shell.openExternal(url).catch(() => {});
  }

  function isOnOfflinePage(win) {
    return Boolean(win && win.webContents.getURL().startsWith(OFFLINE_URL));
  }

  // ─── Online probe and offline page ───────────────────────────────────────

  async function probeOnline() {
    if (!net.isOnline()) return false;
    try {
      const res = await net.fetch(`${WEB_ORIGIN}/robots.txt`, {
        method: 'HEAD',
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(8000),
      });
      return res.status < 500;
    } catch {
      return false;
    }
  }

  async function retryOnline() {
    const ok = await probeOnline();
    const win = liveWindow();
    if (ok && win) {
      const target = lastAppUrl && policy.isAppUrl(lastAppUrl, WEB_ORIGIN) ? lastAppUrl : `${WEB_ORIGIN}/`;
      void win.loadURL(target).catch(() => {});
    }
    return ok;
  }

  function reloadMain(ignoreCache) {
    const win = liveWindow();
    if (!win) return;
    if (isOnOfflinePage(win)) void retryOnline();
    else if (ignoreCache) win.webContents.reloadIgnoringCache();
    else win.webContents.reload();
  }

  function goBack() {
    const win = liveWindow();
    if (win && win.webContents.navigationHistory.canGoBack()) win.webContents.navigationHistory.goBack();
  }

  function goForward() {
    const win = liveWindow();
    if (win && win.webContents.navigationHistory.canGoForward()) win.webContents.navigationHistory.goForward();
  }

  function showOfflinePage() {
    const win = liveWindow();
    if (!win || isOnOfflinePage(win)) return;
    void win.loadURL(OFFLINE_URL).catch(() => {});
  }

  // ─── Google sign-in through the system browser ───────────────────────────

  function startGoogleSignIn() {
    if (!auth) return;
    const opened = auth.start();
    if (opened && Notification.isSupported()) {
      new Notification({
        title: 'Continue in your browser',
        body: 'Choose your Google account in the browser. FunPrinting signs you in when you are done.',
        silent: true,
      }).show();
    }
  }

  async function finishGoogleSignIn(link) {
    const win = showMainWindow();
    const result = auth ? await auth.handleCallback(link) : { ok: false, ignored: true, code: 'not_ready' };
    if (result.ok) {
      // The window session now has the website's session cookie: reload to show it.
      const current = win.isDestroyed() ? '' : win.webContents.getURL();
      if (policy.isAppUrl(current, WEB_ORIGIN) && !new URL(current).pathname.startsWith('/auth/')) win.webContents.reload();
      else void win.loadURL(`${WEB_ORIGIN}/`).catch(() => {});
      return;
    }
    console.warn('[auth] Google sign-in did not finish:', result.code);
    // Links this app did not ask for (old tab, crafted link) only bring the window forward.
    if (result.ignored) return;
    /** @type {Electron.MessageBoxOptions} */
    const options = {
      type: 'error',
      title: 'Google sign-in',
      message: 'Google sign-in did not finish.',
      detail: String(result.message || '').slice(0, 300),
    };
    void (win.isDestroyed() ? dialog.showMessageBox(options) : dialog.showMessageBox(win, options));
  }

  // ─── Deep links ──────────────────────────────────────────────────────────

  function handleDeepLink(raw) {
    if (!app.isReady()) {
      if (pendingDeepLinks.length < 5) pendingDeepLinks.push(raw);
      return;
    }
    const link = policy.parseDeepLink(raw);
    if (!link) {
      console.warn('[deeplink] ignored:', String(raw).slice(0, 200));
      showMainWindow();
      return;
    }
    if (link.kind === 'auth' || link.kind === 'auth-error') void finishGoogleSignIn(link);
    else if (link.kind === 'open') openAppPath(link.path);
  }

  function flushDeepLinks() {
    while (pendingDeepLinks.length) handleDeepLink(pendingDeepLinks.shift());
  }

  // ─── Guards applied to every webContents ─────────────────────────────────

  /** Act on a URL the window must not load itself. */
  function routeOutside(url, kind) {
    if (kind === 'google') {
      // Google blocks sign-in inside embedded browsers (NextAuth start or accounts.google.com).
      startGoogleSignIn();
    } else if (kind === 'payment' || kind === 'external') {
      openExternalSafe(url);
    } else {
      console.warn('[nav] blocked:', String(url).slice(0, 200));
    }
  }

  /** Shared rule for will-navigate / will-redirect on main frames. */
  function guardNavigation(event, url) {
    const kind = policy.classifyUrl(url, WEB_ORIGIN);
    if (kind === 'app') return;
    event.preventDefault();
    routeOutside(url, kind);
  }

  function secureWebPreferences() {
    return {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      spellcheck: true,
      additionalArguments: [`--fp-web-origin=${WEB_ORIGIN}`, `--fp-version=${app.getVersion()}`],
    };
  }

  function attachGuards(contents) {
    contents.on('will-attach-webview', (event) => event.preventDefault());

    contents.on('will-navigate', (event, url) => guardNavigation(event, event.url || url));

    contents.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
      const mainFrame = typeof event.isMainFrame === 'boolean' ? event.isMainFrame : isMainFrame;
      if (mainFrame) guardNavigation(event, event.url || url);
    });

    contents.setWindowOpenHandler(({ url }) => {
      const kind = policy.classifyUrl(url, WEB_ORIGIN);
      // Website pop-ups (target=_blank pages, invoices, previews) need the session cookie,
      // so they open as child windows with the same locked-down settings and guards.
      if (kind === 'app') {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 1100,
            height: 800,
            autoHideMenuBar: true,
            icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
            webPreferences: secureWebPreferences(),
          },
        };
      }
      routeOutside(url, kind);
      return { action: 'deny' };
    });

    contents.on('context-menu', (_event, params) => showContextMenu(contents, params));
  }

  function showContextMenu(contents, params) {
    /** @type {Electron.MenuItemConstructorOptions[]} */
    const items = [];
    if (Array.isArray(params.dictionarySuggestions) && params.misspelledWord) {
      for (const word of params.dictionarySuggestions.slice(0, 5)) {
        items.push({ label: word, click: () => contents.replaceMisspelling(word) });
      }
      if (items.length) items.push({ type: 'separator' });
    }
    if (params.linkURL && policy.isSafeExternalUrl(params.linkURL)) {
      items.push({ label: 'Open link in browser', click: () => openExternalSafe(params.linkURL) });
      items.push({ label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) });
      items.push({ type: 'separator' });
    }
    const f = params.editFlags || {};
    if (params.isEditable) {
      items.push({ role: 'undo', enabled: f.canUndo }, { role: 'redo', enabled: f.canRedo }, { type: 'separator' });
      items.push({ role: 'cut', enabled: f.canCut });
    }
    if (params.isEditable || params.selectionText) items.push({ role: 'copy', enabled: f.canCopy });
    if (params.isEditable) items.push({ role: 'paste', enabled: f.canPaste });
    items.push({ role: 'selectAll' });
    if (!app.isPackaged) {
      items.push({ type: 'separator' }, { label: 'Inspect element', click: () => contents.inspectElement(params.x, params.y) });
    }
    Menu.buildFromTemplate(items).popup();
  }

  function configureSession() {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_wc, permission, callback, details) =>
      callback(allowPermissionRequest(permission, details || {}, WEB_ORIGIN))
    );
    ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) =>
      allowPermissionCheck(permission, requestingOrigin, details || {}, WEB_ORIGIN)
    );
    // No WebUSB, WebHID or Web Serial device is ever allowed.
    ses.setDevicePermissionHandler(() => false);
    // Backstop: Google's account pages never load in any frame of the app.
    ses.webRequest.onBeforeRequest(
      { urls: ['*://accounts.google.com/*', '*://*.accounts.google.com/*'] },
      (_details, callback) => callback({ cancel: true })
    );
  }

  // ─── Local pages (fp-shell://local/...) ──────────────────────────────────

  function registerLocalProtocol() {
    protocol.handle(LOCAL_SCHEME, async (request) => {
      let url;
      try {
        url = new URL(request.url);
      } catch {
        return new Response('Bad request', { status: 400 });
      }
      const entry = url.host === LOCAL_HOST ? LOCAL_FILES[url.pathname] : null;
      if (!entry || request.method !== 'GET') return new Response('Not found', { status: 404 });
      try {
        const body = await fs.promises.readFile(path.join(__dirname, entry.file));
        return new Response(body, {
          status: 200,
          headers: {
            'content-type': entry.type,
            'content-security-policy': LOCAL_CSP,
            'x-content-type-options': 'nosniff',
            'cache-control': 'no-store',
          },
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
  }

  // ─── IPC ─────────────────────────────────────────────────────────────────

  function senderUrl(event) {
    const frame = event.senderFrame;
    return frame && typeof frame.url === 'string' ? frame.url : '';
  }

  function fromOfflinePage(event) {
    const win = liveWindow();
    const frame = event.senderFrame;
    return Boolean(win && event.sender === win.webContents && frame && !frame.parent && senderUrl(event).startsWith(OFFLINE_URL));
  }

  function fromAppPage(event) {
    // Main frame of the configured website origin only (the preload exposes the calls there only).
    const frame = event.senderFrame;
    if (!frame || frame.parent) return false;
    try {
      return new URL(senderUrl(event)).origin === WEB_ORIGIN;
    } catch {
      return false;
    }
  }

  /** Allow one call per `ms` (page script could otherwise spam focus or navigation). */
  function rateLimited(ms) {
    let last = 0;
    return () => {
      if (Date.now() - last < ms) return true;
      last = Date.now();
      return false;
    };
  }

  function registerIpc() {
    ipcMain.handle('fp:retry-online', async (event) => (fromOfflinePage(event) ? retryOnline() : false));

    // Clicking a web notification brings its window forward (see preload.js).
    const focusLimited = rateLimited(1000);
    ipcMain.on('fp:focus-window', (event) => {
      if (!fromAppPage(event) || focusLimited()) return;
      focusWindow(BrowserWindow.fromWebContents(event.sender));
    });

    // A file dropped outside the page's drop zones: open the order page (see preload.js).
    const dropLimited = rateLimited(1000);
    ipcMain.on('fp:open-order', (event) => {
      if (!fromAppPage(event) || dropLimited()) return;
      openAppPath('/order');
    });
  }

  // ─── Main window ─────────────────────────────────────────────────────────

  function createWindow() {
    const prefs = readPrefs();
    const bounds = restoreBounds(prefs.window, screen.getAllDisplays().map((d) => d.workArea));

    const win = new BrowserWindow({
      ...bounds,
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      show: false,
      title: 'FunPrinting',
      icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff',
      autoHideMenuBar: true,
      webPreferences: {
        ...secureWebPreferences(),
        // Keep chat and order-status polling and notifications timely while hidden in the tray.
        backgroundThrottling: false,
      },
    });
    mainWindow = win;

    if (prefs.window && prefs.window.maximized) win.maximize();
    win.once('ready-to-show', () => win.show());
    // A failed first load may never paint; show the window anyway.
    setTimeout(() => {
      if (!win.isDestroyed() && !win.isVisible() && !quitting) win.show();
    }, 5000);

    /** @type {NodeJS.Timeout | null} */
    let saveTimer = null;
    const saveState = () => {
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      const state = serializeState(win.getNormalBounds(), win.isMaximized());
      if (state) writePrefs({ window: state });
    };
    const saveSoon = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(saveState, 500);
    };
    win.on('resize', saveSoon);
    win.on('move', saveSoon);
    win.on('maximize', saveSoon);
    win.on('unmaximize', saveSoon);
    win.on('close', (event) => {
      saveState();
      if (closeAction(process.platform, Boolean(tray), quitting) !== 'hide') return;
      event.preventDefault();
      win.hide();
      updateTrayMenu();
      if (isWindows && !readPrefs().trayHintShown && Notification.isSupported()) {
        writePrefs({ trayHintShown: true });
        new Notification({
          title: 'FunPrinting is still running',
          body: 'Open it again from the tray icon. Use Quit in the tray menu to close it.',
        }).show();
      }
    });
    win.on('closed', () => {
      if (mainWindow === win) mainWindow = null;
      updateTrayMenu();
    });
    win.on('show', updateTrayMenu);
    win.on('hide', updateTrayMenu);

    const wc = win.webContents;
    wc.on('did-navigate', (_e, url) => {
      if (policy.isAppUrl(url, WEB_ORIGIN)) lastAppUrl = url;
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame && policy.isAppUrl(url, WEB_ORIGIN)) lastAppUrl = url;
    });
    wc.on('did-fail-load', (_e, code, _desc, validatedURL, isMainFrame) => {
      if (!isMainFrame || !OFFLINE_ERRORS.has(code)) return;
      if (!policy.isAppUrl(validatedURL, WEB_ORIGIN)) return;
      lastAppUrl = validatedURL;
      showOfflinePage();
    });

    void win.loadURL(`${WEB_ORIGIN}/`).catch(() => {});
    return win;
  }

  // ─── Menu and tray ───────────────────────────────────────────────────────

  function openInBrowser() {
    const win = liveWindow();
    const url = win ? win.webContents.getURL() : '';
    openExternalSafe(policy.isAppUrl(url, WEB_ORIGIN) ? url : `${WEB_ORIGIN}/`);
  }

  function buildMenu() {
    const template = appMenuTemplate({
      isMac,
      isPackaged: app.isPackaged,
      appName: app.name,
      actions: { open: openAppPath, checkForUpdates: () => checkForUpdates(true), reload: reloadMain, back: goBack, forward: goForward, openInBrowser },
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(/** @type {any} */ (template)));
  }

  function updateTrayMenu() {
    if (!tray) return;
    const win = liveWindow();
    const visible = Boolean(win && win.isVisible() && !win.isMinimized());
    const template = trayTemplate({
      visible,
      actions: { toggle: toggleMainWindow, open: openAppPath, checkForUpdates: () => checkForUpdates(true), quit: () => app.quit() },
    });
    tray.setContextMenu(Menu.buildFromTemplate(/** @type {any} */ (template)));
  }

  function createTray() {
    try {
      // macOS: black template image (the menu bar tints it; @2x is picked up automatically).
      // Windows/Linux: the colour icon.
      const trayFile = path.join(__dirname, 'assets', isMac ? 'trayTemplate.png' : 'tray.png');
      if (!fs.existsSync(trayFile)) return;
      const image = nativeImage.createFromPath(trayFile);
      if (isMac) image.setTemplateImage(true);
      tray = new Tray(isMac ? image : image.resize({ width: 16, height: 16 }));
      tray.setToolTip('FunPrinting');
      // macOS shows the menu on click; Windows/Linux toggle the window on click.
      if (!isMac) tray.on('click', toggleMainWindow);
      updateTrayMenu();
    } catch {
      tray = null;
    }
  }

  // ─── Auto-update (electron-updater, GitHub Releases) ─────────────────────

  function setupUpdater() {
    // Loaded here so --self-test and early failures do not depend on it.
    const { autoUpdater } = require('electron-updater');
    updates = createUpdater({
      autoUpdater,
      dialog,
      isPackaged: app.isPackaged,
      currentVersion: app.getVersion(),
      getWindow: liveWindow,
      beforeQuitAndInstall: () => {
        quitting = true;
      },
    });
    updates.start();
  }

  function checkForUpdates(manual) {
    if (updates) updates.check(manual);
  }

  // ─── App lifecycle ───────────────────────────────────────────────────────

  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  app.enableSandbox();
  if (isWindows) app.setAppUserModelId(APP_ID);
  protocol.registerSchemesAsPrivileged([
    { scheme: LOCAL_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false } },
  ]);

  if (process.defaultApp && process.argv.length >= 2) {
    // `electron .` in development: register the dev binary with this app's path.
    app.setAsDefaultProtocolClient(policy.DESKTOP_SCHEME, process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(policy.DESKTOP_SCHEME);
  }

  // macOS delivers links here, possibly before "ready".
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });

  // Windows/Linux deliver links as argv of a second launch.
  app.on('second-instance', (_event, argv) => {
    const link = policy.findDeepLinkArg(argv);
    if (link) handleDeepLink(link);
    else showMainWindow();
  });
  app.on('web-contents-created', (_event, contents) => attachGuards(contents));

  app.whenReady().then(() => {
    const ses = session.defaultSession;
    auth = createAuthBridge({
      webOrigin: WEB_ORIGIN,
      // Electron's net.fetch: system proxy settings, and with credentials 'omit' it neither
      // sends nor stores cookies, so the bridge applies the session cookie itself.
      fetch: (url, init) => net.fetch(url, init),
      cookies: ses.cookies,
      openExternal: (url) => shell.openExternal(url),
      deviceName: deviceNameFor(process.platform, process.arch),
      appVersion: app.getVersion(),
    });
    configureSession();
    registerLocalProtocol();
    registerIpc();
    buildMenu();
    createTray();
    createWindow();

    // Windows/Linux first launch from a link.
    const startupLink = policy.findDeepLinkArg(process.argv);
    if (startupLink) pendingDeepLinks.push(startupLink);
    flushDeepLinks();
    setupUpdater();
    app.on('activate', () => showMainWindow());
  });

  app.on('before-quit', () => {
    quitting = true;
    if (updates) updates.stop();
  });

  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });
}
