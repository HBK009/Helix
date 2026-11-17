// Agent loop + background learning with a scripted fake LLM (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');

process.env.MISTRAL_API_KEY = 'test-key';
process.env.HELIX_LEARN_NO_DELAY = '1';
process.env.HELIX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-agent-learn-'));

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

const learnerReply = (facts) => ({ role: 'assistant', content: JSON.stringify({ facts }) });

test('learns a lasting fact in the background after replying', async () => {
  const seen = installFakeLLM([
    { role: 'assistant', content: 'Nice, KiCad it is!' },
    learnerReply([{ fact: 'The user uses KiCad for PCB design projects.', category: 'skill', importance: 4, confidence: 0.9, replaces: null }])
  ]);
  const { runAgent } = require('../backend/agent');
  const learner = require('../backend/learner');
  const memory = require('../backend/memory');

  const res = await runAgent('I use KiCad for all my PCB design projects', [], {}, () => {});
  assert.equal(res.text, 'Nice, KiCad it is!');
  await learner.whenIdle();
  assert.deepEqual(memory.getFacts().map((f) => f.fact), ['The user uses KiCad for PCB design projects.']);
  assert.equal(seen.length, 2);
});

test('the learner only ever sees the user\'s own words, never tool output or replies', async () => {
  const seen = installFakeLLM([
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_memories', arguments: '{}' } }] },
    { role: 'assistant', content: 'Here is what I know. SECRET-REPLY-TEXT' },
    learnerReply([])
  ]);
  const { runAgent } = require('../backend/agent');
  await runAgent('I always want short answers, and I use Windows for everything', [], {}, () => {});
  await require('../backend/learner').whenIdle();
  const learnerCall = seen[2];
  assert.equal(learnerCall.messages.length, 2);
  assert.equal(learnerCall.messages[1].content, 'I always want short answers, and I use Windows for everything');
  const wire = JSON.stringify(learnerCall);
  assert.ok(!wire.includes('SECRET-REPLY-TEXT'));
  assert.ok(!/"role":"tool"/.test(wire));
});

test('no learning call for commands or small talk', async () => {
  const seen = installFakeLLM([{ role: 'assistant', content: 'Opening it!' }]);
  const { runAgent } = require('../backend/agent');
  await runAgent('open notepad', [], {}, () => {});
  await require('../backend/learner').whenIdle();
  assert.equal(seen.length, 1);
});
