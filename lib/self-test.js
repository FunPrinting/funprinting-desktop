'use strict';
/**
 * `FunPrinting --self-test`: checks the configuration and the URL rules of this build, prints
 * one JSON line and exits (0 = every check passed). Opens no window, takes no single-instance
 * lock, makes no network request and changes nothing. CI runs it on the packaged app
 * (scripts/check-packaged.js) to catch packaging mistakes; support can ask a user for it.
 *
 * Pure apart from the injected `fileExists` and `resolveModule`, so `node --test` covers it.
 */
const path = require('node:path');
const policy = require('./url-policy');

const APP_ID = 'com.funprinting.desktop'; // electron-builder.cjs appId
const PRODUCT_NAME = 'FunPrinting';

// Files the main process loads at run time. Missing ones mean a broken `files` list.
const REQUIRED_FILES = Object.freeze([
  'main.js',
  'preload.js',
  'offline.html',
  'offline.js',
  'assets/icon.png',
  'assets/tray.png',
  'assets/trayTemplate.png',
  'assets/trayTemplate@2x.png',
]);
// Modules the main process requires. electron-updater must be in app.asar's node_modules.
const REQUIRED_MODULES = Object.freeze(['electron-updater']);

/** [description, url, expected classifyUrl result] */
function urlCases(web) {
  return [
    ['configured website', `${web}/order`, 'app'],
    ...policy.APP_HOSTS.map((h) => [`own host ${h}`, `https://${h}/my-orders`, 'app']),
    ['look-alike suffix', 'https://funprintingstore.vercel.app.evil.com/', 'external'],
    ['look-alike prefix', 'https://evilfunprinting.store/', 'external'],
    ['look-alike subdomain', 'https://funprinting.store.evil.com/', 'external'],
    ['own host over http', 'http://funprinting.store/', 'external'],
    ['own host on another port', 'https://funprinting.store:8443/', 'external'],
    ['Razorpay checkout', 'https://api.razorpay.com/v1/checkout/embedded', 'payment'],
    ['Razorpay short link', 'https://rzp.io/l/abc', 'payment'],
    ['Razorpay look-alike', 'https://razorpay.com.evil.com/', 'external'],
    ['Google accounts', 'https://accounts.google.com/o/oauth2/v2/auth?x=1', 'google'],
    ['NextAuth Google start', `${web}/api/auth/signin/google`, 'google'],
    ['other site', 'https://example.com/', 'external'],
    ['mail link', 'mailto:help@funprinting.store', 'external'],
    ['file URL', 'file:///etc/passwd', 'block'],
    ['javascript URL', 'javascript:alert(1)', 'block'],
    ['data URL', 'data:text/html,<script>alert(1)</script>', 'block'],
    ['desktop scheme', 'funprinting-desktop://open?path=/order', 'block'],
  ];
}

/**
 * @param {{ envWebUrl?: string, appDir: string, version?: string, packaged?: boolean,
 *   versions?: Record<string, string|undefined>, fileExists: (p: string) => boolean,
 *   resolveModule: (name: string) => unknown }} opts
 */
function runChecks(opts) {
  /** @type {{ name: string, ok: boolean, detail?: string }[]} */
  const checks = [];
  const check = (name, fn) => {
    try {
      const result = fn();
      checks.push(result === true ? { name, ok: true } : { name, ok: false, detail: String(result) });
    } catch (err) {
      checks.push({ name, ok: false, detail: String((err && err.message) || err) });
    }
  };

  let webOrigin = null;
  check('FUNPRINTING_WEB_URL resolves', () => {
    webOrigin = policy.resolveWebOrigin(opts.envWebUrl);
    return true;
  });
  const web = webOrigin || policy.DEFAULT_WEB_URL;

  check('default website', () => policy.resolveWebOrigin('') === 'https://funprintingstore.vercel.app' || 'wrong default');
  check('website must be https', () => {
    for (const bad of ['http://funprintingstore.vercel.app', 'file:///tmp/x', 'javascript:alert(1)']) {
      let threw = false;
      try {
        policy.resolveWebOrigin(bad);
      } catch {
        threw = true;
      }
      if (!threw) return `accepted ${bad}`;
    }
    return policy.resolveWebOrigin('http://localhost:3000') === 'http://localhost:3000' || 'localhost http refused';
  });
  for (const [name, url, expected] of urlCases(web)) {
    check(`url: ${name} -> ${expected}`, () => {
      const got = policy.classifyUrl(url, web);
      return got === expected || `got ${got}`;
    });
  }
  check('Google start URL', () => {
    const u = new URL(policy.googleStartUrl(web, 'S'.repeat(43)));
    const ok =
      u.origin === web &&
      u.pathname === '/api/mobile/auth/google/start' &&
      u.searchParams.get('app') === 'customer' &&
      u.searchParams.get('redirect_uri') === 'funprinting-desktop://auth/callback';
    return ok || u.toString();
  });
  check('auth callback deep link', () => {
    const link = policy.parseDeepLink(`funprinting-desktop://auth/callback?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`);
    return (link && link.kind === 'auth') || 'not parsed';
  });
  check('deep link path rules', () => {
    if (policy.appUrlForPath('/order', web) !== `${web}/order`) return '/order refused';
    if (policy.appUrlForPath('//evil.com', web) !== null) return '//evil.com accepted';
    if (policy.appUrlForPath('/api/auth/signout', web) !== null) return '/api route accepted';
    return true;
  });
  for (const file of REQUIRED_FILES) {
    check(`file: ${file}`, () => opts.fileExists(path.join(opts.appDir, file)) || 'missing');
  }
  for (const name of REQUIRED_MODULES) {
    check(`module: ${name}`, () => {
      opts.resolveModule(name);
      return true;
    });
  }

  const failed = checks.filter((c) => !c.ok).map((c) => c.name);
  const versions = opts.versions || {};
  return {
    ok: failed.length === 0,
    app: PRODUCT_NAME,
    appId: APP_ID,
    version: opts.version || null,
    packaged: Boolean(opts.packaged),
    platform: process.platform,
    arch: process.arch,
    electron: versions.electron || null,
    chrome: versions.chrome || null,
    webOrigin,
    scheme: policy.DESKTOP_SCHEME,
    appHosts: policy.APP_HOSTS,
    checks,
    failed,
  };
}

module.exports = { runChecks, REQUIRED_FILES, REQUIRED_MODULES, APP_ID, PRODUCT_NAME };
