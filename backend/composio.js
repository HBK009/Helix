// Helix - Composio Integration
// Hybrid layer: Composio for cloud/SaaS apps + local tools for desktop/offline
// https://docs.composio.dev
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const paths = require('./paths');

const COMPOSIO_DIR = path.join(paths.dataDir, 'composio');
const SESSIONS_FILE = path.join(COMPOSIO_DIR, 'sessions.json');
const CACHE_FILE = path.join(COMPOSIO_DIR, 'tool-cache.json');

function ensureDir() {
  fs.mkdirSync(COMPOSIO_DIR, { recursive: true });
}

function loadSessions() {
  try {
    return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
  } catch {
    return { sessions: {} };
  }
}

function saveSessions(data) {
  ensureDir();
  const tmp = SESSIONS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, SESSIONS_FILE);
}

function loadCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch {
    return { tools: {}, toolkits: {}, fetchedAt: 0 };
  }
}

function saveCache(data) {
  ensureDir();
  const tmp = CACHE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, CACHE_FILE);
}

// Python command for Composio SDK
function pythonCmd() {
  const venv = paths.venvPython;
  if (fs.existsSync(venv)) return venv;
  return process.platform === 'win32' ? 'python' : 'python3';
}

// Safe environment (no secrets)
function safeEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/(KEY|TOKEN|SECRET|PASSWORD|API)/i.test(k)) env[k] = v;
  }
  return env;
}

// Check if Composio is available
async function checkComposio() {
  return new Promise((resolve) => {
    const proc = execFile(pythonCmd(), ['-c', 'import composio; print(composio.__version__)'], {
      timeout: 10000,
      windowsHide: true,
      env: safeEnv()
    }, (err, stdout, stderr) => {
      if (err) {
        resolve({ available: false, error: String(stderr || err.message).slice(0, 200) });
      } else {
        resolve({ available: true, version: stdout.trim() });
      }
    });
  });
}

// Get available toolkits from Composio
async function getToolkits(forceRefresh = false) {
  const cache = loadCache();
  const now = Date.now();
  const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

  if (!forceRefresh && cache.toolkits && (now - cache.fetchedAt) < CACHE_TTL) {
    return { toolkits: cache.toolkits, cached: true };
  }

  return new Promise((resolve) => {
    const script = `
import json
import os
from composio import Composio

api_key = os.getenv('COMPOSIO_API_KEY')
if not api_key:
    print(json.dumps({"error": "COMPOSIO_API_KEY not set"}))
    exit(0)

try:
    composio = Composio(api_key=api_key)
    toolkits = composio.toolkits.get()
    print(json.dumps({"toolkits": toolkits}))
except Exception as e:
    print(json.dumps({"error": str(e)}))
`;
    const tmpFile = path.join(os.tmpdir(), `helix_composio_toolkits_${Date.now()}.py`);
    fs.writeFileSync(tmpFile, script, 'utf8');

    const proc = execFile(pythonCmd(), [tmpFile], {
      timeout: 30000,
      windowsHide: true,
      env: { ...process.env, ...safeEnv() }
    }, (err, stdout, stderr) => {
      try { fs.unlinkSync(tmpFile); } catch {}
      if (err) {
        resolve({ toolkits: {}, error: String(stderr || err.message).slice(0, 500) });
        return;
      }
      try {
        const result = JSON.parse(stdout.trim().split('\n').pop() || '{}');
        if (result.toolkits) {
          cache.toolkits = result.toolkits;
          cache.fetchedAt = now;
          saveCache(cache);
          resolve({ toolkits: result.toolkits, cached: false });
        } else {
          resolve({ toolkits: {}, error: result.error || 'Unknown error' });
        }
      } catch (e) {
        resolve({ toolkits: {}, error: 'Failed to parse Composio response' });
      }
    });
  });
}

// Create or get a user session
async function createSession(userId, toolkits = []) {
  const sessions = loadSessions();
  let session = sessions.sessions[userId];

  if (!session || forceNew) {
    return new Promise((resolve) => {
      const script = `
import json
import os
from composio import Composio

api_key = os.getenv('COMPOSIO_API_KEY')
if not api_key:
    print(json.dumps({"error": "COMPOSIO_API_KEY not set"}))
    exit(0)

try:
    composio = Composio(api_key=api_key)
    session = composio.sessions.create(
        user_id="${userId}",
        toolkits=${JSON.stringify(toolkits)}
    )
    print(json.dumps({
        "session_id": session.session_id,
        "user_id": session.user_id,
        "toolkits": session.toolkits,
        "connected_accounts": session.connected_accounts
    }))
except Exception as e:
    print(json.dumps({"error": str(e)}))
`;
      const tmpFile = path.join(os.tmpdir(), `helix_composio_session_${Date.now()}.py`);
      fs.writeFileSync(tmpFile, script, 'utf8');

      const proc = execFile(pythonCmd(), [tmpFile], {
        timeout: 30000,
        windowsHide: true,
        env: { ...process.env, ...safeEnv() }
      }, (err, stdout, stderr) => {
        try { fs.unlinkSync(tmpFile); } catch {}
        if (err) {
          resolve({ success: false, error: String(stderr || err.message).slice(0, 500) });
          return;
        }
        try {
          const result = JSON.parse(stdout.trim().split('\n').pop() || '{}');
          if (result.session_id) {
            sessions.sessions[userId] = result;
            saveSessions(sessions);
            resolve({ success: true, session: result });
          } else {
            resolve({ success: false, error: result.error || 'Failed to create session' });
          }
        } catch (e) {
          resolve({ success: false, error: 'Failed to parse session response' });
        }
      });
    });
  }

  return { success: true, session, cached: true };
}

// Get tools for a session
async function getSessionTools(userId, toolkits = []) {
  const sessions = loadSessions();
  let session = sessions.sessions[userId];

  if (!session) {
    const created = await createSession(userId, toolkits);
    if (!created.success) return created;
    session = created.session;
  }

  return new Promise((resolve) => {
    const script = `
import json
import os
from composio import Composio

api_key = os.getenv('COMPOSIO_API_KEY')
if not api_key:
    print(json.dumps({"error": "COMPOSIO_API_KEY not set"}))
    exit(0)

try:
    composio = Composio(api_key=api_key)
    session = composio.sessions.get(user_id="${userId}")
    tools = session.tools()
    print(json.dumps({"tools": tools}))
except Exception as e:
    print(json.dumps({"error": str(e)}))
`;
    const tmpFile = path.join(os.tmpdir(), `helix_composio_tools_${Date.now()}.py`);
    fs.writeFileSync(tmpFile, script, 'utf8');

    const proc = execFile(pythonCmd(), [tmpFile], {
      timeout: 30000,
      windowsHide: true,
      env: { ...process.env, ...safeEnv() }
    }, (err, stdout, stderr) => {
      try { fs.unlinkSync(tmpFile); } catch {}
      if (err) {
        resolve({ tools: [], error: String(stderr || err.message).slice(0, 500) });
        return;
      }
      try {
        const result = JSON.parse(stdout.trim().split('\n').pop() || '{}');
        resolve({ tools: result.tools || [], error: result.error });
      } catch (e) {
        resolve({ tools: [], error: 'Failed to parse tools response' });
      }
    });
  });
}

// Execute a Composio tool
async function executeTool(userId, toolSlug, args = {}) {
  const sessions = loadSessions();
  const session = sessions.sessions[userId];

  if (!session) {
    return { success: false, error: `No Composio session for user ${userId}. Run create_composio_session first.` };
  }

  return new Promise((resolve) => {
    const script = `
import json
import os
from composio import Composio

api_key = os.getenv('COMPOSIO_API_KEY')
if not api_key:
    print(json.dumps({"error": "COMPOSIO_API_KEY not set"}))
    exit(0)

try:
    composio = Composio(api_key=api_key)
    session = composio.sessions.get(user_id="${userId}")
    result = session.execute(tool_slug="${toolSlug}", arguments=${JSON.stringify(args)})
    print(json.dumps({"success": True, "result": result}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
    const tmpFile = path.join(os.tmpdir(), `helix_composio_exec_${Date.now()}.py`);
    fs.writeFileSync(tmpFile, script, 'utf8');

    const proc = execFile(pythonCmd(), [tmpFile], {
      timeout: 120000, // 2 min for tool execution
      windowsHide: true,
      env: { ...process.env, ...safeEnv() }
    }, (err, stdout, stderr) => {
      try { fs.unlinkSync(tmpFile); } catch {}
      if (err) {
        resolve({ success: false, error: String(stderr || err.message).slice(0, 500) });
        return;
      }
      try {
        const result = JSON.parse(stdout.trim().split('\n').pop() || '{}');
        resolve(result);
      } catch (e) {
        resolve({ success: false, error: 'Failed to parse execution response' });
      }
    });
  });
}

// Check if user has connected accounts for a toolkit
async function checkConnections(userId, toolkit) {
  const sessions = loadSessions();
  const session = sessions.sessions[userId];

  if (!session) return { connected: false };

  return new Promise((resolve) => {
    const script = `
import json
import os
from composio import Composio

api_key = os.getenv('COMPOSIO_API_KEY')
if not api_key:
    print(json.dumps({"error": "COMPOSIO_API_KEY not set"}))
    exit(0)

try:
    composio = Composio(api_key=api_key)
    session = composio.sessions.get(user_id="${userId}")
    accounts = session.connected_accounts
    connected = any(acc.toolkit == "${toolkit}" for acc in accounts)
    print(json.dumps({"connected": connected, "accounts": accounts}))
except Exception as e:
    print(json.dumps({"error": str(e)}))
`;
    const tmpFile = path.join(os.tmpdir(), `helix_composio_conn_${Date.now()}.py`);
    fs.writeFileSync(tmpFile, script, 'utf8');

    const proc = execFile(pythonCmd(), [tmpFile], {
      timeout: 30000,
      windowsHide: true,
      env: { ...process.env, ...safeEnv() }
    }, (err, stdout, stderr) => {
      try { fs.unlinkSync(tmpFile); } catch {}
      if (err) {
        resolve({ connected: false, error: String(stderr || err.message).slice(0, 500) });
        return;
      }
      try {
        const result = JSON.parse(stdout.trim().split('\n').pop() || '{}');
        resolve(result);
      } catch (e) {
        resolve({ connected: false, error: 'Failed to parse connections response' });
      }
    });
  });
}

// Get connection URL for OAuth
async function getConnectionUrl(userId, toolkit) {
  return new Promise((resolve) => {
    const script = `
import json
import os
from composio import Composio

api_key = os.getenv('COMPOSIO_API_KEY')
if not api_key:
    print(json.dumps({"error": "COMPOSIO_API_KEY not set"}))
    exit(0)

try:
    composio = Composio(api_key=api_key)
    session = composio.sessions.get(user_id="${userId}")
    connection = session.connect(toolkit="${toolkit}")
    print(json.dumps({"redirect_url": connection.redirect_url, "connection_id": connection.connection_id}))
except Exception as e:
    print(json.dumps({"error": str(e)}))
`;
    const tmpFile = path.join(os.tmpdir(), `helix_composio_url_${Date.now()}.py`);
    fs.writeFileSync(tmpFile, script, 'utf8');

    const proc = execFile(pythonCmd(), [tmpFile], {
      timeout: 30000,
      windowsHide: true,
      env: { ...process.env, ...safeEnv() }
    }, (err, stdout, stderr) => {
      try { fs.unlinkSync(tmpFile); } catch {}
      if (err) {
        resolve({ success: false, error: String(stderr || err.message).slice(0, 500) });
        return;
      }
      try {
        const result = JSON.parse(stdout.trim().split('\n').pop() || '{}');
        resolve(result);
      } catch (e) {
        resolve({ success: false, error: 'Failed to parse connection URL response' });
      }
    });
  });
}

// Convert Composio tools to Helix tool definitions
function composioToolsToHelix(tools) {
  return tools.map(t => ({
    type: 'function',
    function: {
      name: `composio_${t.slug.toLowerCase()}`,
      description: `[Composio/${t.toolkit}] ${t.description || t.name}`,
      parameters: t.parameters || { type: 'object', properties: {} }
    }
  }));
}

module.exports = {
  checkComposio,
  getToolkits,
  createSession,
  getSessionTools,
  executeTool,
  checkConnections,
  getConnectionUrl,
  composioToolsToHelix,
  SESSIONS_FILE,
  CACHE_FILE,
  COMPOSIO_DIR
};