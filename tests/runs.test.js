// Long-horizon tasks: what has to survive a turn, a restart and a pause.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-runs-'));
process.env.HELIX_DATA_DIR = dataDir;

const runs = require('../backend/runs');

const file = () => path.join(dataDir, 'runs.json');
const onDisk = () => JSON.parse(fs.readFileSync(file(), 'utf8'));

test('a new task is written down and listed with its goal', () => {
  const run = runs.createRun({ prompt: 'Tidy up my downloads folder', maxSteps: 8 });
  assert.match(run.id, /^run_/);
  assert.equal(run.status, 'running');
  assert.ok(fs.existsSync(file()), 'the task survives the process');
  const listed = runs.listRuns();
  assert.equal(listed[0].id, run.id);
  assert.equal(listed[0].prompt, 'Tidy up my downloads folder');
  assert.equal(listed[0].resumable, true);
  assert.equal(listed[0].plan, null);
});

test('steps, plans and messages accumulate against the task', () => {
  const run = runs.createRun({ prompt: 'Move every screenshot into one folder' });
  runs.addStep(run.id, { tool: 'execute_shell', ok: true });
  runs.addStep(run.id, { tool: 'manage_file', ok: false });
  runs.setPlan(run.id, { goal: 'One folder', steps: [{ step: 'Find them', status: 'done' }, { step: 'Move them', status: 'doing' }] });
  runs.updateRun(run.id, { messages: [{ role: 'user', content: 'go' }, { role: 'assistant', content: 'working' }], turns: 3 });

  const listed = runs.listRuns().find((t) => t.id === run.id);
  assert.equal(listed.steps, 2);
  assert.deepEqual(listed.tools, ['execute_shell', 'manage_file']);
  assert.equal(listed.plan.done, 1);
  assert.equal(listed.plan.total, 2);
  assert.equal(listed.turns, 3);
});

test('a paused task keeps the conversation so it can be continued', () => {
  const run = runs.createRun({ prompt: 'Reorganise the whole library' });
  const messages = [{ role: 'system', content: 'you are Helix' }, { role: 'user', content: 'Reorganise the whole library' }, { role: 'tool', name: 'execute_shell', content: '{"success":true}' }];
  runs.pauseRun(run.id, { note: 'ran out of steps', messages, turns: 8 });

  const summary = runs.listRuns().find((t) => t.id === run.id);
  assert.equal(summary.status, 'paused');
  assert.equal(summary.note, 'ran out of steps');
  assert.equal(summary.resumable, true);

  const resumed = runs.resumeRun(run.id);
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.messages.length, messages.length, 'the chain is what makes continuing mid-task possible');
  assert.equal(resumed.turns, 8);
  assert.equal(resumed.resumeCount, 1);
  assert.equal(resumed.note, '', 'the pause note is cleared when work starts again');
});

test('a finished task cannot be continued and drops its message chain', () => {
  const run = runs.createRun({ prompt: 'Tell me the disk usage' });
  runs.updateRun(run.id, { messages: [{ role: 'user', content: 'hi' }] });
  runs.finishRun(run.id, { status: 'done', text: 'Here it is.' });

  const done = runs.getRun(run.id);
  assert.equal(done.status, 'done');
  assert.equal(done.text, 'Here it is.');
  assert.deepEqual(done.messages, [], 'the chain is only needed while the task can still run');
  assert.equal(runs.listRuns().find((t) => t.id === run.id).resumable, false);
  assert.equal(runs.resumeRun(run.id), null);
  assert.equal(runs.resumeRun('run_does_not_exist'), null);
});

test('stopped and cancelled tasks are terminal too', () => {
  const a = runs.createRun({ prompt: 'a' });
  const b = runs.createRun({ prompt: 'b' });
  runs.finishRun(a.id, { status: 'stopped' });
  runs.cancelRun(b.id);
  assert.equal(runs.getRun(a.id).status, 'stopped');
  assert.equal(runs.getRun(b.id).status, 'cancelled');
  assert.equal(runs.listRuns().find((t) => t.id === b.id).note, 'Stopped by you.');
  assert.equal(runs.resumeRun(a.id), null);
  assert.equal(runs.resumeRun(b.id), null);
});

test('the list stays newest-first, bounded, and finished tasks can be cleared', () => {
  const before = runs.listRuns(100).length;
  const fresh = runs.createRun({ prompt: 'newest' });
  assert.equal(runs.listRuns()[0].id, fresh.id, 'newest first');

  runs.finishRun(fresh.id, { status: 'done', text: 'ok' });
  const cleared = runs.clearFinished();
  assert.ok(cleared >= 2, `removed the finished tasks (${cleared})`);
  assert.ok(runs.listRuns(100).every((t) => t.resumable), 'only unfinished work is left');
  assert.ok(runs.listRuns(100).length <= before);
  assert.equal(runs.getRun(fresh.id), null, 'a finished task is cleared from the list');

  assert.equal(runs.deleteRun(fresh.id), false, 'deleting something already gone is not an error');
  const doomed = runs.createRun({ prompt: 'delete me' });
  assert.equal(runs.deleteRun(doomed.id), true);
  assert.equal(runs.getRun(doomed.id), null);
});

test('writing never leaves a half-written task list behind', () => {
  assert.ok(fs.existsSync(file()), 'there is a task list to check');
  runs.createRun({ prompt: 'atomic write check' });
  assert.ok(!fs.existsSync(`${file()}.tmp`), 'the temp file is renamed, never left');
  assert.ok(Array.isArray(onDisk()));
});

test('a private task is not written to disk at all', () => {
  const before = onDisk().length;
  const id = null;   // what the agent passes when the session is private
  assert.equal(runs.addStep(id, { tool: 'execute_shell' }), null);
  assert.equal(runs.setPlan(id, { goal: 'x', steps: [] }), null);
  assert.equal(runs.updateRun(id, { note: 'x' }), null);
  assert.equal(runs.finishRun(id, { status: 'done' }), null);
  assert.equal(onDisk().length, before, 'a private session leaves nothing behind');
});

test('a summary never carries the raw message chain', () => {
  const run = runs.createRun({ prompt: 'summarise me' });
  runs.updateRun(run.id, { messages: [{ role: 'user', content: 'a secret the user typed' }] });
  const summary = runs.summarize(runs.getRun(run.id));
  assert.ok(!JSON.stringify(summary).includes('a secret the user typed'));
  assert.ok(!('messages' in summary));
});
