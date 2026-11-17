// Helix - local apps, through the OS accessibility tree.
//
// Vercel Labs' agent-desktop CLI (npm: agent-desktop) reads and operates desktop
// apps through the same accessibility tree screen readers use. A snapshot returns
// JSON in which every actionable element carries a ref; the agent acts on a ref and
// snapshots again to check. There is no pixel matching, and by default no pointer
// movement and no stolen focus.
//
// This module is Helix's only way in: it finds the binary, runs one command at a
// time (never through a shell), parses the single JSON envelope the CLI prints, and
// fails with a message the agent can act on. A snapshot is other apps' content, so
// callers must hand the text back as untrusted data (see guard.wrapUntrusted).

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const DEFAULT_TIMEOUT_MS = 20000;
const MAX_OUTPUT = 6 * 1024 * 1024;
const MAX_TREE = 12000;

const exeName = () => (process.platform === 'win32' ? '.exe' : '');

/**
 * Where the CLI might be, best first: an explicit override, the prebuilt binary the
 * npm package ships for this platform, then the machine's PATH.
 */
function candidates() {
  const list = [];
  const override = String(process.env.HELIX_AGENT_DESKTOP || '').trim();
  if (override) list.push(override);
  const arch = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : process.arch;
  const pkgBin = path.join(__dirname, '..', 'node_modules', 'agent-desktop', 'bin');
  list.push(path.join(pkgBin, `agent-desktop-${process.platform}-${arch}${exeName()}`));
  list.push(path.join(pkgBin, `agent-desktop${exeName()}`));
  list.push(path.join(__dirname, '..', 'node_modules', '.bin', process.platform === 'win32' ? 'agent-desktop.cmd' : 'agent-desktop'));
  return list.filter(Boolean);
}

/** A copy installed on the machine's PATH, which is what a global npm install gives. */
function onPath(name) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const dir of dirs) {
    for (const file of names) {
      const candidate = path.join(dir, file);
      try { if (fs.existsSync(candidate)) return candidate; } catch { /* unreadable */ }
    }
  }
  return null;
}

let cachedBin;
// A test can stand in for the lookup, so the "not installed" path is exercised
// without moving the real binary out of the way.
let binaryOverride;
function findBinary({ fresh = false } = {}) {
  if (binaryOverride !== undefined) return binaryOverride;
  if (cachedBin !== undefined && !fresh) return cachedBin;
  cachedBin = null;
  for (const candidate of candidates()) {
    try { if (fs.existsSync(candidate)) { cachedBin = candidate; break; } } catch { /* unreadable candidate */ }
  }
  if (!cachedBin) cachedBin = onPath('agent-desktop');
  return cachedBin;
}

// The process runner is replaceable so tests never start a real desktop helper.
let runProcess = execFile;
function _setRunner(fn) { runProcess = typeof fn === 'function' ? fn : execFile; }

/** The first JSON object printed, which is the envelope every command documents. */
function parseEnvelope(stdout) {
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && typeof parsed.ok === 'boolean') return parsed;
    } catch { /* a warning line that happens to start with a brace */ }
  }
  return null;
}

/**
 * Run one command. Resolves with the parsed envelope, or with an error of the same
 * shape so a caller never has to branch on transport versus tool failure.
 */
function run(argv, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const bin = findBinary();
  return new Promise((resolve) => {
    if (!bin) {
      resolve({
        ok: false,
        error: {
          code: 'CLI_MISSING',
          message: 'The local-app helper is not installed. Run "npm install agent-desktop" in the Helix folder (or set HELIX_AGENT_DESKTOP), then try again.'
        }
      });
      return;
    }
    runProcess(bin, argv, { timeout: timeoutMs, windowsHide: true, maxBuffer: MAX_OUTPUT }, (err, stdout, stderr) => {
      const envelope = parseEnvelope(stdout);
      if (envelope) return resolve(envelope);
      const stderrText = String(stderr || '').trim();
      // Whatever the helper did print is the only clue there is; keep it rather than
      // reporting a generic failure.
      const printed = String(stdout || '').trim();
      const detail = stderrText || printed || String((err && err.message) || '');
      const timedOut = !!(err && (err.killed || err.signal === 'SIGTERM'));
      resolve({
        ok: false,
        error: {
          code: timedOut ? 'TIMEOUT' : 'NO_ENVELOPE',
          message: timedOut
            ? `agent-desktop did not answer within ${timeoutMs} ms.`
            : (detail || 'agent-desktop printed no result').slice(0, 400)
        }
      });
    });
  });
}

// ── The actions the agent may take ─────────────────────────
// One entry per CLI command Helix exposes. Each returns the argument list, and
// throws for a missing piece rather than running a command that cannot work.
const needApp = (a) => {
  const app = String(a.app || '').trim();
  if (!app) throw new Error('this action needs "app": an application name from list_apps');
  return app;
};
const needRef = (a) => {
  const ref = String(a.ref || '').trim();
  // Refs belong to the snapshot that produced them; a bare @e8 is refused by the CLI.
  if (!/^@[A-Za-z0-9]+:e\d+$/.test(ref)) throw new Error('this action needs "ref" exactly as a snapshot printed it, e.g. @s8f3k2p9:e8');
  return ref;
};
const withApp = (argv, a) => {
  const app = String(a.app || '').trim();
  return app ? [...argv, '--app', app] : argv;
};

const ACTIONS = {
  list_apps: () => ['list-apps'],
  list_windows: (a) => withApp(['list-windows'], a),
  snapshot: (a) => {
    const argv = ['snapshot', '--app', needApp(a)];
    // Interactive elements are what an agent can act on; the full tree is noise
    // unless someone asks for it.
    if (a.interactive_only === false) argv.push('--compact');
    else argv.push('-i', '--compact');
    if (a.window_id) argv.push('--window-id', String(a.window_id));
    return argv;
  },
  click: (a) => ['click', needRef(a)],
  type: (a) => {
    const text = String(a.text ?? '');
    if (!text) throw new Error('type needs "text"');
    return ['type', needRef(a), text];
  },
  set_value: (a) => {
    const text = String(a.text ?? '');
    if (!text) throw new Error('set_value needs "text" as the new value');
    return ['set-value', needRef(a), text];
  },
  press: (a) => {
    const key = String(a.key || '').trim();
    if (!key) throw new Error('press needs "key", e.g. "ctrl+s" or "return"');
    return withApp(['press', key], a);
  },
  focus_window: (a) => {
    if (a.window_id) return ['focus-window', '--window-id', String(a.window_id)];
    return ['focus-window', '--app', needApp(a)];
  },
  launch: (a) => ['launch', needApp(a)],
  close_app: (a) => ['close-app', needApp(a)]
};

const ACTIONS_NEEDING_APP = ['snapshot', 'launch', 'close_app', 'focus_window'];

/** Compact a snapshot tree into the text the model actually gets. */
function snapshotText(data) {
  const tree = data && data.tree !== undefined ? data.tree : data;
  const json = JSON.stringify(tree, null, 1);
  return json.length > MAX_TREE ? `${json.slice(0, MAX_TREE)}\n… truncated; use snapshot with a root ref to look at one region` : json;
}

/**
 * Run one named action. Resolves `{ success, action, ... }`; on failure the CLI's
 * own error code, suggestion and retry disposition travel with the message, because
 * that is what tells the agent whether to snapshot again or stop.
 */
async function execute(args = {}) {
  const action = String(args.action || '').trim();
  const build = ACTIONS[action];
  if (!build) return { success: false, action, error: `unknown action "${action}" (use ${Object.keys(ACTIONS).join(', ')})` };

  let argv;
  try { argv = build(args); } catch (err) { return { success: false, action, error: err.message }; }

  const envelope = await run(argv, { timeoutMs: Number.isFinite(args.timeout_ms) ? Math.min(60000, Math.max(1000, args.timeout_ms)) : DEFAULT_TIMEOUT_MS });
  if (!envelope.ok) {
    const e = envelope.error || {};
    return {
      success: false,
      action,
      error: e.message || 'agent-desktop refused the action',
      code: e.code,
      suggestion: e.suggestion,
      retry_safe: !!(e.disposition && e.disposition.retry === 'safe')
    };
  }

  const data = envelope.data || {};
  if (action === 'snapshot') {
    return {
      success: true,
      action,
      app: data.app,
      window: data.window && { id: data.window.id, title: data.window.title },
      snapshot_id: data.snapshot_id,
      ref_count: data.ref_count,
      complete: data.complete,
      tree: snapshotText(data)
    };
  }
  if (action === 'list_apps') return { success: true, action, apps: (data.apps || []).map((a) => a.name).filter(Boolean) };
  if (action === 'list_windows') return { success: true, action, windows: data.windows || data };
  return { success: true, action, result: data };
}

/** Whether the helper is present, for Settings and the System page. */
function describe() {
  const bin = findBinary();
  return {
    available: !!bin,
    path: bin || null,
    install: bin ? null : 'npm install agent-desktop  (or set HELIX_AGENT_DESKTOP to the binary)',
    actions: Object.keys(ACTIONS),
    needsApp: ACTIONS_NEEDING_APP
  };
}

// Tests own the process runner and the cached lookup.
function _reset() { cachedBin = undefined; binaryOverride = undefined; runProcess = execFile; }
function _setBinary(value) { binaryOverride = value; }

module.exports = {
  execute, run, describe, findBinary, onPath, parseEnvelope, snapshotText, ACTIONS,
  _setRunner, _setBinary, _reset, DEFAULT_TIMEOUT_MS
};
