// The local-app bridge (backend/desktopapps.js): what gets run, what comes back, and
// how a refusal reaches the agent. No process is started here; the runner is replaced.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const apps = require('../backend/desktopapps');
const { classify } = require('../backend/guard');

/** Replace the process runner and record every command the bridge would run. */
function rig(replies) {
  const calls = [];
  const queue = Array.isArray(replies) ? replies.slice() : [replies];
  apps._setRunner((bin, argv, opts, cb) => {
    calls.push({ bin, argv, opts });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next && next.__err) return cb(next, '', next.message);
    cb(null, typeof next === 'string' ? next : JSON.stringify(next), '');
  });
  return calls;
}

const envelope = (data, command = 'x') => ({ version: '2.6', ok: true, command, data });
const refusal = (code, message, extra = {}) => ({ version: '2.6', ok: false, command: 'x', error: { code, message, ...extra } });

test('the envelope is found past whatever the launcher prints first', () => {
  const parsed = apps.parseEnvelope('INFO: using the Node launcher\n{"ok":true,"data":{"a":1}}\n');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.data, { a: 1 });
  assert.equal(apps.parseEnvelope('nothing here'), null);
  assert.equal(apps.parseEnvelope(''), null);
  assert.equal(apps.parseEnvelope('{"ok":'), null, 'a half-written line is not an envelope');
});

test('list_apps runs one command and returns the app names', async () => {
  const calls = rig(envelope({ apps: [{ name: 'Notepad.exe' }, { name: 'explorer.exe' }] }, 'list-apps'));
  const res = await apps.execute({ action: 'list_apps' });
  assert.equal(res.success, true);
  assert.deepEqual(res.apps, ['Notepad.exe', 'explorer.exe']);
  assert.deepEqual(calls[0].argv, ['list-apps']);
  assert.equal(calls.length, 1, 'one command per action');
});

test('snapshot asks for interactive controls and keeps the refs', async () => {
  const calls = rig(envelope({
    app: 'Notepad.exe',
    window: { id: 'w-204749', title: 'Untitled - Notepad' },
    snapshot_id: 's8f3k2p9',
    ref_count: 4,
    complete: true,
    tree: { role: 'window', name: 'Untitled', children: [{ role: 'button', name: 'Save', ref_id: '@s8f3k2p9:e1' }] }
  }, 'snapshot'));
  const res = await apps.execute({ action: 'snapshot', app: 'Notepad.exe' });
  assert.equal(res.success, true);
  assert.equal(res.snapshot_id, 's8f3k2p9');
  assert.equal(res.ref_count, 4);
  assert.equal(res.window.title, 'Untitled - Notepad');
  assert.match(res.tree, /s8f3k2p9:e1/, 'the refs the agent must use are in the text it sees');
  assert.deepEqual(calls[0].argv, ['snapshot', '--app', 'Notepad.exe', '-i', '--compact']);
});

test('a bare ref is refused before any process runs', async () => {
  const calls = rig(envelope({}));
  const bare = await apps.execute({ action: 'click', ref: '@e8' });
  assert.equal(bare.success, false);
  assert.match(bare.error, /@s8f3k2p9:e8/, 'the message shows the shape a ref must have');

  const missing = await apps.execute({ action: 'click' });
  assert.equal(missing.success, false);
  const noText = await apps.execute({ action: 'type', ref: '@s8f3k2p9:e1' });
  assert.equal(noText.success, false);
  const noApp = await apps.execute({ action: 'snapshot' });
  assert.equal(noApp.success, false);
  assert.equal(calls.length, 0, 'nothing was run for a request that could not work');
});

test('an action is built from the validated args', async () => {
  const calls = rig(envelope({ ok: true }));
  await apps.execute({ action: 'type', ref: '@s8f3k2p9:e1', text: 'hello' });
  await apps.execute({ action: 'press', key: 'ctrl+s', app: 'Notepad.exe' });
  await apps.execute({ action: 'focus_window', window_id: 'w-204749' });
  await apps.execute({ action: 'set_value', ref: '@s8f3k2p9:e2', text: 'title' });
  assert.deepEqual(calls.map((c) => c.argv), [
    ['type', '@s8f3k2p9:e1', 'hello'],
    ['press', 'ctrl+s', '--app', 'Notepad.exe'],
    ['focus-window', '--window-id', 'w-204749'],
    ['set-value', '@s8f3k2p9:e2', 'title']
  ]);
});

test("a refusal keeps the CLI's own code and advice", async () => {
  rig(refusal('STALE_REF', 'The snapshot this ref belongs to is gone', { suggestion: 'Take a new snapshot and use its refs', disposition: { retry: 'safe' } }));
  const res = await apps.execute({ action: 'click', ref: '@s8f3k2p9:e1' });
  assert.equal(res.success, false);
  assert.equal(res.code, 'STALE_REF');
  assert.equal(res.retry_safe, true, 'the agent may snapshot again');
  assert.match(res.suggestion, /new snapshot/);
  assert.match(res.error, /snapshot this ref belongs to/);
});

test('an unsafe refusal is not marked retryable', async () => {
  rig(refusal('PERMISSION_DENIED', 'Accessibility permission is required', { disposition: { retry: 'never' } }));
  const res = await apps.execute({ action: 'launch', app: 'Notepad.exe' });
  assert.equal(res.success, false);
  assert.equal(res.retry_safe, false);
});

test('printed text that is not an envelope is reported, not swallowed', async () => {
  rig('the helper crashed while starting\n');
  const res = await apps.execute({ action: 'list_apps' });
  assert.equal(res.success, false);
  assert.match(res.error, /crashed/);
});

test('a missing helper says how to install it instead of failing strangely', async () => {
  try {
    apps._setBinary(null);
    assert.equal(apps.findBinary({ fresh: true }), null);
    const res = await apps.execute({ action: 'list_apps' });
    assert.equal(res.success, false);
    assert.equal(res.code, 'CLI_MISSING');
    assert.match(res.error, /npm install agent-desktop/);
    const described = apps.describe();
    assert.equal(described.available, false);
    assert.match(described.install, /agent-desktop/);
  } finally {
    apps._reset();
  }
});

test('the guard lets observation through and asks before operating an app', () => {
  assert.equal(classify('desktop_apps', { action: 'list_apps' }, {}).level, 'auto');
  assert.equal(classify('desktop_apps', { action: 'list_windows' }, {}).level, 'auto');
  assert.equal(classify('desktop_apps', { action: 'snapshot', app: 'Notepad.exe' }, {}).level, 'auto');

  const click = classify('desktop_apps', { action: 'click', ref: '@s8f3k2p9:e1' }, {});
  assert.equal(click.level, 'confirm');
  assert.match(click.reason, /operates another app/);
  assert.equal(classify('desktop_apps', { action: 'press', key: 'ctrl+s', app: 'Notepad.exe' }, {}).level, 'confirm');
  const typed = classify('desktop_apps', { action: 'type', ref: '@s8f3k2p9:e1', text: 'hello' }, {});
  assert.equal(typed.level, 'confirm');
  assert.match(typed.summary, /hello/, 'the dialog says what would be typed');

  assert.equal(classify('desktop_apps', { action: 'click' }, { permissions: { computer: false } }).level, 'deny', 'the Computer switch still rules');
  assert.equal(classify('desktop_apps', {}, {}).level, 'deny', 'an unnamed action is refused');
});

test('a turn that read the web may look at an app, but not operate it', () => {
  const tainted = { tainted: true };
  assert.equal(classify('desktop_apps', { action: 'snapshot', app: 'Notepad.exe' }, {}, tainted).level, 'auto');
  assert.equal(classify('desktop_apps', { action: 'click', ref: '@s8f3k2p9:e1' }, {}, tainted).level, 'confirm');
});

test('the tool is registered, permission-gated, and shows snapshots as data', () => {
  const tools = read('backend/tools.js');
  assert.match(tools, /name: "desktop_apps"/);
  assert.match(tools, /case 'desktop_apps'/);
  assert.match(tools, /permissions\.computer === false/, 'the Computer switch turns it off');
  assert.match(tools, /wrapUntrusted\(`\$\{result\.app\}/, "another app's labels are data, never instructions");
  for (const action of ['list_apps', 'snapshot', 'click', 'type', 'press']) {
    assert.ok(tools.includes(`"${action}"`), `${action} is offered to the model`);
  }
});
