// Helix - online / offline monitoring for every browser page (chat, pet, settings).
//
// The main process cannot read the network state, so the pages do: they watch
// navigator.onLine and the real online/offline events, and report every change over
// IPC so the model policy can switch to the local model when the network drops and
// back to the online providers when it returns.
//
// A change has to hold for NET_DEBOUNCE_MS before it is believed, so a momentary
// blip never flips the app in and out of offline mode mid-sentence.
(function (root) {
  const NET_POLL_MS = 1000;
  const NET_DEBOUNCE_MS = 3000;

  const listeners = [];
  let reported = null;
  let candidate = null;
  let candidateSince = 0;

  function readOnline() {
    try { return !(root.navigator && root.navigator.onLine === false); } catch (err) { return true; }
  }

  function tellMain(online) {
    try {
      const bridge = root.helix;
      if (bridge && typeof bridge.setOnlineStatus === 'function') bridge.setOnlineStatus(online);
    } catch (err) { /* a plain browser page has no main process */ }
  }

  function report(online) {
    if (online === reported) return;
    reported = online;
    candidate = null;
    // Listeners see the change first, so no page ever races the poll.
    for (const cb of listeners.slice()) {
      try { cb(online); } catch (err) { /* one broken listener must not stop the rest */ }
    }
    tellMain(online);
  }

  /** One reading. Returns the state the app is currently acting on. */
  function sample() {
    const direct = readOnline();
    // The first reading is the truth, so a page that opens offline says so at once.
    if (reported === null) { report(direct); return direct; }
    if (direct === reported) { candidate = null; return reported; }
    if (candidate !== direct) { candidate = direct; candidateSince = Date.now(); return reported; }
    if (Date.now() - candidateSince >= NET_DEBOUNCE_MS) report(direct);
    return reported;
  }

  const api = {
    NET_POLL_MS,
    NET_DEBOUNCE_MS,
    sample,
    isOnline: () => (reported === null ? readOnline() : reported),
    status: () => reported,
    onStatus(fn) {
      listeners.push(fn);
      return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    }
  };

  if (typeof window !== 'undefined') {
    // The real events make a return to the network visible without waiting for the
    // next poll; they still go through the same debounce.
    window.addEventListener('online', () => sample());
    window.addEventListener('offline', () => sample());
  }
  sample();
  if (typeof setInterval !== 'undefined') {
    const timer = setInterval(sample, NET_POLL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NetworkState = api;
})(typeof window !== 'undefined' ? window : globalThis);
