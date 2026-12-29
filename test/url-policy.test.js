'use strict';
// Unit tests for the URL rules. Run with `npm test` (node --test, no extra deps).
const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../lib/url-policy');

const WEB = 'https://funprintingstore.vercel.app';

test('resolveWebOrigin: default, https only, http only for localhost', () => {
  assert.equal(policy.resolveWebOrigin(undefined), WEB);
  assert.equal(policy.resolveWebOrigin(''), WEB);
  assert.equal(policy.resolveWebOrigin('  '), WEB);
  assert.equal(policy.resolveWebOrigin('https://funprintingstore.vercel.app/order?x=1'), WEB);
  assert.equal(policy.resolveWebOrigin('https://www.funprinting.store'), 'https://www.funprinting.store');
  assert.equal(policy.resolveWebOrigin('http://localhost:3000'), 'http://localhost:3000');
  assert.equal(policy.resolveWebOrigin('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000');
  for (const bad of [
    'http://funprintingstore.vercel.app',
    'http://192.168.1.5:3000',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,hi',
    'https://user:pw@funprintingstore.vercel.app',
    'not a url',
  ]) {
    assert.throws(() => policy.resolveWebOrigin(bad), undefined, bad);
  }
});

test('own hosts stay in the window', () => {
  for (const host of ['funprintingstore.vercel.app', 'fun-printing.vercel.app', 'www.funprinting.store', 'funprinting.store']) {
    assert.equal(policy.classifyUrl(`https://${host}/order`, WEB), 'app', host);
    assert.ok(policy.isAppUrl(`https://${host}/`, WEB));
  }
  assert.equal(policy.classifyUrl(`${WEB}/`, WEB), 'app');
  assert.equal(policy.classifyUrl(`blob:${WEB}/123e4567`, WEB), 'app');
  // A local development origin is "app" too.
  assert.equal(policy.classifyUrl('http://localhost:3000/order', 'http://localhost:3000'), 'app');
  assert.equal(policy.classifyUrl('http://localhost:3001/order', 'http://localhost:3000'), 'external');
});

test('look-alikes are not our hosts', () => {
  for (const url of [
    'https://funprintingstore.vercel.app.evil.com/',
    'https://evil-funprintingstore.vercel.app/',
    'https://funprinting.store.evil.com/',
    'https://evilfunprinting.store/',
    'https://fun-printing.vercel.app.attacker.net/x',
    'https://xfun-printing.vercel.app/',
    'https://other.vercel.app/',
    'http://funprinting.store/',
    'http://funprintingstore.vercel.app/',
    'https://funprinting.store:444/',
    'https://funprinting.store@evil.com/',
  ]) {
    assert.notEqual(policy.classifyUrl(url, WEB), 'app', url);
    assert.ok(!policy.isAppUrl(url, WEB), url);
  }
  assert.ok(!policy.isAppBlobUrl('blob:https://evil.com/1', WEB));
  assert.ok(!policy.isAppUrl(null, WEB));
  assert.ok(!policy.isAppUrl('x'.repeat(9000), WEB));
});

test('Razorpay opens in the system browser', () => {
  for (const url of [
    'https://api.razorpay.com/v1/checkout/embedded',
    'https://checkout.razorpay.com/v1/checkout.js',
    'https://razorpay.com/payment-link/x',
    'https://rzp.io/l/abc',
    'https://www.rzp.io/i/xyz',
  ]) {
    assert.equal(policy.classifyUrl(url, WEB), 'payment', url);
  }
  assert.equal(policy.classifyUrl('http://api.razorpay.com/', WEB), 'external');
  assert.equal(policy.classifyUrl('https://razorpay.com.evil.com/', WEB), 'external');
  assert.equal(policy.classifyUrl('https://notrazorpay.com/', WEB), 'external');
  assert.equal(policy.classifyUrl('https://rzp.io.evil.com/', WEB), 'external');
});

test('Google sign-in is detected', () => {
  assert.equal(policy.classifyUrl(`${WEB}/api/auth/signin/google`, WEB), 'google');
  assert.equal(policy.classifyUrl(`${WEB}/api/auth/signin/google?callbackUrl=%2Forder`, WEB), 'google');
  assert.equal(policy.classifyUrl('https://www.funprinting.store/api/auth/signin/google', WEB), 'google');
  assert.equal(policy.classifyUrl('https://accounts.google.com/o/oauth2/v2/auth?client_id=x', WEB), 'google');
  assert.equal(policy.classifyUrl('https://accounts.google.com/signin/v2/identifier', WEB), 'google');
  assert.equal(policy.classifyUrl(`${WEB}/api/auth/signin`, WEB), 'app');
  assert.equal(policy.classifyUrl(`${WEB}/api/auth/callback/google?code=x`, WEB), 'app');
  assert.equal(policy.classifyUrl('https://evil.com/api/auth/signin/google', WEB), 'external');
  assert.equal(policy.classifyUrl('https://accounts.google.com.evil.com/', WEB), 'external');
  assert.equal(policy.classifyUrl('https://maps.googleapis.com/maps/api/js', WEB), 'external');
});

test('dangerous schemes are blocked', () => {
  for (const url of [
    'file:///etc/passwd',
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://evil.com/1',
    'smb://host/share',
    'ms-msdt:/id PCWDiagnostic',
    'funprinting-desktop://open?path=/order',
    'about:blank',
    'http://',
    '',
    'not a url',
  ]) {
    assert.equal(policy.classifyUrl(url, WEB), 'block', url);
  }
  assert.equal(policy.classifyUrl('mailto:help@funprinting.store', WEB), 'external');
  assert.equal(policy.classifyUrl('tel:+911234567890', WEB), 'external');
  assert.equal(policy.classifyUrl('https://maps.google.com/?q=1,2', WEB), 'external');
});

test('appUrlForPath: relative website pages only', () => {
  assert.equal(policy.appUrlForPath('/order', WEB), `${WEB}/order`);
  assert.equal(policy.appUrlForPath('/chat?c=1#m', WEB), `${WEB}/chat?c=1#m`);
  assert.equal(policy.appUrlForPath('/my-orders/../order', WEB), `${WEB}/order`);
  for (const bad of [
    'https://evil.com/',
    '//evil.com/x',
    '/\\evil.com',
    '\\\\evil.com',
    'order',
    '',
    '/api/auth/signout',
    '/api',
    '/../api/x',
    '/order\nx',
    'javascript:alert(1)',
    '/' + 'a'.repeat(3000),
    42,
    null,
  ]) {
    assert.equal(policy.appUrlForPath(bad, WEB), null, `should refuse ${String(bad).slice(0, 40)}`);
  }
});

test('parseDeepLink', () => {
  const code = 'C'.repeat(43);
  const state = 's'.repeat(43);
  assert.deepEqual(policy.parseDeepLink(`funprinting-desktop://auth/callback?code=${code}&state=${state}`), { kind: 'auth', code, state });
  assert.deepEqual(policy.parseDeepLink(`funprinting-desktop://auth/callback/?code=${code}&state=${state}`), { kind: 'auth', code, state });
  assert.deepEqual(policy.parseDeepLink(`funprinting-desktop://auth/callback?error=access_denied&state=${state}`), {
    kind: 'auth-error',
    error: 'access_denied',
    state,
  });
  assert.deepEqual(policy.parseDeepLink('funprinting-desktop://auth/callback?error=<script>'), { kind: 'auth-error', error: 'oauth_failed', state: '' });
  assert.deepEqual(policy.parseDeepLink('funprinting-desktop://open?path=/order'), { kind: 'open', path: '/order' });
  for (const bad of [
    `funprinting-desktop://auth/callback?code=${code}`,
    `funprinting-desktop://auth/callback?code=short&state=${state}`,
    `funprinting-desktop://auth/callback?code=${code}&state=bad state`,
    `funprinting-desktop://auth/other?code=${code}&state=${state}`,
    `funprinting://auth/callback?code=${code}&state=${state}`,
    `https://funprintingstore.vercel.app/auth/callback?code=${code}&state=${state}`,
    'funprinting-desktop://open',
    'funprinting-desktop://evil',
    'x'.repeat(5000),
    null,
  ]) {
    assert.equal(policy.parseDeepLink(bad), null, String(bad).slice(0, 60));
  }
});

test('findDeepLinkArg', () => {
  const link = 'funprinting-desktop://open?path=/order';
  assert.equal(policy.findDeepLinkArg(['/app/FunPrinting', '--flag', link]), link);
  assert.equal(policy.findDeepLinkArg(['/app/FunPrinting', 'FUNPRINTING-DESKTOP://open?path=/x']), 'FUNPRINTING-DESKTOP://open?path=/x');
  assert.equal(policy.findDeepLinkArg(['/app/FunPrinting', 'https://x']), null);
  assert.equal(policy.findDeepLinkArg(null), null);
});

test('googleStartUrl', () => {
  const u = new URL(policy.googleStartUrl(WEB, 'abcDEF123_-abcDEF123_-'));
  assert.equal(u.origin, WEB);
  assert.equal(u.pathname, '/api/mobile/auth/google/start');
  assert.equal(u.searchParams.get('app'), 'customer');
  assert.equal(u.searchParams.get('redirect_uri'), 'funprinting-desktop://auth/callback');
  assert.equal(u.searchParams.get('state'), 'abcDEF123_-abcDEF123_-');
});

test('isSafeExternalUrl', () => {
  assert.ok(policy.isSafeExternalUrl('https://example.com/'));
  assert.ok(policy.isSafeExternalUrl('mailto:help@example.com'));
  assert.ok(!policy.isSafeExternalUrl('file:///tmp/x'));
  assert.ok(!policy.isSafeExternalUrl('javascript:alert(1)'));
  assert.ok(!policy.isSafeExternalUrl('data:text/plain,x'));
  assert.ok(!policy.isSafeExternalUrl(undefined));
});
