// Helix - online / offline monitoring for the whole app.
//
// Decides whether a reply and its voice should go out the online providers or the
// always-warm local Kokoro / local-LLM fallback. Polls navigator.onLine() every
// second and also listens to real online/offline events, debouncing fast flaps by
// 3 seconds so a momentary blip never flips the app in and out of online mode.
//
// Browser-only. The desktop process reads the flag indirectly through the pages it
// owns (public/renderer.js, public/pet.html, desktop page), which run their own
// instance of this monitor and report status.
const NET_POLL_MS = 1000;
const NET_DEBOUNCE_MS = 3000;

let pollingId = null;
let pollingPending = false;
let onlineEvents = [];
let debounced = null;
let lastStatus = null;
let listeners = [];

function now() {
  return Date.now();
}

function schedulePoll() {
  if (pollingPending || pollingId) return;
  pollingPending = true;
  pollingId = setTimeout(() => {
    pollingId = null;
    pollingPending = false;
    handleOnlineChange();
  }, NET_POLL_MS);
}

function handleOnlineChange() {
  if (!('navigator' in globalThis) || !('onLine' in navigator)) return;
  const direct = navigator.onLine;
  onlineEvents.push(direct);
  if (onlineEvents.length > 5) onlineEvents.shift();
  // Treat it as online only if the direct read and the polling sample agree.
  const stable = onlineEvents.every((v) => v === onlineEvents[onlineEvents.length - 1]);
  const wanted = direct && stable;

  debounceStatus(wanted);
}

function debounceStatus(next) {
  if (debounced) clearTimeout(debounced);
  if (lastStatus === next) return;
  debounced = setTimeout(() => {
    debounced = null;
    lastStatus = next;
    // Real event listeners run first so UI code never races the poll.
    for (const cb of listeners) {
      try { cb(next); } catch { /* ignore a broken listener */ }
    }
  }, NET_DEBOUNCE_MS);
}

function onStatus(fn) {
  const id = listeners.length;
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
    if (!pollingId) schedulePoll();
  };
}

function isOnline() {
  // If no poll has fired yet, trust the live OS read.
  return 'navigator' in globalThis && navigator.onLine && (!debounced || lastStatus);
}

function status() {
  return lastStatus;
}

// Wire real network events from the start so we react immediately, not after a
// second. Also start polling if this module survives a reload.
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => debounceStatus(true));
  window.addEventListener('offline', () => debounceStatus(false));
}
schedulePoll();

module.exports = { isOnline, status, onStatus, NET_DEBOUNCE_MS, NET_POLL_MS };
