'use strict';
/**
 * Minimal preload (sandboxed, context-isolated).
 *
 * FunPrinting pages (the configured website origin) get:
 *  - `window.funprintingDesktop = { isDesktop, version, platform, focusWindow() }`,
 *  - clicks on web notifications bring the window forward (Notification is subclassed),
 *  - a file dropped outside the page's own drop zones opens /order (the main process
 *    navigates; the file itself never reaches this script or Node).
 * The local offline page gets one call, retryOnline().
 * Nothing else is exposed: no Node, no generic IPC, no file or token access.
 * The main process re-checks the sender of every IPC message.
 */
const { contextBridge, ipcRenderer } = require('electron');

function argValue(name) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => typeof a === 'string' && a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

const WEB_ORIGIN = argValue('fp-web-origin');
const VERSION = argValue('fp-version');
const OFFLINE_PAGE = 'fp-shell://local/offline.html';
const isAppPage = Boolean(WEB_ORIGIN) && window.location.origin === WEB_ORIGIN;
const isOfflinePage = window.location.href.startsWith(OFFLINE_PAGE);

function draggingFiles(event) {
  const types = event.dataTransfer && event.dataTransfer.types;
  return Boolean(types && Array.prototype.includes.call(types, 'Files'));
}

function onOrderPage() {
  const p = window.location.pathname;
  return p === '/order' || p.startsWith('/order/');
}

if (isAppPage) {
  contextBridge.exposeInMainWorld(
    'funprintingDesktop',
    Object.freeze({
      isDesktop: true,
      version: VERSION,
      platform: process.platform,
      focusWindow: () => ipcRenderer.send('fp:focus-window'),
    })
  );

  // Electron shows web notifications natively but does nothing on click.
  // Subclass Notification in the page so a click also focuses the window.
  try {
    contextBridge.executeInMainWorld({
      func: () => {
        const Native = window.Notification;
        const bridge = /** @type {any} */ (window).funprintingDesktop;
        if (typeof Native !== 'function' || !bridge) return;
        class DesktopNotification extends Native {
          constructor(title, options) {
            super(title, options);
            this.addEventListener('click', () => {
              try {
                bridge.focusWindow();
              } catch {
                // ignore
              }
            });
          }
        }
        try {
          // Static members (permission, requestPermission) must still work.
          void DesktopNotification.permission;
        } catch {
          return;
        }
        Object.defineProperty(window, 'Notification', { value: DesktopNotification, writable: true, configurable: true });
      },
    });
  } catch {
    // executeInMainWorld unavailable: notifications still show, a click does nothing.
  }

  // Drag and drop: the order page's upload zone handles its own drops. Anywhere else, a
  // dropped file opens the order page. Our listeners run on window (bubble phase), after the
  // page's own handlers; `defaultPrevented` tells whether the page took the drop.
  window.addEventListener('dragover', (event) => {
    if (!draggingFiles(event) || onOrderPage()) return;
    event.preventDefault(); // allow the drop event
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('drop', (event) => {
    if (!draggingFiles(event) || onOrderPage()) return;
    // Check after every listener (including later page ones on window) has run.
    setTimeout(() => {
      if (!event.defaultPrevented) ipcRenderer.send('fp:open-order');
    }, 0);
  });
} else if (isOfflinePage) {
  contextBridge.exposeInMainWorld(
    'funprintingOffline',
    Object.freeze({
      retryOnline: () => ipcRenderer.invoke('fp:retry-online'),
    })
  );
}
