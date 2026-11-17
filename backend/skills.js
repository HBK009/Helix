// Helix - Skills registry
// A skill is a file in skills/: a .js module that exports run(input), or a .txt
// file of plain instructions. Each one is offered to the model as a tool named
// custom_skill_<name>.
//
// Safety model:
//  - Listing a skill never runs it (descriptions come from the file text).
//  - A .js skill runs in its own Node process (skillrunner.js) with no API keys in
//    its environment, a timeout and an output cap. Node is not a sandbox, so the
//    real protection is that the guard asks before the first run, shows the code,
//    and "Always allow" is tied to the file's hash (an edit asks again).
//  - Names are validated everywhere, so a model cannot point a skill at another path.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const customtools = require('./customtools');

const NAME_RE = /^[a-z][a-z0-9_]{2,39}$/;
const MAX_DESC = 400;
const MAX_CODE = 8000;
const MAX_OUTPUT = 8000;

const skillsDir = () => {
  const dir = process.env.HELIX_SKILLS_DIR || path.join(__dirname, '..', 'skills');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const trustFile = () => path.join(skillsDir(), '.trust.json');
const timeoutMs = () => Number(process.env.HELIX_SKILL_TIMEOUT_MS) > 0 ? Number(process.env.HELIX_SKILL_TIMEOUT_MS) : 15000;
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const validName = (name) => typeof name === 'string' && NAME_RE.test(name);

function readTrust() { try { return JSON.parse(fs.readFileSync(trustFile(), 'utf8')) || {}; } catch { return {}; } }

// Where a skill lives: a .js module wins over a .txt of the same name.
function locate(name) {
  if (!validName(name)) return null;
  const dir = skillsDir();
  for (const [ext, kind] of [['.js', 'js'], ['.txt', 'text']]) {
    const file = path.join(dir, name + ext);
    if (fs.existsSync(file)) return { name, file, kind };
  }
  return null;
}

function readText(name) {
  const hit = locate(name);
  if (!hit) return null;
  try { return fs.readFileSync(hit.file, 'utf8'); } catch { return null; }
}

function list() {
  const out = [];
  try {
    for (const entry of fs.readdirSync(skillsDir())) {
      const m = /^(.+)\.(js|txt)$/.exec(entry);
      if (m && validName(m[1]) && !out.some((e) => e.name === m[1])) out.push({ name: m[1], file: entry });
    }
  } catch { /* unreadable folder: no skills */ }
  return out;
}

const exists = (name) => !!locate(name);
const kind = (name) => (locate(name) || {}).kind || null;

// A description read from the file text. Nothing is executed or required here.
function describe(name) {
  const hit = locate(name);
  const text = readText(name);
  if (!hit || text === null) return null;
  let description = text.trim();
  if (hit.kind === 'js') {
    const m = /^\s*(?:\/\/\s*(.+)|\/\*+\s*([\s\S]*?)\*\/)/.exec(text);
    description = m ? (m[1] || m[2]).replace(/\s*\n\s*\*?\s*/g, ' ').trim() : `JavaScript skill ${name}`;
  }
  return { name, file: path.basename(hit.file), type: hit.kind, description: description.slice(0, 800) };
}

// What the approval dialog shows: the start of the code the user is allowing.
const preview = (name) => (readText(name) || '').slice(0, 800);

function isTrusted(name) {
  const hit = locate(name);
  if (!hit) return false;
  if (hit.kind === 'text') return true;           // instructions only, nothing runs
  const text = readText(name);
  return text !== null && readTrust()[name] === sha(text);
}

function trust(name) {
  const text = readText(name);
  if (!locate(name) || text === null) return false;
  const all = readTrust();
  all[name] = sha(text);
  fs.writeFileSync(trustFile(), JSON.stringify(all, null, 2));
  return true;
}

function untrust(name) {
  const all = readTrust();
  if (!(name in all)) return false;
  delete all[name];
  fs.writeFileSync(trustFile(), JSON.stringify(all, null, 2));
  return true;
}

function saveJs(name, code) {
  if (!validName(name)) return { success: false, error: 'bad skill name' };
  if (typeof code !== 'string' || code.trim().length < 20) return { success: false, error: 'code too short' };
  if (code.length > MAX_CODE) return { success: false, error: `code is ${code.length} chars; keep under ${MAX_CODE}` };
  fs.writeFileSync(path.join(skillsDir(), `${name}.js`), code, 'utf8');
  return { success: true, name, file: `${name}.js` };
}

function saveText(name, text) {
  if (!validName(name)) return { success: false, error: 'bad skill name' };
  if (typeof text !== 'string' || text.trim().length < 10) return { success: false, error: 'text too short' };
  if (text.length > MAX_DESC) return { success: false, error: 'text too long' };
  fs.writeFileSync(path.join(skillsDir(), `${name}.txt`), text, 'utf8');
  return { success: true, name, file: `${name}.txt` };
}

function toolDefs() {
  return list().map((e) => {
    const d = describe(e.name);
    return {
      type: 'function',
      function: {
        name: `custom_skill_${e.name}`,
        description: `[skill] ${d ? d.description.slice(0, 300) : e.name}`,
        parameters: { type: 'object', properties: { input: { type: 'string', description: 'input for the skill' } }, required: ['input'] }
      }
    };
  });
}

function run(name, input) {
  return new Promise((resolve) => {
    const hit = locate(name);
    if (!hit) return resolve({ success: false, error: `skill "${String(name).slice(0, 40)}" not found` });
    const text = typeof input === 'string' ? input : JSON.stringify(input ?? '');
    if (hit.kind === 'text') {
      const body = readText(name) || '';
      return resolve({ success: true, output: `[skill ${name}] Follow these instructions:\n${body.slice(0, MAX_DESC)}\n\nUser input: ${text}`.slice(0, MAX_OUTPUT) });
    }
    const child = execFile(process.execPath, [path.join(__dirname, 'skillrunner.js'), hit.file], {
      cwd: skillsDir(),
      env: { ...customtools.safeEnv(), ELECTRON_RUN_AS_NODE: '1' },
      timeout: timeoutMs(),
      maxBuffer: 1024 * 1024,
      windowsHide: true
    }, (err, stdout, stderr) => {
      if (err && err.killed) return resolve({ success: false, error: `the skill timed out after ${timeoutMs() / 1000}s` });
      const last = String(stdout || '').trim().split('\n').filter(Boolean).pop();
      try {
        const reply = JSON.parse(last);
        return resolve(reply.ok ? { success: true, output: String(reply.output).slice(0, MAX_OUTPUT) } : { success: false, error: String(reply.error).slice(0, 1500) });
      } catch {
        return resolve({ success: false, error: String(stderr || (err && err.message) || 'the skill produced no result').slice(-1500) });
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ input: text }));
  });
}

// Deleting a skill file. Trust for it is dropped at the same time, so a skill later
// recreated under the same name starts out asking again.
function remove(name) {
  const hit = locate(name);
  if (!hit) return { success: false, error: 'no such skill' };
  try {
    fs.unlinkSync(hit.file);
    if (name in readTrust()) untrust(name);
    return { success: true, name };
  } catch (err) { return { success: false, error: err.message }; }
}

module.exports = { skillsDir, list, exists, kind, describe, preview, text: readText, isTrusted, trust, untrust, saveJs, saveText, remove, toolDefs, run, validName };
