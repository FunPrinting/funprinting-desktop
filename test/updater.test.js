'use strict';
// Auto-update flow with a mocked electron-updater, dialog and timers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createUpdater, UPDATE_INTERVAL_MS } = require('../lib/updater');

const tick = () => new Promise((r) => setImmediate(r));

function setup({ isPackaged = true, responses = [], checkRejects = false } = {}) {
  const updater = new EventEmitter();
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.checks = 0;
  updater.installs = 0;
  updater.checkForUpdates = () => {
    updater.checks += 1;
    return checkRejects ? Promise.reject(new Error('offline')) : Promise.resolve({});
  };
  updater.quitAndInstall = () => {
    updater.installs += 1;
  };
  const dialogs = [];
  const dialog = {
    showMessageBox: (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      dialogs.push({ options, parent: args.length > 1 ? args[0] : null });
      return Promise.resolve({ response: responses.length ? responses.shift() : 1 });
    },
  };
  const intervals = [];
  const timers = {
    setInterval: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      intervals.push(t);
      return t;
    },
    clearInterval: (t) => {
      t.cleared = true;
    },
  };
  let quitting = false;
  const warnings = [];
  const u = createUpdater({
    autoUpdater: updater,
    dialog,
    isPackaged,
    currentVersion: '1.0.5',
    timers,
    beforeQuitAndInstall: () => (quitting = true),
    log: { warn: (...a) => warnings.push(a.join(' ')) },
  });
  return { u, updater, dialogs, intervals, warnings, isQuitting: () => quitting };
}

test('start: checks now and every 6 hours, downloads in the background', async () => {
  const { u, updater, intervals } = setup();
  assert.equal(u.start(), true);
  await tick();
  assert.equal(updater.checks, 1);
  assert.equal(updater.autoDownload, true);
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, UPDATE_INTERVAL_MS);
  assert.equal(UPDATE_INTERVAL_MS, 6 * 60 * 60 * 1000);
  intervals[0].fn();
  await tick();
  assert.equal(updater.checks, 2);
  // Starting twice does nothing.
  assert.equal(u.start(), false);
  u.stop();
  assert.equal(intervals[0].cleared, true);
});

test('unpackaged runs never check; a manual check explains why', async () => {
  const { u, updater, dialogs } = setup({ isPackaged: false });
  assert.equal(u.start(), false);
  assert.equal(u.check(true), false);
  await tick();
  assert.equal(updater.checks, 0);
  assert.equal(dialogs[0].options.message, 'Update checks run in installed releases only.');
});

test('downloaded update: "Restart now" quits and installs', async () => {
  const { u, updater, dialogs, isQuitting } = setup({ responses: [0] });
  u.start();
  updater.emit('update-downloaded', { version: '1.0.9' });
  await tick();
  assert.equal(dialogs.length, 1);
  assert.deepEqual(dialogs[0].options.buttons, ['Restart now', 'Later']);
  assert.equal(dialogs[0].options.message, 'FunPrinting 1.0.9 is ready to install.');
  assert.equal(updater.installs, 1);
  assert.equal(isQuitting(), true);
});

test('downloaded update: "Later" waits; the same version is not asked again in the background', async () => {
  const { u, updater, dialogs, isQuitting } = setup({ responses: [1, 0] });
  u.start();
  updater.emit('update-downloaded', { version: '1.0.9' });
  await tick();
  assert.equal(updater.installs, 0);
  assert.equal(isQuitting(), false);
  updater.emit('update-downloaded', { version: '1.0.9' });
  await tick();
  assert.equal(dialogs.length, 1);
  // Check for Updates from the menu asks again, without a new check.
  const checks = updater.checks;
  u.check(true);
  await tick();
  assert.equal(updater.checks, checks);
  assert.equal(dialogs.length, 2);
  assert.equal(updater.installs, 1);
});

test('manual check results are shown; background results are silent', async () => {
  const { u, updater, dialogs } = setup();
  u.start();
  await tick();
  updater.emit('update-not-available', {});
  updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
  assert.equal(dialogs.length, 0);

  u.check(true);
  updater.emit('update-not-available', {});
  await tick();
  assert.equal(dialogs[0].options.message, 'FunPrinting 1.0.5 is up to date.');

  u.check(true);
  updater.emit('update-available', { version: '1.0.9' });
  await tick();
  assert.match(dialogs[1].options.message, /1\.0\.9 is downloading/);

  u.check(true);
  updater.emit('error', new Error('HttpError: 404'));
  await tick();
  assert.equal(dialogs[2].options.type, 'error');
  assert.match(dialogs[2].options.detail, /404/);
  assert.equal(dialogs.length, 3);
});

test('a rejected check is logged, not thrown', async () => {
  const { u, warnings } = setup({ checkRejects: true });
  u.start();
  await tick();
  await tick();
  assert.ok(warnings.some((w) => w.includes('offline')));
});

test('dialog is attached to the visible main window', async () => {
  const updater = new EventEmitter();
  updater.checkForUpdates = () => Promise.resolve();
  updater.quitAndInstall = () => {};
  const calls = [];
  const win = { isDestroyed: () => false, isVisible: () => true };
  const u = createUpdater({
    autoUpdater: updater,
    dialog: { showMessageBox: (...a) => (calls.push(a), Promise.resolve({ response: 1 })) },
    isPackaged: true,
    currentVersion: '1.0.0',
    getWindow: () => win,
    timers: { setInterval: () => 1, clearInterval: () => {} },
  });
  u.start();
  updater.emit('update-downloaded', { version: '2.0.0' });
  await tick();
  assert.equal(calls[0][0], win);
});
