// Helix - Desktop support: live system numbers, a locked-down file browser,
// log retention and storage sizes. Pure Node, so it is unit-tested without Electron.
const fs = require('fs');
const os = require('os');
const path = require('path');

// ── CPU / memory / disk ──
let lastCpu = null;
function cpuTotals() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

function cpuPercent() {
  const now = cpuTotals();
  const prev = lastCpu;
  lastCpu = now;
  if (!prev) return 0;
  const total = now.total - prev.total;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - (now.idle - prev.idle) / total) * 100)));
}

async function diskUsage(dir = os.homedir()) {
  try {
    const s = await fs.promises.statfs(dir);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { total, free, used: total - free };
  } catch { return null; }
}

function networkUp() {
  return Object.values(os.networkInterfaces()).flat().some((i) => i && !i.internal && i.family === 'IPv4');
}

async function systemSnapshot() {
  const total = os.totalmem(), free = os.freemem();
  return {
    cpu: cpuPercent(),
    cpuCount: os.cpus().length,
    cpuModel: (os.cpus()[0] || {}).model || 'CPU',
    memory: { total, used: total - free },
    appMemory: process.memoryUsage().rss,
    disk: await diskUsage(),
    network: networkUp(),
    uptime: os.uptime(),
    host: os.hostname(),
    platform: `${os.platform()} ${os.arch()}`
  };
}

// ── Files (read-only browsing inside a few folders) ──
// A path is secret when a name *inside the requested root* looks like a secret.
// Only the segments below the root are inspected, so a root that itself lives
// under a sensitive-looking folder (a temp folder under AppData, a checkout
// under .git) still works, while browsing *into* such a folder is refused.
const SENSITIVE = /(\.env\b|config\.json|id_rsa|credential|passwd|password|login data|cookies|secrets?\b|token)/i;
const SENSITIVE_DIR = new Set(['.ssh', '.aws', '.gnupg', '.git', 'appdata']);
function isSensitiveName(name) {
  return SENSITIVE.test(name) || SENSITIVE_DIR.has(String(name).toLowerCase());
}
function hasSensitiveSegment(rel) {
  return String(rel).split(/[\\/]+/).some((seg) => seg && seg !== '..' && isSensitiveName(seg));
}
const TEXT_EXT = new Set(['.txt', '.md', '.json', '.csv', '.log', '.js', '.ts', '.tsx', '.jsx', '.py', '.html', '.css', '.xml', '.yml', '.yaml', '.ini', '.cfg', '.toml', '.bat', '.ps1', '.sh', '.c', '.cpp', '.h', '.java', '.rs', '.go', '.sql', '.kicad_sch', '.kicad_pcb', '.net']);
const MAX_ENTRIES = 400;
const MAX_PREVIEW_BYTES = 20 * 1024;
const MAX_PREVIEW_FILE = 2 * 1024 * 1024;

function realOrNull(p) { try { return fs.realpathSync(p); } catch { return null; } }
function inside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// roots: [{ id, label, path }]. Returns the real path if it is inside a root and not secret.
function resolveSafe(roots, p) {
  if (typeof p !== 'string' || !p || p.includes('\0')) return null;
  const real = realOrNull(path.resolve(p));
  if (!real) return null;
  for (const r of roots) {
    const rr = realOrNull(r.path);
    if (!rr || !inside(rr, real)) continue;
    const rel = path.relative(rr, real);
    return rel && hasSensitiveSegment(rel) ? null : real;
  }
  return null;
}

function existingRoots(roots) {
  return roots.filter((r) => r && r.path && realOrNull(r.path)).map((r) => ({ ...r, path: realOrNull(r.path) }));
}

function listDir(roots, p) {
  const real = resolveSafe(roots, p);
  if (!real) return { success: false, error: 'That folder is not available.' };
  let names;
  try { names = fs.readdirSync(real, { withFileTypes: true }); } catch (err) { return { success: false, error: err.code === 'EACCES' ? 'Permission denied.' : 'Could not read that folder.' }; }
  const entries = [];
  for (const d of names) {
    if (isSensitiveName(d.name)) continue;
    const full = path.join(real, d.name);
    try {
      const st = fs.statSync(full);
      entries.push({ name: d.name, path: full, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs, ext: st.isDirectory() ? '' : path.extname(d.name).toLowerCase() });
    } catch { /* unreadable entry: skip */ }
  }
  entries.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { success: true, path: real, parent: parentWithin(roots, real), entries: entries.slice(0, MAX_ENTRIES), truncated: entries.length > MAX_ENTRIES };
}

function parentWithin(roots, real) {
  const parent = path.dirname(real);
  return parent !== real && resolveSafe(roots, parent) ? parent : null;
}

function preview(roots, p) {
  const real = resolveSafe(roots, p);
  if (!real) return { success: false, error: 'That file is not available.' };
  let st;
  try { st = fs.statSync(real); } catch { return { success: false, error: 'Could not read that file.' }; }
  if (!st.isFile()) return { success: false, error: 'That is a folder.' };
  if (!TEXT_EXT.has(path.extname(real).toLowerCase())) return { success: true, previewable: false, size: st.size };
  if (st.size > MAX_PREVIEW_FILE) return { success: true, previewable: false, size: st.size, note: 'Too large to preview.' };
  const fd = fs.openSync(real, 'r');
  try {
    const buf = Buffer.alloc(Math.min(st.size, MAX_PREVIEW_BYTES));
    fs.readSync(fd, buf, 0, buf.length, 0);
    if (buf.includes(0)) return { success: true, previewable: false, size: st.size, note: 'Binary file.' };
    return { success: true, previewable: true, text: buf.toString('utf8'), truncated: st.size > buf.length, size: st.size };
  } finally { fs.closeSync(fd); }
}

// ── Log retention and storage ──
// Drops JSON-lines entries older than `days` (0 keeps everything). Returns how many were removed.
function pruneLog(file, days, now = Date.now()) {
  if (!days || days <= 0) return 0;
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { return 0; }
  const cutoff = now - days * 86400000;
  const kept = lines.filter((l) => { try { const t = Date.parse(JSON.parse(l).ts); return !Number.isFinite(t) || t >= cutoff; } catch { return true; } });
  if (kept.length === lines.length) return 0;
  fs.writeFileSync(file, kept.length ? kept.join('\n') + '\n' : '');
  return lines.length - kept.length;
}

const STORAGE_FILES = {
  sessions: ['sessions.json'],
  memory: ['helix-memory.json'],
  logs: ['audit.log', 'learning.log'],
  reminders: ['routines.json']
};

function storageInfo(dataDir, toolsDir) {
  const size = (f) => { try { return fs.statSync(path.join(dataDir, f)).size; } catch { return 0; } };
  const dirSize = (d) => { try { return fs.readdirSync(d).reduce((n, f) => { try { return n + fs.statSync(path.join(d, f)).size; } catch { return n; } }, 0); } catch { return 0; } };
  const out = {};
  for (const [k, files] of Object.entries(STORAGE_FILES)) out[k] = files.reduce((n, f) => n + size(f), 0);
  out.tools = toolsDir ? dirSize(toolsDir) : 0;
  out.total = Object.values(out).reduce((a, b) => a + b, 0);
  return out;
}

// Empty one kind of stored data (kept as an empty valid file).
function clearStorage(dataDir, kind) {
  if (!['sessions', 'logs'].includes(kind)) return { success: false, error: 'Unknown storage kind.' };
  let removed = 0;
  for (const f of STORAGE_FILES[kind]) {
    const p = path.join(dataDir, f);
    if (!fs.existsSync(p)) continue;
    removed++;
    fs.writeFileSync(p, f.endsWith('.json') ? '[]' : '');
  }
  return { success: true, cleared: removed };
}

// localllm.detectRuntime() returns { kind: 'llama.cpp' | 'ollama' | 'none', ... }.
function describeLocalRuntime(rt) {
  if (!rt || !rt.kind || rt.kind === 'none') return { running: false, detail: (rt && rt.reason) || null };
  const model = Array.isArray(rt.models) && rt.models.length ? ` · ${typeof rt.models[0] === 'string' ? rt.models[0] : rt.models[0].name || ''}`.trimEnd() : '';
  return { running: true, detail: `${rt.kind}${model}` };
}

module.exports = { describeLocalRuntime, systemSnapshot, cpuPercent, resolveSafe, existingRoots, listDir, preview, pruneLog, storageInfo, clearStorage, SENSITIVE, isSensitiveName, TEXT_EXT };
