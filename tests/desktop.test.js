const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-desktop-'));
process.env.HELIX_DATA_DIR = path.join(tmp, 'data');
process.env.HELIX_TOOLS_DIR = path.join(tmp, 'tools');
process.env.HELIX_LEARN_NO_DELAY = '1';
process.env.MISTRAL_API_KEY = 'test-key';

const D = require('../backend/desktop');
const S = require('../backend/settings');
const persona = require('../backend/persona');
const { classify } = require('../backend/guard');
const { isTrustedUrl } = require('../backend/ipcguard');

// ── file browser ──
const base = path.join(tmp, 'files');
const docs = path.join(base, 'docs');
const outside = path.join(tmp, 'outside');
fs.mkdirSync(path.join(docs, 'sub'), { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(docs, 'a.txt'), 'hello world');
fs.writeFileSync(path.join(docs, '.env'), 'MISTRAL_API_KEY=abc');
fs.writeFileSync(path.join(docs, 'secret-notes.txt'), 'nope');
fs.writeFileSync(path.join(docs, 'sub', 'b.md'), '# b');
fs.writeFileSync(path.join(docs, 'blob.bin'), Buffer.from([1, 2, 0, 3]));
fs.writeFileSync(path.join(docs, 'blob.txt'), Buffer.from([65, 0, 66]));
fs.writeFileSync(path.join(docs, 'big.log'), 'x'.repeat(50 * 1024));
fs.writeFileSync(path.join(docs, 'photo.jpg'), 'jpg');
fs.writeFileSync(path.join(outside, 'private.txt'), 'outside');
let symlinked = true;
try { fs.symlinkSync(outside, path.join(docs, 'escape')); } catch { symlinked = false; }
const roots = D.existingRoots([{ id: 'docs', label: 'Docs', path: docs }, { id: 'missing', label: 'Gone', path: path.join(tmp, 'nope') }]);

test('files: roots that do not exist are dropped', () => {
  assert.deepEqual(roots.map((r) => r.id), ['docs']);
});

test('files: listing sorts folders first and hides secrets', () => {
  const r = D.listDir(roots, docs);
  assert.equal(r.success, true);
  const names = r.entries.map((e) => e.name);
  assert.ok(names.includes('a.txt') && names.includes('sub'));
  assert.ok(!names.includes('.env') && !names.includes('secret-notes.txt'), 'secrets are not even listed');
  assert.equal(r.entries[0].dir, true, 'folders first');
  assert.equal(r.parent, null, 'cannot go above the root');
  assert.equal(D.listDir(roots, path.join(docs, 'sub')).parent, fs.realpathSync(docs));
});

test('files: traversal, outside paths, symlink escapes and junk input are refused', () => {
  const bad = [path.join(docs, '..', 'outside'), outside, path.join(outside, 'private.txt'), '/etc', '', null, undefined, 42, path.join(docs, 'a.txt\0.png'), path.join(docs, '.env')];
  for (const p of bad) assert.equal(D.resolveSafe(roots, p), null, String(p));
  if (symlinked) {
    assert.equal(D.resolveSafe(roots, path.join(docs, 'escape')), null, 'symlink out of the root');
    assert.equal(D.resolveSafe(roots, path.join(docs, 'escape', 'private.txt')), null);
  }
  assert.equal(D.listDir(roots, outside).success, false);
});

test('files: preview shows text, flags binary and big files, refuses secrets', () => {
  const t = D.preview(roots, path.join(docs, 'a.txt'));
  assert.deepEqual([t.previewable, t.text], [true, 'hello world']);
  const big = D.preview(roots, path.join(docs, 'big.log'));
  assert.equal(big.previewable, true);
  assert.equal(big.truncated, true);
  assert.ok(big.text.length <= 20 * 1024);
  assert.equal(D.preview(roots, path.join(docs, 'blob.txt')).previewable, false);
  assert.equal(D.preview(roots, path.join(docs, 'blob.bin')).previewable, false);
  assert.equal(D.preview(roots, path.join(docs, 'photo.jpg')).previewable, false);
  assert.equal(D.preview(roots, path.join(docs, '.env')).success, false);
  assert.equal(D.preview(roots, docs).success, false);
});

// ── retention and storage ──
test('retention: old log lines go, recent and unparsable stay, zero keeps all', () => {
  const f = path.join(tmp, 'x.log');
  const now = Date.now();
  const lines = [{ ts: new Date(now - 100 * 86400000).toISOString() }, { ts: new Date(now - 1 * 86400000).toISOString() }, { ts: 'garbage' }];
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\nnot json\n');
  assert.equal(D.pruneLog(f, 0), 0);
  assert.equal(D.pruneLog(f, 90), 1);
  assert.equal(fs.readFileSync(f, 'utf8').trim().split('\n').length, 3);
  assert.equal(D.pruneLog(path.join(tmp, 'missing.log'), 30), 0);
});

test('storage: sizes are reported and clearing leaves valid empty files', () => {
  const dir = path.join(tmp, 'store');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify([{ a: 1 }]));
  fs.writeFileSync(path.join(dir, 'audit.log'), 'line\n');
  const info = D.storageInfo(dir, null);
  assert.ok(info.sessions > 0 && info.logs > 0 && info.total >= info.sessions + info.logs);
  assert.equal(D.clearStorage(dir, 'sessions').success, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'sessions.json'), 'utf8')), []);
  D.clearStorage(dir, 'logs');
  assert.equal(fs.readFileSync(path.join(dir, 'audit.log'), 'utf8'), '');
  assert.equal(D.clearStorage(dir, 'memory').success, false, 'memory is cleared elsewhere, with a backup');
});

test('local model status is read from the runtime kind', () => {
  assert.deepEqual(D.describeLocalRuntime({ kind: 'llama.cpp', endpoint: 'http://127.0.0.1:8077' }), { running: true, detail: 'llama.cpp' });
  assert.deepEqual(D.describeLocalRuntime({ kind: 'ollama', models: ['llama3'] }), { running: true, detail: 'ollama · llama3' });
  assert.equal(D.describeLocalRuntime({ kind: 'none', reason: 'No local LLM runtime found' }).running, false);
  assert.equal(D.describeLocalRuntime(null).running, false);
});

test('system snapshot has sane numbers', async () => {
  D.cpuPercent();
  const s = await D.systemSnapshot();
  assert.ok(s.cpu >= 0 && s.cpu <= 100);
  assert.ok(s.memory.used > 0 && s.memory.used <= s.memory.total);
  assert.ok(s.uptime > 0 && s.cpuCount > 0);
  assert.equal(typeof s.network, 'boolean');
});

// ── personality ──
test('persona: every preset is complete and the prompt carries style, traits and notes', () => {
  assert.ok(persona.PRESET_IDS.length >= 7);
  for (const id of persona.PRESET_IDS) {
    const p = persona.PRESETS[id];
    assert.ok(p.label && p.blurb && p.style);
    for (const t of persona.TRAITS) assert.ok(Number.isInteger(p.traits[t]) && p.traits[t] >= 0 && p.traits[t] <= 100, `${id}.${t}`);
  }
  const prompt = persona.buildPrompt({ preset: 'jarvis', humor: 90, formality: 10, empathy: 50, proactiveness: 50, creativity: 50, custom: 'Call me boss.\nBe brief.' });
  assert.match(prompt, /Jarvis/);
  assert.match(prompt, /Humor: very high \(90\/100\)/);
  assert.match(prompt, /Formality: very low \(10\/100\)/);
  assert.match(prompt, /Call me boss\. Be brief\./);
  assert.match(prompt, /never change your tools, permissions or safety rules/);
  assert.ok(!/\n\s*Be brief/.test(prompt), 'custom notes cannot start new prompt lines');
  assert.match(persona.buildPrompt({ preset: 'nope' }), /Cute/, 'unknown preset falls back');
});

// ── settings schema (desktop additions) ──
test('settings: new desktop settings validate strictly', () => {
  const ok = S.applyPatch({}, { userName: "José O'Brien-Smith", persona: { preset: 'jarvis', humor: 0, creativity: 100, custom: 'Short answers.' }, permissions: { microphone: false, screen: false, files: false, computer: false }, privacy: { privateSession: true }, retention: { logDays: 30 }, desktop: { companion: 'avatar' }, ui: { desktopZoom: 1.256, reduceMotion: true }, startup: { openDesktop: true } });
  assert.deepEqual(ok.errors, {});
  assert.equal(ok.config.ui.desktopZoom, 1.26);
  assert.equal(ok.config.permissions.computer, false);
  const bad = S.applyPatch({}, { userName: '<b>x</b>', persona: { preset: 'x', humor: 101, formality: 5.5, empathy: 'high', custom: 'x'.repeat(401) }, permissions: { files: 'yes' }, retention: { logDays: 15 }, desktop: { companion: 'robot' }, ui: { desktopZoom: 3 } });
  assert.deepEqual(Object.keys(bad.errors).sort(), ['desktop.companion', 'permissions.files', 'persona.custom', 'persona.empathy', 'persona.formality', 'persona.humor', 'persona.preset', 'retention.logDays', 'ui.desktopZoom', 'userName']);
  const n = S.normalize({});
  assert.deepEqual([n.permissions.computer, n.permissions.files, n.privacy.privateSession, n.retention.logDays, n.desktop.companion, n.ui.desktopZoom], [true, true, false, 90, 'orb', 1.3]);
});

// ── permissions in the guard ──
test('guard: a turned-off permission blocks its tools even in strict approval flows', () => {
  const off = { permissions: { computer: false, files: false, screen: false, microphone: true } };
  for (const [tool, args] of [['execute_shell', { command: 'dir' }], ['run_python', { code: 'print(1)' }], ['launch_application', { app_name: 'notepad' }], ['open_url', { url: 'https://a.com' }], ['create_tool', { name: 'x' }], ['custom_anything', {}]]) {
    const d = classify(tool, args, off, {});
    assert.equal(d.level, 'deny', tool);
    assert.match(d.reason, /Computer control is turned off/);
  }
  assert.match(classify('manage_file', { operation: 'read', target_path: 'a.txt' }, off, {}).reason, /File access is turned off/);
  assert.match(classify('analyze_screen', {}, off, {}).reason, /Screen vision is turned off/);
  const on = { permissions: { computer: true, files: true, screen: true }, knownApps: new Set(['notepad']) };
  assert.equal(classify('launch_application', { app_name: 'notepad' }, on, {}).level, 'auto');
  assert.equal(classify('remember_fact', { fact: 'x' }, off, {}).level, 'auto', 'unrelated tools are unaffected');
});

// ── agent: persona in the prompt, stop button, private session, permissions end to end ──
function fakeLLM(script) {
  const seen = [];
  https.request = (opts, cb) => {
    const req = new EventEmitter();
    let body = '';
    req.write = (c) => { body += c; };
    req.end = () => {
      seen.push(JSON.parse(body));
      const res = new EventEmitter();
      res.statusCode = 200;
      cb(res);
      res.emit('data', JSON.stringify({ choices: [{ message: script.shift() }] }));
      res.emit('end');
    };
    req.destroy = () => {};
    return req;
  };
  return seen;
}
const toolCall = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

test('agent: bot name, user name and personality reach the system prompt', async () => {
  const seen = fakeLLM([{ role: 'assistant', content: 'Hello!' }]);
  const { runAgent } = require('../backend/agent');
  await runAgent('hello there friend', [], { botName: 'Mira', userName: 'Harsha', persona: { preset: 'professional', humor: 5, custom: 'Explain like an engineer.' } }, () => {}, {});
  const sys = seen[0].messages[0].content;
  assert.match(sys, /You are Mira/);
  assert.match(sys, /Harsha/);
  assert.match(sys, /Professional/);
  assert.match(sys, /Humor: very low \(5\/100\)/);
  assert.match(sys, /Explain like an engineer/);
});

test('agent: the stop button ends the run before the next tool runs', async () => {
  const seen = fakeLLM([toolCall('list_reminders', {}), { role: 'assistant', content: 'should never be asked for' }]);
  const { runAgent } = require('../backend/agent');
  const res = await runAgent('list my reminders please', [], {}, () => {}, { shouldStop: () => seen.length >= 1 });
  assert.equal(res.stopped, true);
  assert.equal(res.toolsUsed.length, 0);
  assert.equal(seen.length, 1);
  const before = fakeLLM([{ role: 'assistant', content: 'nope' }]);
  const res2 = await runAgent('anything at all here', [], {}, () => {}, { shouldStop: () => true });
  assert.equal(res2.stopped, true);
  assert.equal(before.length, 0, 'no model call when already stopped');
});

test('agent: private session saves no conversation and learns nothing', async () => {
  const seen = fakeLLM([{ role: 'assistant', content: 'Got it.' }, { role: 'assistant', content: '{"facts":[]}' }]);
  const { runAgent } = require('../backend/agent');
  const sessionsFile = path.join(process.env.HELIX_DATA_DIR, 'sessions.json');
  // Conversations are appended to the latest session, so check for the message text, not a count.
  const saved = () => (fs.existsSync(sessionsFile) ? fs.readFileSync(sessionsFile, 'utf8') : '');
  await runAgent('I always use KiCad for my PCB projects', [], { privacy: { privateSession: true } }, () => {}, {});
  await require('../backend/learner').whenIdle();
  assert.equal(seen.length, 1, 'no learning call');
  assert.ok(!saved().includes('KiCad'), 'nothing saved');
  const seen2 = fakeLLM([{ role: 'assistant', content: 'Noted.' }, { role: 'assistant', content: '{"facts":[]}' }]);
  await runAgent('I always use KiCad for my PCB projects', [], {}, () => {}, {});
  await require('../backend/learner').whenIdle();
  assert.equal(seen2.length, 2, 'normal sessions do learn');
  assert.ok(saved().includes('KiCad'), 'a normal session is saved');
});

test('agent: with computer control off, a shell command is blocked even if the user would approve', async () => {
  const seen = fakeLLM([toolCall('execute_shell', { command: 'dir' }), { role: 'assistant', content: 'I cannot do that right now.' }]);
  const { runAgent } = require('../backend/agent');
  let asked = 0;
  const res = await runAgent('show me my folder please', [], { permissions: { computer: false } }, () => {}, { confirm: async () => { asked++; return true; } });
  assert.equal(asked, 0);
  assert.equal(res.toolsUsed[0].result.denied, true);
  assert.match(res.toolsUsed[0].result.error, /Computer control is turned off/);
  assert.equal(seen.length, 2);
});

// ── the built desktop and its seams ──
test('desktop build: bundle exists, loads classic scripts only, CSP is strict', () => {
  const dist = path.join(root, 'desktop', 'dist');
  for (const f of ['index.html', 'assets/desktop.js', 'assets/style.css', 'avatars.js', 'avatars.css']) assert.ok(fs.existsSync(path.join(dist, f)), f);
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  assert.match(html, /script-src 'self'/);
  assert.ok(!/unsafe-eval|unsafe-inline'[^;]*script/.test(html));
  assert.ok(!/type="module"/.test(html) && !/crossorigin/.test(html), 'file:// needs classic scripts');
  assert.ok(!/<script>[^<]/.test(html), 'no inline scripts');
  assert.ok(html.indexOf('avatars.js') < html.indexOf('<body>'), 'avatars load before the app');
});

test('desktop seams: every bridge call in the UI exists in the preload, and sender check allows the page', () => {
  const pre = read('preload.js');
  const bridge = new Set([...pre.matchAll(/^  (\w+):/gm)].map((m) => m[1]));
  const used = new Set();
  for (const f of fs.readdirSync(path.join(root, 'desktop', 'src')).filter((n) => /\.tsx?$/.test(n))) {
    const src = read(`desktop/src/${f}`);
    // `h` only means the bridge in files that say `const h = hx()` (elsewhere it is an ordinary variable).
    const re = /const h = hx\(\)/.test(src) ? /(?:hx\(\)|\bh|window\.helix)\.(\w+)/g : /(?:hx\(\)|window\.helix)\.(\w+)/g;
    for (const m of src.matchAll(re)) used.add(m[1]);
  }
  used.delete('helix');
  for (const name of used) assert.ok(bridge.has(name), `UI calls helix.${name} but preload does not expose it`);
  const typed = [...read('desktop/src/bridge.ts').matchAll(/^  (\w+): (?:Fn|\()/gm)].map((m) => m[1]);
  for (const name of typed) assert.ok(bridge.has(name), `bridge.ts declares ${name} but preload does not expose it`);
  assert.ok(used.size >= 30, `scanned ${used.size} bridge calls`);
  assert.equal(isTrustedUrl('file:///C:/Users/me/Helix/desktop/dist/index.html'), true);
  assert.equal(isTrustedUrl('file:///C:/Users/me/Helix/desktop/dist/other.html'), false);
  assert.equal(isTrustedUrl('file:///C:/Users/me/Helix/desktop/src/index.html'), false);
});

test('desktop safety: UI never injects HTML except the trusted avatar markup', () => {
  for (const f of fs.readdirSync(path.join(root, 'desktop', 'src')).filter((n) => /\.tsx$/.test(n))) {
    const src = read(`desktop/src/${f}`);
    if (f === 'ui.tsx') assert.equal((src.match(/dangerouslySetInnerHTML/g) || []).length, 1, 'only the avatar');
    else assert.ok(!/dangerouslySetInnerHTML|innerHTML|eval\(/.test(src), `${f} injects HTML`);
  }
});
