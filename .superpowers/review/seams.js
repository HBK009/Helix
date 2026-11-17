// A read-only audit of the seams between the main process, the preload bridge and
// the pages. Nothing here changes a file; it reports what is wired to nothing.
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const read = (f) => fs.readFileSync(path.isAbsolute(f) ? f : path.join(root, f), 'utf8');
const uniq = (a) => [...new Set(a)];

const main = read('main.js');
const preload = read('preload.js');
const out = [];
const add = (level, text) => out.push(`${level}  ${text}`);

// Channels the approval broker sends through its injected sender, so they never
// appear as a literal .send() in main.js.
const DYNAMIC_SENDS = new Set(['approval-request', 'approval-closed']);
// Ids a page creates at runtime rather than in its markup.
const RUNTIME_IDS = new Set(['working']);

// ── Channels ──────────────────────────────────────────────
const handle = new Set(uniq([...main.matchAll(/safeHandle\('([^']+)'/g)].map((m) => m[1])));
const listener = new Set(uniq([...main.matchAll(/ipcMain\.on\('([^']+)'/g)].map((m) => m[1])));
const invokes = uniq([...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]));
const sends = uniq([...preload.matchAll(/ipcRenderer\.send\('([^']+)'/g)].map((m) => m[1]));
const listens = uniq([...preload.matchAll(/ipcRenderer\.on\('([^']+)'/g)].map((m) => m[1]));

for (const ch of invokes) if (!handle.has(ch)) add('FAIL', `preload invokes '${ch}' but main has no safeHandle for it`);
for (const ch of sends) if (!listener.has(ch)) add('FAIL', `preload sends '${ch}' but main has no ipcMain.on for it`);
for (const ch of handle) if (!invokes.includes(ch)) add('warn', `main handles '${ch}' but no page can reach it`);

// What main pushes to windows.
const pushed = new Set(uniq([
  ...[...main.matchAll(/\.send\('([^']+)'/g)].map((m) => m[1]),
  ...[...main.matchAll(/broadcast\('([^']+)'/g)].map((m) => m[1])
]));
for (const ch of pushed) if (!listens.includes(ch)) add('warn', `main sends '${ch}' but the preload never forwards it`);
for (const ch of listens) {
  if (pushed.has(ch) || DYNAMIC_SENDS.has(ch)) continue;
  add('warn', `preload listens for '${ch}' but main never sends it`);
}

// ── Bridge methods ────────────────────────────────────────
const methods = new Set([...preload.matchAll(/^  (\w+):/gm)].map((m) => m[1]));
for (const file of fs.readdirSync(path.join(root, 'public')).filter((f) => f.endsWith('.js'))) {
  const src = read(path.join(root, 'public', file));
  const used = uniq([
    ...[...src.matchAll(/\bhelix\.(\w+)/g)].map((m) => m[1]),
    ...[...src.matchAll(/bridge\('(\w+)'/g)].map((m) => m[1])
  ]);
  for (const name of used) if (!methods.has(name)) add('FAIL', `public/${file} calls helix.${name}, which the preload does not expose`);
}

// ── Pages ─────────────────────────────────────────────────
const pages = fs.readdirSync(path.join(root, 'public')).filter((f) => f.endsWith('.html'));
for (const page of pages) {
  const html = read(path.join(root, 'public', page));
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  if (!scripts.length) add('warn', `public/${page} loads no scripts`);
  if (!/script-src 'self'/.test(html)) add('FAIL', `public/${page} lost the CSP`);
  for (const s of scripts) {
    if (!fs.existsSync(path.join(root, 'public', s))) add('FAIL', `public/${page} loads ${s}, which does not exist`);
  }
  // every id a page script looks up should exist in that page
  const script = scripts.find((s) => s.endsWith('.js') && !/^(theme|sfx|avatars|rich|voicekit|network|voiceagent)\.js$/.test(s));
  if (script && script !== 'humanoid.js') {
    const js = read(path.join(root, 'public', script));
    const ids = uniq([...js.matchAll(/\$\('([A-Za-z][\w-]*)'\)/g)].map((m) => m[1]));
    for (const id of ids) {
      if (RUNTIME_IDS.has(id)) continue;
      if (!html.includes(`id="${id}"`)) add('warn', `public/${script} looks up #${id}, missing from ${page}`);
    }
  }
}

// ── Main-process modules a page or the app needs ─────────
for (const mod of ['providers', 'network', 'desktopapps', 'kokoro', 'voice', 'agent', 'tools', 'guard', 'settings', 'paths']) {
  if (!fs.existsSync(path.join(root, 'backend', `${mod}.js`))) add('FAIL', `backend/${mod}.js is missing`);
}

// ── Skills the binary advertises vs what the tool exposes ─
try {
  const apps = require(path.join(root, 'backend', 'desktopapps'));
  const d = apps.describe();
  if (!d.available) add('warn', 'the local-app helper is not installed (desktop_apps will refuse)');
  else add('info', `local-app helper: ${d.path}`);
} catch (err) {
  add('FAIL', `backend/desktopapps.js does not load: ${err.message}`);
}

const counts = out.reduce((acc, line) => ({ ...acc, [line.split(' ')[0]]: (acc[line.split(' ')[0]] || 0) + 1 }), {});
console.log(out.join('\n'));
console.log(`\n${JSON.stringify(counts)}`);
process.exit(out.some((l) => l.startsWith('FAIL')) ? 1 : 0);
