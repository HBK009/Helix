// Helix - LLM providers
// The single place that talks to a model. It owns the provider catalog, key
// lookup, failover order, retry/backoff, streaming, tool calls and the offline
// rescue, so the agent, the learner and vision all share one policy: change the
// model in Settings and every one of them changes with it.
//
// Order comes from Settings -> Providers. The first provider with a key is the
// primary and uses the `model` / `visionModel` settings; later providers keep
// their own default model, because a model name only means something to the
// provider that serves it. With RESPAN_API_KEY set, the same requests go through
// the Respan hosted gateway first (see gatewaySpec below) and fall back here.
const https = require('https');
const http = require('http');
const secrets = require('./secrets');
const settingsLib = require('./settings');
const localllm = require('./localllm');

const REQUEST_TIMEOUT_MS = 30000;
const ATTEMPTS_PER_PROVIDER = 2;      // one retry for transient failures
// Tests set HELIX_RETRY_DELAY_MS=1 so retries do not slow them down.
const RETRY_DELAY_MS = Number(process.env.HELIX_RETRY_DELAY_MS) >= 0 && process.env.HELIX_RETRY_DELAY_MS !== undefined ? Number(process.env.HELIX_RETRY_DELAY_MS) : 600;
const RETRYABLE_STATUS = (code) => code === 408 || code === 429 || code >= 500;

// The catalog is the one description of each provider: how to reach it, which
// credential it needs, and what it can do. `custom` is any OpenAI-compatible
// endpoint the user points Helix at, so its host comes from settings.
const CATALOG = [
  {
    id: 'mistral',
    label: 'Mistral',
    hostname: 'api.mistral.ai',
    path: '/v1/chat/completions',
    model: 'ministral-3b-2512',
    visionModel: 'mistral-small-2603',
    visionCapable: true,
    keyField: 'mistralApiKey',
    docsUrl: 'https://console.mistral.ai/api-keys'
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    hostname: 'openrouter.ai',
    path: '/api/v1/chat/completions',
    model: 'nvidia/nemotron-3.5-lightning:free',
    visionModel: '',
    // This free endpoint rejects image input outright, so it must never be tried
    // for vision: that turns a rate limit into a misleading "no endpoints found
    // that support image input" failure.
    visionCapable: false,
    keyField: 'openrouterApiKey',
    headers: { 'HTTP-Referer': 'https://helix.local', 'X-Title': 'Helix' },
    docsUrl: 'https://openrouter.ai/keys'
  },
  {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    keyField: 'customApiKey',
    visionCapable: true,      // overridden by providers.customVision
    model: '',                // required from settings
    docsUrl: ''
  },
  {
    id: 'composio',
    label: 'Composio (SaaS tools)',
    keyField: 'composioApiKey',
    visionCapable: false,
    model: '',
    docsUrl: 'https://docs.composio.dev'
  }
];

const byId = (id) => CATALOG.find((p) => p.id === id) || null;

// The Respan hosted gateway (https://www.respan.ai) is not a row in the catalog
// above: it is not another model, it is one endpoint in front of the model that
// logs every request it carries. `chat()` sends its turns through it first when
// RESPAN_API_KEY is set, with the same OpenAI-compatible body, streaming and
// retries every provider already gets, and falls back to the normal chain if the
// gateway cannot answer. No key means no gateway and nothing changes.
// Guide followed: https://www.respan.ai/docs/integrations/gateway/respan-api
const RESPAN_BASE_URL = 'https://api.respan.ai/api';
// The gateway names models by provider, so this is its own default rather than
// the `model` setting: the app's model setting means nothing to the gateway.
// RESPAN_MODEL overrides it; browse the list at https://platform.respan.ai/platform/models.
const RESPAN_MODEL = 'gpt-5.5';

function gatewaySpec() {
  const apiKey = secrets.keyForProvider('respan');
  if (!apiKey) return null;
  const ep = endpoint(process.env.RESPAN_BASE_URL || RESPAN_BASE_URL);
  if (!ep) return null;
  const model = String(process.env.RESPAN_MODEL || RESPAN_MODEL).trim();
  if (!model) return null;
  // Text only: the gateway model is not guaranteed to read images, and vision has
  // its own providers, so a screenshot is never sent somewhere it could not work.
  return { id: 'respan', label: 'Respan gateway', ...ep, model, visionCapable: false, apiKey };
}

// Settings shape for the provider section, with the raw config's own order.
function prefs(config = {}) {
  const s = settingsLib.normalize(config);
  return { ...s.providers, model: s.model, visionModel: s.visionModel };
}

// Split an OpenAI-compatible base URL ("https://host/v1") into the pieces a
// request needs. Anything unusable returns null rather than a broken request.
function endpoint(baseUrl) {
  try {
    const u = new URL(String(baseUrl));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const prefix = u.pathname.replace(/\/+$/, '');
    return { protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: `${prefix}/chat/completions` };
  } catch { return null; }
}

// The provider specs to try, in order, with keys resolved. Vision requests skip
// providers that cannot accept images, and are reported so the error is honest.
// `only` pins the plan to a single provider, which is what the Test button needs:
// a test that quietly passes because another provider answered is worse than none.
function plan(config = {}, { vision = false, only = null } = {}) {
  const p = prefs(config);
  const chosen = [];
  const skipped = [];
  for (const id of only ? [only] : p.order) {
    const base = byId(id);
    if (!base) continue;
    let spec = { ...base };
    if (id === 'custom') {
      const ep = endpoint(p.customBaseUrl);
      if (!ep) { skipped.push(`${base.label}: no base URL set`); continue; }
      spec = { ...spec, ...ep, model: p.customModel, visionCapable: p.customVision, visionModel: p.customModel };
    }
    const apiKey = secrets.keyForProvider(id);
    if (!apiKey) { skipped.push(`${spec.label}: no API key`); continue; }
    if (vision && !spec.visionCapable) { skipped.push(`${spec.label}: cannot read images`); continue; }
    // The primary provider honours the model settings; the rest keep their own
    // defaults, because a model name only means something to the provider that
    // serves it. A custom endpoint always uses its own model for the same reason.
    if (chosen.length === 0 && id !== 'custom') {
      if (p.model) spec.model = p.model;
      if (vision && p.visionModel) spec.visionModel = p.visionModel;
    }
    chosen.push({ ...spec, apiKey });
  }
  return { chosen, skipped };
}

// What the providers page shows: the catalog plus configuration facts. No keys.
function summarize(config = {}) {
  const p = prefs(config);
  return {
    order: p.order,
    customBaseUrl: p.customBaseUrl,
    customModel: p.customModel,
    customVision: p.customVision,
    providers: CATALOG.map((base) => {
      const ready = base.id === 'custom' ? Boolean(endpoint(p.customBaseUrl)) : true;
      return {
        id: base.id,
        label: base.label,
        model: base.id === 'custom' ? p.customModel : base.model,
        visionCapable: base.id === 'custom' ? p.customVision : base.visionCapable,
        docsUrl: base.docsUrl,
        configured: secrets.isConfigured(base.id),
        usable: ready
      };
    })
  };
}

// Resolve redirects/labels for the desktop System page without repeating the
// catalog there.
function describePlan(config = {}, opts = {}) {
  const { chosen, skipped } = plan(config, opts);
  return { ready: chosen.map((c) => c.id), skipped };
}

function buildBody(spec, { messages, tools, model, maxTokens, temperature, stream }) {
  const chosenModel = model || spec.model;
  const body = {
    model: chosenModel,
    // `name` on a tool result is unnecessary in the OpenAI-compatible schema and
    // is rejected by some compatible endpoints, including Groq. Keep the required
    // call id and content, but send only portable message fields.
    messages: messages.map((message) => {
      if (message && message.role === 'tool') {
        return { role: 'tool', tool_call_id: message.tool_call_id, content: message.content };
      }
      return message;
    }),
    max_tokens: maxTokens,
    temperature,
    stream: !!stream
  };
  if (tools && tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
  // The configured Groq Qwen model has an explicit reasoning mode and does not
  // support parallel local tool calls. Match the provider's documented mode to
  // Helix's sequential, evidence-driven execution loop. Other providers retain
  // the portable OpenAI-compatible body above.
  if (spec.hostname === 'api.groq.com' && /^qwen\/qwen3\./i.test(chosenModel)) {
    body.reasoning_effort = 'default';
    body.reasoning_format = 'hidden';
    if (tools && tools.length) body.parallel_tool_calls = false;
  }
  return JSON.stringify(body);
}

// Streaming sends tool calls as fragments keyed by index; stitch them back into
// the same shape a non-streamed message uses, so callers see one shape only.
function mergeToolCall(acc, part) {
  const i = Number.isInteger(part.index) ? part.index : acc.length;
  const slot = acc[i] || (acc[i] = { id: '', type: 'function', function: { name: '', arguments: '' } });
  if (part.id) slot.id = part.id;
  if (part.type) slot.type = part.type;
  if (part.function?.name) slot.function.name += part.function.name;
  if (part.function?.arguments) slot.function.arguments += part.function.arguments;
  return acc;
}

function normalizeMessage(raw) {
  if (!raw) return { content: null, tool_calls: undefined };
  const toolCalls = Array.isArray(raw.tool_calls) ? raw.tool_calls.filter((t) => t && t.function && t.function.name) : [];
  return {
    role: 'assistant',
    content: typeof raw.content === 'string' && raw.content.length ? raw.content : null,
    tool_calls: toolCalls.length ? toolCalls : undefined
  };
}

// One HTTP attempt. Rejects with { retryable } attached so the caller can decide
// between retrying this provider and moving to the next one.
function attempt(spec, opts) {
  return new Promise((resolve, reject) => {
    const { messages, tools, model, maxTokens = 600, temperature = 0.7, stream = false, onDelta = null, signal = null } = opts;
    const payload = buildBody(spec, { messages, tools, model, maxTokens, temperature, stream });
    const client = spec.protocol === 'http:' ? http : https;
    const fail = (message, retryable) => {
      const err = new Error(message);
      err.retryable = !!retryable;
      reject(err);
    };

    let settled = false;
    const req = client.request({
      protocol: spec.protocol || 'https:',
      hostname: spec.hostname,
      port: spec.port,
      path: spec.path,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${spec.apiKey}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        ...(spec.headers || {})
      },
      timeout: REQUEST_TIMEOUT_MS
    }, (res) => {
      let raw = '';
      let streamed = '';
      let leftovers = '';
      const acc = [];

      res.on('data', (chunk) => {
        if (!stream) { raw += chunk; return; }
        leftovers += chunk.toString('utf8');
        let at;
        while ((at = leftovers.indexOf('\n')) >= 0) {
          const line = leftovers.slice(0, at).trim();
          leftovers = leftovers.slice(at + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          try {
            const parsed = JSON.parse(data);
            const delta = parsed.choices?.[0]?.delta;
            if (!delta) continue;
            if (delta.content) { streamed += delta.content; if (onDelta) onDelta(delta.content); }
            if (Array.isArray(delta.tool_calls)) for (const part of delta.tool_calls) mergeToolCall(acc, part);
          } catch { /* keep-alive or partial line: not an error */ }
        }
      });

      res.on('end', () => {
        if (settled) return;
        if (stream) {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            settled = true;
            resolve({ message: { role: 'assistant', content: streamed || null, tool_calls: acc.length ? acc : undefined }, provider: spec.id, model: model || spec.model, streamed: true });
          } else {
            settled = true;
            fail(`${spec.label} returned HTTP ${res.statusCode}`, RETRYABLE_STATUS(res.statusCode));
          }
          return;
        }
        let parsed;
        try { parsed = JSON.parse(raw); } catch { settled = true; fail(`${spec.label} sent a reply Helix could not read`, true); return; }
        if (res.statusCode >= 200 && res.statusCode < 300 && Array.isArray(parsed.choices)) {
          settled = true;
          resolve({ message: normalizeMessage(parsed.choices[0]?.message), provider: spec.id, model: model || spec.model });
          return;
        }
        const detail = parsed?.error?.message || parsed?.message || 'no detail';
        settled = true;
        // The status code is the part that tells the user what to do about it,
        // so it stays in the message even when the provider explains itself.
        fail(`${spec.label} (HTTP ${res.statusCode}): ${String(detail).slice(0, 200)}`, RETRYABLE_STATUS(res.statusCode));
      });
    });

    req.on('error', (err) => { if (!settled) { settled = true; fail(`${spec.label} network error: ${err.message}`, true); } });
    req.on('timeout', () => { req.destroy(); if (!settled) { settled = true; fail(`${spec.label} timed out`, true); } });
    if (signal) {
      const onAbort = () => { req.destroy(); if (!settled) { settled = true; fail(`${spec.label} cancelled`, false); } };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.write(payload);
    req.end();
  });
}

// Not unref'd: this timer is the only thing keeping a headless run alive while it waits to retry.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRetries(spec, opts, onRetry) {
  let last;
  for (let i = 0; i < ATTEMPTS_PER_PROVIDER; i++) {
    if (opts.signal && opts.signal.aborted) throw Object.assign(new Error('Cancelled'), { retryable: false });
    try {
      const res = await attempt(spec, opts);
      res.attempts = i + 1;
      return res;
    } catch (err) {
      last = err;
      if (!err.retryable || i === ATTEMPTS_PER_PROVIDER - 1) break;
      if (onRetry) onRetry({ provider: spec.id, attempt: i + 1, error: err.message });
      await sleep(RETRY_DELAY_MS * (i + 1));
    }
  }
  throw last;
}

// Local models are unreliable at tool calling, so the offline rescue always
// answers in plain text and never emits tool calls.
// It will start the local server, but only waits long enough to be useful: the
// cloud has already failed by this point, so holding the user for the full model
// load is worse than saying plainly that nothing could answer.
async function localRescue(messages, { maxTokens, temperature }) {
  const runtime = await localllm.detectRuntime({ autoStart: true, waitMs: 20000 });
  if (!runtime || runtime.kind === 'none') throw new Error(`local: ${runtime?.reason || 'no local runtime'}`);
  const local = await localllm.localChat(messages, { tools: null, maxTokens, temperature });
  return {
    message: { role: 'assistant', content: local.content || null, tool_calls: undefined },
    provider: local.provider || runtime.kind,
    model: local.model || runtime.kind,
    local: true
  };
}

// The local runtime is a rescue, not a competitor: it runs when no provider
// answered. An unset preference counts as allowed, which is what a fresh install
// needs; only an explicit "off" disables it.
const localAllowed = (config) => !(config && config.useLocalLlm === false);

// "Use the local model" means prefer it, but only when it is actually running:
// waiting for llama.cpp to load before answering would be worse than the cloud.
const prefersLocal = (config) => !!(config && config.useLocalLlm === true);

// Online/offline hint set by browser pages via the 'providers-online-status'
// IPC, so the provider policy can auto-switch between online providers and the
// local model without touching Settings. null means unknown; true forces online
// providers; false forces local (offline).
let __onlineHint = null;
function setOnlineHint(online) {
  __onlineHint = Boolean(online);
}

// Which provider set should answer the next turn? Rules in priority order:
//   offline  -> only the local model is available
//   online   -> online providers; local stays as rescue
//   unknown  -> local allowed? prefer local (fresh installs default to allowed);
//              otherwise the online chain.
function getActiveProvider(config = {}) {
  const online = typeof __onlineHint === 'boolean' ? __onlineHint
    : (typeof navigator !== 'undefined' ? navigator.onLine !== false : undefined);
  if (online === false) {
    return localAllowed(config) ? 'local' : 'none';
  }
  if (online === true || __onlineHint === true) {
    return 'online';
  }
  return prefersLocal(config) ? 'local' : 'online';
}

/**
 * Send one chat completion and normalise the result.
 *
 * @param {object}   o
 * @param {Array}    o.messages    OpenAI-style message list
 * @param {Array}    [o.tools]     tool definitions, when the model may call them
 * @param {string}   [o.model]     override the chosen model
 * @param {boolean}  [o.vision]    the messages contain an image
 * @param {object}   [o.config]    current settings
 * @param {boolean}  [o.stream]    stream tokens to onDelta as they arrive
 * @param {Function} [o.onDelta]   (text) => void, called per streamed fragment
 * @param {AbortSignal} [o.signal] cancel the request
 * @param {Function} [o.onRetry]   ({provider, attempt, error}) => void
 * @returns {Promise<{message:{content,tool_calls},provider,model,local?,attempts?}>}
 */
async function chat(o = {}) {
  const {
    messages, tools = null, model, vision = false, config = {},
    stream = false, onDelta = null, signal = null, onRetry = null, only = null,
    maxTokens = 600, temperature = 0.7
  } = o;
  if (!Array.isArray(messages) || !messages.length) throw new Error('chat() needs at least one message');

  const { chosen, skipped } = plan(config, { vision, only });
  const errors = [];
  const opts = { messages, tools, model, maxTokens, temperature, stream, onDelta, signal };

  // Auto-switch: if the page just reported offline, answer with the local model
  // instead of spinning through online providers that will fail anyway. This is
  // the fast path that makes the agent feel instant when the network drops.
  if (!only && __onlineHint === false) {
    try {
      const res = await localRescue(messages, { maxTokens, temperature });
      res.skipped = skipped;
      return res;
    } catch (err) {
      errors.push(err.message);
    }
  }

  // A pinned request is testing one provider on purpose, so it never falls back.
  // "Use the local model" is a preference for when we cannot tell: a page that has
  // just reported the network is back means the providers answer this turn.
  if (!only && __onlineHint !== true && prefersLocal(config)) {
    try {
      const runtime = await localllm.detectRuntime({ autoStart: false });
      if (runtime && runtime.kind !== 'none') {
        const res = await localRescue(messages, { maxTokens, temperature });
        res.skipped = skipped;
        return res;
      }
    } catch (err) {
      errors.push(err.message);
    }
  }

  // The gateway answers in front of the providers, so its logs cover the ordinary
  // turn. A pinned request (the Test button) is testing one provider on purpose and
  // must not be answered by the gateway instead.
  const gateway = only || vision ? null : gatewaySpec();
  if (gateway) {
    try {
      return await withRetries(gateway, { ...opts, model: undefined }, onRetry);
    } catch (err) {
      errors.push(`${gateway.id}: ${err.message}`);
    }
  }

  for (const spec of chosen) {
    try {
      // Streaming stays off for vision: those replies are short and the extra
      // parsing only gets in the way.
      return await withRetries(spec, { ...opts, stream: stream && !vision }, onRetry);
    } catch (err) {
      errors.push(`${spec.id}: ${err.message}`);
    }
  }

  if (!only && localAllowed(config)) {
    try {
      const res = await localRescue(messages, { maxTokens, temperature });
      res.skipped = skipped;
      return res;
    } catch (err) {
      errors.push(err.message);
    }
  }

  const parts = [`All LLM providers failed${vision ? ' for a vision request' : ''}: ${errors.join(' | ')}`];
  if (skipped.length) parts.push(`skipped: ${skipped.join(', ')}`);
  throw new Error(parts.join(' | '));
}

// Plain-text convenience: the same call, returning just the text. Used by the
// learner and by anything that has no use for tool calls.
async function complete(messages, options = {}) {
  const res = await chat({ ...options, messages, tools: null, stream: false });
  return { content: res.message.content || '', provider: res.provider, model: res.model };
}

// Vision convenience: one image plus a question.
function visionCompletion(imageBase64, prompt, options = {}) {
  return complete([{
    role: 'user',
    content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${imageBase64}` } }
    ]
  }], { ...options, vision: true, maxTokens: options.maxTokens || 512 });
}

/**
 * Check one provider really works, for the settings window's Test button.
 * Sends a deliberately tiny request so it costs almost nothing.
 */
async function probe(providerId, config = {}) {
  const spec = byId(providerId);
  if (!spec) return { ok: false, error: 'Unknown provider.' };
  const saved = prefs(config).order;
  const started = Date.now();
  try {
    const res = await chat({
      messages: [{ role: 'user', content: 'Reply with the single word: ready' }],
      config,
      only: providerId,
      maxTokens: 8,
      temperature: 0,
      stream: false
    });
    return { ok: true, provider: providerId, model: res.model, local: !!res.local, ms: Date.now() - started, reply: String(res.message.content || '').slice(0, 40), order: saved };
  } catch (err) {
    return { ok: false, provider: providerId, ms: Date.now() - started, error: err.message };
  }
}

module.exports = {
  chat, complete, visionCompletion, probe, summarize, describePlan, plan, gatewaySpec,
  setOnlineHint, getActiveProvider, CATALOG, endpoint
};
