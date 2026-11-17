const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const { createAwareness, parseLine, redact, human, SENSOR_SCRIPT, AWAY_AFTER_SEC } = require('../backend/awareness');

// ── helpers ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-awareness-'));

// A stand-in for child_process.spawn: a child that can be driven by hand, so the
// whole sensor path is exercised without starting PowerShell.
function fakeSpawn() {
  const calls = [];
  const children = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 5000 + children.length;
    child.killed = false;
    child.kill = () => { child.killed = true; };
    calls.push({ cmd, args, opts });
    children.push(child);
    return child;
  };
  return { spawn, calls, children };
}

let clock = 1700000000000;
const now = () => clock;
const advance = (sec) => { clock += sec * 1000; };

const sample = (app, title, idleSec = 0) => ({ app, title, idleSec });

// ── parsing ──
test('parseLine reads a sensor line, including titles that contain the separator', () => {
  assert.deepEqual(parseLine('agent.js - helix - Visual Studio Code~Code~12.5'), { title: 'agent.js - helix - Visual Studio Code', app: 'Code', idleSec: 12.5 });
  assert.deepEqual(parseLine('a~b~c~Editor~0'), { title: 'a~b~c', app: 'Editor', idleSec: 0 });
  assert.deepEqual(parseLine('Just a title~App~3\r\n'), { title: 'Just a title', app: 'App', idleSec: 3 });
});

test('parseLine refuses anything that is not a sample', () => {
  for (const junk of ['', '   ', 'no separator here', 'title~app', 'title~app~notanumber', null, undefined]) {
    assert.equal(parseLine(junk), null, String(junk));
  }
});

test('parseLine keeps a missing process name as an empty app rather than inventing one', () => {
  assert.deepEqual(parseLine('Some window~~1'), { title: 'Some window', app: '', idleSec: 1 });
});

// ── redaction ──
test('redact strips credentials out of a title and caps its length', () => {
  const long = 'x'.repeat(400);
  assert.equal(redact(`Sign in - https://example.com/cb?code=SECRET123&state=ok`, 'msedge').title, 'Sign in - https://example.com/cb?code=…&state=ok');
  assert.equal(redact(`Page?access_token=aaa&q=1`, 'firefox').title, 'Page?access_token=…&q=1');
  assert.equal(redact(long, 'Code').title.length, 120);
});

test('redact hides titles and apps that name something secret', () => {
  assert.deepEqual(redact('helix - .env - Visual Studio Code', 'Code'), { app: 'Code', title: '' });
  assert.deepEqual(redact('config.json', 'notepad'), { app: 'notepad', title: '' });
  assert.deepEqual(redact('vault', '1Password'), { app: 'a private app', title: '' });
  assert.deepEqual(redact('My Bank - sign in', 'msedge'), { app: 'msedge', title: '' });
});

test('redact flattens whitespace and control characters instead of passing them on', () => {
  assert.deepEqual(redact('Inbox\u0000  \n \t  —  Gmail', 'chrome'), { app: 'chrome', title: 'Inbox — Gmail' });
});

test('human says how long in the smallest useful unit', () => {
  assert.deepEqual([human(0), human(45), human(90), human(3600), human(7800)], ['0s', '45s', '1m', '1h 0m', '2h 10m']);
});

// ── episodes, timeline, situation ──
test('observe builds one episode per window and extends it while it stays in front', () => {
  const a = createAwareness({ spawn: fakeSpawn().spawn, now, timelineMinutes: 60 });
  a.start();
  a.observe(sample('Code', 'agent.js'));
  advance(30);
  a.observe(sample('Code', 'agent.js'));
  assert.equal(a.timeline(60).length, 1);
  assert.equal(a.timeline(60)[0].seconds, 30);
  advance(10);
  a.observe(sample('firefox', 'docs'));
  assert.equal(a.timeline(60).length, 2);
  assert.equal(a.situation().app, 'firefox');
  assert.equal(a.situation().focusSeconds, 0);
  a.stop();
});

test('focus time counts the current episode, and appSeconds spans consecutive visits to the same app', () => {
  const a = createAwareness({ spawn: fakeSpawn().spawn, now });
  a.start();
  a.observe(sample('Code', 'one.js'));
  advance(20);
  a.observe(sample('Code', 'two.js'));
  advance(20);
  a.observe(sample('Code', 'two.js'));
  const s = a.situation();
  assert.equal(s.focusSeconds, 20, 'the current window has been in front for 20s');
  assert.equal(s.appSeconds, 40, 'the editor has been in front for 40s');
  a.stop();
});

test('a long idle stretch marks the user as away, and the lock screen always does', () => {
  const a = createAwareness({ spawn: fakeSpawn().spawn, now });
  a.start();
  a.observe(sample('Code', 'agent.js', 10));
  assert.equal(a.situation().away, false);
  a.observe(sample('Code', 'agent.js', AWAY_AFTER_SEC + 1));
  assert.equal(a.situation().away, true);
  a.observe(sample('LockApp', 'Windows', 0));
  assert.equal(a.situation().away, true);
  a.stop();
});

test('consecutive visits to the same window merge in the timeline, and old ones fall out', () => {
  const a = createAwareness({ spawn: fakeSpawn().spawn, now, timelineMinutes: 10 });
  a.start();
  a.observe(sample('Code', 'a.js'));
  advance(5);
  a.observe(sample('chrome', 'docs'));
  advance(5);
  a.observe(sample('Code', 'a.js'), clock += 0);   // same window again, not adjacent
  advance(5);
  a.observe(sample('Code', 'a.js'));
  const tl = a.timeline(10);
  assert.equal(tl.length, 3);
  assert.deepEqual(tl.map((e) => e.app), ['Code', 'chrome', 'Code']);
  // Everything older than the window is gone, but the episode in progress stays.
  advance(700);
  a.observe(sample('Code', 'a.js'));
  assert.equal(a.timeline(10).length, 1);
  a.stop();
});

test('a sample with no app is counted as a miss and never becomes an episode', () => {
  const a = createAwareness({ spawn: fakeSpawn().spawn, now });
  a.start();
  assert.equal(a.observe(sample('', 'Some window', 1)), false);
  assert.equal(a.observe(null), false);
  assert.equal(a.timeline(60).length, 0);
  assert.equal(a.status().misses, 2);
  a.stop();
});

// ── the sensor process ──
test('start runs one long-lived sensor with a hidden window and streams its lines in', () => {
  const fake = fakeSpawn();
  const a = createAwareness({ spawn: fake.spawn, now, intervalMs: 3000 });
  assert.equal(a.running, false);
  a.start();
  assert.equal(a.running, true);
  assert.equal(fake.calls.length, 1, 'exactly one process, not one per poll');
  assert.equal(fake.calls[0].cmd, 'powershell');
  assert.equal(fake.calls[0].opts.windowsHide, true, 'no console window may flash on screen');
  assert.ok(fake.calls[0].args.join(' ').includes('3000'), 'the tick comes from the interval');
  assert.ok(!fake.calls[0].args.join(' ').includes('__INTERVAL__'), 'the placeholder is replaced');

  // Lines arrive split across chunks, which is what a pipe does.
  fake.children[0].stdout.emit('data', 'agent.js - VS Code~Code~2\nfire');
  fake.children[0].stdout.emit('data', 'fox - docs~firefox~3\n');
  assert.equal(a.timeline(60).length, 2);
  assert.deepEqual(a.timeline(60).map((e) => e.app), ['Code', 'firefox']);
  assert.equal(a.status().ticks, 2);
  a.stop();
});

test('a sensor that dies is restarted, and stop really stops it', async () => {
  const fake = fakeSpawn();
  const a = createAwareness({ spawn: fake.spawn, now, restartBaseMs: 5 });
  a.start();
  assert.equal(fake.calls.length, 1);
  fake.children[0].emit('exit', 1);
  assert.match(String(a.status().lastError), /exit 1/, 'the reason is reported');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(fake.calls.length, 2, 'the sensor came back on its own');

  a.stop();
  assert.equal(a.running, false);
  assert.equal(fake.children[1].killed, true, 'the child is killed, not left running');
  fake.children[1].emit('exit', 1);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(fake.calls.length, 2, 'no restart after an intentional stop');
});

test('start is idempotent and the script is the real user32 sensor', () => {
  const fake = fakeSpawn();
  const a = createAwareness({ spawn: fake.spawn, now });
  a.start();
  a.start();
  assert.equal(fake.calls.length, 1);
  for (const fn of ['GetForegroundWindow', 'GetWindowText', 'GetWindowThreadProcessId', 'GetLastInputInfo']) {
    assert.ok(SENSOR_SCRIPT.includes(fn), fn);
  }
  a.stop();
});

// ── nothing reaches the disk unless asked ──
test('nothing is written to disk without a persistPath', () => {
  const before = fs.readdirSync(tmp);
  const a = createAwareness({ spawn: fakeSpawn().spawn, now });
  a.start();
  a.observe(sample('Code', 'secret-project.js'));
  advance(60);
  a.observe(sample('chrome', 'news'));
  advance(60);
  a.observe(sample('Code', 'secret-project.js'));
  a.stop();
  assert.deepEqual(fs.readdirSync(tmp), before);
});

test('with a persistPath only settled visits of a redacted title are recorded', () => {
  const file = path.join(tmp, 'awareness.log');
  const a = createAwareness({ spawn: fakeSpawn().spawn, now, persistPath: file });
  a.start();
  a.observe(sample('Code', 'agent.js'));
  advance(1);                                  // a flash: too short to record
  a.observe(sample('chrome', 'github'));
  advance(30);
  a.observe(sample('Code', 'helix - .env - VS Code'));   // redacted to nothing
  advance(30);
  a.observe(sample('firefox', 'docs'));
  a.stop();
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2, 'the 1s flash is dropped and nothing is written at stop');
  // A visit is written when the user switches away from it, so oldest first.
  assert.deepEqual(lines.map((l) => l.app), ['chrome', 'Code']);
  assert.deepEqual(lines.map((l) => l.seconds), [30, 30]);
  assert.ok(!JSON.stringify(lines).includes('.env'), 'a redacted title never reaches the disk');
  fs.rmSync(file, { force: true });
});

// ── the prompt block ──
test('promptBlock says nothing until there is something to say', () => {
  const a = createAwareness({ spawn: fakeSpawn().spawn, now });
  assert.equal(a.promptBlock(), '');
  a.start();
  assert.equal(a.promptBlock(), '');
  a.stop();
  assert.equal(a.promptBlock(), '');
});

test('promptBlock describes the active window, how long, and what came before', () => {
  const a = createAwareness({ spawn: fakeSpawn().spawn, now });
  a.start();
  a.observe(sample('firefox', 'docs'));
  advance(120);
  a.observe(sample('Code', 'agent.js'));
  advance(600);
  a.observe(sample('Code', 'agent.js'));
  const block = a.promptBlock();
  assert.match(block, /In front right now: Code — agent\.js \(for 10m\)/);
  assert.match(block, /firefox — docs for 2m/);
  assert.doesNotMatch(block, /away/, 'the user is at the keyboard');
  a.stop();
});

test('promptBlock reports being away, and says nothing at all when awareness is off', () => {
  const fake = fakeSpawn();
  const a = createAwareness({ spawn: fake.spawn, now });
  a.start();
  a.observe(sample('Code', 'agent.js', AWAY_AFTER_SEC + 60));
  assert.match(a.promptBlock(), /probably away/);
  a.stop();
  assert.equal(a.promptBlock(), '', 'a stopped sensor contributes no context');
  assert.equal(a.situation(), null);
});
