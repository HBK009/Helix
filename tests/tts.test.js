// The online voice. Every case here is about what Helix does when a provider is
// missing, slow, or wrong: a reply must still be spoken, so a failure is a result,
// never an exception.
const test = require('node:test');
const assert = require('node:assert/strict');
const tts = require('../backend/tts');

const KEY = 'test-key-0123456789';
const CLEAN = ['FISH_AUDIO_API_KEY', 'FISH_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY', 'CUSTOM_TTS_API_KEY'];

const config = (cloud) => ({ voice: { cloud } });

function audioFetch(bytes, type = 'audio/wav') {
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: () => type },
    arrayBuffer: async () => Uint8Array.from(bytes).buffer
  });
}

test.afterEach(() => {
  for (const name of CLEAN) delete process.env[name];
  tts._reset();
});

test('with no provider chosen, Helix never calls a voice API', async () => {
  const res = await tts.synthesize('hello', config({ provider: '' }));
  assert.equal(res.success, false);
  assert.equal(res.code, 'NO_PROVIDER');
  assert.match(res.error, /Settings/);
});

test('a provider with no key names itself and the key it needs', async () => {
  const res = await tts.synthesize('hello', config({ provider: 'groq' }));
  assert.equal(res.success, false);
  assert.equal(res.code, 'NO_KEY');
  assert.match(res.error, /Groq/);
});

test('the custom endpoint refuses to guess a URL', async () => {
  process.env.CUSTOM_TTS_API_KEY = KEY;
  const res = await tts.synthesize('hello', config({ provider: 'custom', baseUrl: '' }));
  assert.equal(res.success, false);
  assert.equal(res.code, 'NO_BASE_URL');
});

test('Fish Audio gets its own shape: model header, reference_id voice, mp3', async () => {
  process.env.FISH_AUDIO_API_KEY = KEY;
  let seen = null;
  tts._setFetch(async (url, opts) => {
    seen = { url, opts };
    return audioFetch([1, 2, 3], 'audio/mpeg')();
  });
  const res = await tts.synthesize('hello there', config({ provider: 'fish', voice: 'model-abc' }));
  assert.equal(res.success, true);
  assert.equal(seen.url, 'https://api.fish.audio/v1/tts');
  assert.equal(seen.opts.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(seen.opts.headers.model, 's2.1-pro-free');
  assert.equal(seen.opts.headers['Content-Type'], 'application/json');
  const body = JSON.parse(seen.opts.body);
  assert.equal(body.text, 'hello there');
  assert.equal(body.reference_id, 'model-abc');
  assert.equal(body.format, 'mp3');
  assert.equal(res.mime, 'audio/mpeg');
  assert.equal(res.audio, Buffer.from([1, 2, 3]).toString('base64'));
});

test('Groq uses the OpenAI speech shape with the chosen voice', async () => {
  process.env.GROQ_API_KEY = KEY;
  let seen = null;
  tts._setFetch(async (url, opts) => { seen = { url, opts }; return audioFetch([9], 'audio/wav')(); });
  const res = await tts.synthesize('hi', config({ provider: 'groq', voice: 'troy' }));
  assert.equal(res.success, true);
  assert.equal(seen.url, 'https://api.groq.com/openai/v1/audio/speech');
  const body = JSON.parse(seen.opts.body);
  assert.equal(body.model, 'canopylabs/orpheus-v1-english');
  assert.equal(body.voice, 'troy');
  assert.equal(body.input, 'hi');
  assert.equal(body.response_format, 'wav');
  assert.equal(res.mime, 'audio/wav');
});

test('a refusal is reported with its status and body, not played as audio', async () => {
  process.env.GROQ_API_KEY = KEY;
  tts._setFetch(async () => ({
    ok: false,
    status: 401,
    headers: { get: () => 'application/json' },
    text: async () => '{"error":"invalid api key"}'
  }));
  const res = await tts.synthesize('hi', config({ provider: 'groq' }));
  assert.equal(res.success, false);
  assert.equal(res.code, 'HTTP_401');
  assert.match(res.error, /401/);
  assert.match(res.error, /invalid api key/);
  assert.equal(res.audio, undefined);
});

test('a JSON body that arrives with a 200 is an error, not a clip', async () => {
  process.env.OPENAI_API_KEY = KEY;
  const body = Buffer.from(JSON.stringify({ error: 'quota exceeded' }));
  tts._setFetch(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    arrayBuffer: async () => Uint8Array.from(body).buffer
  }));
  const res = await tts.synthesize('hi', config({ provider: 'openai' }));
  assert.equal(res.success, false);
  assert.equal(res.code, 'PROVIDER_ERROR');
  assert.match(res.error, /quota exceeded/);
});

test('an abort is reported as a timeout, and a dead network as unreachable', async () => {
  process.env.GROQ_API_KEY = KEY;
  tts._setFetch(async () => { const err = new Error('aborted'); err.name = 'AbortError'; throw err; });
  const timedOut = await tts.synthesize('hi', config({ provider: 'groq' }));
  assert.equal(timedOut.success, false);
  assert.equal(timedOut.code, 'TIMEOUT');

  tts._setFetch(async () => { throw new Error('getaddrinfo ENOTFOUND'); });
  const offline = await tts.synthesize('hi', config({ provider: 'groq' }));
  assert.equal(offline.success, false);
  assert.equal(offline.code, 'NETWORK');
  assert.match(offline.error, /ENOTFOUND/);
});

test('status says who has a key and never repeats one', () => {
  process.env.FISH_AUDIO_API_KEY = KEY;
  const s = tts.status();
  assert.equal(s.success, true);
  const fish = s.providers.find((p) => p.id === 'fish');
  assert.equal(fish.configured, true);
  assert.equal(s.providers.find((p) => p.id === 'groq').configured, false);
  assert.ok(!JSON.stringify(s).includes(KEY), 'a key never leaves the main process');
});

test('a hand-written key with its usual name is honoured', async () => {
  process.env.FISH_API_KEY = KEY;
  tts._setFetch(audioFetch([7], 'audio/mpeg'));
  const res = await tts.synthesize('hi', config({ provider: 'fish' }));
  assert.equal(res.success, true);
});

test('an unusable key is refused before it reaches .env', () => {
  assert.equal(tts.saveKey('nope', KEY).success, false);
  assert.equal(tts.saveKey('groq', 'short').success, false);
  assert.equal(tts.saveKey('groq', 'has spaces in it').success, false);
});
