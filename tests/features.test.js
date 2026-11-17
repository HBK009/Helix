const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-features-'));
process.env.HELIX_DATA_DIR = path.join(tmp, 'data');
process.env.HELIX_TOOLS_DIR = path.join(tmp, 'tools');
process.env.HELIX_SKILLS_DIR = path.join(tmp, 'skills');
process.env.HELIX_RETRY_DELAY_MS = '1';
process.env.MISTRAL_API_KEY = 'test-key';
delete process.env.OPENROUTER_API_KEY;

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const S = require('../backend/settings');
const { classify } = require('../backend/guard');
const { ApprovalBroker } = require('../backend/approvals');

// ── settings ──
test('new settings: camera starts off, theme and onboarding validate', () => {
  const n = S.normalize({});
  assert.deepEqual([n.permissions.camera, n.permissions.microphone, n.ui.theme, n.ui.onboarded, n.safety.inPageApprovals], [false, true, 'dark', false, false]);
  const ok = S.applyPatch({}, { ui: { theme: 'light', onboarded: true }, permissions: { camera: true }, safety: { inPageApprovals: true } });
  assert.deepEqual(ok.errors, {});
  assert.equal(S.normalize(ok.config).ui.theme, 'light');
  const bad = S.applyPatch({}, { ui: { theme: 'neon', onboarded: 'yes' }, permissions: { camera: 1 }, safety: { inPageApprovals: 'on' } });
  assert.deepEqual(Object.keys(bad.errors).sort(), ['permissions.camera', 'safety.inPageApprovals', 'ui.onboarded', 'ui.theme']);
  for (const t of ['dark', 'light', 'auto']) assert.equal(S.applyPatch({}, { ui: { theme: t } }).errors['ui.theme'], undefined);
});

test('the agent may change the theme freely, but never the camera or how approvals appear without asking', () => {
  const level = (changes) => classify('change_settings', { changes }, {}, {}).level;
  assert.equal(level({ 'ui.theme': 'light' }), 'auto');
  assert.equal(level({ 'permissions.camera': true }), 'confirm');
  assert.equal(level({ 'safety.inPageApprovals': true }), 'confirm');
  assert.equal(level({ 'ui.onboarded': true }), 'confirm');
  assert.ok(!S.CHANGEABLE.some(([k]) => k === 'permissions.camera' || k === 'safety.inPageApprovals'), 'not even offered to the model');
});

// ── approvals inside the desktop ──
function broker(timeoutMs = 1000) {
  const sent = [];
  let n = 0;
  const b = new ApprovalBroker({ timeoutMs, send: (channel, payload) => sent.push([channel, payload]), idFactory: () => `id${++n}` });
  return { b, sent };
}
const req = (o = {}) => ({ tool: 'run_python', reason: 'runs code', summary: 'print(1)', allowAlways: false, ...o });

test('approvals: once, always and deny', async () => {
  const { b, sent } = broker();
  const p1 = b.request(req());
  assert.deepEqual([sent[0][0], sent[0][1].id, sent[0][1].tool], ['approval-request', 'id1', 'run_python']);
  assert.equal(b.answer('id1', 'once').success, true);
  assert.equal(await p1, true);
  const p2 = b.request(req({ allowAlways: true }));
  b.answer('id2', 'always');
  assert.equal(await p2, 'always');
  const p3 = b.request(req());
  b.answer('id3', 'deny');
  assert.equal(await p3, false);
  assert.equal(b.size, 0);
});

test('approvals: "always" is only honoured when it was offered, and odd answers mean no', async () => {
  const { b } = broker();
  const a = b.request(req({ allowAlways: false }));
  b.answer('id1', 'always');
  assert.equal(await a, false);
  for (const [i, junk] of [undefined, null, '', 'yes', 'ONCE', true, 1, {}].entries()) {
    const p = b.request(req());
    b.answer(`id${i + 2}`, junk);
    assert.equal(await p, false, `answer ${String(junk)}`);
  }
});

test('approvals: an id works once, unknown ids do nothing, late answers are refused', async () => {
  const { b, sent } = broker(30);
  const p = b.request(req());
  assert.equal(b.answer('nope', 'once').success, false);
  assert.equal(b.size, 1, 'a wrong id does not touch the pending request');
  assert.equal(await p, false, 'unanswered requests are denied after the timeout');
  assert.deepEqual(sent.at(-1), ['approval-closed', { id: 'id1', reason: 'timeout' }]);
  assert.equal(b.answer('id1', 'once').success, false, 'too late');
  const q = b.request(req());
  b.answer('id2', 'once');
  assert.equal(b.answer('id2', 'once').success, false, 'a second answer to the same request is refused');
  assert.equal(await q, true);
});

test('approvals: closing the desktop denies everything waiting, and the text is bounded', async () => {
  const { b, sent } = broker(5000);
  const a = b.request(req()), c = b.request(req({ summary: 'x'.repeat(9000) }));
  assert.equal(sent[1][1].summary.length, 4000);
  b.denyAll();
  assert.deepEqual(await Promise.all([a, c]), [false, false]);
  assert.equal(b.size, 0);
});

test('approvals: ids are unguessable by default', () => {
  const b = new ApprovalBroker({ timeoutMs: 50, send: () => {} });
  const ids = new Set();
  for (let i = 0; i < 20; i++) { b.request(req()); }
  for (const id of b.pending.keys()) { ids.add(id); assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); }
  assert.equal(ids.size, 20);
  b.denyAll();
});

// ── vision and camera photos ──
function fakeVision(replyText) {
  https.request = (opts, cb) => {
    const r = new EventEmitter();
    r.write = () => {}; r.destroy = () => {};
    r.end = () => { const res = new EventEmitter(); res.statusCode = 200; cb(res); res.emit('data', JSON.stringify({ choices: [{ message: { content: replyText } }] })); res.emit('end'); };
    return r;
  };
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');

test('camera photos go to the vision model first, and fall back gracefully', async () => {
  const vision = require('../backend/vision');
  const file = path.join(tmp, 'photo.png');
  fs.writeFileSync(file, PNG);
  fakeVision('A desk with a laptop and a cup of tea.');
  assert.match(await vision.describeImage(file, 'What is this?', {}), /laptop and a cup of tea/);
  const offline = await vision.describeImage(file, undefined, { useLocalLlm: true });
  assert.match(offline, /could not look|only the text/i, 'no vision model: says so instead of failing');
  await assert.rejects(() => vision.describeImage(path.join(tmp, 'missing.png')), /not found/);
});

test('vision: the availability check no longer throws, one key is enough, and a question gets a real answer', async () => {
  const vision = require('../backend/vision');
  const file = path.join(tmp, 'screen.png');
  fs.writeFileSync(file, PNG);
  // Only Mistral has a key here; OpenRouter does not. That used to make vision "unavailable".
  assert.ok(!process.env.OPENROUTER_API_KEY);
  fakeVision('The dialog says: file not found.');
  assert.match(await vision.analyzeScreenshot(file, 'what error is this?', {}), /file not found/);
  assert.match(await vision.analyzeScreenshot(file, undefined, {}), /file not found/, 'default question, no readable text: the cloud fallback works');
  const local = await vision.analyzeScreenshot(file, 'what error is this?', { useLocalLlm: true });
  assert.doesNotMatch(local, /file not found/, 'the local-model setting keeps the picture off the cloud');
});

// ── wiring ──
test('wiring: browser permissions follow the switches instead of saying yes to everything', () => {
  const main = read('main.js');
  assert.match(main, /mediaAllowed/);
  assert.match(main, /permission === 'media'\) return callback\(mediaAllowed/);
  assert.ok(!/setPermissionRequestHandler\(\(webContents, permission, callback\) => \{\s*if \(permission === 'media'\) return callback\(true\);\s*callback\(true\);/.test(main), 'no blanket yes');
  assert.ok(!/setPermissionCheckHandler\(\(webContents, permission\) => \{\s*return true;/.test(main));
  for (const ch of ['desktop-image-analyze', 'pet-preview', 'approval-answer']) assert.ok(main.includes(`safeHandle('${ch}'`), ch);
  const pre = read('preload.js');
  for (const name of ['desktopImageAnalyze', 'petPreview', 'approvalAnswer', 'onApprovalRequest', 'onApprovalClosed']) assert.ok(new RegExp(`^  ${name}:`, 'm').test(pre), name);
});

test('wiring: only the desktop may answer an approval, and only through the broker', () => {
  const main = read('main.js');
  const at = main.indexOf("safeHandle('approval-answer'");
  const handler = main.slice(at, at + 500);
  assert.match(handler, /event\.sender !== desktopWindow\.webContents/);
  assert.match(handler, /approvals\.answer\(id, answer\)/);
  assert.match(main, /origin === 'desktop' && settingsLib\.normalize\(config\)\.safety\.inPageApprovals/);
  assert.match(main, /const ok = await confirmAction\(req, origin\)/);
});

test('wiring: the camera is never offered to the agent as a tool', () => {
  for (const f of ['backend/tools.js', 'backend/agent.js']) assert.ok(!/camera/i.test(read(f)), `${f} must not give the model the camera`);
});

// ── ambient awareness and initiative ──
test('awareness starts off, the user may turn it on, and the model never can', () => {
  assert.equal(S.normalize({}).permissions.awareness, false, 'off until asked for, like the camera');
  assert.equal(S.applyPatch({}, { permissions: { awareness: true } }).errors['permissions.awareness'], undefined);
  assert.equal(S.applyPatch({}, { permissions: { awareness: 'yes' } }).errors['permissions.awareness'], 'must be on or off');
  assert.ok(!S.CHANGEABLE.some(([k]) => k === 'permissions.awareness'), 'not even offered to the model');
  assert.ok(!S.CHANGEABLE.some(([k]) => k.startsWith('proactive.')), 'nor how talkative it is');
});

test('awareness off denies the read outright, and reading it is otherwise read-only', () => {
  assert.equal(classify('get_context', {}, { permissions: { awareness: false } }).level, 'deny');
  assert.equal(classify('get_context', {}, { permissions: { awareness: true } }).level, 'auto');
  // A turn that has already read a web page may still look at the context: it is read-only.
  assert.equal(classify('get_context', {}, { permissions: { awareness: true } }, { tainted: true }).level, 'auto');
});

test('a gesture is expression only: always allowed, and allowed even after untrusted content', () => {
  assert.equal(classify('express_gesture', { gesture: 'wave' }, {}).level, 'auto');
  assert.equal(classify('express_gesture', { gesture: 'curtsey' }, {}, { tainted: true, strict: true }).level, 'auto', 'it changes nothing on the machine');
  const { executeTool } = require('../backend/tools');
  return executeTool('express_gesture', { gesture: 'bow' }, {}).then((r) => {
    assert.equal(r.success, true);
    assert.equal(r.gesture, 'bow');
    return executeTool('express_gesture', { gesture: 'moonwalk' }, {}).then((bad) => {
      assert.equal(bad.success, false, 'only the gestures the body can play');
      assert.match(bad.error, /unknown gesture/);
    });
  });
});

test('wiring: window titles only ever reach the model as untrusted data', () => {
  assert.match(read('backend/tools.js'), /wrapUntrusted\('the window in front and recent focus'/);
  assert.match(read('backend/agent.js'), /wrapUntrusted\('the active window and recent focus'/);
});

test('wiring: get_context is handed exactly the fields it reads', () => {
  const main = read('main.js');
  const at = main.indexOf('function liveContext(');
  assert.ok(at > 0, 'liveContext exists');
  const body = main.slice(at, at + 900);
  // A drift between these two files would show up as undefined in a tool result rather
  // than as an error, so the contract is asserted rather than assumed.
  for (const key of ['active_app', 'active_window', 'in_front_for', 'app_in_front_for', 'idle_for', 'user_is_away', 'recent']) {
    assert.ok(body.includes(`${key}:`), `liveContext must provide ${key}`);
  }
  assert.match(body, /app: e\.app, window: e\.title, seconds:/, 'recent entries carry what tools.js maps');
  // The turn is given the same sensor output, and only while it is allowed.
  assert.match(main, /ambientBlock: \(\) => \(perm\('awareness'\) \? awareness\.promptBlock\(\) : ''\)/);
  assert.match(read('backend/agent.js'), /getSystemPrompt\(config, goal, null, ambient\)/, 'and passes it to the prompt');
});

test('wiring: the sensor follows the permission, and the initiative is given no tools', () => {
  const main = read('main.js');
  assert.match(main, /function syncAwareness\(/, 'one place starts and stops it');
  assert.match(main, /awareness\.start\(\)/);
  assert.match(main, /awareness\.stop\(\)/);
  assert.match(main, /perm\('awareness'\)/, 'the permission, not a flag of its own');
  // The one module that decides to speak must not be able to reach the tool layer.
  const proactive = read('backend/proactive.js');
  assert.ok(!/executeTool|tools\.js/.test(proactive), 'initiative cannot act');
  const at = main.indexOf('createInitiative({');
  assert.ok(at > 0, 'the initiative is wired up');
  assert.ok(!/tools:/.test(main.slice(at, at + 800)), 'no tools are handed to it');
});

// ── the humanoid form on the desktop ──
test('wiring: the companion can wear the body in the same window, and main sizes it', () => {
  const petHtml = read('public/pet.html');
  const petJs = read('public/pet.js');
  const main = read('main.js');
  const pre = read('preload.js');

  assert.match(petHtml, /id="petForm"/, 'the companion page has somewhere to draw the body');
  assert.match(petJs, /humanoid\.onDesktop/, 'which form is showing is the setting, not a local flag');
  assert.match(petJs, /script\.src = 'humanoid\.js'/, 'the 3D view is loaded only when the body is wanted');
  assert.match(petJs, /window\.HelixForm\.voice\(/, 'the mouth follows the spoken clip');
  assert.match(petJs, /express_gesture/, 'a gesture the model asks for reaches the body');

  assert.match(pre, /onPetFormBox: \(callback\) => ipcRenderer\.on\('pet-form-box'/);
  assert.match(main, /function applyCompanionForm/);
  assert.match(main, /safeHandle\('pet-size'/, 'the page still reports its real size after a resize');
  assert.match(main, /webContents\.send\('pet-form-box'/, 'main says where the body sits in its window');
  // Switching form must keep the corner the user put the companion in.
  assert.match(main, /bounds\.x \+ bounds\.width - form\.box\.width/);
});

test('the companion right-click menu offers the form switch, through the same setting', () => {
  const main = read('main.js');
  const start = main.indexOf('function petContextMenu');
  assert.ok(start > 0, 'the companion still has its own menu');
  const menu = main.slice(start, main.indexOf('menu.popup', start));

  assert.match(menu, /'Show my humanoid form here'/, 'the form can be switched without an instruction');
  assert.match(menu, /type: 'checkbox'/, 'and the menu says which form is showing');
  assert.match(menu, /checked: showingHumanoid/);
  assert.match(menu, /saveAndApply\(\{ 'humanoid\.onDesktop'/, 'it writes the setting the tool and Settings write');
  assert.match(menu, /const showingHumanoid = companionMode\(\)/, 'what is ticked is the form actually on screen');
  assert.match(menu, /prefs\.humanoid\.enabled && Boolean\(prefs\.humanoid\.active\)/, 'no body available, nothing to switch to');
  assert.match(menu, /enabled: showingHumanoid \|\| canShowHumanoid/, 'and the switch is only usable when it can act');
});
