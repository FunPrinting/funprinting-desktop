'use strict';
/**
 * Minimal preload (sandboxed, context-isolated).
 *
 * FunPrinting pages get `window.funprintingDesktop` with version info.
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

if (isAppPage) {
  contextBridge.exposeInMainWorld(
    'funprintingDesktop',
    Object.freeze({
      isDesktop: true,
      version: VERSION,
      platform: process.platform,
    })
  );
} else if (isOfflinePage) {
  contextBridge.exposeInMainWorld(
    'funprintingOffline',
    Object.freeze({
      retryOnline: () => ipcRenderer.invoke('fp:retry-online'),
    })
  );
}
