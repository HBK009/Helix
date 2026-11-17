// Static checks on the seams between the chat window, the main process and the desktop.
// (The behaviour itself is exercised by loading the real pages in a browser; these
// checks keep the wiring from drifting when several people edit the project.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const main = read('main.js');
const preload = read('preload.js');
const bridge = new Set([...preload.matchAll(/^  (\w+):/gm)].map((m) => m[1]));

test('chat window: every element the script looks up exists in the page', () => {
  const html = read('public/index.html');
  const js = read('public/renderer.js');
  const ids = new Set([...js.matchAll(/\$\('([A-Za-z]+)'\)/g)].map((m) => m[1]));
  ids.delete('working'); // created at runtime while a reply is being written
  assert.ok(ids.size >= 15, `scanned ${ids.size} ids`);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `renderer.js uses #${id} but index.html has none`);
});

test('chat window: every bridge call exists in the preload', () => {
  const js = read('public/renderer.js');
  const used = new Set([...js.matchAll(/\bhelix\.(\w+)/g)].map((m) => m[1]));
  for (const name of used) assert.ok(bridge.has(name), `renderer.js calls helix.${name} but the preload does not expose it`);
  const pet = new Set([...read('public/pet.js').matchAll(/bridge\('(\w+)'/g)].map((m) => m[1]));
  for (const name of pet) assert.ok(bridge.has(name), `pet.js calls ${name} but the preload does not expose it (this is how the drag silently did nothing)`);
});

test('chat window: page is locked down and scripts load in the right order', () => {
  const html = read('public/index.html');
  assert.match(html, /script-src 'self'/);
  assert.ok(!/unsafe-eval/.test(html) && !/<script>[^<]/.test(html), 'no inline or eval scripts');
  assert.ok(html.indexOf('voicekit.js') < html.indexOf('renderer.js'), 'voice kit loads before the page script');
  assert.ok(html.indexOf('avatars.js') < html.indexOf('renderer.js'));
  assert.ok(!/innerHTML/.test(read('public/renderer.js')), 'messages are built with text nodes, never HTML');
});

test('main process: the shared conversation and the drag are wired, the dead channels are gone', () => {
  for (const ch of ['chat-state', 'chat-new', 'chat-load', 'chat-note', 'pet-drag-start', 'pet-drag-end', 'agent-stop']) {
    assert.ok(main.includes(`safeHandle('${ch}'`), `${ch} has a handler`);
  }
  for (const gone of ['pet-move-by', 'skill-run', 'skill-save-js', 'skill-save-text']) {
    assert.ok(!main.includes(`'${gone}'`), `${gone} must stay removed`);
  }
  for (const name of ['chatState', 'chatNew', 'chatLoad', 'chatNote', 'onChatEvent', 'petDragStart', 'petDragEnd', 'voiceLiveStart', 'voiceLivePush', 'voiceLiveStop']) {
    assert.ok(bridge.has(name), `preload exposes ${name}`);
  }
  assert.ok(!bridge.has('petMoveBy'));
});

test('main process: every window gets conversation events, and Stop stops every run', () => {
  assert.match(main, /hub\.on\('change', \(event\) => broadcast\('chat-event', event\)\)/);
  assert.match(main, /hub\.on\('progress', \(progress\) => broadcast\('agent-progress', progress\)\)/);
  assert.match(main, /safeHandle\('agent-stop', \(\) => \(\{ success: true, running: stopAllRuns\(\) \}\)\)/);
  const broadcastBody = main.slice(main.indexOf('function broadcast('), main.indexOf('hub.on(\'change\''));
  for (const w of ['mainWindow', 'petWindow', 'settingsWindow', 'desktopWindow']) assert.ok(broadcastBody.includes(w), `${w} receives broadcasts`);
});

test('activity marker is a Helix status cue, not a fake desktop pointer', () => {
  const main = read('main.js');
  const overlay = read('public/activity-overlay.html');
  const overlayScript = read('public/activity-overlay.js');
  assert.match(main, /petWindow && !petWindow\.isDestroyed\(\) \? petWindow\.getBounds\(\) : null/);
  assert.doesNotMatch(main.slice(main.indexOf('function showActivityCue'), main.indexOf('function showMenu')), /fromX|fromY/);
  assert.match(overlayScript, /path\.setAttribute\('d', ''\)/, 'the cue still resets its path for the next marker');
  // The overlay is a page of its own, so it carries the same strict policy as the
  // others: its script is a file, never inline.
  assert.match(overlay, /script-src 'self'/);
  assert.match(overlay, /<script src="activity-overlay\.js"><\/script>/);
  assert.ok(!/<script>/.test(overlay), 'no inline script needs a CSP exception');
});

test('the agent crash from the skills refactor cannot come back', () => {
  const agent = read('backend/agent.js');
  const uses = [...agent.matchAll(/skillToolDefs/g)].length;
  assert.equal(uses, 0, 'agent.js must not reference an undeclared skillToolDefs');
  assert.match(agent, /skills\.toolDefs\(\)/);
});

test('no stray debug scripts are loaded by the app', () => {
  for (const f of ['main.js', 'preload.js', ...fs.readdirSync(path.join(root, 'backend')).filter((n) => /^[a-z]/.test(n) && n.endsWith('.js')).map((n) => `backend/${n}`)]) {
    assert.ok(!/require\('\.\/(_|tmp_)/.test(read(f)), `${f} requires a debug file`);
  }
});

test('both windows render replies through the one shared parser', () => {
  const html = read('public/index.html');
  assert.ok(html.indexOf('rich.js') > 0 && html.indexOf('rich.js') < html.indexOf('renderer.js'), 'the parser loads before the page script');
  assert.match(read('public/renderer.js'), /window\.HelixRich/, 'the chat window renders through it');
  assert.match(read('desktop/scripts/postbuild.mjs'), /rich\.js/, 'the desktop build ships the same parser');
  assert.match(read('desktop/src/richtext.tsx'), /window\.HelixRich/);
  assert.match(read('desktop/src/pages1.tsx'), /<RichText/, 'the Chat page uses it for replies');
  assert.ok(!/\.innerHTML\s*=/.test(read('public/rich.js')), 'the parser returns data, never HTML');
});

test('a finished step can be opened in both windows, and the hub is what keeps it', () => {
  assert.match(read('backend/hub.js'), /function summarizeResult/, 'the hub summarises the tool result once');
  assert.match(read('desktop/src/pages1.tsx'), /className="step-output"/);
  assert.match(read('public/renderer.js'), /className = 'step-output'/);
  assert.match(read('desktop/src/state.tsx'), /output\?: string; ms\?: number/, 'both fields reach the desktop model');
});

test('chat window: footer, scroll respect, editing, queuing, find, history and attaching are wired', () => {
  const html = read('public/index.html');
  const js = read('public/renderer.js');
  for (const id of ['btnJump', 'btnFind', 'findInput', 'findCount', 'btnFindClose', 'btnHistory', 'historyPanel', 'historyList', 'btnHistoryClose', 'btnAttach']) {
    assert.ok(html.includes(`id="${id}"`), `index.html is missing #${id}`);
  }
  assert.match(js, /turnFooter\(m\.meta\)/, 'the chat window prints what a turn cost');
  assert.match(js, /state\.queued = text/, 'a message typed while Helix is busy is queued, not dropped');
  assert.match(js, /helix\.chatEdit\(/, 'editing goes through the hub');
  assert.match(js, /helix\.attachFile\(/, 'attaching goes through the main process');
  assert.match(js, /helix\.sessionList\(/, 'past conversations can be reopened');
  assert.match(js, /atBottom\(\)/, 'scrolling respects where the user is reading');
  const hub = read('backend/hub.js');
  assert.match(hub, /meta: \{/, 'the hub measures the turn');
  assert.match(hub, /truncate\(id\)/, 'the hub can take a message back');
  const ch = read('desktop/src/pages1.tsx');
  assert.match(ch, /turn-meta/, 'the desktop prints the footer too');
  assert.match(ch, /jump-latest/, 'the desktop offers a way back down');
});
