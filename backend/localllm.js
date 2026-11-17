// Helix - Local LLM Runtime Bridge (free, offline)
// Supports an already-running llama.cpp server, an Ollama server, or
// spawning llama-server.exe on demand from the local GGUF on disk.

const { spawn, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const paths = require('./paths');

// The binaries, the models and the caches all live in paths.js, so relocating
// the local runtime is a change in one file.
const CANDIDATE_MODELS = paths.llamaModels;

const OLLAMA_URL = 'http://127.0.0.1:11434';

let activeRuntime = null;
let spawnedProcess = null;

function httpJson(url, options = {}, body = null) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method: options.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(options.headers || {})
        },
        timeout: options.timeout || 60000
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            resolve({ status: res.statusCode, data: JSON.parse(text) });
          } catch {
            resolve({ status: res.statusCode, data: text });
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function isOllamaRunning() {
  try {
    const res = await httpJson(`${OLLAMA_URL}/api/tags`, { timeout: 2500 });
    return res.status === 200;
  } catch {
    return false;
  }
}

async function listOllamaModels() {
  const res = await httpJson(`${OLLAMA_URL}/api/tags`, { timeout: 5000 });
  return (res.data?.models || []).map((m) => ({
    name: m.name,
    size: m.size,
    parameterSize: m.details?.parameter_size,
    family: m.details?.family,
    remote: (m.details?.families || []).includes('clip') ? 'vision' : 'text'
  }));
}

function findLlamaServer() {
  return paths.llamaServerExe() || null;
}

function findLocalModel() {
  return paths.llamaModel() || null;
}

async function probeLlamaServer(port = 8077) {
  try {
    const res = await httpJson(`http://127.0.0.1:${port}/health`, { timeout: 2000 });
    return res.status === 200;
  } catch {
    return false;
  }
}

async function waitForServer(port, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await probeLlamaServer(port)) return true;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

/**
 * Start llama-server.exe in the background with the best local GGUF.
 */
// `waitMs` bounds how long the caller is prepared to wait for the server to come
// up. The full load can take ten seconds or more, but a rescue attempt after a
// cloud provider already failed should give up long before it holds the user.
async function startLlamaServer({ port = 8077, contextSize = 4096, threads = 6, waitMs = 90000 } = {}) {
  if (await probeLlamaServer(port)) {
    activeRuntime = { kind: 'llama.cpp', endpoint: `http://127.0.0.1:${port}`, spawned: false };
    return activeRuntime;
  }

  const exe = findLlamaServer();
  const model = findLocalModel();
  if (!exe) throw new Error('llama-server.exe not found in the local lemonade cache');
  if (!model) throw new Error('No local GGUF model found');

  const args = [
    '-m', model,
    '--port', String(port),
    '-c', String(contextSize),
    '-t', String(threads),
    '--host', '127.0.0.1',
    '-np', '1'
  ];

  spawnedProcess = spawn(exe, args, {
    cwd: path.dirname(exe),
    windowsHide: true,
    detached: false
  });

  let log = '';
  spawnedProcess.stdout.on('data', (d) => { log += d.toString(); });
  spawnedProcess.stderr.on('data', (d) => { log += d.toString(); });
  spawnedProcess.on('error', (err) => { console.error('llama-server spawn error:', err.message); });

  const ready = await waitForServer(port, waitMs);
  if (!ready) {
    throw new Error(`llama-server did not become ready. Output tail: ${log.slice(-300)}`);
  }

  activeRuntime = {
    kind: 'llama.cpp',
    endpoint: `http://127.0.0.1:${port}`,
    model,
    spawned: true
  };
  return activeRuntime;
}

function stopLlamaServer() {
  if (spawnedProcess) {
    try { spawnedProcess.kill(); } catch {}
    spawnedProcess = null;
  }
  activeRuntime = null;
}

/**
 * Detect any usable free local runtime. Never downloads anything.
 */
async function detectRuntime({ autoStart = false, waitMs } = {}) {
  if (activeRuntime) return activeRuntime;

  if (await probeLlamaServer(8077)) {
    activeRuntime = { kind: 'llama.cpp', endpoint: 'http://127.0.0.1:8077', spawned: false };
    return activeRuntime;
  }

  if (await isOllamaRunning()) {
    const models = await listOllamaModels();
    activeRuntime = {
      kind: 'ollama',
      endpoint: OLLAMA_URL,
      models,
      spawned: false
    };
    return activeRuntime;
  }

  if (autoStart) {
    return waitMs ? startLlamaServer({ waitMs }) : startLlamaServer();
  }

  return {
    kind: 'none',
    reason: findLlamaServer()
      ? 'llama-server.exe present but not running (autoStart not requested)'
      : 'No local LLM runtime found'
  };
}

/**
 * llama.cpp and Ollama both reject a request whose messages carry null or
 * empty content ("All non-assistant messages must contain 'content'").
 * Agent turns legitimately produce assistant messages with null content when
 * the model only emits tool calls, so normalize a copy before sending.
 */
function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && typeof m === 'object')
    .map((m) => {
      const copy = { ...m };
      if (typeof copy.content !== 'string' || !copy.content.trim()) {
        copy.content = copy.role === 'tool' ? '(tool result)' : '(no content)';
      }
      return copy;
    });
}

/**
 * Chat completion against a local runtime, OpenAI-compatible in shape.
 * Tool calling is only attempted for runtimes and models that handle it;
 * pass tools: null to force a plain text answer.
 */
async function localChat(messages, { tools = null, maxTokens = 512, temperature = 0.7, runtime = null } = {}) {
  const rt = runtime || (await detectRuntime());

  const sanitized = sanitizeMessages(messages);

  if (rt.kind === 'ollama') {
    const model = rt.models?.find((m) => !m.name.includes('embed'))?.name;
    if (!model) throw new Error('No usable Ollama model found');
    const payload = {
      model,
      messages: sanitized,
      stream: false,
      options: { temperature, num_predict: maxTokens }
    };
    if (tools) {
      payload.tools = tools;
      payload.stream = false;
    }
    const res = await httpJson(`${rt.endpoint}/api/chat`, { method: 'POST', timeout: 120000 }, payload);
    const msg = res.data?.message;
    if (!msg) throw new Error(`Ollama returned no message: ${JSON.stringify(res.data).slice(0, 200)}`);
    return {
      content: msg.content || '',
      toolCalls: (msg.tool_calls || []).map((tc) => ({
        id: tc.function?.name || 'call',
        type: 'function',
        function: {
          name: tc.function?.name,
          arguments: JSON.stringify(tc.function?.arguments || {})
        }
      })),
      provider: `ollama:${model}`
    };
  }

  if (rt.kind === 'llama.cpp') {
    const payload = { messages: sanitized, max_tokens: maxTokens, temperature, stream: false };
    if (tools) {
      payload.tools = tools;
      payload.tool_choice = 'auto';
    }
    const res = await httpJson(`${rt.endpoint}/v1/chat/completions`, { method: 'POST', timeout: 180000 }, payload);
    const msg = res.data?.choices?.[0]?.message;
    if (!msg) throw new Error(`llama.cpp returned no message: ${JSON.stringify(res.data).slice(0, 200)}`);
    return {
      content: msg.content || '',
      toolCalls: (msg.tool_calls || []).map((tc) => ({
        id: tc.id || 'call',
        type: 'function',
        function: tc.function
      })),
      provider: 'llama.cpp'
    };
  }

  throw new Error('No local LLM runtime available');
}

module.exports = {
  detectRuntime,
  startLlamaServer,
  stopLlamaServer,
  localChat,
  sanitizeMessages,
  listOllamaModels,
  isOllamaRunning,
  findLocalModel,
  findLlamaServer,
  llamaServerPath: paths.llamaServerExe
};
