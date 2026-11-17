// Helix - theme (dark, light, or follow Windows) for the chat and settings windows.
// The last choice is remembered in this window's storage so a light theme does not flash
// dark while the real setting loads. The Desktop does the same in its own code.
(function (root) {
  const KEY = 'helix-theme';
  const query = root.matchMedia ? root.matchMedia('(prefers-color-scheme: light)') : null;
  let pref = 'dark';
  try { pref = root.localStorage.getItem(KEY) || 'dark'; } catch (e) { /* storage unavailable */ }

  const resolve = (p) => (p === 'light' || (p === 'auto' && query && query.matches) ? 'light' : 'dark');
  const paint = () => { root.document.documentElement.dataset.theme = resolve(pref); };

  function apply(p) {
    pref = ['dark', 'light', 'auto'].includes(p) ? p : 'dark';
    try { root.localStorage.setItem(KEY, pref); } catch (e) { /* storage unavailable */ }
    paint();
  }

  paint();
  if (query && query.addEventListener) query.addEventListener('change', paint);
  const api = { apply, resolve };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HelixTheme = api;
})(typeof window !== 'undefined' ? window : globalThis);
