const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-settings-'));
process.env.HELIX_DATA_DIR = path.join(tmp, 'data');
process.env.HELIX_TOOLS_DIR = path.join(tmp, 'tools');

const S = require('../backend/settings');
const { isTrustedUrl, isTrustedSender } = require('../backend/ipcguard');
const A = require('../public/avatars');
const { classify } = require('../backend/guard');

// ── settings schema ──
test('normalize fills defaults and replaces bad stored values', () => {
  const n = S.normalize({ botName: '<b>x</b>', avatar: 'banana', pet: { speakReplies: 'yes', wanderIdle: false }, voice: { kokoroVoice: 'nope' } });
  assert.equal(n.botName, 'Helix');
  assert.equal(n.avatar, 'bolt');
  assert.equal(n.pet.speakReplies, true);
  assert.equal(n.pet.wanderIdle, false);
  assert.equal(n.voice.kokoroVoice, 'af_heart');
  assert.deepEqual(S.normalize({}).wakeWords, S.DEFAULT_WAKE_WORDS);
});

test('patch: whitelisted settings only, keys and unknown fields refused', () => {
  const base = { mistralApiKey: 'x', provider: 'mistral' };
  const r = S.applyPatch(base, { mistralApiKey: 'hacked', provider: 'evil', 'safety': { strict: true }, constructor: 1 });
  assert.equal(r.config.mistralApiKey, 'x');
  assert.equal(r.config.provider, 'mistral');
  assert.ok(r.errors.mistralApiKey && r.errors.provider);
  assert.equal(r.config.safety.strict, true);
  assert.deepEqual(r.changed, ['safety.strict']);
});

test('patch: built-in property names and prototype tricks are not settings', () => {
  const evil = JSON.parse('{"__proto__": {"polluted": true}, "constructor": {"prototype": {"x": 1}}, "toString": "x", "hasOwnProperty": 1, "pet": {"__proto__": {"y": 1}}}');
  const r = S.applyPatch({}, evil);
  assert.equal(r.changed.length, 0);
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).y, undefined);
  assert.ok(['__proto__.polluted', 'constructor.prototype.x', 'toString', 'hasOwnProperty'].every((k) => r.errors[k] === 'not a setting'));
});

test('patch validation: names, models, voices, wake words, booleans', () => {
  const bad = { botName: '', model: 'a b;rm -rf', 'voice.kokoroVoice': 'x', wakeWords: ['ok', 'bad<script>'], 'pet.speakReplies': 'true', avatar: 'x' };
  const r = S.applyPatch({}, { botName: '', model: 'a b;rm -rf', voice: { kokoroVoice: 'x' }, wakeWords: ['ok', 'bad<script>'], pet: { speakReplies: 'true' }, avatar: 'x' });
  assert.deepEqual(Object.keys(r.errors).sort(), ['avatar', 'botName', 'model', 'pet.speakReplies', 'voice.kokoroVoice', 'wakeWords']);
  assert.equal(r.changed.length, 0);
  const ok = S.applyPatch({}, { botName: 'Mira', avatar: 'nova', wakeWords: ['Hey Mira', 'hey mira', "ok mira's"], model: 'mistral-small-latest', voice: { kokoroVoice: 'am_adam' } });
  assert.deepEqual(ok.errors, {});
  assert.deepEqual(ok.config.wakeWords, ['hey mira', "ok mira's"]);
  assert.equal(ok.config.avatar, 'nova');
});

test('avatar menu template: radio items, current checked, click selects', () => {
  const picked = [];
  const t = S.avatarMenuTemplate('nova', (id) => picked.push(id));
  assert.equal(t.length, S.AVATARS.length);
  assert.deepEqual(t.map((i) => i.checked), S.AVATARS.map((id) => id === 'nova'));
  assert.ok(t.every((i) => i.type === 'radio'));
  t[1].click();
  assert.deepEqual(picked, ['bolt']);
});

// ── IPC sender check ──
test('only Helix pages may call IPC', () => {
  assert.equal(isTrustedUrl('file:///C:/Users/me/Helix/public/index.html'), true);
  assert.equal(isTrustedUrl('file:///c:/users/ME/helix/PUBLIC/Pet.html'), true);
  assert.equal(isTrustedUrl('file:///home/me/My%20Apps/Helix/public/settings.html#memory'.replace('#memory', '')), true);
  for (const bad of ['https://evil.example/public/index.html', 'file:///C:/Windows/evil.html', 'file:///C:/x/public/index.html.evil',
    'file:///C:/x/public/other.html', 'javascript:alert(1)', '', 'not a url']) assert.equal(isTrustedUrl(bad), false, bad);
  assert.equal(isTrustedSender({ senderFrame: { url: 'file:///a/public/pet.html' } }), true);
  assert.equal(isTrustedSender({ sender: { getURL: () => 'https://x.test/' } }), false);
  assert.equal(isTrustedSender({}), false);
});

// ── avatars ──
test('avatars: registry, unique ids, balanced markup', () => {
  assert.deepEqual(A.ids(), S.AVATARS);
  assert.equal(A.normalizeId('nope'), A.DEFAULT_AVATAR);
  assert.equal(A.nextId('nova'), 'classic');
  assert.equal(A.render('classic'), '');
  const a = A.render('bolt'), b = A.render('bolt');
  const idsOf = (s) => [...s.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(idsOf(a).every((id) => !idsOf(b).includes(id)), 'gradient ids must be unique per instance');
  for (const id of ['bolt', 'nova']) {
    const svg = A.render(id);
    assert.ok(svg.startsWith('<svg') && svg.trim().endsWith('</svg>'));
    const open = (svg.match(/<(g|defs|clipPath|linearGradient|radialGradient|text|svg)\b/g) || []).length;
    const close = (svg.match(/<\/(g|defs|clipPath|linearGradient|radialGradient|text|svg)>/g) || []).length;
    assert.equal(open, close, id + ' tags balanced');
    assert.ok(!/<script|on\w+=/i.test(svg), 'no scripts or handlers in avatar markup');
  }
});

test('avatars.css styles every mood for both SVG avatars', () => {
  const css = read('public/avatars.css');
  for (const mood of A.MOODS) assert.ok(css.includes(`[data-mood="${mood}"]`), `mood ${mood} has rules`);
  for (const cls of ['.av-bolt', '.av-nova']) assert.ok(css.includes(cls));
  for (const mood of ['excited', 'thinking', 'sleepy', 'error', 'confused']) {
    assert.ok(css.includes(`[data-mood="${mood}"] .av-bolt`), `bolt reacts to ${mood}`);
    assert.ok(css.includes(`[data-mood="${mood}"] .av-nova`), `nova reacts to ${mood}`);
  }
  assert.ok(css.includes('[data-talking="1"] .av-bolt') && css.includes('[data-talking="1"] .av-nova'));
});

test('avatars: mood and talking state are mirrored from the source element', () => {
  const calls = [];
  const source = { classList: { _s: new Set(['pet-face', 'mood-excited']), contains(c) { return this._s.has(c); }, [Symbol.iterator]() { return this._s[Symbol.iterator](); } } };
  source.classList.forEach = (f) => this.s;
  const host = { dataset: {}, innerHTML: '', getAttribute: () => '.pet-face' };
  global.document = { documentElement: { dataset: {} }, querySelectorAll: () => [host], querySelector: () => source };
  global.MutationObserver = class { constructor(cb) { this.cb = cb; calls.push(this); } observe() {} disconnect() {} };
  // classList must be iterable via Array.from
  source.classList = Object.assign(Array.from(['pet-face', 'mood-excited']), { contains: (c) => ['pet-face', 'mood-excited'].includes(c) });
  assert.equal(A.apply('nova'), 'nova');
  assert.equal(document.documentElement.dataset.avatar, 'nova');
  assert.ok(host.innerHTML.includes('av-nova'));
  assert.equal(host.dataset.mood, 'excited');
  assert.equal(host.dataset.talking, '0');
  source.classList = Object.assign(['pet-face', 'mood-error', 'talking'], { contains: (c) => ['pet-face', 'mood-error', 'talking'].includes(c) });
  calls[calls.length - 1].cb();
  assert.equal(host.dataset.mood, 'error');
  assert.equal(host.dataset.talking, '1');
  A.apply('classic');
  assert.equal(host.innerHTML, '');
  delete global.document; delete global.MutationObserver;
});

// ── wiring checks (cannot run Electron here, so check the seams statically) ──
test('wiring: every bridge has a handler, all handlers are sender-checked', () => {
  const pre = read('preload.js'), main = read('main.js');
  const bridged = [...pre.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]);
  const handled = new Set([...main.matchAll(/safeHandle\('([^']+)'/g)].map((m) => m[1]));
  for (const ch of bridged) assert.ok(handled.has(ch), `no handler for ${ch}`);
  assert.equal((main.match(/ipcMain\.handle\(/g) || []).length, 1, 'only safeHandle itself calls ipcMain.handle');
  assert.ok(!/sandbox:\s*false/.test(main) && (main.match(/sandbox:\s*true/g) || []).length >= 3);
  for (const gone of ['execute-command', 'run-interpreter', 'open-application', 'open-url', 'system-control', 'take-screenshot']) {
    assert.ok(!pre.includes(gone) && !main.includes(`'${gone}'`), `${gone} must be gone`);
  }
  assert.ok(!/MISTRAL_API_KEY|OPENROUTER_API_KEY|apiKey/i.test(pre), 'preload never touches keys');
});

test('wiring: element ids used by scripts exist in their pages', () => {
  for (const [js, html] of [['public/settings.js', 'public/settings.html'], ['public/pet.js', 'public/pet.html'], ['public/renderer.js', 'public/index.html']]) {
    const page = read(html), code = read(js);
    const ids = new Set([...code.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]));
    for (const m of code.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)/g)) ids.add(m[1]);
    ids.delete('pet-root'); // pet.js looks it up with a querySelector fallback
    for (const id of ids) assert.ok(page.includes(`id="${id}"`) || (js.includes('settings') && code.includes(`id: '${id}'`)), `${js} uses #${id} missing from ${html}`);
  }
});

test('wiring: every data-setting in the page is a real setting, pages stay locked down', () => {
  const html = read('public/settings.html');
  const keys = [...html.matchAll(/data-setting="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 12);
  for (const k of keys) {
    const r = S.applyPatch({}, k.split('.').reduceRight((acc, part) => ({ [part]: acc }), 'PROBE'));
    assert.notEqual(r.errors[k], 'not a setting', `${k} is not whitelisted`);
  }
  for (const page of ['index', 'pet', 'settings']) {
    const h = read(`public/${page}.html`);
    assert.ok(/script-src 'self'/.test(h) && !/unsafe-eval/.test(h), `${page} CSP`);
    assert.ok(!/<script>[^<]/.test(h), `${page} has no inline script`);
  }
  assert.ok(!/innerHTML\s*=\s*[^;]*(fact|description|name)\b/.test(read('public/settings.js').replace(/host\.innerHTML = window\.Avatars\.render[^;]*;/g, '')), 'settings.js never injects user text as HTML');
});

// ── memory / tools management used by the settings window ──
test('memory management: detailed list, forget by id, clear with backup', () => {
  const memory = require('../backend/memory');
  const learner = require('../backend/learner');
  const a = memory.addFact('The user uses KiCad for PCB design.', 'skill', { source: 'auto' });
  memory.addFact('The user studies electrical engineering.', 'profile', { source: 'explicit' });
  const list = learner.listDetailed();
  assert.equal(list.length, 2);
  assert.ok(list[0].id && list[0].fact && list[0].category);
  assert.equal(learner.forgetById(a.id).success, true);
  assert.equal(learner.forgetById('f_missing').success, false);
  const cleared = learner.clearAll();
  assert.equal(cleared.cleared, 1);
  assert.ok(fs.existsSync(cleared.backup));
  assert.equal(learner.listDetailed().length, 0);
});

test('tools management: list, revoke trust, tamper detection', () => {
  const ct = require('../backend/customtools');
  ct.create({ name: 'echoer', description: 'Echoes the text argument back.', parameters: { text: 'text to echo' }, code: "import sys, json\nprint(json.load(sys.stdin)['text'])\n" });
  ct.trust('echoer');
  let l = ct.list();
  assert.deepEqual([l[0].name, l[0].trusted, l[0].parameters], ['echoer', true, ['text']]);
  assert.equal(ct.untrust('echoer'), true);
  assert.equal(ct.list()[0].trusted, false);
  assert.equal(ct.untrust('ghost'), false);
});

test('strict mode: reason is explained and trusted tools still ask', () => {
  const ct = require('../backend/customtools');
  ct.trust('echoer');
  const d = classify('remember_fact', { fact: 'x' }, { customTools: ct }, { tainted: true, strict: true });
  assert.equal(d.level, 'confirm');
  assert.match(d.reason, /Strict mode/);
  const t = classify('custom_echoer', { text: 'a' }, { customTools: ct }, { tainted: true, strict: true });
  assert.equal(t.level, 'confirm');
  assert.ok(!t.allowAlways);
});

// ── Helix changing its own settings on request ──
test('agent settings: everything advertised is a real setting, and no secret is one', () => {
  assert.ok(S.CHANGEABLE.length >= 20);
  for (const [key] of S.CHANGEABLE) {
    const r = S.applyPatch({}, key.split('.').reduceRight((acc, part) => ({ [part]: acc }), 'PROBE'));
    assert.notEqual(r.errors[key], 'not a setting', `${key} is advertised to the agent but not whitelisted`);
  }
  // The list is shown to the model every turn, so nothing sensitive may appear in it.
  assert.ok(!S.CHANGEABLE.some(([k]) => /key|secret|token|password|credential/i.test(k)));
});

test('agent settings: the snapshot reports what each setting is right now', () => {
  const line = S.snapshot(S.normalize({ botName: 'Mira', avatar: 'nova', pet: { speakReplies: false } }));
  assert.match(line, /botName="Mira"/);
  assert.match(line, /avatar="nova"/);
  assert.match(line, /pet\.speakReplies=false/);
  assert.match(line, /safety\.strict=false/);
});

test('change_settings routes to the one writer and reads back what actually changed', async () => {
  const { executeTool } = require('../backend/tools');
  // A headless run has no writer: say so rather than pretend the setting changed.
  const bare = await executeTool('change_settings', { changes: { botName: 'Ava' } }, {}, {});
  assert.equal(bare.success, false);
  assert.match(bare.error, /running/);

  // Stands in for saveAndApply: validate against the REAL rules, then hand back the
  // whole normalized result, exactly as production does.
  const applier = (patch) => {
    // Start from the effective settings, the way main.js's config does, so a patch
    // that sets a value it already has reports no change.
    const r = S.applyPatch(S.normalize({}), patch);
    return Object.keys(r.errors).length
      ? { changed: [], errors: r.errors, settings: S.normalize({}) }
      : { changed: r.changed, errors: {}, settings: S.normalize(r.config) };
  };

  const ok = await executeTool('change_settings', { changes: { botName: 'Ava', 'pet.speakReplies': false } }, {}, { applySettings: applier });
  assert.equal(ok.success, true);
  assert.deepEqual(ok.changed, ['botName', 'pet.speakReplies']);
  assert.deepEqual(ok.now, { botName: 'Ava', 'pet.speakReplies': false });

  // An invalid value is refused by the real schema, and nothing is reported as done.
  const refused = await executeTool('change_settings', { changes: { 'permissions.computer': 'yes' } }, {}, { applySettings: applier });
  assert.equal(refused.success, false);
  assert.match(refused.error, /permissions\.computer: must be on or off/);
  assert.deepEqual(refused.changed, []);

  for (const args of [{ changes: {} }, { changes: ['botName'] }, {}]) {
    assert.equal((await executeTool('change_settings', args, {}, { applySettings: applier })).success, false, JSON.stringify(args));
  }

  const noop = await executeTool('change_settings', { changes: { botName: 'Helix' } }, {}, { applySettings: applier });
  assert.equal(noop.success, true);
  assert.deepEqual(noop.changed, []);
  assert.match(noop.note, /already/);
});

test('read_settings answers from the live settings, and says so when there are none', async () => {
  const { executeTool } = require('../backend/tools');
  const bare = await executeTool('read_settings', {}, {}, {});
  assert.equal(bare.success, false);
  assert.match(bare.error, /running/);

  const live = S.normalize({ botName: 'Mira', avatar: 'nova', permissions: { screen: false } });
  const read = await executeTool('read_settings', {}, {}, { readSettings: () => live });
  assert.equal(read.success, true);
  assert.deepEqual(read.settings, live);
  assert.equal(read.settings.botName, 'Mira');
  assert.equal(read.settings.permissions.screen, false);
  // This path is shown to the model, so no key may ever travel through it.
  assert.ok(!/apiKey|secret|token|password/i.test(JSON.stringify(read.settings)));
});

test('every tool the agent is offered has a guard rule', () => {
  // The guard denies names it does not know, so a tool added without a rule would be
  // refused at runtime and look like a model failure instead of a missing rule.
  const { TOOLS } = require('../backend/tools');
  const names = TOOLS.map((t) => t.function.name);
  assert.ok(names.includes('change_settings') && names.includes('read_settings'));
  for (const name of names) {
    assert.notEqual(classify(name, {}, {}, {}).reason, `unknown tool "${name}"`, `${name} is offered but has no guard rule`);
  }
});
