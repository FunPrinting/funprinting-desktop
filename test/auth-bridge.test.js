'use strict';
// Google sign-in bridge against a fake FunPrinting server (node:http) with Node's fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createAuthBridge, deviceNameFor, SIGN_IN_WINDOW_MS } = require('../lib/auth-bridge');
const { parseSetCookie, toElectronCookie } = require('../lib/set-cookie');
const policy = require('../lib/url-policy');

const CODE = 'c0de_'.repeat(9).slice(0, 43);
const STATE = 'St4te-'.repeat(8).slice(0, 43);
const ACCESS = 'eyJhbGciOiJIUzI1NiJ9.eyJ0eXAiOiJjdXN0b21lcl9hY2Nlc3MifQ.c2ln';
const REFRESH = 'refresh_token_value_1234567890';
const SESSION_COOKIE = 'next-auth.session-token=jwe.value.here; Path=/; Expires=Wed, 01 Jan 2031 00:00:00 GMT; HttpOnly; SameSite=Lax';

/** Fake server. `routes[path]` = (req, body) => { status, json, headers }. Records every request. */
async function startServer(routes) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      requests.push({ method: req.method, path: req.url, headers: req.headers, body });
      const handler = routes[req.url];
      const out = handler ? handler(req, body) : { status: 404, json: { success: false } };
      res.writeHead(out.status || 200, { 'content-type': 'application/json', ...(out.headers || {}) });
      res.end(JSON.stringify(out.json || {}));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://localhost:${server.address().port}`;
  return { origin, requests, close: () => new Promise((r) => server.close(r)) };
}

const happyRoutes = (overrides = {}) => ({
  '/api/mobile/auth/google/exchange': () => ({
    json: { success: true, app: 'customer', accessToken: ACCESS, tokenType: 'Bearer', expiresIn: 900, refreshToken: REFRESH, deviceId: 'd1' },
  }),
  '/api/mobile/auth/desktop-session': () => ({
    headers: { 'set-cookie': [SESSION_COOKIE] },
    json: { success: true, user: { id: 'u1', email: 'a@b.c', name: 'A' }, expires: '2031-01-01T00:00:00.000Z' },
  }),
  // The server already signed the device out in desktop-session.
  '/api/customer/device-auth/logout': () => ({ status: 401, json: { success: false, error: 'Authentication required' } }),
  ...overrides,
});

function fakeCookies() {
  const set = [];
  const removed = [];
  let flushed = 0;
  return {
    set,
    removed,
    get flushed() {
      return flushed;
    },
    store: {
      set: async (d) => void set.push(d),
      remove: async (url, name) => void removed.push({ url, name }),
      flushStore: async () => void (flushed += 1),
    },
  };
}

function makeBridge(origin, extra = {}) {
  const opened = [];
  const cookies = fakeCookies();
  let clock = 1_000_000;
  const warnings = [];
  const bridge = createAuthBridge({
    webOrigin: origin,
    fetch,
    cookies: cookies.store,
    openExternal: (url) => opened.push(url),
    deviceName: 'FunPrinting Desktop (macOS arm64)',
    appVersion: '1.0.7',
    now: () => clock,
    randomState: () => STATE,
    log: { warn: (...a) => warnings.push(a.join(' ')) },
    ...extra,
  });
  return {
    bridge,
    opened,
    cookies,
    warnings,
    advance: (ms) => (clock += ms),
  };
}

const callback = (code = CODE, state = STATE) => policy.parseDeepLink(`funprinting-desktop://auth/callback?code=${code}&state=${state}`);

test('start opens the system browser at the mobile Google start URL', async () => {
  const { bridge, opened, advance } = makeBridge('https://funprintingstore.vercel.app');
  const url = bridge.start();
  await new Promise((r) => setImmediate(r));
  assert.equal(opened.length, 1);
  assert.equal(opened[0], url);
  assert.equal(
    url,
    `https://funprintingstore.vercel.app/api/mobile/auth/google/start?app=customer&redirect_uri=funprinting-desktop%3A%2F%2Fauth%2Fcallback&state=${STATE}`
  );
  assert.ok(bridge.isPending());
  // window.open + redirect fallback within 3 s: one browser tab.
  assert.equal(bridge.start(), null);
  advance(3001);
  assert.ok(bridge.start());
  await new Promise((r) => setImmediate(r));
  assert.equal(opened.length, 2);
});

test('the default random state is long, url-safe and new each time', () => {
  const opened = [];
  let clock = 0;
  const bridge = createAuthBridge({
    webOrigin: 'https://funprintingstore.vercel.app',
    fetch,
    cookies: fakeCookies().store,
    openExternal: (u) => opened.push(u),
    deviceName: 'x',
    appVersion: '1',
    now: () => (clock += 5000),
  });
  const a = new URL(bridge.start()).searchParams.get('state');
  const b = new URL(bridge.start()).searchParams.get('state');
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  // The deep-link parser accepts it.
  assert.ok(policy.parseDeepLink(`funprinting-desktop://auth/callback?code=${CODE}&state=${a}`));
});

test('happy path: exchange, desktop session cookie with exact attributes, logout 401 ignored', async () => {
  const srv = await startServer(happyRoutes());
  try {
    const { bridge, cookies } = makeBridge(srv.origin);
    bridge.start();
    const result = await bridge.handleCallback(callback());
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.user, { id: 'u1', email: 'a@b.c', name: 'A' });
    assert.deepEqual(result.cookies, ['next-auth.session-token']);
    assert.equal(result.logout, 'already_signed_out');

    assert.deepEqual(
      srv.requests.map((r) => `${r.method} ${r.path}`),
      ['POST /api/mobile/auth/google/exchange', 'POST /api/mobile/auth/desktop-session', 'POST /api/customer/device-auth/logout']
    );
    const [exchange, sessionReq, logout] = srv.requests;
    assert.deepEqual(exchange.body, {
      code: CODE,
      redirectUri: 'funprinting-desktop://auth/callback',
      app: 'customer',
      deviceName: 'FunPrinting Desktop (macOS arm64)',
      platform: 'desktop',
      appVersion: '1.0.7',
    });
    assert.equal(exchange.headers['content-type'], 'application/json');
    assert.equal(exchange.headers.authorization, undefined);
    assert.equal(sessionReq.headers.authorization, `Bearer ${ACCESS}`);
    assert.deepEqual(logout.body, { refreshToken: REFRESH });
    assert.equal(logout.headers.authorization, undefined);
    // No cookies are sent: the calls use credentials: 'omit'.
    for (const r of srv.requests) assert.equal(r.headers.cookie, undefined);

    assert.deepEqual(cookies.set, [
      {
        url: `${srv.origin}/`,
        name: 'next-auth.session-token',
        value: 'jwe.value.here',
        path: '/',
        secure: false,
        httpOnly: true,
        sameSite: 'lax',
        expirationDate: Date.UTC(2031, 0, 1) / 1000,
      },
    ]);
    assert.equal(cookies.flushed, 1);
    // One-shot: the same link again is ignored.
    const again = await bridge.handleCallback(callback());
    assert.equal(again.ok, false);
    assert.equal(again.code, 'not_started');
    assert.equal(again.ignored, true);
    assert.equal(srv.requests.length, 3);
  } finally {
    await srv.close();
  }
});

test('Secure __Secure- cookie with Domain and Max-Age, plus a removal, are applied as sent', async () => {
  const headers = [
    '__Secure-next-auth.session-token=abc; Domain=.funprinting.store; Path=/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax',
    'next-auth.csrf-token=; Path=/; Max-Age=0',
  ];
  const now = Date.UTC(2030, 5, 1);
  const set = toElectronCookie(parseSetCookie(headers[0]), 'https://www.funprinting.store', now);
  assert.deepEqual(set, {
    action: 'set',
    details: {
      url: 'https://www.funprinting.store/',
      name: '__Secure-next-auth.session-token',
      value: 'abc',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      domain: 'funprinting.store',
      expirationDate: now / 1000 + 2592000,
    },
  });
  assert.deepEqual(toElectronCookie(parseSetCookie(headers[1]), 'https://www.funprinting.store', now), {
    action: 'remove',
    url: 'https://www.funprinting.store/',
    name: 'next-auth.csrf-token',
  });

  const srv = await startServer(
    happyRoutes({
      '/api/mobile/auth/desktop-session': () => ({
        headers: { 'set-cookie': ['sess=v; Path=/; HttpOnly; SameSite=Strict', 'old=; Path=/; Max-Age=0'] },
        json: { success: true },
      }),
    })
  );
  try {
    const { bridge, cookies } = makeBridge(srv.origin);
    bridge.start();
    const result = await bridge.handleCallback(callback());
    assert.equal(result.ok, true);
    assert.equal(cookies.set.length, 1);
    // No Expires/Max-Age: a session cookie, as the server sent it.
    assert.deepEqual(cookies.set[0], { url: `${srv.origin}/`, name: 'sess', value: 'v', path: '/', secure: false, httpOnly: true, sameSite: 'strict' });
    assert.deepEqual(cookies.removed, [{ url: `${srv.origin}/`, name: 'old' }]);
  } finally {
    await srv.close();
  }
});

test('cookies for another domain or without required attributes are rejected', () => {
  const web = 'https://funprintingstore.vercel.app';
  for (const header of [
    'a=1; Domain=evil.com; Path=/',
    'a=1; Domain=vercel.app.evil.com',
    '__Secure-a=1; Path=/',
    '__Host-a=1; Secure; Domain=funprintingstore.vercel.app; Path=/',
    'a=1; SameSite=None',
  ]) {
    assert.equal(toElectronCookie(parseSetCookie(header), web).action, 'reject', header);
  }
  assert.equal(toElectronCookie(parseSetCookie('a=1; Secure'), 'http://example.com').action, 'reject');
  assert.equal(parseSetCookie('no-equals-sign'), null);
  assert.equal(parseSetCookie('a=1\r\nX: y'), null);
});

test('a callback the app did not start is ignored without any request', async () => {
  const srv = await startServer(happyRoutes());
  try {
    const { bridge, cookies } = makeBridge(srv.origin);
    const result = await bridge.handleCallback(callback());
    assert.deepEqual([result.ok, result.code, result.ignored], [false, 'not_started', true]);
    assert.equal(srv.requests.length, 0);
    assert.equal(cookies.set.length, 0);
  } finally {
    await srv.close();
  }
});

test('a wrong state is refused and does not cancel the real sign-in (login CSRF)', async () => {
  const srv = await startServer(happyRoutes());
  try {
    const { bridge, cookies } = makeBridge(srv.origin);
    bridge.start();
    const forged = await bridge.handleCallback(callback(CODE, 'attacker_state_attacker_state_1234567890ab'));
    assert.deepEqual([forged.ok, forged.code, forged.ignored], [false, 'state_mismatch', true]);
    assert.equal(srv.requests.length, 0);
    assert.equal(cookies.set.length, 0);
    assert.ok(bridge.isPending());
    const real = await bridge.handleCallback(callback());
    assert.equal(real.ok, true);
  } finally {
    await srv.close();
  }
});

test('a callback more than 10 minutes after start is refused', async () => {
  const srv = await startServer(happyRoutes());
  try {
    const { bridge, advance } = makeBridge(srv.origin);
    bridge.start();
    advance(SIGN_IN_WINDOW_MS + 1);
    assert.equal(bridge.isPending(), false);
    const result = await bridge.handleCallback(callback());
    assert.deepEqual([result.ok, result.code, result.ignored], [false, 'expired', false]);
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('just inside 10 minutes is accepted', async () => {
  const srv = await startServer(happyRoutes());
  try {
    const { bridge, advance } = makeBridge(srv.origin);
    bridge.start();
    advance(SIGN_IN_WINDOW_MS - 1);
    assert.equal((await bridge.handleCallback(callback())).ok, true);
  } finally {
    await srv.close();
  }
});

test('an error callback with our state ends the sign-in; with another state it is ignored', async () => {
  const { bridge } = makeBridge('https://funprintingstore.vercel.app');
  bridge.start();
  const other = await bridge.handleCallback(policy.parseDeepLink('funprinting-desktop://auth/callback?error=access_denied&state=someone_elses_state_000000'));
  assert.equal(other.ignored, true);
  const ours = await bridge.handleCallback(policy.parseDeepLink(`funprinting-desktop://auth/callback?error=access_denied&state=${STATE}`));
  assert.deepEqual([ours.ok, ours.code, ours.message], [false, 'access_denied', 'Google sign-in was cancelled.']);
  assert.equal(bridge.isPending(), false);
});

test('exchange errors are reported with the server message; no session call', async () => {
  const srv = await startServer(
    happyRoutes({
      '/api/mobile/auth/google/exchange': () => ({
        status: 401,
        json: { success: false, code: 'invalid_code', error: 'Google sign-in expired or was already used. Please try again.' },
      }),
    })
  );
  try {
    const { bridge, cookies } = makeBridge(srv.origin);
    bridge.start();
    const result = await bridge.handleCallback(callback());
    assert.deepEqual([result.ok, result.code, result.message], [false, 'invalid_code', 'Google sign-in expired or was already used. Please try again.']);
    assert.deepEqual(srv.requests.map((r) => r.path), ['/api/mobile/auth/google/exchange']);
    assert.equal(cookies.set.length, 0);
  } finally {
    await srv.close();
  }
});

test('a malformed exchange answer revokes the refresh token and fails', async () => {
  const srv = await startServer(
    happyRoutes({
      '/api/mobile/auth/google/exchange': () => ({ json: { success: true, accessToken: 'not-a-jwt', refreshToken: REFRESH } }),
      '/api/customer/device-auth/logout': () => ({ json: { success: true } }),
    })
  );
  try {
    const { bridge } = makeBridge(srv.origin);
    bridge.start();
    const result = await bridge.handleCallback(callback());
    assert.deepEqual([result.ok, result.code], [false, 'exchange_failed']);
    assert.deepEqual(srv.requests.map((r) => r.path), ['/api/mobile/auth/google/exchange', '/api/customer/device-auth/logout']);
  } finally {
    await srv.close();
  }
});

test('desktop-session failure: error shown, nothing stored, device revoked', async () => {
  const srv = await startServer(
    happyRoutes({
      '/api/mobile/auth/desktop-session': () => ({ status: 403, json: { success: false, code: 'not_desktop', error: 'Only the FunPrinting desktop app can open a website session this way.' } }),
      '/api/customer/device-auth/logout': () => ({ json: { success: true } }),
    })
  );
  try {
    const { bridge, cookies } = makeBridge(srv.origin);
    bridge.start();
    const result = await bridge.handleCallback(callback());
    assert.deepEqual([result.ok, result.code, result.logout], [false, 'not_desktop', 'revoked']);
    assert.equal(cookies.set.length, 0);
    assert.equal(srv.requests[2].path, '/api/customer/device-auth/logout');
  } finally {
    await srv.close();
  }
});

test('desktop-session without a usable cookie fails', async () => {
  const srv = await startServer(
    happyRoutes({
      '/api/mobile/auth/desktop-session': () => ({ headers: { 'set-cookie': ['bad=1; Domain=evil.com'] }, json: { success: true } }),
    })
  );
  try {
    const { bridge, cookies, warnings } = makeBridge(srv.origin);
    bridge.start();
    const result = await bridge.handleCallback(callback());
    assert.deepEqual([result.ok, result.code], [false, 'no_session_cookie']);
    assert.equal(cookies.set.length, 0);
    assert.ok(warnings.some((w) => w.includes('Domain=evil.com')));
  } finally {
    await srv.close();
  }
});

test('logout errors other than 401 do not undo a successful sign-in', async () => {
  const srv = await startServer(happyRoutes({ '/api/customer/device-auth/logout': () => ({ status: 500, json: {} }) }));
  try {
    const { bridge, warnings } = makeBridge(srv.origin);
    bridge.start();
    const result = await bridge.handleCallback(callback());
    assert.equal(result.ok, true);
    assert.equal(result.logout, 'http_500');
    assert.ok(warnings.some((w) => w.includes('500')));
  } finally {
    await srv.close();
  }
});

test('server unreachable gives a network error', async () => {
  const srv = await startServer({});
  const origin = srv.origin;
  await srv.close();
  const { bridge } = makeBridge(origin);
  bridge.start();
  const result = await bridge.handleCallback(callback());
  assert.deepEqual([result.ok, result.code], [false, 'network']);
});

test('a slow server times out', async () => {
  const server = http.createServer(() => {
    // never answers
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { bridge } = makeBridge(`http://localhost:${server.address().port}`, { timeoutMs: 200 });
    bridge.start();
    const result = await bridge.handleCallback(callback());
    assert.deepEqual([result.ok, result.code], [false, 'network']);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('deviceNameFor', () => {
  assert.equal(deviceNameFor('darwin', 'arm64'), 'FunPrinting Desktop (macOS arm64)');
  assert.equal(deviceNameFor('win32', 'x64'), 'FunPrinting Desktop (Windows x64)');
  assert.equal(deviceNameFor('linux', 'x64'), 'FunPrinting Desktop (Linux x64)');
});
