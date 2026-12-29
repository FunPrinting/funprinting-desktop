# FunPrinting Desktop

The FunPrinting customer website (`https://funprintingstore.vercel.app`) in a locked-down Electron window, with native extras: Google sign-in through the system browser, tray icon, app menu, notification clicks, drag and drop to the order page, remembered window size, auto-update, an offline page and `funprinting-desktop://` deep links. Windows, macOS (Apple Silicon and Intel) and Linux builds come from GitHub Actions.

The window shows the real website, so every customer page works and new website features reach the desktop app without a desktop release. The app is modelled on CampusFleet Desktop.

## How it works

| Part | File |
| --- | --- |
| Main process: window, guards, tray, menu, notifications, drag and drop, offline, deep links, single instance | `main.js` |
| URL rules (website origin, own hosts, Razorpay, Google, external links, deep links) | `lib/url-policy.js` |
| Google sign-in bridge (system browser, one-time code exchange, session cookie) | `lib/auth-bridge.js` |
| Set-Cookie parsing for the bridge | `lib/set-cookie.js` |
| Permission rules | `lib/permissions.js` |
| Tray and app menu templates, close behaviour | `lib/menus.js` |
| Auto-update (electron-updater) | `lib/updater.js` |
| Window size/position memory | `lib/window-state.js` |
| `--self-test` checks | `lib/self-test.js` |
| Preload (sandboxed, minimal bridge) | `preload.js` |
| Offline page | `offline.html`, `offline.js` |
| Packaging and signing | `electron-builder.cjs`, `build/entitlements.mac.plist` |
| Packaged-app check (runs the built app with `--self-test`) | `scripts/check-packaged.js` |
| Syntax check of every script | `scripts/syntax-check.js` |
| Unit tests (`node --test`) | `test/*.test.js` |
| CI | `.github/workflows/verify.yml`, `.github/workflows/release.yml` |

- **Main window** loads `FUNPRINTING_WEB_URL` (default `https://funprintingstore.vercel.app`). The URL must be https; plain http is accepted only for `localhost`, `127.0.0.1` and `[::1]`.
- **Own hosts** stay in the window: the configured origin plus `funprintingstore.vercel.app`, `fun-printing.vercel.app`, `funprinting.store` and `www.funprinting.store`, https only, default port, exact host names (look-alikes such as `funprinting.store.evil.com` go to the browser).
- **Payments**: Razorpay pages (`razorpay.com`, `rzp.io`) open in the default browser, where UPI apps and bank pages work better. The website's payment status page picks up the result.
- **Drag and drop**: the order page's upload zone handles its own drops. A file dropped anywhere else opens `/order`. The file itself never reaches the preload or Node.
- **Offline**: when the website cannot be reached (DNS, connection refused, timeout and similar network errors on the main page), the window shows `offline.html`. It retries every 10 seconds and returns to the last page when the server answers.
- **Deep links**: `funprinting-desktop://open?path=/order` opens that website page. The path must be relative (`/...`, not `//`, no backslashes or control characters, at most 2048 characters) and must not be an `/api/` route. It is resolved against the website origin and checked again.
- **Self-test**: `FunPrinting --self-test` prints one JSON line with the version, origin and the result of every configuration, URL-rule, file and module check, then exits (0 = all passed). It opens no window and makes no network request. `--self-test-out=<file>` also writes the report to a file (Windows GUI builds have no console). CI runs it on the packaged app.

## Sign-in

- **Email sign-in** is the website's own form. The server sets its session cookie in the window's session, as in any browser.
- **Google sign-in**: Google blocks sign-in inside embedded browsers, so the app never loads `accounts.google.com` (it is also cancelled in every frame by a `webRequest` rule). When the page starts Google sign-in, the app opens this in the default browser instead:

  `<web>/api/mobile/auth/google/start?app=customer&redirect_uri=funprinting-desktop://auth/callback&state=<random>`

  After the user picks an account, the website redirects to `funprinting-desktop://auth/callback?code=<60 s one-time code>&state=<state>`. The app then:
  1. accepts the callback only if this app run started a Google sign-in in the last 10 minutes and the state matches (this blocks login CSRF through a crafted link),
  2. posts the code to `POST /api/mobile/auth/google/exchange`,
  3. calls `POST /api/mobile/auth/desktop-session` with the returned access token. The server answers with the website's own session cookie, which the app stores in the window's cookie store with exactly the attributes the server sent,
  4. calls `POST /api/customer/device-auth/logout` with the refresh token, so no app token outlives the sign-in (a 401 is expected when step 3 already signed the device out),
  5. reloads the window, which is now signed in like a browser.

  macOS delivers the link through `open-url`. Windows and Linux deliver it as an argument to a second launch (`second-instance`); the single-instance lock makes sure one app handles it.
- **Sign-out** is the website's own button.

## Native extras

- **Tray**: Show/Hide, Order prints, Chat, My orders, Check for Updates, Quit. On Windows, closing the window hides it to the tray. On macOS, closing hides the window and the Dock icon brings it back. On Linux, closing quits, because many Linux desktops show no tray icon.
- **Menu**: View → Reload (Cmd/Ctrl+R), Force Reload, zoom, full screen. Go → Back (Cmd+[ / Alt+Left), Forward, Home (Cmd/Ctrl+Shift+H), Order prints (Cmd/Ctrl+N), Chat (Cmd/Ctrl+Shift+C), My orders (Cmd/Ctrl+Shift+O). Help → Open This Page in Browser. Right-click gives cut/copy/paste, spelling suggestions and link actions. Developer tools appear in unpackaged runs only.
- **Notifications**: the website's `new Notification(...)` shows as a native notification. Clicking it brings the window forward (the preload subclasses `Notification` in the page). Background throttling is off so order and chat updates keep arriving while the app sits in the tray.
- **Window state**: size, position and maximized state are saved in `prefs.json` in the user data folder. A position that is no longer on any screen is dropped.
- **Auto-update**: electron-updater checks GitHub Releases (`FunPrinting/funprinting-desktop`) at start and every 6 hours, downloads in the background and offers "Restart now / Later". "Later" installs on the next quit. Check for Updates (menu, tray) shows the result. Unpackaged runs never check.

## Security rules

Follows the [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security).

- `contextIsolation: true`, `nodeIntegration: false` (also in workers and sub-frames), `sandbox: true` plus `app.enableSandbox()` for every renderer, `webSecurity` on, no insecure content, no `<webview>` (`will-attach-webview` is blocked), `navigateOnDragDrop: false`.
- **Preload** exposes only `window.funprintingDesktop = { isDesktop, version, platform, focusWindow() }` on website pages and `retryOnline()` on the offline page. There is no generic IPC, Node, file or token access. The main process checks the sender frame of every IPC message, and `focusWindow` and the drop-to-order message are rate-limited.
- **Navigation** (`will-navigate`, main-frame `will-redirect`): main frames may only show FunPrinting's own hosts. Any other navigation or server redirect is cancelled. Razorpay and other http(s), `mailto:` and `tel:` links open in the default browser; every other scheme (`file:`, `javascript:`, `data:`, `smb:`, `ms-*:`, ...) is dropped.
- **Pop-ups** (`window.open`, `target=_blank`): website URLs open in a child window with the same locked-down settings and guards, so they keep the session. Anything else opens in the default browser or is dropped.
- **Permissions** (`setPermissionRequestHandler` + `setPermissionCheckHandler`): the website origin only, and only notifications, geolocation (shops near me), fullscreen (document previews) and clipboard write (copy buttons). Camera, microphone, screen capture, clipboard read and the rest are denied. `setDevicePermissionHandler` refuses every WebUSB, WebHID and Web Serial device.
- **Local pages** are served from a private `fp-shell://local/` scheme, not `file://`, with a fixed list of three files. They carry the CSP `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. There is no inline script.
- **Secrets**: the app stores no tokens. The session is the website's cookie in Chromium's cookie store. The refresh token from the Google exchange is revoked right away.

## Run locally

```bash
npm ci
npm start                                             # electron .
npm run check                                         # syntax check + unit tests
npm test                                              # unit tests only
FUNPRINTING_WEB_URL=http://localhost:3000 npm start   # against a local website
npx electron . --self-test                            # configuration report
```

The `funprinting-desktop://` scheme is registered for the dev Electron binary by `setAsDefaultProtocolClient`.

## Building and signing

The configuration is `electron-builder.cjs`. It must stay `.cjs` (a `.js` config was skipped on the Windows CI runner in the partner app), and `package.json` must have no `"build"` key; `test/builder-config.test.js` checks both.

- App id `com.funprinting.desktop`, product name `FunPrinting`, scheme `funprinting-desktop`.
- Artifacts are named `FunPrinting-Setup-${arch}.${ext}`: Windows NSIS (`FunPrinting-Setup-x64.exe`), macOS dmg and zip for `arm64` and `x64`, Linux AppImage (`FunPrinting-Setup-x86_64.AppImage`).
- Icons come from `assets/icon.png` (1024×1024); electron-builder makes `.icns` and `.ico` from it.

```bash
npm run pack              # electron-builder --dir --publish never (unpacked app in dist/)
npm run check:packaged    # run that app with --self-test; fails unless ok and packaged
npm run dist              # installers for this OS, not published
```

**macOS signing** depends on the environment at build time:

- `CSC_LINK` (a `.p12`, path or base64) + `CSC_KEY_PASSWORD`, or `CSC_NAME` (a keychain identity): signed with that Developer ID Application certificate, hardened runtime on, entitlements from `build/entitlements.mac.plist` (JIT only, which V8 needs). Notarized when Apple credentials are also set: `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`, or `APPLE_API_KEY` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER`, or `APPLE_KEYCHAIN_PROFILE`.
- Neither set: ad-hoc signed (`identity: "-"`). The bundle is signed as `com.funprinting.desktop` with its Info.plist bound, so macOS ties the URL scheme and notifications to the app. The hardened runtime is off, because ad-hoc it would reject Electron's own frameworks. Ad-hoc builds cannot be notarized, so Gatekeeper asks users to confirm the first launch (right-click → Open).

Windows and Linux builds are unsigned.

## Releasing

1. Push or merge to `main`. `.github/workflows/release.yml` runs on Windows, macOS (`macos-latest`, which builds both arm64 and x64) and Ubuntu: `npm ci`, syntax check, `npm test`, version `1.0.<run number>` (not committed), `electron-builder --publish never`, then the packaged `--self-test`.
2. A final job collects the files from all three builds and publishes the GitHub Release `v1.0.<run number>` with the installers, the `.zip` files (used by macOS auto-update), the `.blockmap` files and `latest.yml`, `latest-mac.yml` and `latest-linux.yml` for electron-updater. It uses `GH_TOKEN`/`github.token` with `contents: write`; no personal token is needed.
3. Optional repository secrets for macOS: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. Without them the mac build is ad-hoc signed.
4. Installed apps pick up the release within 6 hours, or at once through Check for Updates.

Pull requests, other branches and manual runs use `.github/workflows/verify.yml`: on Ubuntu, Windows and macOS it runs `npm ci`, the syntax check, `npm test`, `electron-builder --dir` and the packaged `--self-test` (under `xvfb-run` on Linux).

## Known limits

- Ad-hoc signed macOS builds: Squirrel.Mac checks the code signature of updates, so automatic updates on macOS may fail until the app is signed with a Developer ID. Users can install the new `.dmg` from the release page instead. Windows (NSIS) and Linux (AppImage) updates work unsigned.
- Unsigned Windows installers show a SmartScreen warning until the app has a reputation or a code-signing certificate.
- Linux deep links (Google sign-in callback, `open?path=`) need the AppImage to be integrated with the desktop (for example with AppImageLauncher) so the `x-scheme-handler/funprinting-desktop` entry exists. Without it, use email sign-in.
- If the app is quit while the browser is finishing Google sign-in, the callback that launches the app again is ignored on purpose (that run started no sign-in). Start Google sign-in again from the app.
- Geolocation on Windows and Linux uses Chromium's network location service, which Electron ships without an API key, so "shops near me" may not find the position there. On macOS it uses Core Location.
