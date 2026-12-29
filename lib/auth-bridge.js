'use strict';
/**
 * Google sign-in for the desktop app, CampusFleet Desktop style. No Electron imports: the
 * main process passes in net.fetch, the window session's cookie store and shell.openExternal,
 * so `node --test` runs the whole flow against a fake server.
 *
 * Email sign-in is the website's own form and needs nothing from here. Google blocks sign-in
 * inside embedded browsers, so the app never loads accounts.google.com. Instead:
 *
 *  1. start(): when the page starts Google sign-in, open the system browser at
 *     <web>/api/mobile/auth/google/start?app=customer&redirect_uri=funprinting-desktop://auth/callback&state=<random>
 *     and remember the state and the time.
 *  2. The website signs the user in with Google in that browser and redirects to
 *     funprinting-desktop://auth/callback?code=<60 s one-time code>&state=<state>.
 *  3. handleCallback(): accepted only when this app started a sign-in in the last 10 minutes
 *     and the state matches (stops login CSRF through a crafted link). Then
 *       POST /api/mobile/auth/google/exchange  {code, redirectUri, app, deviceName, platform, appVersion}
 *         -> {accessToken, refreshToken, ...}
 *       POST /api/mobile/auth/desktop-session  Authorization: Bearer <accessToken>
 *         -> Set-Cookie: the website's own session cookie, stored in the window's cookie store
 *            with exactly the attributes the server sent (lib/set-cookie.js)
 *       POST /api/customer/device-auth/logout  {refreshToken}
 *         The server already signed the desktop device out in desktop-session, so a 401 here
 *         is expected and ignored. When desktop-session failed, this call is what revokes
 *         the device, so no app token outlives the sign-in.
 *     The caller then reloads the window, which is now signed in like a browser.
 */
const crypto = require('node:crypto');
const policy = require('./url-policy');
const { parseSetCookie, toElectronCookie } = require('./set-cookie');

const SIGN_IN_WINDOW_MS = 10 * 60 * 1000;
// The page may call window.open and then fall back to a redirect: open the browser once.
const REOPEN_DEBOUNCE_MS = 3000;
const REQUEST_TIMEOUT_MS = 15_000;
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const MESSAGES = {
  not_started: 'This sign-in link was not started from this app. Start Google sign-in from the app again.',
  expired: 'Google sign-in took longer than 10 minutes. Start it again from the app.',
  state_mismatch: 'This sign-in link does not belong to the sign-in this app started. Start Google sign-in again.',
  network: 'Could not reach FunPrinting to finish Google sign-in. Check your connection and try again.',
  exchange_failed: 'Could not finish Google sign-in. Please try again.',
  session_failed: 'Signed in with Google, but the website session could not be opened. Please try again.',
  no_session_cookie: 'The website did not send a session. Please try again.',
  access_denied: 'Google sign-in was cancelled.',
  oauth_failed: 'Google sign-in did not finish. Please try again.',
};

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function clip(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

async function readJson(res) {
  try {
    const data = await res.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

/** Set-Cookie header values of a fetch Response (Node and Electron both have getSetCookie). */
function setCookieHeaders(res) {
  if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const one = res.headers.get('set-cookie');
  return one ? [one] : [];
}

/**
 * @param {{
 *   webOrigin: string,
 *   fetch: typeof fetch,
 *   cookies: { set: (d: any) => Promise<void>, remove: (url: string, name: string) => Promise<void>, flushStore?: () => Promise<void> },
 *   openExternal: (url: string) => unknown,
 *   deviceName: string,
 *   appVersion: string,
 *   now?: () => number,
 *   randomState?: () => string,
 *   timeoutMs?: number,
 *   log?: { warn: (...a: any[]) => void },
 * }} opts
 */
function createAuthBridge(opts) {
  const webOrigin = opts.webOrigin;
  const now = opts.now || Date.now;
  const randomState = opts.randomState || (() => crypto.randomBytes(32).toString('base64url'));
  const timeoutMs = opts.timeoutMs || REQUEST_TIMEOUT_MS;
  const log = opts.log || console;
  /** @type {{ state: string, startedAt: number } | null} */
  let pending = null;
  let lastOpenAt = -Infinity;

  /** Open the system browser for Google sign-in. Returns the URL, or null when debounced. */
  function start() {
    const t = now();
    if (pending && t - lastOpenAt < REOPEN_DEBOUNCE_MS) return null;
    pending = { state: randomState(), startedAt: t };
    lastOpenAt = t;
    const url = policy.googleStartUrl(webOrigin, pending.state);
    void Promise.resolve()
      .then(() => opts.openExternal(url))
      .catch((err) => log.warn('[auth] could not open the browser:', err && err.message));
    return url;
  }

  /** Accept the callback's state once. Returns an error code, or null when it is ours. */
  function takePending(state) {
    if (!pending) return 'not_started';
    if (now() - pending.startedAt > SIGN_IN_WINDOW_MS) {
      pending = null;
      return 'expired';
    }
    // A wrong state does not cancel the real sign-in that may still be finishing.
    if (!state || !safeEqual(state, pending.state)) return 'state_mismatch';
    pending = null;
    return null;
  }

  async function post(path, body, headers = {}) {
    return opts.fetch(`${webOrigin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  /** Revoke the app sign-in. A 401 means the server already signed the device out. */
  async function revoke(refreshToken) {
    try {
      const res = await post('/api/customer/device-auth/logout', { refreshToken });
      if (res.ok) return 'revoked';
      if (res.status === 401) return 'already_signed_out';
      log.warn('[auth] device logout answered', res.status);
      return `http_${res.status}`;
    } catch (err) {
      log.warn('[auth] device logout failed:', err && err.message);
      return 'network';
    }
  }

  /** Store the desktop-session cookies in the window session. Returns the names set. */
  async function applyCookies(headers) {
    const names = [];
    for (const header of headers) {
      const decision = toElectronCookie(parseSetCookie(header), webOrigin, now());
      if (decision.action === 'set') {
        await opts.cookies.set(decision.details);
        names.push(decision.details.name);
      } else if (decision.action === 'remove') {
        await opts.cookies.remove(decision.url, decision.name);
      } else {
        log.warn('[auth] ignored a session cookie:', decision.reason);
      }
    }
    if (names.length && typeof opts.cookies.flushStore === 'function') await opts.cookies.flushStore();
    return names;
  }

  const fail = (code, message, extra = {}) => ({ ok: false, code, message: message || MESSAGES[code] || MESSAGES.oauth_failed, ...extra });

  /**
   * Finish a sign-in from a parsed deep link (policy.parseDeepLink result).
   * -> { ok: true, user, cookies, logout } or { ok: false, code, message, ignored? }.
   * `ignored` is true for links this app did not ask for: the caller should not show an error
   * dialog for those, only bring the window forward.
   */
  async function handleCallback(link) {
    if (!link || (link.kind !== 'auth' && link.kind !== 'auth-error')) return fail('not_started', undefined, { ignored: true });
    const stateError = takePending(link.state);
    if (stateError) return fail(stateError, undefined, { ignored: stateError !== 'expired' });
    if (link.kind === 'auth-error') return fail(link.error, MESSAGES[link.error] || MESSAGES.oauth_failed);

    let tokens;
    try {
      const res = await post('/api/mobile/auth/google/exchange', {
        code: link.code,
        redirectUri: policy.AUTH_CALLBACK_URL,
        app: 'customer',
        deviceName: clip(opts.deviceName, 100),
        platform: 'desktop',
        appVersion: clip(opts.appVersion, 40),
      });
      const data = await readJson(res);
      if (!res.ok) return fail(clip(data.code, 64) || 'exchange_failed', clip(data.error, 300) || MESSAGES.exchange_failed);
      tokens = data;
    } catch {
      return fail('network');
    }
    const accessToken = typeof tokens.accessToken === 'string' ? tokens.accessToken : '';
    const refreshToken = typeof tokens.refreshToken === 'string' ? tokens.refreshToken : '';
    if (!JWT_RE.test(accessToken)) {
      if (refreshToken) await revoke(refreshToken);
      return fail('exchange_failed');
    }

    let result;
    try {
      const res = await post('/api/mobile/auth/desktop-session', {}, { authorization: `Bearer ${accessToken}` });
      const data = await readJson(res);
      if (!res.ok) {
        result = fail(clip(data.code, 64) || 'session_failed', clip(data.error, 300) || MESSAGES.session_failed);
      } else {
        const names = await applyCookies(setCookieHeaders(res));
        result = names.length
          ? { ok: true, user: data.user && typeof data.user === 'object' ? data.user : null, cookies: names }
          : fail('no_session_cookie');
      }
    } catch {
      result = fail('network');
    }
    // Always: either a no-op (401, the server already signed the device out) or the revoke.
    result.logout = refreshToken ? await revoke(refreshToken) : 'no_token';
    return result;
  }

  return {
    start,
    handleCallback,
    /** True while a sign-in started in the last 10 minutes is waiting for its callback. */
    isPending: () => Boolean(pending && now() - pending.startedAt <= SIGN_IN_WINDOW_MS),
  };
}

/** "FunPrinting Desktop (macOS arm64)" etc. */
function deviceNameFor(platform, arch) {
  const os = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux';
  return `FunPrinting Desktop (${os} ${arch})`;
}

module.exports = { createAuthBridge, deviceNameFor, SIGN_IN_WINDOW_MS, REOPEN_DEBOUNCE_MS, MESSAGES };
