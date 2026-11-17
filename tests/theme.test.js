const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// theme.js decides dark or light for the chat and settings windows.
function loadTheme({ systemLight = false, stored = null, storageBroken = false } = {}) {
  const listeners = [];
  const store = {};
  if (stored) store['helix-theme'] = stored;
  const fake = {
    document: { documentElement: { dataset: {} } },
    matchMedia: () => ({ matches: systemLight, addEventListener: (_e, cb) => listeners.push(cb) }),
    localStorage: storageBroken
      ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }
      : { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } }
  };
  const src = read('public/theme.js');
  const api = new Function('window', 'module', `${src}; return typeof module !== 'undefined' ? module.exports : window.HelixTheme;`)(fake, undefined) || fake.HelixTheme;
  return { api, fake, store, listeners, setSystem: (v) => { fake.matchMedia = () => ({ matches: v }); } };
}

test('theme: dark, light and auto, and auto follows Windows', () => {
  const t = loadTheme({ systemLight: true });
  assert.equal(t.fake.document.documentElement.dataset.theme, 'dark', 'dark until told otherwise');
  t.api.apply('light'); assert.equal(t.fake.document.documentElement.dataset.theme, 'light');
  t.api.apply('dark'); assert.equal(t.fake.document.documentElement.dataset.theme, 'dark');
  t.api.apply('auto'); assert.equal(t.fake.document.documentElement.dataset.theme, 'light', 'auto with a light Windows');
  assert.equal(loadTheme({ systemLight: false }).api.resolve('auto'), 'dark');
  t.listeners.forEach((cb) => cb());   // Windows changes while Helix is open: it re-checks
});

test('theme: remembers the last choice so a light window does not flash dark', () => {
  const first = loadTheme();
  first.api.apply('light');
  assert.equal(first.store['helix-theme'], 'light');
  const next = loadTheme({ stored: 'light' });
  assert.equal(next.fake.document.documentElement.dataset.theme, 'light', 'painted before any setting arrives');
});

test('theme: junk values and blocked storage fall back to dark without throwing', () => {
  const t = loadTheme();
  for (const junk of ['neon', '', null, undefined, 42, {}]) { t.api.apply(junk); assert.equal(t.fake.document.documentElement.dataset.theme, 'dark', String(junk)); }
  const blocked = loadTheme({ storageBroken: true });
  blocked.api.apply('light');
  assert.equal(blocked.fake.document.documentElement.dataset.theme, 'light');
});

test('light.css is generated and up to date with the dark stylesheets', () => {
  const r = spawnSync(process.execPath, [path.join(root, 'desktop', 'scripts', 'make-light.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const css = read('desktop/src/light.css');
  assert.match(css, /^\/\* GENERATED/);
  assert.ok((css.match(/html\[data-theme="light"\]/g) || []).length > 150, 'covers the whole interface');
  // The orb itself, the camera view and the code preview stay dark on purpose: no light rule may
  // recolour their backgrounds or borders. (They may get a light text colour, because the page's
  // own text colour is dark in the light theme. The orb's text label is ordinary text, so it is themed.)
  const keepDark = ['.orb', '.orbit', '.orb-depth', '.orb-glint', '.orb-wave', '.orb-shadow', '.camera-view', '.mini-preview', '.file-preview', '.waveform'];
  for (const [, selectors, body] of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    for (const keep of keepDark) {
      const hit = selectors.split(',').some((sel) => new RegExp(`data-theme="light"\\] ${keep.replace('.', '\\.')}(?![\\w-])`).test(sel));
      if (!hit) continue;
      const props = body.split(';').map((d) => d.split(':')[0].trim()).filter(Boolean);
      assert.deepEqual(props.filter((p) => p !== 'color'), [], `${keep} keeps its dark background and borders`);
    }
  }
  assert.match(css, /data-theme="light"\] \.orb-label/, 'the orb label is themed so it stays readable');
});

test('every window loads the theme', () => {
  for (const page of ['public/index.html', 'public/settings.html']) assert.match(read(page), /<script src="theme\.js"><\/script>/, page);
  assert.match(read('public/renderer.js'), /HelixTheme\.apply\(s\.ui\.theme\)/);
  assert.match(read('public/settings.js'), /HelixTheme\.apply\(s\.ui\.theme\)/);
  assert.match(read('desktop/src/main.tsx'), /import '\.\/light\.css'/);
  assert.match(read('desktop/src/state.tsx'), /dataset\.theme = /);
});

test('camera, welcome and approvals are wired into the desktop', () => {
  const app = read('desktop/src/App.tsx');
  assert.match(app, /<ApprovalModal \/>/);
  assert.match(app, /<Onboarding \/>/);
  assert.match(app, /cam-on/);
  const vision = read('desktop/src/pages1.tsx');
  assert.match(vision, /<CameraPane \/>/);
  const camera = read('desktop/src/camera.tsx');
  assert.match(camera, /getTracks\(\)\.forEach\(\(t\) => t\.stop\(\)\)/, 'the camera is switched off, not just hidden');
  assert.match(camera, /useEffect\(\(\) => stop, \[stop\]\)/, 'leaving the page stops the camera');
  assert.match(camera, /if \(!allowed\) stop\(\)/, 'turning the permission off stops it');
  assert.match(read('desktop/src/overlays.tsx'), /autoFocus danger onClick=\{\(\) => a\.answerApproval\(req\.id, 'deny'\)\}/, 'Deny is the default button');
});
