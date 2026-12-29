'use strict';
// Offline page logic (served as fp-shell://local/offline.js; no inline script so the CSP can forbid it).
// The only API is window.funprintingOffline.retryOnline() from preload.js.
(function () {
  const api = /** @type {any} */ (window).funprintingOffline;
  const statusLine = document.getElementById('status-line');
  const retryBtn = /** @type {HTMLButtonElement} */ (document.getElementById('retry-btn'));
  const RETRY_SECONDS = 10;
  let countdown = RETRY_SECONDS;
  let reconnecting = false;

  function showCountdown() {
    statusLine.textContent = `Trying again in ${countdown}s…`;
  }

  async function tryReconnect() {
    if (reconnecting) return;
    reconnecting = true;
    retryBtn.disabled = true;
    statusLine.textContent = 'Reconnecting…';
    let ok = false;
    try {
      ok = api && api.retryOnline ? await api.retryOnline() : false;
    } catch {
      ok = false;
    }
    reconnecting = false;
    retryBtn.disabled = false;
    if (!ok) {
      countdown = RETRY_SECONDS;
      showCountdown();
    }
  }

  retryBtn.addEventListener('click', () => void tryReconnect());
  showCountdown();
  setInterval(() => {
    if (reconnecting) return;
    countdown -= 1;
    if (countdown <= 0) void tryReconnect();
    else showCountdown();
  }, 1000);
})();
