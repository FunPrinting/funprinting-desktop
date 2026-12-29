'use strict';
// electron-builder.cjs: identity, signing modes, targets and the files list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const builder = require('../electron-builder.cjs');
const policy = require('../lib/url-policy');
const selfTest = require('../lib/self-test');
const root = path.join(__dirname, '..');
const { createConfig } = builder;

test('identity matches the app and the self-test', () => {
  const c = createConfig({});
  assert.equal(c.appId, 'com.funprinting.desktop');
  assert.equal(c.appId, selfTest.APP_ID);
  assert.equal(c.productName, 'FunPrinting');
  assert.equal(c.productName, selfTest.PRODUCT_NAME);
  assert.equal(c.artifactName, 'FunPrinting-Setup-${arch}.${ext}');
  assert.deepEqual(c.protocols[0].schemes, [policy.DESKTOP_SCHEME]);
  assert.deepEqual(c.publish, [{ provider: 'github', owner: 'FunPrinting', repo: 'funprinting-desktop' }]);
});

test('targets: mac arm64+x64 dmg+zip, win nsis, linux AppImage', () => {
  const c = createConfig({});
  for (const t of c.mac.target) assert.deepEqual(t.arch, ['arm64', 'x64']);
  assert.deepEqual(c.mac.target.map((t) => t.target), ['dmg', 'zip']);
  assert.equal(c.win.target, 'nsis');
  assert.deepEqual(c.linux.target, ['AppImage']);
  for (const icon of [c.mac.icon, c.win.icon, c.linux.icon]) assert.ok(fs.existsSync(path.join(root, icon)), icon);
});

test('mac without a certificate: ad-hoc, no hardened runtime, no notarizing', () => {
  const m = createConfig({ CSC_LINK: '  ', APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'b', APPLE_TEAM_ID: 'c' }).mac;
  assert.equal(m.identity, '-');
  assert.equal(m.hardenedRuntime, false);
  assert.equal(m.notarize, false);
  assert.ok(fs.existsSync(path.join(root, m.entitlements)));
});

test('mac with a certificate: Developer ID, hardened runtime, notarize only with credentials', () => {
  for (const env of [{ CSC_LINK: 'cert.p12' }, { CSC_NAME: 'Developer ID Application: X' }]) {
    const m = createConfig(env).mac;
    assert.equal('identity' in m, false);
    assert.equal(m.hardenedRuntime, true);
    assert.equal(m.notarize, false);
    assert.equal(m.entitlements, builder.ENTITLEMENTS);
  }
  assert.equal(createConfig({ CSC_LINK: 'x', APPLE_API_KEY: 'k', APPLE_API_KEY_ID: 'i', APPLE_API_ISSUER: 's' }).mac.notarize, true);
  assert.equal(createConfig({ CSC_LINK: 'x', APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'b', APPLE_TEAM_ID: 'c' }).mac.notarize, true);
  assert.equal(createConfig({ CSC_LINK: 'x', APPLE_KEYCHAIN_PROFILE: 'p' }).mac.notarize, true);
  assert.equal(createConfig({ CSC_LINK: 'x', APPLE_ID: 'a' }).mac.notarize, false);
});

test('entitlements: JIT only', () => {
  const plist = fs.readFileSync(path.join(root, builder.ENTITLEMENTS), 'utf8');
  const keys = [...plist.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['com.apple.security.cs.allow-jit']);
});

test('files list ships every file the self-test requires and nothing from test/ or scripts/', () => {
  const files = createConfig({}).files;
  for (const f of selfTest.REQUIRED_FILES) {
    const ok = files.some((p) => p === f || (p.endsWith('/**') && f.startsWith(p.slice(0, -2))));
    assert.ok(ok, `${f} not in files`);
  }
  assert.ok(!files.some((p) => /^(test|scripts|build|\*\*)/.test(p)));
});

test('package.json has no "build" key (it would override electron-builder.cjs)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal('build' in pkg, false);
});
