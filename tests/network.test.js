// The page's network monitor (public/network.js) and the seam that carries its
// verdict into the main process. This is what makes the model switch happen without
// the user touching Settings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function setNavigator(online) {
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: online }, configurable: true, writable: true });
  } catch (err) {
    try { globalThis.navigator.onLine = online; } catch { /* nothing else to try */ }
  }
}

// The monitor reads navigator.onLine, so the state has to exist before it loads.
setNavigator(true);
const network = require('../public/network');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The module keeps polling on its own interval, so a flip starts a fresh debounce
// window whenever the first poll sees it. Wait for the verdict instead of guessing
// the exact millisecond it lands.
async function waitFor(online, budgetMs = 7000) {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    network.sample();
    if (network.isOnline() === online) return true;
    await sleep(100);
  }
  return false;
}

test('the page monitor names its polling interval and debounce', () => {
  assert.equal(network.NET_POLL_MS, 1000, 'once a second');
  assert.equal(network.NET_DEBOUNCE_MS, 3000, 'a flap is not believed for three seconds');
  assert.equal(network.isOnline(), true, 'the first reading is the truth');
});

test('a network change reaches the page and the main process, and only after the debounce', async () => {
  const seen = [];
  const off = network.onStatus((v) => seen.push(v));

  setNavigator(false);
  network.sample();
  assert.deepEqual(seen, [], 'one reading is not a change: a blip must not switch the model');

  // Still inside the debounce window: nothing is reported.
  await sleep(1200);
  network.sample();
  assert.deepEqual(seen, [], 'still not believed');

  // Past it: the change is real.
  assert.equal(await waitFor(false), true, 'offline is reported once the debounce expires');
  assert.deepEqual(seen, [false], 'exactly one report for one change');
  assert.equal(network.status(), false);

  // And back online, the same way.
  setNavigator(true);
  assert.equal(await waitFor(true), true, 'coming back is reported too');
  assert.deepEqual(seen, [false, true], 'the return is its own report');

  // A steady network is silent.
  network.sample();
  assert.deepEqual(seen, [false, true]);
  off();
});

test('the monitor reports through the preload bridge, never window.electron', () => {
  const page = read('public/network.js');
  assert.match(page, /helix/);
  assert.match(page, /setOnlineStatus/);
  // sandbox: true + contextIsolation mean there is no window.electron to reach.
  assert.ok(!/window\.electron/.test(page), 'the page has no raw ipcRenderer');

  const preload = read('preload.js');
  assert.ok(/setOnlineStatus: \(online\) => ipcRenderer\.send\('providers-online-status'/.test(preload),
    'the bridge sends the status to main');

  const main = read('main.js');
  assert.ok(/ipcMain\.on\('providers-online-status'/.test(main), 'main listens for it');
  assert.match(main, /setOnlineHint/, 'and applies it to the provider policy');
  assert.match(main, /isTrustedSender\(event\)/, 'an untrusted sender cannot move the model');
});

test('every page that speaks or thinks loads the monitor and the voice agent first', () => {
  for (const [file, last] of [['public/index.html', 'renderer.js'], ['public/pet.html', 'pet.js']]) {
    const html = read(file);
    assert.ok(html.includes('script-src \'self\''), `${file} keeps the CSP`);
    // Match the script tag, not a mention in a comment: pet.html and index.html both
    // talk about these files in prose above the scripts.
    const at = (name) => html.indexOf(`src="${name}"`);
    assert.ok(at('network.js') > 0, `${file} loads the monitor`);
    assert.ok(at('voiceagent.js') > 0, `${file} loads the voice agent`);
    assert.ok(at('network.js') < at(last), `${file}: the monitor loads before ${last}`);
    assert.ok(at('voiceagent.js') < at(last), `${file}: the agent loads before ${last}`);
  }
});
