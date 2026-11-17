const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-avatars-'));
process.env.HELIX_DATA_DIR = path.join(tmp, 'data');

const A = require('../backend/avatars');
const S = require('../backend/settings');
const persona = require('../backend/persona');

test('avatars: the shipped character is listed and read as a glTF container', () => {
  const { avatars } = A.list();
  const riri = avatars.find((a) => a.id === 'builtin:riri.vrm');
  assert.ok(riri, 'the character Helix ships with is available');
  assert.equal(riri.kind, '3d');
  assert.equal(riri.builtin, true);
  const loaded = A.load(riri.id);
  assert.equal(loaded.success, true);
  assert.ok(loaded.bytes instanceof Uint8Array);
  assert.equal(Buffer.from(loaded.bytes.slice(0, 4)).toString('utf8'), 'glTF', 'VRM is a binary glTF');
});

test('avatars: an id is never a path', () => {
  for (const id of ['', null, undefined, 'builtin:../secrets.txt', 'user:../../config.json', 'builtin:/etc/passwd', 'user:', 'nope:riri.vrm', 'builtin:riri.txt']) {
    assert.equal(A.resolve(id), null, String(id));
  }
  assert.equal(A.load('builtin:../secrets.txt').success, false);
});

test('avatars: the user can add 2D and 3D avatars, remove their own, and never the shipped one', () => {
  const png = path.join(tmp, 'Ava!.png');
  fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const model = path.join(tmp, 'Second Form.vrm');
  fs.writeFileSync(model, Buffer.from('glTF'));

  const art = A.importFile(png);
  const form = A.importFile(model);
  assert.equal(art.success, true);
  assert.equal(art.avatar.kind, '2d');
  assert.equal(art.avatar.id, 'user:Ava.png', 'the name is cleaned, not taken from the path');
  assert.equal(form.success, true);
  assert.equal(form.avatar.kind, '3d');
  const ids = A.list().avatars.map((a) => a.id);
  assert.ok(ids.includes(art.avatar.id) && ids.includes(form.avatar.id) && ids.includes('builtin:riri.vrm'));

  const image = A.load(art.avatar.id);
  assert.equal(image.success, true);
  assert.match(image.dataUrl, /^data:image\/png;base64,/);
  assert.equal(image.bytes, undefined, '2D art travels as an image, not as model bytes');

  assert.equal(A.remove('builtin:riri.vrm').success, false, 'shipped characters stay');
  assert.equal(A.remove(art.avatar.id).success, true);
  assert.ok(!A.list().avatars.some((a) => a.id === art.avatar.id));

  assert.equal(A.importFile(path.join(tmp, 'notes.txt')).success, false, 'other file types are refused');
  assert.equal(A.importFile(path.join(tmp, 'missing.vrm')).success, false);
});

test('humanoid: the form has its own validated persona, and reaches the prompt only when it is worn', () => {
  const n = S.normalize({});
  assert.deepEqual(Object.keys(n.humanoid).sort(), ['active', 'custom', 'enabled', 'name', 'onDesktop', 'preset', 'showInChat']);
  assert.equal(n.humanoid.onDesktop, false, 'the companion is the pet face until the body is asked for');
  assert.equal(n.humanoid.active, 'builtin:riri.vrm');
  assert.match(persona.buildHumanoidPrompt(n.humanoid), /Riri is you in a body, not a separate assistant/);
  assert.match(persona.buildHumanoidPrompt(n.humanoid), /Warm, curious and emotionally intelligent/);

  const off = S.applyPatch(n, { humanoid: { enabled: false } });
  assert.deepEqual(off.errors, {});
  assert.equal(persona.buildHumanoidPrompt(S.normalize(off.config).humanoid), '', 'no block when the form is off');
  assert.equal(persona.buildHumanoidPrompt(S.normalize(S.applyPatch(n, { humanoid: { active: '' } }).config).humanoid), '', 'no block without a form');

  const bad = S.applyPatch(n, { humanoid: { active: '../escape.png', name: '<x>', preset: 'nope', custom: 'x'.repeat(401) } });
  assert.deepEqual(Object.keys(bad.errors).sort(), ['humanoid.active', 'humanoid.custom', 'humanoid.name', 'humanoid.preset']);
});

// ── Showing the body on the desktop ──
// "Show me your humanoid form" has to put the body on their screen, not open a
// window, and has to keep it there for the rest of the conversation. That is one
// validated setting plus the main process reacting to it, so the model cannot
// half-switch it or claim a body it could not show.
test('show_form: the humanoid body goes on the desktop, and only when there is one to show', async () => {
  const { executeTool } = require('../backend/tools');
  const applied = [];
  const ctx = { applySettings: (patch) => { applied.push(patch); return S.applyPatch({}, patch); } };

  const shown = await executeTool('show_form', { form: 'humanoid' }, {}, ctx);
  assert.equal(shown.success, true, shown.error);
  assert.equal(shown.form, 'humanoid');
  assert.deepEqual(applied.pop(), { 'humanoid.onDesktop': true }, 'the one switch that puts the body on screen');
  assert.equal(S.normalize(S.applyPatch({}, { 'humanoid.onDesktop': true }).config).humanoid.onDesktop, true);

  const back = await executeTool('show_form', { form: 'pet' }, {}, ctx);
  assert.equal(back.success, true, back.error);
  assert.deepEqual(applied.pop(), { 'humanoid.onDesktop': false });

  const noBody = await executeTool('show_form', { form: 'humanoid' }, { humanoid: { active: '' } }, ctx);
  assert.equal(noBody.success, false, 'nothing to show: says so instead of switching');
  assert.match(noBody.error, /no avatar is chosen/i);
  assert.equal(applied.length, 0, 'and nothing was changed');

  const off = await executeTool('show_form', { form: 'humanoid' }, { humanoid: { enabled: false } }, ctx);
  assert.equal(off.success, false);
  assert.match(off.error, /switched off/i);

  const nonsense = await executeTool('show_form', { form: 'dragon' }, {}, ctx);
  assert.equal(nonsense.success, false);
  assert.match(nonsense.error, /unknown form/);

  const withoutWriter = await executeTool('show_form', { form: 'humanoid' }, {}, {});
  assert.equal(withoutWriter.success, false, 'never claims a body it could not switch');
});

test('show_form is offered to the model, and is not something it can reach wider with', () => {
  const { TOOLS } = require('../backend/tools');
  const tool = TOOLS.find((t) => t.function.name === 'show_form');
  assert.ok(tool, 'the model can be asked to go humanoid');
  assert.deepEqual(tool.function.parameters.properties.form.enum, ['humanoid', 'pet']);

  const { classify } = require('../backend/guard');
  // Showing the body changes what is painted, always, even in a turn that read a page.
  assert.equal(classify('show_form', { form: 'humanoid' }, {}, {}).level, 'auto');
  assert.equal(classify('show_form', { form: 'humanoid' }, {}, { tainted: true }).level, 'auto');
  // ...and the switch itself is cosmetic, so change_settings can flip it without a prompt.
  assert.equal(classify('change_settings', { changes: { 'humanoid.onDesktop': true } }, {}, {}).level, 'auto');
});
