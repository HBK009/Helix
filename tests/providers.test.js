// The one LLM client: failover order, retries, streaming, tool calls and the
// offline rescue, all driven by settings. No network: https/http are scripted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const http = require('http');
const { EventEmitter } = require('events');

process.env.HELIX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-providers-'));
process.env.MISTRAL_API_KEY = 'test-mistral-key';
delete process.env.OPENROUTER_API_KEY;
delete process.env.HELIX_CUSTOM_API_KEY;
delete process.env.GROQ_API_KEY;
// The Respan gateway route is chosen by whether RESPAN_API_KEY is set, so the
// tests start without one and set it only where the gateway is the subject.
delete process.env.RESPAN_API_KEY;
delete process.env.RESPAN_BASE_URL;
delete process.env.RESPAN_MODEL;

const providers = require('../backend/providers');

// A scripted transport. Each entry is { status, json } or { status, sse: [chunks] }.
// `lastRequests` records what the transport was asked for, because which host a
// request went to is how the gateway route is visible.
let lastRequests = [];
function fakeHttp(script) {
  const seen = [];
  lastRequests = [];
  const handler = (opts, cb) => {
    const req = new EventEmitter();
    let body = '';
    req.write = (c) => { body += c; };
    req.end = () => {
      lastRequests.push({ hostname: opts.hostname, path: opts.path, headers: opts.headers || {} });
      seen.push(JSON.parse(body));
      const next = script.length ? script.shift() : { status: 200, json: { choices: [{ message: { role: 'assistant', content: 'ok' } }] } };
      const res = new EventEmitter();
      res.statusCode = next.status || 200;
      cb(res);
      if (next.sse) for (const chunk of next.sse) res.emit('data', chunk);
      else res.emit('data', JSON.stringify(next.json || {}));
      res.emit('end');
    };
    req.destroy = () => {};
    return req;
  };
  https.request = handler;
  http.request = handler;
  return seen;
}


test('plan: keeps the settings order, skips providers with no key, and says why', () => {
  const p = providers.plan({ providers: { order: ['openrouter', 'mistral'] } });
  assert.deepEqual(p.chosen.map((c) => c.id), ['mistral'], 'only the provider with a key is usable');
  assert.match(p.skipped.join(' '), /OpenRouter: no API key/);

  process.env.OPENROUTER_API_KEY = 'other-key';
  const both = providers.plan({ providers: { order: ['openrouter', 'mistral'] } });
  assert.deepEqual(both.chosen.map((c) => c.id), ['openrouter', 'mistral'], 'order decides priority');
  const byDefault = providers.plan({});
  assert.deepEqual(byDefault.chosen.map((c) => c.id), ['mistral', 'openrouter'], 'default order puts Mistral first');
  delete process.env.OPENROUTER_API_KEY;
});

test('plan: the primary provider uses the model settings, later ones keep their own', () => {
  process.env.OPENROUTER_API_KEY = 'other-key';
  const p = providers.plan({ model: 'my-model', visionModel: 'my-vision' });
  assert.equal(p.chosen[0].model, 'my-model');
  assert.equal(p.chosen[1].model, 'nvidia/nemotron-3.5-lightning:free', 'a model name only means something to its own provider');
  process.env.OPENROUTER_API_KEY = 'other-key';
  const v = providers.plan({ visionModel: 'my-vision' }, { vision: true });
  assert.equal(v.chosen[0].visionModel, 'my-vision');
  assert.match(v.skipped.join(' '), /OpenRouter: cannot read images/, 'a text-only provider is never asked for an image');
  delete process.env.OPENROUTER_API_KEY;
});

test('plan: a custom endpoint comes from settings and needs a base URL', () => {
  // Only the custom key exists, so "which provider did the plan pick" is not
  // muddied by the other providers also having keys. The environment is put back
  // before asserting, so a failure can never leak into the next test.
  const savedMistral = process.env.MISTRAL_API_KEY;
  delete process.env.MISTRAL_API_KEY;
  process.env.HELIX_CUSTOM_API_KEY = 'custom-key';
  let missing;
  let ready;
  try {
    missing = providers.plan({ providers: { order: ['custom'] } });
    ready = providers.plan({
      providers: { order: ['custom'], customBaseUrl: 'https://llm.example.com/v1/', customModel: 'my-llm', customVision: true },
      model: 'ignored-for-custom'
    });
  } finally {
    delete process.env.HELIX_CUSTOM_API_KEY;
    process.env.MISTRAL_API_KEY = savedMistral;
  }

  assert.deepEqual(missing.chosen, [], 'a custom provider without a base URL cannot be called');
  assert.match(missing.skipped.join(' '), /no base URL set/);
  assert.equal(ready.chosen[0].hostname, 'llm.example.com');
  assert.equal(ready.chosen[0].path, '/v1/chat/completions');
  assert.equal(ready.chosen[0].model, 'my-llm');
  assert.equal(ready.chosen[0].visionCapable, true);
});

test('plan: a Groq key works as the conventional custom-provider fallback', () => {
  const savedMistral = process.env.MISTRAL_API_KEY;
  delete process.env.MISTRAL_API_KEY;
  process.env.GROQ_API_KEY = 'groq-key';
  try {
    const plan = providers.plan({ providers: { order: ['custom'], customBaseUrl: 'https://api.groq.com/openai/v1', customModel: 'qwen/qwen3.8-27b', customVision: true } });
    assert.equal(plan.chosen.length, 1);
    assert.equal(plan.chosen[0].id, 'custom');
    assert.equal(plan.chosen[0].hostname, 'api.groq.com');
  } finally {
    delete process.env.GROQ_API_KEY;
    process.env.MISTRAL_API_KEY = savedMistral;
  }
});

test('chat: sends tools, returns a normalised message and keeps tool calls', async () => {
  const seen = fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'execute_shell', arguments: '{"command":"dir"}' } }] } }] } }]);
  const tools = [{ type: 'function', function: { name: 'execute_shell', parameters: { type: 'object' } } }];
  const res = await providers.chat({ messages: [{ role: 'user', content: 'hi' }], tools, config: {} });
  assert.equal(res.provider, 'mistral');
  assert.equal(res.message.content, null);
  assert.equal(res.message.tool_calls[0].function.name, 'execute_shell');
  assert.equal(seen[0].tools.length, 1);
  assert.equal(seen[0].stream, false);
});

test('chat: strips optional tool-message names for strict OpenAI-compatible endpoints', async () => {
  const seen = fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: 'done' } }] } }]);
  await providers.chat({
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'tool', name: 'execute_shell', tool_call_id: 'c1', content: '{"success":true}' }
    ],
    config: {}
  });
  assert.deepEqual(seen[0].messages[1], { role: 'tool', tool_call_id: 'c1', content: '{"success":true}' });
});

test('chat: configures the Groq Qwen primary for hidden reasoning and sequential tools', async () => {
  const savedMistral = process.env.MISTRAL_API_KEY;
  delete process.env.MISTRAL_API_KEY;
  process.env.GROQ_API_KEY = 'groq-key';
  const seen = fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: 'done' } }] } }]);
  try {
    await providers.chat({
      messages: [{ role: 'user', content: 'solve this carefully' }],
      tools: [{ type: 'function', function: { name: 'read_settings', parameters: { type: 'object' } } }],
      config: { providers: { order: ['custom'], customBaseUrl: 'https://api.groq.com/openai/v1', customModel: 'qwen/qwen3.8-27b', customVision: true } }
    });
    assert.equal(seen[0].reasoning_effort, 'default');
    assert.equal(seen[0].reasoning_format, 'hidden');
    assert.equal(seen[0].parallel_tool_calls, false);
  } finally {
    delete process.env.GROQ_API_KEY;
    process.env.MISTRAL_API_KEY = savedMistral;
  }
});

test('chat: streams fragments out and stitches tool calls back together', async () => {
  const parts = [
    { choices: [{ delta: { content: 'Checking' } }] },
    { choices: [{ delta: { content: ' the disk.' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'execute_shell', arguments: '{"comm' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'and":"dir"}' } }] } }] }
  ].map((j) => `data: ${JSON.stringify(j)}\n`).concat(['data: [DONE]\n']);
  fakeHttp([{ status: 200, sse: parts }]);

  const heard = [];
  const res = await providers.chat({ messages: [{ role: 'user', content: 'x' }], config: {}, stream: true, onDelta: (t) => heard.push(t) });
  assert.deepEqual(heard, ['Checking', ' the disk.']);
  assert.equal(res.message.content, 'Checking the disk.');
  assert.equal(res.message.tool_calls.length, 1);
  assert.equal(res.message.tool_calls[0].function.name, 'execute_shell');
  assert.equal(res.message.tool_calls[0].function.arguments, '{"command":"dir"}');
  assert.equal(res.streamed, true);
});

test('chat: no Respan key means the gateway is never asked', async () => {
  const seen = fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: 'from mistral' } }] } }]);
  const res = await providers.chat({ messages: [{ role: 'user', content: 'hi' }], config: {} });
  assert.equal(res.provider, 'mistral');
  assert.deepEqual(lastRequests.map((r) => r.hostname), ['api.mistral.ai'], 'the ordinary chain answers');
  assert.equal(seen.length, 1);
});

test('chat: with a Respan key the turn goes through the hosted gateway and says so', async () => {
  process.env.RESPAN_API_KEY = 'respan-test-key';
  try {
    const seen = fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: 'from the gateway' } }] } }]);
    const res = await providers.chat({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'read_settings', parameters: { type: 'object' } } }],
      config: {}
    });
    assert.equal(res.provider, 'respan', 'the reply is attributed to the gateway');
    assert.equal(res.message.content, 'from the gateway');
    assert.equal(seen.length, 1, 'the gateway answered, so no provider was asked');
    assert.equal(lastRequests[0].hostname, 'api.respan.ai');
    assert.equal(lastRequests[0].path, '/api/chat/completions');
    assert.equal(lastRequests[0].headers.Authorization, 'Bearer respan-test-key');
    assert.equal(seen[0].model, 'gpt-5.5', 'the gateway has its own model; the app model setting means nothing to it');
    assert.equal(seen[0].tools.length, 1, 'tool definitions still reach the model through the gateway');
  } finally {
    delete process.env.RESPAN_API_KEY;
  }
});

test('chat: a gateway that cannot answer hands the turn back to the providers', async () => {
  process.env.RESPAN_API_KEY = 'respan-test-key';
  try {
    fakeHttp([
      { status: 500, json: { message: 'gateway down' } },
      { status: 500, json: { message: 'gateway down' } },
      { status: 200, json: { choices: [{ message: { role: 'assistant', content: 'from mistral' } }] } }
    ]);
    const res = await providers.chat({ messages: [{ role: 'user', content: 'hi' }], config: {} });
    assert.equal(res.provider, 'mistral', 'Helix still answers when the gateway fails');
    assert.deepEqual(lastRequests.map((r) => r.hostname), ['api.respan.ai', 'api.respan.ai', 'api.mistral.ai'], 'one retry, then the chain');
  } finally {
    delete process.env.RESPAN_API_KEY;
  }
});

test('chat: the gateway leaves pinned tests and vision alone', async () => {
  process.env.RESPAN_API_KEY = 'respan-test-key';
  try {
    fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: 'ready' } }] } }]);
    const pinned = await providers.probe('mistral', {});
    assert.equal(pinned.ok, true);
    assert.deepEqual(lastRequests.map((r) => r.hostname), ['api.mistral.ai'], 'the Test button tests the provider it names');

    fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: 'a picture' } }] } }]);
    const vision = await providers.chat({ messages: [{ role: 'user', content: 'what is this?' }], vision: true, config: {} });
    assert.equal(vision.provider, 'mistral');
    assert.deepEqual(lastRequests.map((r) => r.hostname), ['api.mistral.ai'], 'an image never goes to a text gateway model');
  } finally {
    delete process.env.RESPAN_API_KEY;
  }
});

test('gatewaySpec: the key turns it on, and the environment can move it', () => {
  assert.equal(providers.gatewaySpec(), null, 'no key, no gateway');
  process.env.RESPAN_API_KEY = 'respan-test-key';
  try {
    const plain = providers.gatewaySpec();
    assert.equal(plain.id, 'respan');
    assert.equal(plain.hostname, 'api.respan.ai');
    assert.equal(plain.visionCapable, false);

    process.env.RESPAN_BASE_URL = 'https://endpoint.respan.ai/api/';
    process.env.RESPAN_MODEL = 'mistral/mistral-medium-3-5';
    const enterprise = providers.gatewaySpec();
    assert.equal(enterprise.hostname, 'endpoint.respan.ai', 'an Enterprise endpoint is honoured');
    assert.equal(enterprise.path, '/api/chat/completions');
    assert.equal(enterprise.model, 'mistral/mistral-medium-3-5', 'the gateway model can be chosen');
  } finally {
    delete process.env.RESPAN_API_KEY;
    delete process.env.RESPAN_BASE_URL;
    delete process.env.RESPAN_MODEL;
  }
});

test('chat: retries a rate limit once, then moves on to the next provider', async () => {
  const retries = [];
  const seen = fakeHttp([{ status: 429, json: { message: 'slow down' } }]);
  const res = await providers.chat({ messages: [{ role: 'user', content: 'x' }], config: {}, onRetry: (info) => retries.push(info) });
  assert.equal(res.provider, 'mistral', 'the retry succeeds');
  assert.equal(seen.length, 2, 'one retry');
  assert.equal(retries.length, 1);
  assert.match(retries[0].error, /HTTP 429/);

  // Now make it fail for good: the next provider answers instead.
  process.env.OPENROUTER_API_KEY = 'other-key';
  fakeHttp([{ status: 429, json: {} }, { status: 429, json: {} }, { status: 200, json: { choices: [{ message: { role: 'assistant', content: 'from openrouter' } }] } }]);
  const fell = await providers.chat({ messages: [{ role: 'user', content: 'x' }], config: {} });
  assert.equal(fell.provider, 'openrouter');
  assert.equal(fell.message.content, 'from openrouter');
  delete process.env.OPENROUTER_API_KEY;
});

test('chat: a bad request does not burn retries, it moves straight on', async () => {
  process.env.OPENROUTER_API_KEY = 'other-key';
  const seen = fakeHttp([
    { status: 400, json: { message: 'unknown model' } },
    { status: 200, json: { choices: [{ message: { role: 'assistant', content: 'second provider' } }] } }
  ]);
  const res = await providers.chat({ messages: [{ role: 'user', content: 'x' }], config: {} });
  assert.equal(res.provider, 'openrouter');
  assert.equal(seen.length, 2);
  delete process.env.OPENROUTER_API_KEY;
});

// The local runtime is stubbed for the whole file: no Ollama, no llama-server,
// no twenty-second autostart on a developer's machine. The stub counts its calls
// so tests can prove the local path was (or was not) consulted.
const localllm = require('../backend/localllm');
const realDetect = localllm.detectRuntime;
const realLocalChat = localllm.localChat;
let detectCalls = 0;
let lastWait;
let localOpts;
const stubDetect = async (o = {}) => { detectCalls++; lastWait = o.waitMs; return { kind: 'none', reason: 'no local runtime in this test' }; };
const stubChat = async () => { throw new Error('the local runtime must not answer this test'); };
localllm.detectRuntime = stubDetect;
localllm.localChat = stubChat;

const localAnswer = (content) => {
  localllm.detectRuntime = async (o = {}) => { detectCalls++; lastWait = o.waitMs; return { kind: 'ollama', models: ['llama3'] }; };
  localllm.localChat = async (messages, opts) => { localOpts = opts; return { content, provider: 'ollama' }; };
};

test('chat: when every provider fails the error names each one and the local runtime', async () => {
  fakeHttp([{ status: 500, json: {} }, { status: 500, json: {} }]);
  await assert.rejects(
    () => providers.chat({ messages: [{ role: 'user', content: 'x' }], config: {} }),
    (err) => /All LLM providers failed/.test(err.message) && /mistral/.test(err.message) && /local: no local runtime in this test/.test(err.message)
  );
  assert.equal(lastWait, 20000, 'the rescue does not wait for a full model load');
});

test('chat: the offline runtime answers when nothing else can, without tools', async () => {
  localAnswer('answered offline');
  fakeHttp([{ status: 500, json: {} }, { status: 500, json: {} }]);
  const res = await providers.chat({ messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function', function: { name: 'x' } }], config: {} });
  assert.equal(res.message.content, 'answered offline');
  assert.equal(res.local, true);
  assert.equal(res.provider, 'ollama');
  assert.equal(localOpts.tools, null, 'local models cannot tool-call, so they are never asked to');
  localllm.detectRuntime = stubDetect;
  localllm.localChat = stubChat;
});

test('chat: the local runtime is skipped when switched off, and a pinned probe never falls back to it', async () => {
  const before = detectCalls;
  fakeHttp([{ status: 500, json: {} }, { status: 500, json: {} }]);
  await assert.rejects(
    () => providers.chat({ messages: [{ role: 'user', content: 'x' }], config: { useLocalLlm: false } }),
    (err) => /All LLM providers failed/.test(err.message) && !/local:/.test(err.message)
  );
  assert.equal(detectCalls, before, 'switching the local model off means it is not even probed');

  fakeHttp([{ status: 500, json: {} }, { status: 500, json: {} }]);
  const pinned = await providers.probe('mistral', {});
  assert.equal(pinned.ok, false, 'a failing provider is reported as failing');
  assert.equal(detectCalls, before, 'a probe tests one provider and never falls back');
  assert.ok(!/local/.test(pinned.error || ''));
});

test('chat: "use the local model" means prefer it, but only when it is already running', async () => {
  const before = detectCalls;
  const seen = fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: 'from the cloud' } }] } }]);
  const running = await providers.chat({ messages: [{ role: 'user', content: 'x' }], config: { useLocalLlm: true } });
  assert.equal(running.message.content, 'from the cloud', 'a stopped local runtime never delays the answer');
  assert.equal(seen.length, 1, 'one cloud request, no waiting');

  localAnswer('offline first');
  fakeHttp([]);
  const local = await providers.chat({ messages: [{ role: 'user', content: 'x' }], config: { useLocalLlm: true } });
  assert.equal(local.local, true, 'a running local runtime answers first');
  assert.equal(local.message.content, 'offline first');
  assert.ok(detectCalls > before);
  localllm.detectRuntime = stubDetect;
  localllm.localChat = stubChat;
});

test('probe: reports the provider that answered and how long it took', async () => {
  fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: 'ready' } }] } }]);
  const ok = await providers.probe('mistral', {});
  assert.equal(ok.ok, true);
  assert.equal(ok.provider, 'mistral');
  assert.equal(ok.reply, 'ready');
  assert.ok(Number.isInteger(ok.ms));
  assert.equal((await providers.probe('nope', {})).ok, false);
});

test('summarize: the providers page sees the catalogue and never a key', () => {
  process.env.OPENROUTER_API_KEY = 'secret-or-key';
  const s = providers.summarize({ providers: { customBaseUrl: 'https://x.example.com/v1', customModel: 'mine' } });
  // Composio is a tools provider with no chat endpoint, but it is part of the
  // catalogue's order, so the page shows it in the same place settings does.
  assert.deepEqual(s.order, ['mistral', 'openrouter', 'custom', 'composio']);
  const mistral = s.providers.find((p) => p.id === 'mistral');
  assert.equal(mistral.configured, true);
  assert.equal(mistral.visionCapable, true);
  const custom = s.providers.find((p) => p.id === 'custom');
  assert.equal(custom.usable, true);
  assert.equal(custom.model, 'mine');
  assert.equal(custom.configured, false, 'no custom key yet');
  assert.ok(!JSON.stringify(s).includes('secret-or-key'), 'keys never leave the main process');
  assert.ok(!JSON.stringify(s).includes('test-mistral-key'));
  delete process.env.OPENROUTER_API_KEY;
});

test('endpoint: only real http(s) URLs are accepted', () => {
  assert.deepEqual(providers.endpoint('https://api.example.com/v1'), { protocol: 'https:', hostname: 'api.example.com', port: undefined, path: '/v1/chat/completions' });
  assert.equal(providers.endpoint('https://api.example.com').path, '/chat/completions', 'a bare host still gets the OpenAI path');
  assert.equal(providers.endpoint('http://127.0.0.1:1234/v1').port, '1234');
  for (const bad of ['', 'ftp://x/y', 'not a url', null, undefined, 42]) assert.equal(providers.endpoint(bad), null, String(bad));
});

test('a plain completion is the same call without tools', async () => {
  const seen = fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: '{"facts":[]}' } }] } }]);
  const res = await providers.complete([{ role: 'user', content: 'learn this' }], { maxTokens: 300, temperature: 0.1, config: {} });
  assert.equal(res.content, '{"facts":[]}');
  assert.equal(seen[0].tools, undefined);
  assert.equal(seen[0].max_tokens, 300);
});

test('auto-switch: the network decides between the providers and the local model', async () => {
  try {
    providers.setOnlineHint(false);
    assert.equal(providers.getActiveProvider({}), 'local', 'offline answers with the local model');
    assert.equal(providers.getActiveProvider({ useLocalLlm: false }), 'none', 'and with nothing at all when the local model is off');

    // Offline never spends a request on a provider that cannot be reached.
    const asked = fakeHttp([]);
    localAnswer('answered offline');
    const offline = await providers.chat({ messages: [{ role: 'user', content: 'x' }], config: {} });
    assert.equal(offline.local, true);
    assert.equal(asked.length, 0, 'no provider was asked while offline');

    providers.setOnlineHint(true);
    assert.equal(providers.getActiveProvider({}), 'online');
    assert.equal(providers.getActiveProvider({ useLocalLlm: true }), 'online', 'coming back online overrides the local preference');

    // Online goes straight to the provider, even with the local preference on.
    const cloud = fakeHttp([{ status: 200, json: { choices: [{ message: { role: 'assistant', content: 'from the cloud' } }] } }]);
    const online = await providers.chat({ messages: [{ role: 'user', content: 'x' }], config: { useLocalLlm: true } });
    assert.equal(online.message.content, 'from the cloud');
    assert.equal(cloud.length, 1, 'one provider request, no local detour');
  } finally {
    providers.setOnlineHint(false);
    localllm.detectRuntime = stubDetect;
    localllm.localChat = stubChat;
  }
});
