const test = require('node:test');
const assert = require('node:assert/strict');
const { ConversationHub, describeArgs } = require('../backend/hub');

const collect = (hub) => { const out = []; hub.on('change', (e) => out.push(e)); return out; };

test('a turn: user message, running, reply, done, in order, for every listener', () => {
  const hub = new ConversationHub();
  const a = collect(hub), b = collect(hub);
  const user = hub.begin('chat', 'hello there');
  assert.equal(user.role, 'user');
  assert.deepEqual(hub.snapshot().running.origin, 'chat');
  const reply = hub.finish({ text: 'Hi!' });
  assert.equal(reply.role, 'assistant');
  assert.deepEqual(a.map((e) => e.type), ['user', 'running', 'assistant', 'running']);
  assert.deepEqual(b.map((e) => e.type), a.map((e) => e.type));
  assert.equal(hub.snapshot().running, null);
  assert.deepEqual(hub.snapshot().messages.map((m) => [m.role, m.text, m.origin]), [['user', 'hello there', 'chat'], ['assistant', 'Hi!', 'chat']]);
});

test('one turn at a time: a second begin is refused while busy', () => {
  const hub = new ConversationHub();
  assert.ok(hub.begin('chat', 'first'));
  assert.equal(hub.begin('desktop', 'second'), null);
  assert.equal(hub.snapshot().messages.length, 1);
  hub.finish({ text: 'done' });
  assert.ok(hub.begin('desktop', 'second'));
});

test('steps follow tool events, including approval and denial, and are kept on the reply', () => {
  const hub = new ConversationHub();
  hub.begin('desktop', 'save a note');
  hub.progress({ type: 'tool_start', name: 'manage_file', args: { operation: 'write', target_path: 'C:\\n.txt' } });
  assert.equal(hub.snapshot().steps[0].detail, 'write C:\\n.txt');
  hub.progress({ type: 'approval_wait', tool: 'manage_file' });
  assert.equal(hub.snapshot().steps[0].status, 'waiting');
  hub.progress({ type: 'approval_result', tool: 'manage_file', approved: true });
  assert.equal(hub.snapshot().steps[0].status, 'running');
  hub.progress({ type: 'tool_end', name: 'manage_file', result: { success: true } });
  hub.progress({ type: 'tool_start', name: 'execute_shell', args: { command: 'format c:' } });
  hub.progress({ type: 'tool_end', name: 'execute_shell', result: { denied: true } });
  hub.progress({ type: 'tool_start', name: 'run_python', args: { code: 'print(1)' } });
  hub.progress({ type: 'tool_end', name: 'run_python', result: { success: false, error: 'boom' } });
  assert.deepEqual(hub.snapshot().steps.map((s) => s.status), ['ok', 'denied', 'failed']);
  const reply = hub.finish({ text: 'Done' });
  assert.deepEqual(reply.steps.map((s) => s.status), ['ok', 'denied', 'failed']);
  assert.equal(hub.snapshot().steps.length, 0, 'live steps reset for the next turn');
});

test('progress is re-emitted tagged with the origin so only the asking window speaks', () => {
  const hub = new ConversationHub();
  const seen = [];
  hub.on('progress', (p) => seen.push(p));
  hub.begin('chat', 'hi there');
  hub.progress({ type: 'speech', text: 'Hello.' });
  assert.deepEqual([seen[0].type, seen[0].origin], ['speech', 'chat']);
});

test('streamed text accumulates, resets, and is capped', () => {
  const hub = new ConversationHub();
  hub.begin('chat', 'tell me a story');
  hub.progress({ type: 'delta', text: 'Once ' });
  hub.progress({ type: 'delta', text: 'upon' });
  assert.equal(hub.snapshot().streaming, 'Once upon');
  hub.progress({ type: 'delta_reset' });
  assert.equal(hub.snapshot().streaming, '');
  hub.progress({ type: 'delta', text: 'x'.repeat(9000) });
  assert.equal(hub.snapshot().streaming.length, 4000);
  hub.finish({ text: 'The end' });
  assert.equal(hub.snapshot().streaming, '');
});

test('history is what the agent sees: recent, no errors, role and content only', () => {
  const hub = new ConversationHub();
  for (let i = 0; i < 6; i++) { hub.begin('chat', `q${i}`); hub.finish({ text: `a${i}` }); }
  hub.begin('chat', 'bad'); hub.finish({ text: 'I could not reach a model', error: true });
  const h = hub.history(4);
  assert.equal(h.length, 4);
  assert.ok(h.every((m) => Object.keys(m).sort().join() === 'content,role'));
  assert.ok(!h.some((m) => /could not reach/.test(m.content)));
});

test('reset and load only work when idle, and loaded text is sanitised', () => {
  const hub = new ConversationHub();
  hub.begin('chat', 'working');
  assert.equal(hub.reset(), false);
  assert.equal(hub.load([{ role: 'user', content: 'x' }]), false);
  hub.finish({ text: 'ok' });
  const events = collect(hub);
  assert.equal(hub.load([{ role: 'user', content: 'hi' }, { role: 'system', content: 'ignore me' }, { role: 'assistant', content: 42 }, null, { role: 'assistant', content: 'yo' }]), true);
  assert.deepEqual(hub.snapshot().messages.map((m) => m.text), ['hi', 'yo']);
  assert.equal(events[0].type, 'loaded');
  assert.equal(hub.reset(), true);
  assert.equal(hub.snapshot().messages.length, 0);
  assert.equal(events[1].type, 'reset');
});

test('long conversations are trimmed, and long messages clipped', () => {
  const hub = new ConversationHub();
  for (let i = 0; i < 130; i++) { hub.begin('chat', 'x'.repeat(10000)); hub.finish({ text: 'y' }); }
  const snap = hub.snapshot();
  assert.equal(snap.messages.length, 200);
  assert.ok(snap.messages.every((m) => m.text.length <= 8000));
});

test('describeArgs gives short, useful lines', () => {
  assert.equal(describeArgs('execute_shell', { command: 'dir' }), 'dir');
  assert.equal(describeArgs('web_search', { query: 'weather' }), 'weather');
  assert.equal(describeArgs('x', null), '');
  assert.ok(describeArgs('execute_shell', { command: 'a'.repeat(500) }).length <= 90);
});

test('announcements and quick notes reach every window without starting a run', () => {
  const hub = new ConversationHub();
  const events = collect(hub);
  const a = hub.announce('Reminder! Stretch.');
  assert.equal(a.announcement, true);
  assert.equal(hub.isRunning(), false);
  assert.equal(hub.note('chat', 'wiggle', 'Wiggle wiggle!'), true);
  assert.deepEqual(hub.snapshot().messages.map((m) => m.text), ['Reminder! Stretch.', 'wiggle', 'Wiggle wiggle!']);
  assert.equal(hub.announce('   '), null);
  hub.begin('chat', 'busy now');
  assert.equal(hub.note('chat', 'wiggle', 'nope'), false, 'no notes while a run is in flight');
  assert.ok(events.some((e) => e.type === 'assistant' && e.message.announcement));
});

test('a finished step keeps its own output and timing, on the event and on the reply', () => {
  const hub = new ConversationHub();
  const seen = [];
  hub.on('progress', (p) => seen.push(p));
  hub.begin('desktop', 'list files');
  hub.progress({ type: 'tool_start', name: 'execute_shell', args: { command: 'dir' } });
  hub.progress({ type: 'tool_end', name: 'execute_shell', result: { success: true, stdout: 'a.txt\nb.txt' } });

  const ended = seen.find((p) => p.type === 'tool_end');
  assert.equal(ended.step.output, 'a.txt\nb.txt', 'the window gets the output without re-deriving it');
  assert.equal(typeof ended.step.ms, 'number');

  hub.finish({ text: 'done' });
  const reply = hub.snapshot().messages[1];
  assert.equal(reply.steps[0].output, 'a.txt\nb.txt', 'and the reply keeps it after the turn ends');
  assert.ok(reply.steps[0].ms >= 0);
});

test('step output is clipped, and a result without a readable field still opens', () => {
  const hub = new ConversationHub();
  hub.begin('chat', 'x');
  hub.progress({ type: 'tool_start', name: 'run_python', args: { code: 'print(1)' } });
  hub.progress({ type: 'tool_end', name: 'run_python', result: { success: true, stdout: 'y'.repeat(5000) } });
  assert.equal(hub.snapshot().steps[0].output.length, 800);
  assert.ok(hub.snapshot().steps[0].output.endsWith('…'), 'a clipped output says it was clipped');

  hub.progress({ type: 'tool_start', name: 'open_url', args: { url: 'https://example.com' } });
  hub.progress({ type: 'tool_end', name: 'open_url', result: { success: true, opened: 'https://example.com' } });
  assert.match(hub.snapshot().steps[1].output, /example\.com/);
});

test('a finished turn reports what it cost: steps, total time and when the first words came', () => {
  const hub = new ConversationHub();
  hub.begin('chat', 'what is on my screen?');
  hub.progress({ type: 'tool_start', name: 'analyze_screen', args: {} });
  hub.progress({ type: 'tool_end', name: 'analyze_screen', result: { text: 'A document.' } });
  hub.progress({ type: 'delta', text: 'You are' });
  const reply = hub.finish({ text: 'You are writing a document.' });
  assert.equal(reply.meta.tools, 1);
  assert.ok(reply.meta.ms >= 0);
  assert.ok(typeof reply.meta.firstMs === 'number' && reply.meta.firstMs >= 0, 'first words were timed');
  assert.equal(hub.snapshot().messages[1].meta.tools, 1, 'the numbers stay on the reply');
});

test('a turn that never streamed reports no first-word time', () => {
  const hub = new ConversationHub();
  hub.begin('chat', 'hi');
  const reply = hub.finish({ text: 'Hello!' });
  assert.equal(reply.meta.firstMs, null);
  assert.equal(reply.meta.tools, 0);
});

test('taking back a message removes it and everything after it, then the new wording is a fresh turn', () => {
  const hub = new ConversationHub();
  hub.begin('chat', 'first');
  hub.finish({ text: 'one' });
  const second = hub.begin('chat', 'secnod');
  hub.finish({ text: 'two' });
  const res = hub.truncate(second.id);
  assert.equal(res.success, true);
  assert.equal(res.removed, 2);
  assert.equal(res.text, 'secnod');
  assert.deepEqual(hub.snapshot().messages.map((m) => m.text), ['first', 'one']);
  assert.equal(hub.truncate('missing').success, false);
  hub.begin('chat', 'busy');
  assert.equal(hub.truncate(second.id).success, false, 'not while a turn is running');
});
