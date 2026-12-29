'use strict';
/**
 * Pure URL rules for the FunPrinting shell. No Electron imports, so `node --test` covers them.
 *
 * Everything that decides "where does this URL go?" lives here, so the navigation guards,
 * the window.open handler, deep links, the tray and --self-test all agree.
 *
 *   classifyUrl(url, webOrigin) ->
 *     "app"      FunPrinting website: stays in the window
 *     "google"   Google sign-in: never loaded in the app, restarted in the system browser
 *     "payment"  Razorpay payment pages: system browser (UPI apps and bank pages work better
 *                there; the website's payment status page polls for the result)
 *     "external" any other web, mail or phone link: system browser
 *     "block"    file:, javascript:, data:, custom schemes, junk: dropped
 */
const DESKTOP_SCHEME = 'funprinting-desktop';
const DEFAULT_WEB_URL = 'https://funprintingstore.vercel.app';
const AUTH_CALLBACK_URL = `${DESKTOP_SCHEME}://auth/callback`;

// FunPrinting's own hosts (exact names, https only). Look-alikes such as
// funprintingstore.vercel.app.evil.com or funprinting.store.evil.com do not match.
const APP_HOSTS = Object.freeze([
  'funprintingstore.vercel.app',
  'fun-printing.vercel.app',
  'www.funprinting.store',
  'funprinting.store',
]);

// Schemes handed to the operating system. Anything else (file:, javascript:, data:,
// smb:, ms-*: handlers, other apps' schemes) is dropped.
const EXTERNAL_SCHEMES = new Set(['https:', 'http:', 'mailto:', 'tel:']);
const MAX_URL_LENGTH = 8192;
const MAX_PATH_LENGTH = 2048;

function isLocalHostname(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * The website origin from FUNPRINTING_WEB_URL (default DEFAULT_WEB_URL).
 * https is required; plain http only for localhost development. Returns the origin
 * (no trailing slash) or throws.
 */
function resolveWebOrigin(raw) {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_WEB_URL;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`FUNPRINTING_WEB_URL is not a valid URL: ${value.slice(0, 200)}`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHostname(url.hostname))) {
    throw new Error('FUNPRINTING_WEB_URL must use https (http is allowed for localhost only).');
  }
  if (url.username || url.password) throw new Error('FUNPRINTING_WEB_URL must not contain credentials.');
  return url.origin;
}

function parseUrl(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_URL_LENGTH) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/** Origins whose pages stay in the window: the configured website plus FunPrinting's hosts. */
function appOrigins(webOrigin) {
  const list = APP_HOSTS.map((h) => `https://${h}`);
  if (webOrigin && !list.includes(webOrigin)) list.unshift(webOrigin);
  return list;
}

/** True for a FunPrinting page: exactly the configured origin, or https on one of APP_HOSTS. */
function isAppUrl(raw, webOrigin) {
  const url = parseUrl(raw);
  if (!url) return false;
  if (url.origin === webOrigin) return true;
  return url.protocol === 'https:' && url.port === '' && APP_HOSTS.includes(url.hostname);
}

/** blob: URLs made by a FunPrinting page (downloads, previews). */
function isAppBlobUrl(raw, webOrigin) {
  if (typeof raw !== 'string' || !raw.startsWith('blob:')) return false;
  return isAppUrl(raw.slice('blob:'.length), webOrigin);
}

function hostIs(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/** Google's account pages (Google blocks sign-in inside embedded browsers). */
function isGoogleAccountsUrl(raw) {
  const url = parseUrl(raw);
  return Boolean(url && (url.protocol === 'https:' || url.protocol === 'http:') && hostIs(url.hostname, 'accounts.google.com'));
}

/** NextAuth's Google entry point on a FunPrinting page (/api/auth/signin/google). */
function isGoogleSignInStart(raw, webOrigin) {
  const url = parseUrl(raw);
  if (!url || !isAppUrl(raw, webOrigin)) return false;
  return url.pathname.replace(/\/+$/, '') === '/api/auth/signin/google';
}

/** Razorpay payment pages: *.razorpay.com (and razorpay.com), rzp.io short links. https only. */
function isPaymentUrl(raw) {
  const url = parseUrl(raw);
  if (!url || url.protocol !== 'https:') return false;
  return hostIs(url.hostname, 'razorpay.com') || hostIs(url.hostname, 'rzp.io');
}

/** May this URL be given to shell.openExternal? Web (with a host), mailto: and tel: only. */
function isSafeExternalUrl(raw) {
  const url = parseUrl(raw);
  if (!url || !EXTERNAL_SCHEMES.has(url.protocol)) return false;
  if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.hostname) return false;
  return true;
}

function classifyUrl(raw, webOrigin) {
  if (isGoogleSignInStart(raw, webOrigin) || isGoogleAccountsUrl(raw)) return 'google';
  if (isAppUrl(raw, webOrigin) || isAppBlobUrl(raw, webOrigin)) return 'app';
  if (isPaymentUrl(raw)) return 'payment';
  if (isSafeExternalUrl(raw)) return 'external';
  return 'block';
}

/**
 * A website path from a deep link or menu item -> absolute URL on webOrigin, or null.
 * Only a same-site relative path ("/order?x=1#y"): no scheme, no "//", no backslash,
 * no control characters, no /api/ route (a GET could have side effects).
 */
function appUrlForPath(rawPath, webOrigin) {
  if (typeof rawPath !== 'string') return null;
  const path = rawPath.trim();
  if (!path || path.length > MAX_PATH_LENGTH) return null;
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return null;
  let url;
  try {
    url = new URL(path, webOrigin);
  } catch {
    return null;
  }
  if (url.origin !== webOrigin) return null;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return null;
  return url.toString();
}

/**
 * Parse a funprinting-desktop:// link.
 *   funprinting-desktop://auth/callback?code=..&state=..  -> { kind: "auth", code, state }
 *   funprinting-desktop://auth/callback?error=..          -> { kind: "auth-error", error, state }
 *   funprinting-desktop://open?path=/order                -> { kind: "open", path }
 * Anything else -> null.
 */
function parseDeepLink(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  if (!raw.toLowerCase().startsWith(`${DESKTOP_SCHEME}://`)) return null;
  const url = parseUrl(raw);
  if (!url || url.protocol !== `${DESKTOP_SCHEME}:`) return null;
  const host = url.hostname.toLowerCase();
  const pathname = url.pathname.replace(/\/+$/, '');
  if (host === 'auth' && pathname === '/callback') {
    const stateRaw = url.searchParams.get('state') || '';
    const state = /^[A-Za-z0-9_-]{16,128}$/.test(stateRaw) ? stateRaw : '';
    const error = url.searchParams.get('error');
    if (error) {
      return { kind: 'auth-error', error: /^[A-Za-z0-9_]{1,64}$/.test(error) ? error : 'oauth_failed', state };
    }
    const code = url.searchParams.get('code') || '';
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(code) || !state) return null;
    return { kind: 'auth', code, state };
  }
  if (host === 'open' && pathname === '') {
    const path = url.searchParams.get('path');
    return typeof path === 'string' ? { kind: 'open', path } : null;
  }
  return null;
}

/** First funprinting-desktop:// argument in an argv list (Windows/Linux second launch). */
function findDeepLinkArg(argv) {
  if (!Array.isArray(argv)) return null;
  return argv.find((a) => typeof a === 'string' && a.toLowerCase().startsWith(`${DESKTOP_SCHEME}://`)) || null;
}

/** System-browser URL that starts Google sign-in for this app. */
function googleStartUrl(webOrigin, state) {
  const url = new URL('/api/mobile/auth/google/start', webOrigin);
  url.searchParams.set('app', 'customer');
  url.searchParams.set('redirect_uri', AUTH_CALLBACK_URL);
  url.searchParams.set('state', state);
  return url.toString();
}

module.exports = {
  DESKTOP_SCHEME,
  DEFAULT_WEB_URL,
  AUTH_CALLBACK_URL,
  APP_HOSTS,
  resolveWebOrigin,
  appOrigins,
  isAppUrl,
  isAppBlobUrl,
  isGoogleAccountsUrl,
  isGoogleSignInStart,
  isPaymentUrl,
  isSafeExternalUrl,
  classifyUrl,
  appUrlForPath,
  parseDeepLink,
  findDeepLinkArg,
  googleStartUrl,
};
