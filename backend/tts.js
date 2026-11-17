// Helix - Cloud voices
// Online speech through a provider API, so a reply can be read in a good voice
// without loading a local model. This is a second way to speak, never a replacement:
// the caller falls back to the system voice or Kokoro when this returns a failure.
//
// Every request is made here in the main process, so the key never reaches a page.
// Keys are read from .env on each call, which means a key saved in Settings works
// immediately without restarting.
const secrets = require('./secrets');
const settingsLib = require('./settings');

const TIMEOUT_MS = 25000;
const MAX_TEXT = 700;

// `speechPath` is appended to `baseUrl` for the OpenAI-compatible providers. Fish is
// its own API: voices are model ids passed as `reference_id`, and the model is a
// request header. Only `fish` and `custom` can be pointed elsewhere.
const PROVIDERS = [
  {
    id: 'fish', label: 'Fish Audio', env: 'FISH_AUDIO_API_KEY', alias: 'FISH_API_KEY',
    kind: 'fish', baseUrl: 'https://api.fish.audio/v1',
    defaultModel: 's2.1-pro-free', defaultVoice: '',
    hint: 'Create a voice at fish.audio, then paste its model id as the voice.'
  },
  {
    id: 'groq', label: 'Groq', env: 'GROQ_API_KEY',
    kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'canopylabs/orpheus-v1-english', defaultVoice: 'hannah',
    hint: 'Voices: hannah, troy, austin, autumn, diana, daniel.'
  },
  {
    id: 'openai', label: 'OpenAI', env: 'OPENAI_API_KEY',
    kind: 'openai', baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini-tts', defaultVoice: 'alloy',
    hint: 'Voices: alloy, echo, fable, onyx, nova, shimmer.'
  },
  {
    // Any endpoint that speaks the OpenAI /audio/speech shape: a local NVIDIA NIM
    // gateway, a router, or a self-hosted server. NIM's own cloud TTS is gRPC, which
    // this cannot call, so it is reached through an OpenAI-compatible front end.
    id: 'custom', label: 'Custom (OpenAI-compatible)', env: 'CUSTOM_TTS_API_KEY',
    kind: 'openai', baseUrl: '',
    defaultModel: '', defaultVoice: '',
    hint: 'An OpenAI-compatible /audio/speech endpoint, such as an NVIDIA NIM gateway.'
  }
];

const byId = (id) => PROVIDERS.find((p) => p.id === id) || null;
const textOf = (v) => (typeof v === 'string' ? v.trim() : '');

// A key can be saved by hand with a different name than the one Helix writes, so the
// alias is honoured too. Nothing but the boolean leaves this module.
function keyFor(provider) {
  const spec = byId(provider);
  if (!spec) return '';
  return textOf(process.env[spec.env]) || (spec.alias ? textOf(process.env[spec.alias]) : '');
}

function status() {
  return {
    success: true,
    providers: PROVIDERS.map((p) => ({
      id: p.id, label: p.label, configured: Boolean(keyFor(p.id)),
      defaultModel: p.defaultModel, defaultVoice: p.defaultVoice, hint: p.hint
    }))
  };
}

// What the main process needs to make a request: which provider, its key, and the
// voice/model the user picked, with the provider's own defaults filled in.
function resolve(config = {}) {
  const voice = settingsLib.normalize(config).voice.cloud;
  const spec = byId(voice.provider);
  if (!spec) return { error: 'Choose a cloud voice provider in Settings → Voice & AI.', code: 'NO_PROVIDER' };
  const apiKey = keyFor(spec.id);
  if (!apiKey) return { error: `${spec.label} needs an API key. Add one in Settings → Voice & AI.`, code: 'NO_KEY', provider: spec.id };
  const baseUrl = textOf(spec.id === 'custom' ? voice.baseUrl : '') || spec.baseUrl;
  if (!baseUrl) return { error: 'The custom voice provider needs a base URL.', code: 'NO_BASE_URL', provider: spec.id };
  const model = textOf(voice.model) || spec.defaultModel;
  if (spec.kind === 'openai' && !model) return { error: 'This voice provider needs a model name.', code: 'NO_MODEL', provider: spec.id };
  return {
    spec,
    apiKey,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    model,
    voice: textOf(voice.voice) || spec.defaultVoice,
    provider: spec.id
  };
}

let fetchImpl = null;
const getFetch = () => fetchImpl || (typeof fetch === 'function' ? fetch : null);
const _setFetch = (fn) => { fetchImpl = fn; };
const _reset = () => { fetchImpl = null; };

function buildRequest(plan, text) {
  const headers = { Authorization: `Bearer ${plan.apiKey}` };
  if (plan.spec.kind === 'fish') {
    const body = { text, format: 'mp3', normalize: true };
    if (plan.voice) body.reference_id = plan.voice;
    headers['Content-Type'] = 'application/json';
    if (plan.model) headers.model = plan.model;
    return { url: `${plan.baseUrl}/tts`, body, headers, mime: 'audio/mpeg' };
  }
  const body = { model: plan.model, input: text, response_format: 'wav' };
  if (plan.voice) body.voice = plan.voice;
  headers['Content-Type'] = 'application/json';
  return { url: `${plan.baseUrl}/audio/speech`, body, headers, mime: 'audio/wav' };
}

// The audio comes back as base64 so it can cross the IPC bridge as one small object
// and play from a data: URL. A response that is not audio is reported as the
// provider's own message rather than being played as a broken clip.
async function synthesize(text, config = {}) {
  const said = textOf(text).slice(0, MAX_TEXT);
  if (!said) return { success: false, error: 'Nothing to say', code: 'EMPTY' };
  const plan = resolve(config);
  if (plan.error) return { success: false, error: plan.error, code: plan.code, provider: plan.provider };

  const doFetch = getFetch();
  if (!doFetch) return { success: false, error: 'This build cannot make network requests', code: 'NO_FETCH' };

  const req = buildRequest(plan, said);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await doFetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: controller.signal
    });
    if (!res || typeof res.ok !== 'boolean') return { success: false, error: 'The voice provider gave no response', code: 'BAD_RESPONSE', provider: plan.provider };
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 300); } catch { /* no body */ }
      return {
        success: false, provider: plan.provider,
        error: `${plan.spec.label} refused the request (${res.status})${detail ? `: ${detail}` : ''}`.slice(0, 400),
        code: 'HTTP_' + res.status
      };
    }
    const type = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return { success: false, error: 'The voice provider returned no audio', code: 'EMPTY_AUDIO', provider: plan.provider };
    // A JSON body here is an error object that arrived with a 200.
    if (type.includes('application/json')) {
      let message = 'The voice provider returned an error';
      try { const j = JSON.parse(buf.toString('utf8')); message = j.error || j.message || j.detail || message; } catch { /* not JSON after all */ }
      return { success: false, error: String(message).slice(0, 300), code: 'PROVIDER_ERROR', provider: plan.provider };
    }
    const mime = type.startsWith('audio/') ? type.split(';')[0] : req.mime;
    return {
      success: true,
      provider: plan.provider,
      mime,
      ms: Date.now() - started,
      audio: buf.toString('base64')
    };
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
    return {
      success: false,
      provider: plan.provider,
      error: aborted ? `The voice provider took longer than ${Math.round(TIMEOUT_MS / 1000)}s` : `Could not reach ${plan.spec.label}: ${String((err && err.message) || err).slice(0, 200)}`,
      code: aborted ? 'TIMEOUT' : 'NETWORK'
    };
  } finally {
    clearTimeout(timer);
  }
}

// Save or clear one provider's key. The value is written straight to .env and is
// never returned, logged, or put in a page.
function saveKey(provider, key) {
  const spec = byId(provider);
  if (!spec) return { success: false, error: 'unknown voice provider' };
  const value = textOf(key);
  if (value && !/^[\x21-\x7e]{8,300}$/.test(value)) return { success: false, error: 'that does not look like an API key' };
  secrets.setEnvValue(spec.env, value);
  return { success: true, configured: Boolean(value), env: spec.env };
}

module.exports = { PROVIDERS, status, resolve, synthesize, saveKey, byId, _setFetch, _reset, MAX_TEXT, TIMEOUT_MS };
