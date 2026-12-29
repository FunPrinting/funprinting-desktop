'use strict';
/**
 * Set-Cookie parsing (RFC 6265 section 5.2) and conversion to Electron's
 * `session.cookies.set()` details. Pure, no Electron imports.
 *
 * Used by the Google sign-in bridge: POST /api/mobile/auth/desktop-session answers with the
 * website's session cookie(s), and the app stores each one in the window's cookie store with
 * the attributes the server sent (Domain, Path, Secure, HttpOnly, SameSite, Expires/Max-Age).
 */

// RFC 7230 token characters for the cookie name.
const NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const MAX_HEADER_LENGTH = 8192;

/**
 * Parse one Set-Cookie header value.
 * Returns { name, value, domain?, path?, expires? (ms epoch), maxAge? (s), secure, httpOnly,
 * sameSite? ("lax" | "strict" | "none") } or null when the header is unusable.
 */
function parseSetCookie(header) {
  if (typeof header !== 'string' || !header || header.length > MAX_HEADER_LENGTH) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(header)) return null;
  const parts = header.split(';');
  const pair = parts.shift();
  const eq = pair.indexOf('=');
  if (eq <= 0) return null;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (!NAME_RE.test(name)) return null;
  /** @type {{name: string, value: string, domain?: string, path?: string, expires?: number, maxAge?: number, secure: boolean, httpOnly: boolean, sameSite?: string}} */
  const cookie = { name, value, secure: false, httpOnly: false };
  for (const part of parts) {
    const i = part.indexOf('=');
    const key = (i === -1 ? part : part.slice(0, i)).trim().toLowerCase();
    const val = i === -1 ? '' : part.slice(i + 1).trim();
    switch (key) {
      case 'domain': {
        const d = val.replace(/^\./, '').toLowerCase();
        if (d) cookie.domain = d;
        break;
      }
      case 'path':
        if (val.startsWith('/')) cookie.path = val;
        break;
      case 'expires': {
        const ms = Date.parse(val);
        if (Number.isFinite(ms)) cookie.expires = ms;
        break;
      }
      case 'max-age':
        if (/^-?\d+$/.test(val)) cookie.maxAge = Number(val);
        break;
      case 'secure':
        cookie.secure = true;
        break;
      case 'httponly':
        cookie.httpOnly = true;
        break;
      case 'samesite': {
        const s = val.toLowerCase();
        if (s === 'lax' || s === 'strict' || s === 'none') cookie.sameSite = s;
        break;
      }
      default:
        break;
    }
  }
  return cookie;
}

/** Domain-match (RFC 6265 5.1.3): host equals domain or ends with "." + domain. */
function domainMatches(host, domain) {
  return host === domain || (host.endsWith(`.${domain}`) && !/^\d+\.\d+\.\d+\.\d+$/.test(host));
}

const SAME_SITE = { lax: 'lax', strict: 'strict', none: 'no_restriction' };

/**
 * Electron cookie details for a parsed cookie received from `webOrigin`.
 *   { action: "set", details }               store it
 *   { action: "remove", url, name }          Max-Age <= 0 or Expires in the past: delete it
 *   { action: "reject", reason }             not valid for this origin
 *
 * Without a Path attribute the cookie gets "/" (the browser default would be the API route's
 * directory, /api/mobile/auth, where the website would never see it).
 */
function toElectronCookie(cookie, webOrigin, nowMs = Date.now()) {
  if (!cookie || typeof cookie.name !== 'string') return { action: 'reject', reason: 'unparsable Set-Cookie' };
  let origin;
  try {
    origin = new URL(webOrigin);
  } catch {
    return { action: 'reject', reason: 'bad web origin' };
  }
  const host = origin.hostname.toLowerCase();
  const isHttps = origin.protocol === 'https:';
  const path = cookie.path || '/';
  if (cookie.domain && !domainMatches(host, cookie.domain)) {
    return { action: 'reject', reason: `Domain=${cookie.domain} does not match ${host}` };
  }
  if (cookie.secure && !isHttps && host !== 'localhost' && host !== '127.0.0.1') {
    return { action: 'reject', reason: 'Secure cookie from a non-https origin' };
  }
  if (cookie.name.startsWith('__Secure-') && !cookie.secure) return { action: 'reject', reason: '__Secure- cookie without Secure' };
  if (cookie.name.startsWith('__Host-') && (!cookie.secure || cookie.domain || path !== '/')) {
    return { action: 'reject', reason: '__Host- cookie needs Secure, no Domain and Path=/' };
  }
  if (cookie.sameSite === 'none' && !cookie.secure) return { action: 'reject', reason: 'SameSite=None without Secure' };
  const url = `${origin.origin}/`;
  let expirationDate;
  if (typeof cookie.maxAge === 'number') {
    if (cookie.maxAge <= 0) return { action: 'remove', url, name: cookie.name };
    expirationDate = Math.floor(nowMs / 1000) + cookie.maxAge;
  } else if (typeof cookie.expires === 'number') {
    if (cookie.expires <= nowMs) return { action: 'remove', url, name: cookie.name };
    expirationDate = Math.floor(cookie.expires / 1000);
  }
  /** @type {Record<string, any>} */
  const details = {
    url,
    name: cookie.name,
    value: cookie.value,
    path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite ? SAME_SITE[cookie.sameSite] : 'unspecified',
  };
  // No Domain attribute = host-only cookie, which Electron makes when `domain` is left out.
  if (cookie.domain) details.domain = cookie.domain;
  // No Expires/Max-Age = session cookie (ends when the app quits), as in a browser.
  if (expirationDate !== undefined) details.expirationDate = expirationDate;
  return { action: 'set', details };
}

module.exports = { parseSetCookie, toElectronCookie, domainMatches };
