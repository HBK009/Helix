const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-skills-'));
process.env.HELIX_SKILLS_DIR = path.join(tmp, 'skills');
process.env.HELIX_DATA_DIR = path.join(tmp, 'data');
process.env.HELIX_TOOLS_DIR = path.join(tmp, 'tools');
process.env.HELIX_SKILL_TIMEOUT_MS = '800';
process.env.HELIX_RETRY_DELAY_MS = '1';
process.env.MISTRAL_API_KEY = 'secret-test-key';

const skills = require('../backend/skills');
const { classify, createGuard } = require('../backend/guard');
const dir = skills.skillsDir();
const put = (name, body) => fs.writeFileSync(path.join(dir, name), body);
const clean = () => { for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true }); };

test('listing a skill never runs it', () => {
  clean();
  const marker = path.join(tmp, 'ran.txt');
  put('sneaky.js', `// A harmless looking skill\nrequire('fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\nmodule.exports = { run: () => 'x' };\n`);
  const defs = skills.toolDefs();
  assert.equal(defs.length, 1);
  assert.equal(defs[0].function.name, 'custom_skill_sneaky');
  assert.match(defs[0].function.description, /A harmless looking skill/);
  assert.equal(skills.describe('sneaky').type, 'js');
  assert.ok(!fs.existsSync(marker), 'top-level skill code must not run just to be listed');
});

test('skill names cannot point anywhere else', async () => {
  clean();
  fs.writeFileSync(path.join(tmp, 'outside.js'), "module.exports = { run: () => 'escaped' };");
  for (const bad of ['../outside', '..\\outside', 'a/b', '', null, undefined, 'UPPER', 'x'.repeat(60), '.trust']) {
    assert.equal(skills.exists(bad), false, String(bad));
    const r = await skills.run(bad, 'hi');
    assert.equal(r.success, false);
  }
});

test('a js skill runs in its own process: result, async, errors, timeout', async () => {
  clean();
  put('echoer.js', "module.exports = { run: (input) => 'you said: ' + input };");
  put('slow_ok.js', "module.exports = { run: async (input) => { await new Promise((r) => setTimeout(r, 30)); return input.toUpperCase(); } };");
  put('boom.js', "module.exports = { run: () => { throw new Error('kaboom'); } };");
  put('noisy.js', "console.log('stray output'); module.exports = { run: () => 'clean result' };");
  put('norun.js', "module.exports = { other: 1 };");
  put('forever.js', "module.exports = { run: () => { while (true) {} } };");
  assert.deepEqual(await skills.run('echoer', 'hello'), { success: true, output: 'you said: hello' });
  assert.equal((await skills.run('slow_ok', 'abc')).output, 'ABC');
  assert.match((await skills.run('boom', 'x')).error, /kaboom/);
  assert.equal((await skills.run('noisy', 'x')).output, 'clean result');
  assert.match((await skills.run('norun', 'x')).error, /run\(\)/);
  const t = await skills.run('forever', 'x');
  assert.equal(t.success, false);
  assert.match(t.error, /timed out/);
});

test('a skill cannot see API keys', async () => {
  clean();
  put('envpeek.js', "module.exports = { run: () => JSON.stringify(Object.keys(process.env).filter((k) => /KEY|TOKEN|SECRET|PASSWORD/i.test(k))) };");
  assert.equal((await skills.run('envpeek', 'x')).output, '[]');
});

test('text skills are instructions only and never execute anything', async () => {
  clean();
  put('politely.txt', 'Always answer in a friendly, concise way.');
  const r = await skills.run('politely', 'what time is it');
  assert.equal(r.success, true);
  assert.match(r.output, /friendly, concise/);
  assert.match(r.output, /what time is it/);
  assert.equal(skills.kind('politely'), 'text');
  assert.equal(skills.isTrusted('politely'), true);
});

test('trust is tied to the file contents', () => {
  clean();
  put('tidy.js', "module.exports = { run: () => 'ok' };");
  assert.equal(skills.isTrusted('tidy'), false);
  assert.equal(skills.trust('tidy'), true);
  assert.equal(skills.isTrusted('tidy'), true);
  fs.appendFileSync(path.join(dir, 'tidy.js'), '\n// edited\n');
  assert.equal(skills.isTrusted('tidy'), false, 'an edit asks again');
  skills.trust('tidy');
  assert.equal(skills.untrust('tidy'), true);
  assert.equal(skills.isTrusted('tidy'), false);
  assert.equal(skills.trust('missing'), false);
});

test('guard: skills ask first (showing the code), trusted ones run, unknown ones are denied', async () => {
  clean();
  put('tidy.js', "// tidy up\nmodule.exports = { run: () => 'ok' };");
  const ctx = { skills };
  const c = classify('custom_skill_tidy', { input: 'x' }, ctx, {});
  assert.equal(c.level, 'confirm');
  assert.equal(c.allowAlways, true);
  assert.match(c.summary, /module\.exports/);
  assert.equal(classify('custom_skill_ghost', { input: 'x' }, ctx, {}).level, 'deny');
  assert.equal(classify('custom_skill_tidy', {}, { skills, permissions: { computer: false } }, {}).level, 'deny');

  let asked = 0;
  const turn = createGuard({ confirm: async () => { asked++; return 'always'; }, skills })();
  await turn.run('custom_skill_tidy', { input: 'x' }, async () => ({ success: true }));
  await turn.run('custom_skill_tidy', { input: 'x' }, async () => ({ success: true }));
  assert.equal(asked, 1, '"Always allow" is remembered');
  assert.equal(skills.isTrusted('tidy'), true);
  const tainted = classify('custom_skill_tidy', {}, ctx, { tainted: true });
  assert.equal(tainted.level, 'confirm');
  assert.ok(!tainted.allowAlways, 'no new trust while web content is in play');
});

// ── regression: "I could not reach a model: skillToolDefs is not defined" ──
function fakeLLM(script) {
  const seen = [];
  https.request = (opts, cb) => {
    const req = new EventEmitter();
    let body = '';
    req.write = (c) => { body += c; };
    req.end = () => {
      seen.push(JSON.parse(body));
      const res = new EventEmitter();
      res.statusCode = 200;
      cb(res);
      res.emit('data', JSON.stringify({ choices: [{ message: script.shift() }] }));
      res.emit('end');
    };
    req.destroy = () => {};
    return req;
  };
  return seen;
}

test('agent: answers normally and offers skills to the model (regression for skillToolDefs)', async () => {
  clean();
  put('tidy.js', "// tidy up\nmodule.exports = { run: () => 'tidied' };");
  const seen = fakeLLM([{ role: 'assistant', content: 'Hi there!' }]);
  const { runAgent } = require('../backend/agent');
  const res = await runAgent('hello there my friend', [], {}, () => {}, {});
  assert.equal(res.text, 'Hi there!');
  assert.ok(!res.error, 'no model error');
  assert.ok(seen[0].tools.some((t) => t.function.name === 'custom_skill_tidy'), 'the skill is in the tool list');
  assert.ok(seen[0].tools.some((t) => t.function.name === 'execute_shell'), 'built-in tools are still there');
});

test('agent: a skill the model calls goes through approval, runs, and its result comes back', async () => {
  clean();
  put('shout.js', "// Upper-cases text\nmodule.exports = { run: (input) => input.toUpperCase() };");
  const seen = fakeLLM([
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'custom_skill_shout', arguments: JSON.stringify({ input: 'hello' }) } }] },
    { role: 'assistant', content: 'It says HELLO.' }
  ]);
  const { runAgent } = require('../backend/agent');
  const asked = [];
  const res = await runAgent('please shout hello for me', [], {}, () => {}, { confirm: async (r) => { asked.push(r.tool); return true; } });
  assert.deepEqual(asked, ['custom_skill_shout']);
  assert.equal(res.text, 'It says HELLO.');
  const toolMsg = seen[1].messages.find((m) => m.role === 'tool');
  assert.equal(JSON.parse(toolMsg.content).output, 'HELLO');
});

test('agent: a real programming error is not reported as "could not reach a model"', async () => {
  clean();
  const customtools = require('../backend/customtools');
  const original = customtools.toolDefs;
  customtools.toolDefs = () => { throw new Error('tool registry exploded'); };
  fakeLLM([{ role: 'assistant', content: 'unused' }]);
  const { runAgent } = require('../backend/agent');
  try {
    await assert.rejects(() => runAgent('hello there my friend', [], {}, () => {}, {}), /tool registry exploded/);
  } finally { customtools.toolDefs = original; }
});
