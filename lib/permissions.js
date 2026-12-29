'use strict';
/**
 * Pure permission rules for the FunPrinting shell (no Electron imports).
 *
 * Only the configured website origin gets anything, and only:
 *  - notifications   (order and chat updates through the web Notification API),
 *  - geolocation     (shops near me on the order page's map),
 *  - fullscreen      (document previews),
 *  - clipboard-sanitized-write (copy buttons, such as order ids and share links).
 * Everything else (camera, microphone, screen capture, clipboard read, MIDI, HID, USB,
 * serial, Bluetooth, pointer lock, openExternal, ...) is denied.
 */
const ALLOWED = new Set(['notifications', 'geolocation', 'fullscreen', 'clipboard-sanitized-write']);

function originOf(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/** session.setPermissionRequestHandler decision: true = allow. */
function allowPermissionRequest(permission, details, webOrigin) {
  return originOf(details && details.requestingUrl) === webOrigin && ALLOWED.has(permission);
}

/** session.setPermissionCheckHandler decision (synchronous checks such as Notification.permission). */
function allowPermissionCheck(permission, requestingOrigin, details, webOrigin) {
  const origin = originOf(requestingOrigin) || originOf(details && details.requestingUrl);
  return origin === webOrigin && ALLOWED.has(permission);
}

module.exports = { allowPermissionRequest, allowPermissionCheck, ALLOWED_PERMISSIONS: ALLOWED };
