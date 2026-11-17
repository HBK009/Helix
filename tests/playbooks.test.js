// Playbooks are the user's own recipes: files Helix reads and follows. Nothing in
// them runs, so the tests are about the file rules and what the model is told.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-playbooks-'));
process.env.HELIX_PLAYBOOKS_DIR = dir;

const playbooks = require('../backend/playbooks');
const { executeTool } = require('../backend/tools');

const SAMPLE = `# Morning setup

Get the day started without asking twice.

1. Ask what matters most today.
2. Open the windows that work needs.
3. Read back reminders due before noon.
`;

test('a saved playbook is listed, described and readable', () => {
  const saved = playbooks.save('morning-setup', SAMPLE);
  assert.equal(saved.success, true);
  assert.equal(saved.file, 'morning-setup.md');

  const names = playbooks.list().map((e) => e.name);
  assert.deepEqual(names, ['morning-setup']);

  const d = playbooks.describe('morning-setup');
  assert.equal(d.title, 'Morning setup');
  assert.match(d.description, /Get the day started/);
  assert.equal(d.steps, 3);
  assert.ok(d.chars > SAMPLE.length - 5);
  assert.match(playbooks.text('morning-setup'), /Ask what matters most/);
});

test('names cannot point anywhere but the playbooks folder', () => {
  assert.equal(playbooks.save('../escape', SAMPLE).success, false);
  assert.equal(playbooks.save('Bad Name', SAMPLE).success, false);
  assert.equal(playbooks.save('ok-name', SAMPLE).success, true);
  assert.ok(fs.readdirSync(dir).every((f) => f === 'morning-setup.md' || f === 'ok-name.md'));
  assert.equal(playbooks.read('../../etc/passwd'), null);
  assert.equal(playbooks.describe('not-there'), null);
});

test('an empty or oversized playbook is refused rather than saved', () => {
  assert.equal(playbooks.save('too-short', 'hi').success, false);
  assert.equal(playbooks.save('too-long', 'x'.repeat(playbooks.MAX_TEXT + 1)).success, false);
  assert.equal(playbooks.save('not-text', 42).success, false);
});

test('the tool the model sees lists every playbook by name', () => {
  const defs = playbooks.toolDefs();
  assert.equal(defs.length, 1);
  assert.equal(defs[0].function.name, 'read_playbook');
  assert.match(defs[0].function.description, /morning-setup/);
  assert.match(defs[0].function.description, /ok-name/);
  assert.deepEqual(defs[0].function.parameters.required, ['name']);
});

test('reading a playbook hands back its text, and an unknown name says what exists', async () => {
  const found = await executeTool('read_playbook', { name: 'Morning-Setup' }, {}, {});
  assert.equal(found.success, true);
  assert.equal(found.name, 'morning-setup');
  assert.match(found.playbook, /Read back reminders/);

  const missing = await executeTool('read_playbook', { name: 'nope' }, {}, {});
  assert.equal(missing.success, false);
  assert.match(missing.error, /morning-setup/);
});

test('deleting a playbook removes the file', () => {
  const removed = playbooks.remove('ok-name');
  assert.equal(removed.success, true);
  assert.equal(playbooks.exists('ok-name'), false);
  assert.equal(playbooks.remove('ok-name').success, false);
});

test('with no playbooks there is no tool to offer', () => {
  for (const entry of playbooks.list()) playbooks.remove(entry.name);
  assert.deepEqual(playbooks.toolDefs(), []);
  assert.deepEqual(playbooks.names(), []);
});
