'use strict';
// Window state, permissions and --self-test checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { restoreBounds, serializeState, DEFAULT_SIZE, MIN_SIZE } = require('../lib/window-state');
const { allowPermissionRequest, allowPermissionCheck } = require('../lib/permissions');
const { runChecks, REQUIRED_FILES } = require('../lib/self-test');

const WEB = 'https://funprintingstore.vercel.app';
const SCREEN = { x: 0, y: 0, width: 1920, height: 1080 };

test('restoreBounds: defaults, saved position, off-screen and oversize windows', () => {
  assert.deepEqual(restoreBounds(undefined, [SCREEN]), DEFAULT_SIZE);
  assert.deepEqual(restoreBounds({ x: 100, y: 50, width: 1000, height: 700 }, [SCREEN]), { x: 100, y: 50, width: 1000, height: 700 });
  // Monitor unplugged: the position is dropped, the size kept.
  assert.deepEqual(restoreBounds({ x: 4000, y: 50, width: 1000, height: 700 }, [SCREEN]), { width: 1000, height: 700 });
  assert.deepEqual(restoreBounds({ width: 5000, height: 5000 }, [SCREEN]), { width: 1920, height: 1080 });
  assert.deepEqual(restoreBounds({ width: 10, height: 10 }, [SCREEN]), MIN_SIZE);
  assert.deepEqual(restoreBounds({ width: 'x', height: null }, []), DEFAULT_SIZE);
});

test('serializeState', () => {
  assert.deepEqual(serializeState({ x: 1.4, y: 2.6, width: 900, height: 700 }, true), { x: 1, y: 3, width: 900, height: 700, maximized: true });
  assert.equal(serializeState(null, false), null);
});

test('permissions: our origin, short list only', () => {
  for (const p of ['notifications', 'geolocation', 'fullscreen', 'clipboard-sanitized-write']) {
    assert.ok(allowPermissionRequest(p, { requestingUrl: `${WEB}/order` }, WEB), p);
    assert.ok(allowPermissionCheck(p, WEB, {}, WEB), p);
  }
  for (const p of ['media', 'clipboard-read', 'midi', 'hid', 'usb', 'serial', 'pointerLock', 'openExternal', 'display-capture']) {
    assert.ok(!allowPermissionRequest(p, { requestingUrl: `${WEB}/order` }, WEB), p);
    assert.ok(!allowPermissionCheck(p, WEB, {}, WEB), p);
  }
  assert.ok(!allowPermissionRequest('notifications', { requestingUrl: 'https://evil.com/' }, WEB));
  assert.ok(!allowPermissionRequest('notifications', { requestingUrl: 'https://funprintingstore.vercel.app.evil.com/' }, WEB));
  assert.ok(!allowPermissionRequest('notifications', {}, WEB));
  assert.ok(!allowPermissionCheck('notifications', 'https://api.razorpay.com', {}, WEB));
});

const root = path.join(__dirname, '..');
const goodOpts = { appDir: root, version: '1.0.0', fileExists: (p) => fs.existsSync(p), resolveModule: (n) => require.resolve(n) };

test('self-test passes on this checkout', () => {
  const report = runChecks(goodOpts);
  assert.deepEqual(report.failed, []);
  assert.equal(report.ok, true);
  assert.equal(report.webOrigin, WEB);
  assert.equal(report.appId, 'com.funprinting.desktop');
  assert.equal(report.scheme, 'funprinting-desktop');
  assert.ok(report.checks.length > 20);
  // The report is plain JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
});

test('self-test fails on bad config, missing files or modules', () => {
  const badUrl = runChecks({ ...goodOpts, envWebUrl: 'http://example.com' });
  assert.equal(badUrl.ok, false);
  assert.ok(badUrl.failed.includes('FUNPRINTING_WEB_URL resolves'));

  const missing = runChecks({ ...goodOpts, fileExists: (p) => !p.endsWith('preload.js') });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.failed, ['file: preload.js']);

  const noUpdater = runChecks({
    ...goodOpts,
    resolveModule: () => {
      throw new Error('Cannot find module');
    },
  });
  assert.deepEqual(noUpdater.failed, ['module: electron-updater']);
  assert.ok(REQUIRED_FILES.includes('offline.html'));
});

test('self-test uses FUNPRINTING_WEB_URL for the app checks', () => {
  const report = runChecks({ ...goodOpts, envWebUrl: 'http://localhost:3000' });
  assert.equal(report.ok, true);
  assert.equal(report.webOrigin, 'http://localhost:3000');
});
