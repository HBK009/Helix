// End-to-end check of the agent loop with a scripted fake LLM (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('https');
const { EventEmitter } = require('events');

process.env.MISTRAL_API_KEY = 'test-key';
// Keep test conversations, memory and logs out of the real data folder.
process.env.HELIX_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'helix-agent-guard-'));

function installFakeLLM(script) {
  const seen = [];
  https.request = (opts, cb) => {
    const req = new EventEmitter();
    let body = '';
    req.write = (c) => { body += c; };
    req.end = () => {
      seen.push(JSON.parse(body));
      const next = script.shift();
      const res = new EventEmitter();
      res.statusCode = 200;
      cb(res);
      res.emit('data', JSON.stringify({ choices: [{ message: next }] }));
      res.emit('end');
    };
    req.destroy = () => {};
    return req;
  };
  return seen;
}

const toolCall = (name, args, id = 'c1') => ({
  role: 'assistant', content: null,
  tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]
});

test('agent: desktop pet movement is not exposed as an autonomous tool', () => {
  const { AGENT_TOOLS } = require('../backend/agent');
  assert.ok(!AGENT_TOOLS.some((tool) => tool.function.name === 'hover_and_move'));
});

test('agent: a successful plan alone cannot make an action task complete', async () => {
  installFakeLLM([
    toolCall('update_plan', { goal: 'Create a report', steps: [{ step: 'Draft the report', status: 'doing' }] }),
    { role: 'assistant', content: 'The report is complete.' }
  ]);
  const { runAgent } = require('../backend/agent');
  const res = await runAgent('Create a report', [], {}, () => {});
  assert.equal(res.verified, false);
  assert.match(res.text, /not marked this task complete/i);
});

test('agent loop: declined python is never executed and the model is told', async () => {
  const seen = installFakeLLM([toolCall('run_python', { code: 'print(123)' }), { role: 'assistant', content: 'Okay, skipped!' }]);
  const { runAgent } = require('../backend/agent');
  let asked = null;
  const res = await runAgent('run some python', [], {}, () => {}, { confirm: async (r) => { asked = r; return false; } });
  assert.equal(asked.tool, 'run_python');
  assert.equal(res.text, 'Okay, skipped!');
  const toolMsg = seen[1].messages.find((m) => m.role === 'tool');
  assert.match(toolMsg.content, /declined/);
  assert.equal(JSON.parse(toolMsg.content).denied, true);
});

test('agent loop: catastrophic shell command is blocked without even asking', async () => {
  const seen = installFakeLLM([toolCall('execute_shell', { command: 'format c:' }), { role: 'assistant', content: 'No can do.' }]);
  const { runAgent } = require('../backend/agent');
  let asked = 0;
  await runAgent('wipe my disk', [], {}, () => {}, { confirm: async () => { asked++; return true; } });
  assert.equal(asked, 0);
  assert.match(seen[1].messages.find((m) => m.role === 'tool').content, /Blocked/);
});

test('agent loop: with no confirm handler, risky tools fail closed', async () => {
  installFakeLLM([toolCall('manage_file', { operation: 'delete', target_path: 'x.txt' }), { role: 'assistant', content: 'Not done.' }]);
  const { runAgent } = require('../backend/agent');
  const res = await runAgent('delete x', [], {}, () => {});
  assert.equal(res.toolsUsed[0].result.denied, true);
});

// ── Helix changing its own settings on an instruction ──
// applySettings is exactly the option main.js passes (its saveAndApply), so this
// exercises the same validate -> save -> side effects -> broadcast path a click in
// Settings uses, just reached from an instruction instead.
test('agent loop: an instruction can change Helix\'s own presentation settings', async () => {
  const seen = installFakeLLM([
    toolCall('change_settings', { changes: { botName: 'Ava', 'pet.speakReplies': false } }),
    { role: 'assistant', content: 'Call me Ava now.' }
  ]);
  const { runAgent } = require('../backend/agent');
  let asked = 0;
  const applied = [];
  const res = await runAgent('call yourself Ava and stop speaking out loud', [], {}, () => {}, {
    confirm: async () => { asked++; return true; },
    applySettings: (patch) => { applied.push(patch); return { success: true, changed: Object.keys(patch), errors: {} }; }
  });
  assert.equal(asked, 0, 'renaming the bot must not need an approval prompt');
  assert.deepEqual(applied, [{ botName: 'Ava', 'pet.speakReplies': false }]);
  assert.equal(res.text, 'Call me Ava now.');
  assert.equal(JSON.parse(seen[1].messages.find((m) => m.role === 'tool').content).success, true);
});

test('agent loop: the agent reads its settings mid-turn and confirms a change actually landed', async () => {
  const seen = installFakeLLM([
    toolCall('change_settings', { changes: { botName: 'Ava' } }, 'c1'),
    toolCall('read_settings', {}, 'c2'),
    { role: 'assistant', content: 'My name is Ava.' }
  ]);
  const { runAgent } = require('../backend/agent');
  // A stand-in for the live config: what is written is what is read back, which is
  // exactly what the agent needs to tell the user the truth.
  let prefs = { botName: 'Helix', avatar: 'bolt' };
  const res = await runAgent('what do you sound like, and call yourself Ava', [], {}, () => {}, {
    confirm: async () => true,
    applySettings: (patch) => { prefs = { ...prefs, ...patch }; return { success: true, changed: Object.keys(patch), errors: {}, settings: prefs }; },
    readSettings: () => ({ ...prefs })
  });
  const toolResults = seen[2].messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
  assert.deepEqual(toolResults[0].now, { botName: 'Ava' }, 'the change reports what it actually set');
  assert.equal(toolResults[1].settings.botName, 'Ava', 'reading after the change shows the new value, not the turn-start snapshot');
  assert.equal(res.text, 'My name is Ava.');
});

test('agent loop: a setting that widens what Helix can reach asks first, and a decline sticks', async () => {
  const seen = installFakeLLM([
    toolCall('change_settings', { changes: { 'permissions.computer': true } }),
    { role: 'assistant', content: 'Left it alone.' }
  ]);
  const { runAgent } = require('../backend/agent');
  let asked = null;
  const applied = [];
  await runAgent('turn on computer control', [], {}, () => {}, {
    confirm: async (r) => { asked = r; return false; },
    applySettings: (patch) => { applied.push(patch); return { success: true, changed: Object.keys(patch), errors: {} }; }
  });
  assert.equal(asked && asked.tool, 'change_settings');
  assert.deepEqual(applied, [], 'a declined change must never reach the writer');
  assert.match(seen[1].messages.find((m) => m.role === 'tool').content, /declined/);
});
