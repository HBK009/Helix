const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');
const { spawnSync } = require('child_process');

const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-tools-'));
process.env.HELIX_TOOLS_DIR = tdir;
process.env.HELIX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-data-'));
process.env.HELIX_LEARN_NO_DELAY = '1';
process.env.MISTRAL_API_KEY = 'secret-test-key';

const ct = require('../backend/customtools');
const { classify, createGuard } = require('../backend/guard');

// The tests that genuinely execute Python need a real interpreter. Windows ships
// `python`/`python3` shims that just open the Store, so probe the candidates the
// product itself would use and skip those tests, with a visible reason, when
// none of them is a working Python 3.
function workingPython() {
  const tried = new Set();
  for (const exe of [process.env.HELIX_PYTHON, ct.pythonCmd(), 'python', 'python3']) {
    if (!exe || tried.has(exe)) continue;
    tried.add(exe);
    try {
      const r = spawnSync(exe, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
      if (r.status === 0 && String(r.stdout).trim() === '3') return exe;
    } catch { /* try the next candidate */ }
  }
  return null;
}
const PYTHON = workingPython();
if (PYTHON) process.env.HELIX_PYTHON = PYTHON;
const NO_PYTHON = PYTHON ? false : 'no working Python 3 interpreter found (install Python 3 or set HELIX_PYTHON)';
if (PYTHON) console.log(`# custom tools are tested against ${PYTHON}`);

const GOOD = "import sys, json\nargs = json.load(sys.stdin)\nprint(int(args['a']) + int(args['b']))\n";
const spec = (o = {}) => ({ name: 'adder', description: 'Adds two whole numbers a and b.', parameters: { a: 'first number', b: 'second number' }, code: GOOD, ...o });
const reset = () => { for (const f of fs.readdirSync(tdir)) fs.rmSync(path.join(tdir, f), { force: true }); };

test('validation rejects bad names, oversized code, obfuscation and secret access', () => {
  assert.equal(ct.validateSpec(spec()), null);
  for (const bad of [
    spec({ name: 'Bad Name' }), spec({ name: 'ab' }), spec({ description: 'short' }),
    spec({ parameters: { 'Bad-Key': 'x' } }), spec({ parameters: { a: 5 } }),
    spec({ code: 'x = 1\n'.repeat(1000) }),
    spec({ code: "import sys\nexec(sys.stdin.read())\n" }),
    spec({ code: "import base64\nprint(base64.b64decode('aGk='))\n" }),
    spec({ code: "import os\nprint(os.environ['MISTRAL_API_KEY'])\n" }),
    spec({ code: "print(open('../config.json').read())\n" })
  ]) assert.ok(ct.validateSpec(bad), JSON.stringify(bad).slice(0, 60));
});

test('create registers the tool, untrusted, and exposes a real tool definition', () => {
  reset();
  const r = ct.create(spec());
  assert.equal(r.success, true);
  assert.equal(r.tool_name, 'custom_adder');
  assert.equal(ct.isTrusted('adder'), false);
  const def = ct.toolDefs().find((d) => d.function.name === 'custom_adder');
  assert.deepEqual(def.function.parameters.required, ['a', 'b']);
  assert.equal(def.function.parameters.properties.a.type, 'string');
  assert.equal(ct.create(spec({ name: 'Bad Name' })).success, false);
});

test('run: success, failure tail, missing tool', { skip: NO_PYTHON }, async () => {
  reset(); ct.create(spec());
  const ok = await ct.run('adder', { a: '2', b: '3' });
  assert.deepEqual([ok.success, ok.output.trim()], [true, '5']);
  const bad = await ct.run('adder', { a: '2' });
  assert.equal(bad.success, false);
  assert.match(bad.error, /KeyError/);
  assert.equal((await ct.run('nope', {})).success, false);
});

test('run: no API keys leak into the tool process', { skip: NO_PYTHON }, async () => {
  reset();
  ct.create(spec({ name: 'envcheck', description: 'Prints whether any key variable exists.', parameters: {},
    code: "import os\nprint(sorted(k for k in os.environ if 'KEY' in k.upper()))\n" }));
  const r = await ct.run('envcheck', {});
  assert.equal(r.output.trim(), '[]');
});

test('tampering after approval is refused and trust is reset by edits', async () => {
  reset(); ct.create(spec()); ct.trust('adder');
  assert.equal(ct.isTrusted('adder'), true);
  fs.appendFileSync(path.join(tdir, 'adder.py'), "\nprint('injected')\n");
  assert.equal(ct.isTrusted('adder'), false);
  assert.match((await ct.run('adder', { a: '1', b: '1' })).error, /changed after it was approved/);
  ct.create(spec()); ct.trust('adder');
  ct.create(spec({ code: GOOD + '# v2\n' }));
  assert.equal(ct.isTrusted('adder'), false);
});

test('guard: create asks with the full code; run asks unless trusted; unknown denied', () => {
  reset(); ct.create(spec());
  const ctx = { customTools: ct };
  const c = classify('create_tool', spec(), ctx, {});
  assert.equal(c.level, 'confirm');
  assert.ok(c.summary.includes("json.load(sys.stdin)"));
  const r = classify('custom_adder', { a: '1', b: '2' }, ctx, {});
  assert.equal(r.level, 'confirm');
  assert.equal(r.allowAlways, true);
  assert.equal(classify('custom_ghost', {}, ctx, {}).level, 'deny');
  ct.trust('adder');
  assert.equal(classify('custom_adder', {}, ctx, {}).level, 'auto');
  const t = classify('custom_adder', {}, ctx, { tainted: true });
  assert.equal(t.level, 'confirm');
  assert.ok(!t.allowAlways);
});

test('guard: "Always allow" trusts the tool for later runs', async () => {
  reset(); ct.create(spec());
  let asked = 0;
  const turn = createGuard({ confirm: async () => { asked++; return 'always'; }, customTools: ct })();
  await turn.run('custom_adder', { a: '1', b: '2' }, async () => ({ success: true }));
  await turn.run('custom_adder', { a: '1', b: '2' }, async () => ({ success: true }));
  assert.equal(asked, 1);
  assert.equal(ct.isTrusted('adder'), true);
});

// ── End to end: create a buggy tool, watch it fail, fix it, run it ──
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
const call = (name, args, id) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const toolMsgs = (req) => req.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));

test('agent: writes a tool, sees it fail, gets told to fix it, retries, succeeds', { skip: NO_PYTHON }, async () => {
  reset();
  const BUGGY = GOOD.replace("args['b']", "args['c']");
  const seen = installFakeLLM([
    call('create_tool', spec({ code: BUGGY }), 'c1'),
    call('custom_adder', { a: '2', b: '3' }, 'c2'),
    call('create_tool', spec({ code: GOOD }), 'c3'),
    call('custom_adder', { a: '2', b: '3' }, 'c4'),
    { role: 'assistant', content: 'Two plus three is 5.' }
  ]);
  const { runAgent } = require('../backend/agent');
  const asked = [];
  const res = await runAgent('please work out two plus three with a tool', [], {}, () => {}, {
    confirm: async (r) => { asked.push(r.tool); return true; }
  });

  assert.equal(res.text, 'Two plus three is 5.');
  assert.ok(seen[1].tools.some((t) => t.function.name === 'custom_adder'), 'new tool is offered on the very next call');
  assert.ok(!seen[0].tools.some((t) => t.function.name === 'custom_adder'));

  const afterFail = toolMsgs(seen[2]).pop();
  assert.equal(afterFail.success, false);
  assert.match(afterFail.error, /KeyError/);
  assert.match(afterFail.next_step, /attempt 1 of 3/);

  const last = res.toolsUsed[res.toolsUsed.length - 1].result;
  assert.equal(last.success, true);
  assert.equal(last.output.trim(), '5');
  assert.deepEqual(asked, ['create_tool', 'custom_adder', 'create_tool', 'custom_adder']);
});

test('agent: after 3 failures the model is told to stop retrying', async () => {
  reset();
  ct.create(spec({ code: GOOD.replace("args['b']", "args['c']") }));
  const seen = installFakeLLM([
    call('custom_adder', { a: '1', b: '1' }, 'a1'), call('custom_adder', { a: '1', b: '1' }, 'a2'),
    call('custom_adder', { a: '1', b: '1' }, 'a3'), { role: 'assistant', content: 'I could not get it working.' }
  ]);
  const { runAgent } = require('../backend/agent');
  await runAgent('please add one and one with the tool', [], {}, () => {}, { confirm: async () => true });
  const last = toolMsgs(seen[3]).pop();
  assert.match(last.next_step, /failed 3 times\. Stop retrying/);
});

test('agent: a declined tool is not treated as a failure to retry', async () => {
  reset(); ct.create(spec());
  const seen = installFakeLLM([call('custom_adder', { a: '1', b: '1' }, 'd1'), { role: 'assistant', content: 'Okay.' }]);
  const { runAgent } = require('../backend/agent');
  await runAgent('please add one and one with the tool', [], {}, () => {}, { confirm: async () => false });
  const m = toolMsgs(seen[1]).pop();
  assert.equal(m.denied, true);
  assert.ok(!m.next_step);
});
