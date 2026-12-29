'use strict';
/**
 * Tray and application menu templates. Pure (plain objects for Menu.buildFromTemplate), so
 * `node --test` checks the items; main.js passes the click handlers.
 */

/** Website pages the tray and the Go menu open. */
const PAGES = Object.freeze({
  home: '/',
  order: '/order',
  chat: '/chat',
  myOrders: '/my-orders',
});

/**
 * @param {{ visible: boolean, actions: { toggle: Function, open: (path: string) => void,
 *   checkForUpdates: Function, quit: Function } }} opts
 */
function trayTemplate({ visible, actions }) {
  return [
    { label: visible ? 'Hide FunPrinting' : 'Show FunPrinting', click: () => actions.toggle() },
    { type: 'separator' },
    { label: 'Order prints', click: () => actions.open(PAGES.order) },
    { label: 'Chat', click: () => actions.open(PAGES.chat) },
    { label: 'My orders', click: () => actions.open(PAGES.myOrders) },
    { type: 'separator' },
    { label: 'Check for Updates…', click: () => actions.checkForUpdates() },
    { label: 'Quit FunPrinting', click: () => actions.quit() },
  ];
}

/**
 * @param {{ isMac: boolean, isPackaged: boolean, appName: string, actions: {
 *   open: (path: string) => void, checkForUpdates: Function, reload: (ignoreCache: boolean) => void,
 *   back: Function, forward: Function, openInBrowser: Function } }} opts
 */
function appMenuTemplate({ isMac, isPackaged, appName, actions }) {
  const updates = { label: 'Check for Updates…', click: () => actions.checkForUpdates() };
  const macAppMenu = isMac
    ? [
        {
          label: appName,
          submenu: [
            { role: 'about' },
            updates,
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
      ]
    : [];
  const fileItems = isMac ? [{ role: 'close' }] : [updates, { type: 'separator' }, { role: 'quit' }];
  const devItems = isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools' }];
  return [
    ...macAppMenu,
    { label: 'File', submenu: fileItems },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => actions.reload(false) },
        { label: 'Force Reload', accelerator: 'Shift+CmdOrCtrl+R', click: () => actions.reload(true) },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...devItems,
      ],
    },
    {
      label: 'Go',
      submenu: [
        { label: 'Back', accelerator: isMac ? 'Cmd+[' : 'Alt+Left', click: () => actions.back() },
        { label: 'Forward', accelerator: isMac ? 'Cmd+]' : 'Alt+Right', click: () => actions.forward() },
        { type: 'separator' },
        { label: 'Home', accelerator: 'CmdOrCtrl+Shift+H', click: () => actions.open(PAGES.home) },
        { label: 'Order prints', accelerator: 'CmdOrCtrl+N', click: () => actions.open(PAGES.order) },
        { label: 'Chat', accelerator: 'CmdOrCtrl+Shift+C', click: () => actions.open(PAGES.chat) },
        { label: 'My orders', accelerator: 'CmdOrCtrl+Shift+O', click: () => actions.open(PAGES.myOrders) },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{ label: 'Open This Page in Browser', click: () => actions.openInBrowser() }, ...(isMac ? [] : [updates])],
    },
  ];
}

/**
 * What closing the main window does:
 *  "hide" on macOS (the Dock brings it back) and on Windows when the tray icon exists,
 *  "quit" on Linux, where many desktops show no tray icon and the app would be unreachable.
 */
function closeAction(platform, hasTray, quitting) {
  if (quitting) return 'close';
  if (platform === 'darwin') return 'hide';
  if (platform === 'win32' && hasTray) return 'hide';
  return 'close';
}

module.exports = { PAGES, trayTemplate, appMenuTemplate, closeAction };
