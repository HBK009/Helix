// Helix - Playbooks
// A playbook is a markdown recipe in playbooks/: the steps for something the user
// does repeatedly ("deploy the site", "triage my inbox"). Nothing is executed: the
// text is handed to the model when it asks for that playbook, which is what makes it
// different from a skill (a file that runs).
//
// Safety model is deliberately small, because there is nothing to run:
//  - names are validated, so a name can never point at another path;
//  - files are read and written inside one folder;
//  - a playbook is only ever text, so it is returned as instructions to follow.
const fs = require('fs');
const path = require('path');

const NAME_RE = /^[a-z][a-z0-9_-]{2,39}$/;
const MAX_TEXT = 12000;
const MAX_DESC = 200;

const playbooksDir = () => {
  const dir = process.env.HELIX_PLAYBOOKS_DIR || path.join(__dirname, '..', 'playbooks');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const validName = (name) => typeof name === 'string' && NAME_RE.test(name);
const fileFor = (name) => (validName(name) ? path.join(playbooksDir(), `${name}.md`) : null);

function list() {
  const out = [];
  try {
    for (const entry of fs.readdirSync(playbooksDir())) {
      const m = /^(.+)\.md$/.exec(entry);
      if (!m || !validName(m[1])) continue;
      out.push({ name: m[1], file: entry });
    }
  } catch { /* unreadable folder: no playbooks */ }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const exists = (name) => {
  const file = fileFor(name);
  return Boolean(file && fs.existsSync(file));
};

function read(name) {
  const file = fileFor(name);
  if (!file || !fs.existsSync(file)) return null;
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

// The name and one line about what it is for. Both come from the file's own text:
// the first markdown heading, then the first paragraph under it.
function describe(name) {
  const text = read(name);
  if (text === null) return null;
  const lines = text.split(/\r?\n/);
  const heading = lines.find((l) => /^#{1,6}\s+\S/.test(l.trim()));
  const title = heading ? heading.replace(/^#{1,6}\s+/, '').trim().slice(0, 80) : name;
  const body = lines.filter((l) => !/^#{1,6}\s+/.test(l.trim()) && l.trim() && !/^\s*(?:[-*]|\d+[.)])\s+/.test(l)).join(' ').trim();
  const steps = lines.filter((l) => /^\s*(?:[-*]|\d+[.)])\s+\S/.test(l)).length;
  return {
    name,
    title,
    description: body.slice(0, MAX_DESC),
    steps,
    chars: text.length,
    updatedAt: (() => { try { return fs.statSync(fileFor(name)).mtime.toISOString(); } catch { return null; } })()
  };
}

function save(name, text) {
  if (!validName(name)) return { success: false, error: 'a name is 3-40 characters: letters, digits, - and _' };
  if (typeof text !== 'string') return { success: false, error: 'the playbook must be text' };
  const body = text.replace(/\r\n/g, '\n').trim();
  if (body.length < 20) return { success: false, error: 'write at least a couple of lines' };
  if (body.length > MAX_TEXT) return { success: false, error: `the playbook is ${body.length} characters; keep it under ${MAX_TEXT}` };
  fs.writeFileSync(fileFor(name), body + '\n', 'utf8');
  return { success: true, name, file: `${name}.md` };
}

function remove(name) {
  if (!exists(name)) return { success: false, error: 'no such playbook' };
  try { fs.unlinkSync(fileFor(name)); return { success: true, name }; } catch (err) { return { success: false, error: err.message }; }
}

// What the agent sees: the names it may ask for, so the tool description can list
// them and the model knows a playbook exists without reading every one.
function names() {
  return list().map((e) => e.name);
}

function text(name) {
  const body = read(name);
  return body === null ? null : body.slice(0, MAX_TEXT);
}

// The tool the model uses to fetch one. Its description names every playbook that
// exists, computed when the tool list is built, so the model can offer to follow one
// without reading them all first.
function toolDefs() {
  const entries = list().map((e) => describe(e.name)).filter(Boolean);
  if (!entries.length) return [];
  const catalogue = entries.map((e) => `${e.name}${e.title && e.title !== e.name ? ` (${e.title})` : ''}`).slice(0, 40).join(', ');
  return [{
    type: 'function',
    function: {
      name: 'read_playbook',
      description: `Load one of the user's saved playbooks and follow it. A playbook is the user's own step-by-step recipe for a task, so follow its steps in order instead of inventing your own. Available playbooks: ${catalogue}`,
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'the playbook name, exactly as listed' } },
        required: ['name']
      }
    }
  }];
}

module.exports = { playbooksDir, list, exists, read, describe, save, remove, names, text, toolDefs, validName, MAX_TEXT, NAME_RE };
