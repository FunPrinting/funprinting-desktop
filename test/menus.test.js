'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { trayTemplate, appMenuTemplate, closeAction, PAGES } = require('../lib/menus');
const policy = require('../lib/url-policy');

function recorder() {
  const calls = [];
  const rec = (name) => (...args) => calls.push([name, ...args]);
  return {
    calls,
    actions: {
      toggle: rec('toggle'),
      open: rec('open'),
      checkForUpdates: rec('checkForUpdates'),
      quit: rec('quit'),
      reload: rec('reload'),
      back: rec('back'),
      forward: rec('forward'),
      openInBrowser: rec('openInBrowser'),
    },
  };
}

const labels = (items) => items.filter((i) => i.label).map((i) => i.label);

test('tray menu items and actions', () => {
  const { calls, actions } = recorder();
  const items = trayTemplate({ visible: false, actions });
  assert.deepEqual(labels(items), ['Show FunPrinting', 'Order prints', 'Chat', 'My orders', 'Check for Updates…', 'Quit FunPrinting']);
  assert.equal(trayTemplate({ visible: true, actions })[0].label, 'Hide FunPrinting');
  for (const item of items) if (item.click) item.click();
  assert.deepEqual(calls, [['toggle'], ['open', '/order'], ['open', '/chat'], ['open', '/my-orders'], ['checkForUpdates'], ['quit']]);
});

test('menu pages are valid website paths', () => {
  const web = 'https://funprintingstore.vercel.app';
  for (const p of Object.values(PAGES)) assert.ok(policy.appUrlForPath(p, web), p);
});

test('app menu: macOS app menu, Go items, updates entry, dev tools only unpackaged', () => {
  const { calls, actions } = recorder();
  const mac = appMenuTemplate({ isMac: true, isPackaged: true, appName: 'FunPrinting', actions });
  assert.equal(mac[0].label, 'FunPrinting');
  assert.ok(labels(mac[0].submenu).includes('Check for Updates…'));
  const go = mac.find((m) => m.label === 'Go');
  assert.deepEqual(labels(go.submenu), ['Back', 'Forward', 'Home', 'Order prints', 'Chat', 'My orders']);
  for (const item of go.submenu) if (item.click) item.click();
  assert.deepEqual(calls, [['back'], ['forward'], ['open', '/'], ['open', '/order'], ['open', '/chat'], ['open', '/my-orders']]);
  const view = mac.find((m) => m.label === 'View');
  assert.ok(!view.submenu.some((i) => i.role === 'toggleDevTools'));

  const win = appMenuTemplate({ isMac: false, isPackaged: false, appName: 'FunPrinting', actions });
  assert.equal(win[0].label, 'File');
  assert.ok(labels(win[0].submenu).includes('Check for Updates…'));
  assert.ok(labels(win.find((m) => m.role === 'help').submenu).includes('Check for Updates…'));
  assert.ok(win.find((m) => m.label === 'View').submenu.some((i) => i.role === 'toggleDevTools'));
});

test('close behaviour per OS', () => {
  assert.equal(closeAction('darwin', true, false), 'hide');
  assert.equal(closeAction('darwin', false, false), 'hide');
  assert.equal(closeAction('win32', true, false), 'hide');
  assert.equal(closeAction('win32', false, false), 'close');
  assert.equal(closeAction('linux', true, false), 'close');
  assert.equal(closeAction('darwin', true, true), 'close');
  assert.equal(closeAction('win32', true, true), 'close');
});
