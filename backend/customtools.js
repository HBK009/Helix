// Helix - Custom tools (dynamic tool expansion)
// Helix can write small Python tools, save them in tools/, and register them so
// they show up as real tools (custom_<name>) on later turns and sessions.
//
// Safety model: the user reviews the full code before it is saved; the file is
// hash-bound to that approval (edited files refuse to run); each tool runs as a
// separate Python process with no API keys in its environment, a timeout and an
// output cap; running one asks for approval unless the user chose "Always allow".
// Python is not sandboxed, so reading the code before approving is the real check.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const paths = require('./paths');

const NAME_RE = /^[a-z][a-z0-9_]{2,39}$/;
const PARAM_RE = /^[a-z][a-z0-9_]{0,29}$/;
const MAX_CODE = 3000;          // small enough to be reviewed in one dialog
const MAX_PARAMS = 8;
const MAX_OUTPUT = 4000;
const TIMEOUT_MS = 30000;

const FORBIDDEN = [
  ['dynamic code execution (exec/eval/compile)', /\b(exec|eval|compile)\s*\(/],
  ['obfuscation (__import__/base64/marshal)', /(__import__|b64decode|marshal|codecs\.decode|bytes\.fromhex)/],
  ['reading Helix secrets', /(MISTRAL|OPENROUTER)_API_KEY|\.env\b|config\.json/i],
  ['editing the tool registry', /registry\.json/i]
];

function toolsDir() { return process.env.HELIX_TOOLS_DIR || path.join(__dirname, '..', 'tools'); }
function registryPath() { return path.join(toolsDir(), 'registry.json'); }
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

function loadRegistry() {
  try {
    const reg = JSON.parse(fs.readFileSync(registryPath(), 'utf8'));
    if (reg && typeof reg.tools === 'object') return reg;
  } catch { /* first use */ }
  return { tools: {} };
}

function saveRegistry(reg) {
  fs.mkdirSync(toolsDir(), { recursive: true });
  const tmp = registryPath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 2));
  fs.renameSync(tmp, registryPath());
}

// Python lookup: explicit override, then the venv Helix already uses, then PATH.
// Nothing is installed automatically. The venv location lives in paths.js.
function pythonCmd() {
  const venv = paths.venvPython;
  if (fs.existsSync(venv)) return venv;
  return process.platform === 'win32' ? 'python' : 'python3';
}

// Environment for child processes: nothing that looks like a secret.
function safeEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/(KEY|TOKEN|SECRET|PASSWORD)/i.test(k)) env[k] = v;
  return env;
}

function validateSpec(spec = {}) {
  const { name, description, parameters = {}, code } = spec;
  if (typeof name !== 'string' || !NAME_RE.test(name)) return 'name must be lowercase letters, digits and underscores (3-40 chars, starting with a letter)';
  if (typeof description !== 'string' || description.trim().length < 10 || description.length > 200) return 'description must be 10-200 characters';
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return 'parameters must be an object like {"city": "name of the city"}';
  const keys = Object.keys(parameters);
  if (keys.length > MAX_PARAMS) return `at most ${MAX_PARAMS} parameters`;
  for (const k of keys) {
    if (!PARAM_RE.test(k)) return `bad parameter name "${k}"`;
    if (typeof parameters[k] !== 'string' || parameters[k].length > 120) return `parameter "${k}" needs a short text description`;
  }
  if (typeof code !== 'string' || code.trim().length < 20) return 'code is missing or too short';
  if (code.length > MAX_CODE) return `code is ${code.length} characters; keep tools under ${MAX_CODE} so they can be reviewed`;
  for (const [what, re] of FORBIDDEN) if (re.test(code)) return `code uses something not allowed: ${what}`;
  return null;
}

function create(spec) {
  const bad = validateSpec(spec);
  if (bad) return { success: false, error: `Tool not saved: ${bad}.` };
  const reg = loadRegistry();
  const prev = reg.tools[spec.name];
  const file = `${spec.name}.py`;
  fs.mkdirSync(toolsDir(), { recursive: true });
  fs.writeFileSync(path.join(toolsDir(), file), spec.code, 'utf8');
  const now = new Date().toISOString();
  reg.tools[spec.name] = {
    description: spec.description.trim(),
    parameters: spec.parameters || {},
    file,
    sha256: sha(spec.code),
    trusted: false,                 // an edit always resets trust
    createdAt: prev ? prev.createdAt : now,
    updatedAt: now
  };
  saveRegistry(reg);
  return {
    success: true,
    tool_name: `custom_${spec.name}`,
    updated: !!prev,
    note: `Saved. It is now available as custom_${spec.name}; call it with its parameters.`
  };
}

function remove(name) {
  const reg = loadRegistry();
  const t = reg.tools[name];
  if (!t) return { success: false, error: `No custom tool named "${name}".` };
  try { fs.unlinkSync(path.join(toolsDir(), t.file)); } catch { /* already gone */ }
  delete reg.tools[name];
  saveRegistry(reg);
  return { success: true, removed: name };
}

function exists(name) { return !!loadRegistry().tools[name]; }

// Trusted only if the user chose "Always allow" AND the file is unchanged.
function isTrusted(name) {
  const t = loadRegistry().tools[name];
  if (!t || !t.trusted) return false;
  try { return sha(fs.readFileSync(path.join(toolsDir(), t.file), 'utf8')) === t.sha256; } catch { return false; }
}

function trust(name) {
  const reg = loadRegistry();
  if (!reg.tools[name]) return false;
  reg.tools[name].trusted = true;
  saveRegistry(reg);
  return true;
}

function untrust(name) {
  const reg = loadRegistry();
  if (!reg.tools[name]) return false;
  reg.tools[name].trusted = false;
  saveRegistry(reg);
  return true;
}

// Summary for the settings window (no code, just what the user needs to manage tools).
function list() {
  return Object.entries(loadRegistry().tools).map(([name, t]) => ({
    name, description: t.description, parameters: Object.keys(t.parameters || {}),
    trusted: isTrusted(name), updatedAt: t.updatedAt
  }));
}

function toolDefs() {
  const reg = loadRegistry();
  return Object.entries(reg.tools).map(([name, t]) => ({
    type: 'function',
    function: {
      name: `custom_${name}`,
      description: `[custom tool] ${t.description}`,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(Object.entries(t.parameters || {}).map(([k, d]) => [k, { type: 'string', description: d }])),
        required: Object.keys(t.parameters || {})
      }
    }
  }));
}

function run(name, args) {
  return new Promise((resolve) => {
    const t = loadRegistry().tools[name];
    if (!t) return resolve({ success: false, error: `No custom tool named "${name}".` });
    const file = path.join(toolsDir(), t.file);
    let code;
    try { code = fs.readFileSync(file, 'utf8'); } catch { return resolve({ success: false, error: 'The tool file is missing.' }); }
    if (sha(code) !== t.sha256) {
      return resolve({ success: false, error: 'This tool file changed after it was approved, so it will not run. Recreate it with create_tool.' });
    }
    const child = execFile(pythonCmd(), [file], {
      timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, cwd: toolsDir(), env: safeEnv(), windowsHide: true
    }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') return resolve({ success: false, error: 'Python was not found. Install Python 3 or set HELIX_PYTHON to its path.' });
        if (err.killed) return resolve({ success: false, error: `The tool timed out after ${TIMEOUT_MS / 1000}s.` });
        return resolve({ success: false, error: String(stderr || err.message).slice(-1500) });
      }
      resolve({ success: true, output: String(stdout || '(no output)').slice(0, MAX_OUTPUT) });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(args || {}));
  });
}

module.exports = { create, remove, run, exists, isTrusted, trust, untrust, list, toolDefs, validateSpec, pythonCmd, safeEnv, toolsDir, MAX_CODE };
