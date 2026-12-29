'use strict';
/**
 * Auto-update with electron-updater from GitHub Releases (FunPrinting/funprinting-desktop,
 * set by `publish` in electron-builder.cjs). Checks at start and every 6 hours, downloads in
 * the background, then asks "Restart now / Later". "Later" installs on the next quit.
 * Check for Updates (menu, tray) reports the result.
 *
 * No Electron imports: main.js passes autoUpdater, dialog and timers, so the tests mock them.
 */
const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

const named = (version) => (version ? `FunPrinting ${version}` : 'A FunPrinting update');

/**
 * @param {{
 *   autoUpdater: import('events').EventEmitter & { autoDownload: boolean, autoInstallOnAppQuit: boolean,
 *     checkForUpdates: () => Promise<unknown>, quitAndInstall: () => void },
 *   dialog: { showMessageBox: (...args: any[]) => Promise<{ response: number }> },
 *   isPackaged: boolean,
 *   currentVersion: string,
 *   getWindow?: () => any,
 *   beforeQuitAndInstall?: () => void,
 *   intervalMs?: number,
 *   timers?: { setInterval: typeof setInterval, clearInterval: typeof clearInterval },
 *   log?: { warn: (...a: any[]) => void },
 * }} opts
 */
function createUpdater(opts) {
  const updater = opts.autoUpdater;
  const timers = opts.timers || { setInterval, clearInterval };
  const intervalMs = opts.intervalMs || UPDATE_INTERVAL_MS;
  const log = opts.log || console;
  let started = false;
  let manual = false;
  let timer = null;
  /** @type {string | null} version waiting to be installed */
  let downloaded = null;
  let prompting = false;

  function show(options) {
    const win = opts.getWindow ? opts.getWindow() : null;
    return win && !win.isDestroyed() && win.isVisible() ? opts.dialog.showMessageBox(win, options) : opts.dialog.showMessageBox(options);
  }

  function info(message) {
    return show({ type: 'info', title: 'Updates', message });
  }

  async function promptRestart(version) {
    if (prompting) return;
    prompting = true;
    try {
      const { response } = await show({
        type: 'info',
        buttons: ['Restart now', 'Later'],
        defaultId: 0,
        cancelId: 1,
        title: 'Update ready',
        message: `${named(version)} is ready to install.`,
        detail: 'Restart now, or it installs the next time you quit FunPrinting.',
      });
      if (response === 0) {
        if (opts.beforeQuitAndInstall) opts.beforeQuitAndInstall();
        updater.quitAndInstall();
      }
    } finally {
      prompting = false;
    }
  }

  function takeManual() {
    const was = manual;
    manual = false;
    return was;
  }

  function attach() {
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.on('update-not-available', () => {
      if (takeManual()) void info(`FunPrinting ${opts.currentVersion} is up to date.`);
    });
    updater.on('update-available', (u) => {
      if (takeManual()) void info(`${named(u && u.version)} is downloading. You'll be asked to restart when it's ready.`);
    });
    updater.on('error', (err) => {
      log.warn('[updater]', err && err.message);
      if (takeManual()) {
        void show({ type: 'error', title: 'Update check failed', message: 'Could not check for updates.', detail: String((err && err.message) || err).slice(0, 300) });
      }
    });
    updater.on('update-downloaded', (u) => {
      const version = (u && u.version) || '';
      // Background checks every 6 h can report the same download again: ask once per version.
      if (downloaded === version) return;
      downloaded = version;
      void promptRestart(version);
    });
  }

  /** Check now. `isManual` = from the menu/tray: show the result. */
  function check(isManual) {
    if (!opts.isPackaged) {
      if (isManual) void info('Update checks run in installed releases only.');
      return false;
    }
    if (isManual && downloaded !== null) {
      void promptRestart(downloaded);
      return true;
    }
    manual = Boolean(isManual);
    Promise.resolve()
      .then(() => updater.checkForUpdates())
      .catch((err) => {
        // Usually also reported through the "error" event.
        log.warn('[updater] check failed:', err && err.message);
      });
    return true;
  }

  /** Start background checks (packaged builds only). */
  function start() {
    if (!opts.isPackaged || started) return false;
    started = true;
    attach();
    check(false);
    timer = timers.setInterval(() => check(false), intervalMs);
    return true;
  }

  function stop() {
    if (timer) timers.clearInterval(timer);
    timer = null;
  }

  return { start, check, stop };
}

module.exports = { createUpdater, UPDATE_INTERVAL_MS };
