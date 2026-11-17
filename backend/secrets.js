// Helix - Secrets loader
// API keys live in environment variables (or a gitignored .env file), never in
// source code or config.json. This is the only module that knows a key's name,
// including RESPAN_API_KEY, which is the hosted gateway's key rather than a
// model provider's.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ENV_PATH = path.join(ROOT, '.env');

// Every credential Helix accepts, keyed by the provider it belongs to. Adding a
// provider means adding one row here; settings, the UI and the LLM client all
// read this list instead of repeating env-var names.
const PROVIDER_KEYS = [
  { provider: 'mistral', field: 'mistralApiKey', env: 'MISTRAL_API_KEY', label: 'Mistral' },
  { provider: 'openrouter', field: 'openrouterApiKey', env: 'OPENROUTER_API_KEY', label: 'OpenRouter' },
  // Groq is a common OpenAI-compatible custom endpoint. Accept its conventional
  // environment variable as a fallback while keeping HELIX_CUSTOM_API_KEY as the
  // portable setting that the Helix UI manages.
  { provider: 'custom', field: 'customApiKey', env: 'HELIX_CUSTOM_API_KEY', aliases: ['GROQ_API_KEY'], label: 'Custom provider' },
  // Composio - SaaS tool integration platform
  { provider: 'composio', field: 'composioApiKey', env: 'COMPOSIO_API_KEY', label: 'Composio' },
  // Respan's key belongs to no model provider: it authenticates the hosted gateway
  // that providers.js sends chat turns through when it is set. It is registered
  // here so it is read and redacted like every other key, and never reaches a
  // window or a config file.
  { provider: 'respan', field: 'respanApiKey', env: 'RESPAN_API_KEY', label: 'Respan gateway' }
];
const KEY_FIELDS = PROVIDER_KEYS.map((k) => k.field);
const ENV_NAMES = Object.fromEntries(PROVIDER_KEYS.map((k) => [k.field, k.env]));
const FIELD_BY_PROVIDER = Object.fromEntries(PROVIDER_KEYS.map((k) => [k.provider, k.field]));

function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

// Load .env into process.env without overriding variables already set.
function loadEnv(envPath = ENV_PATH) {
  if (!fs.existsSync(envPath)) return {};
  const parsed = parseEnv(fs.readFileSync(envPath, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
  return parsed;
}

// One-time migration: keys found in an old config.json move to .env and are
// stripped from the config object. Returns { config, migrated: [fieldNames] }.
// config.json is only rewritten by the caller after this returns.
function migrateKeysOutOfConfig(config, envPath = ENV_PATH) {
  const found = KEY_FIELDS.filter((f) => typeof config[f] === 'string' && config[f]);
  if (!found.length) return { config, migrated: [] };

  const existing = fs.existsSync(envPath) ? parseEnv(fs.readFileSync(envPath, 'utf8')) : {};
  const lines = [];
  for (const f of found) {
    if (!existing[ENV_NAMES[f]]) lines.push(`${ENV_NAMES[f]}=${config[f]}`);
  }
  if (lines.length) {
    const prefix = fs.existsSync(envPath) && fs.readFileSync(envPath, 'utf8').trim() ? '\n' : '';
    fs.appendFileSync(envPath, prefix + lines.join('\n') + '\n', 'utf8');
  }
  const clean = { ...config };
  for (const f of KEY_FIELDS) delete clean[f];
  return { config: clean, migrated: found };
}

// Remove key fields from any config that is about to be sent to a renderer or
// written to disk.
function stripKeys(config) {
  const clean = { ...config };
  for (const f of KEY_FIELDS) delete clean[f];
  return clean;
}

function getKey(field) {
  const row = PROVIDER_KEYS.find((entry) => entry.field === field);
  if (!row) return '';
  return process.env[row.env] || (row.aliases || []).map((name) => process.env[name]).find(Boolean) || '';
}

// The key a provider will use, read fresh so a key saved during this run works
// immediately. Never returns anything to a renderer.
function keyForProvider(provider) {
  const field = FIELD_BY_PROVIDER[provider];
  return field ? getKey(field) : '';
}

function isConfigured(provider) {
  return Boolean(keyForProvider(provider));
}

// Save or clear one key in .env, keeping every other line (comments included)
// exactly where it was. Returns the env-var name that changed, never the value.
function setEnvValue(name, value, envPath = ENV_PATH) {
  const line = `${name}=${value}`;
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const lines = existing.split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim().startsWith(`${name}=`));
  if (at >= 0) {
    if (value) lines[at] = line;
    else lines.splice(at, 1);
  } else if (value) {
    if (lines.length && lines[lines.length - 1] !== '') lines.push('');
    lines.push(line);
  }
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n');
  const tmp = envPath + '.tmp';
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, envPath);
  process.env[name] = value; // cleared keys must disappear for this run too
  return name;
}

module.exports = {
  loadEnv, parseEnv, migrateKeysOutOfConfig, stripKeys, getKey, keyForProvider, isConfigured, setEnvValue,
  PROVIDER_KEYS, KEY_FIELDS, ENV_NAMES, ENV_PATH
};
