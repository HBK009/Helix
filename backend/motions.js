// Helix - Motion library
// One owner for the animation files Helix's humanoid can play. Two folders are on
// offer: motions that ship with Helix (assets/motions) and the ones the user adds
// (data/motions) - a Mixamo FBX download, a glTF clip, anything with a humanoid
// skeleton. The library only stores and hands over bytes; retargeting a clip onto
// the VRM happens in the window (desktop/src/motion.ts), which is where the bones are.
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const EXT = new Set(['.fbx', '.glb', '.gltf']);
const MAX = 64 * 1024 * 1024;
const ID_RE = /^(builtin|user):([A-Za-z0-9][A-Za-z0-9 ._-]{0,80})$/;

const isMotion = (ext) => EXT.has(ext);
const pretty = (file) => path.basename(file, path.extname(file)).replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim()
  .replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 40) || 'Motion';

function userDir() {
  const dir = paths.userMotionsDir;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function scan(dir, prefix, builtin) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    const ext = path.extname(name).toLowerCase();
    if (!isMotion(ext)) continue;
    try {
      const stat = fs.statSync(path.join(dir, name));
      if (!stat.isFile() || stat.size > MAX) continue;
      out.push({ id: `${prefix}:${name}`, name: pretty(name), ext, size: stat.size, builtin, addedAt: stat.mtimeMs });
    } catch { /* vanished while we looked */ }
  }
  return out;
}

/** Every motion Helix can play, the shipped ones first. */
function list() {
  const all = [...scan(paths.motionsDir, 'builtin', true), ...scan(userDir(), 'user', false)];
  return { success: true, motions: all.sort((a, b) => (Number(b.builtin) - Number(a.builtin)) || a.name.localeCompare(b.name)) };
}

/** The file behind an id, or null. Never trusts an id to be a path. */
function resolve(id) {
  const m = ID_RE.exec(String(id || ''));
  if (!m) return null;
  const dir = m[1] === 'builtin' ? paths.motionsDir : paths.userMotionsDir;
  const ext = path.extname(m[2]).toLowerCase();
  if (!isMotion(ext)) return null;
  const file = path.join(dir, m[2]);
  if (path.dirname(file) !== path.resolve(dir)) return null;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX) return null;
    return { id: `${m[1]}:${m[2]}`, file, ext, builtin: m[1] === 'builtin', size: stat.size };
  } catch { return null; }
}

/** The bytes of one motion file. */
function load(id) {
  const res = resolve(id);
  if (!res) return { success: false, error: 'That motion is no longer in the library.' };
  try {
    const bytes = fs.readFileSync(res.file);
    return {
      success: true,
      motion: { id: res.id, name: pretty(res.file), ext: res.ext, size: res.size, builtin: res.builtin },
      bytes: new Uint8Array(bytes)
    };
  } catch (err) {
    return { success: false, error: `Could not read that motion: ${err.message}` };
  }
}

function uniqueName(dir, original) {
  const base = path.basename(original, path.extname(original)).replace(/[^A-Za-z0-9 _-]+/g, ' ').trim().slice(0, 60) || 'motion';
  const ext = path.extname(original).toLowerCase();
  let name = `${base}${ext}`;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${base}-${i}${ext}`;
  return name;
}

/** Copy a file the user picked into the library. */
function importFile(source) {
  const src = String(source || '');
  const ext = path.extname(src).toLowerCase();
  if (!isMotion(ext)) return { success: false, error: 'Choose a .fbx, .glb or .gltf animation file.' };
  try {
    const stat = fs.statSync(src);
    if (!stat.isFile()) return { success: false, error: 'That is not a file.' };
    if (stat.size > MAX) return { success: false, error: `That file is larger than ${Math.round(MAX / 1048576)} MB.` };
    const dir = userDir();
    const name = uniqueName(dir, src);
    fs.copyFileSync(src, path.join(dir, name));
    return { success: true, motion: { id: `user:${name}`, name: pretty(name), ext, size: stat.size, builtin: false, addedAt: Date.now() } };
  } catch (err) {
    return { success: false, error: `Could not copy that file: ${err.message}` };
  }
}

/** Remove one of the user's own motions. Shipped motions stay. */
function remove(id) {
  const res = resolve(id);
  if (!res) return { success: false, error: 'That motion is already gone.' };
  if (res.builtin) return { success: false, error: 'That motion ships with Helix and cannot be removed.' };
  try { fs.unlinkSync(res.file); return { success: true }; } catch (err) { return { success: false, error: err.message }; }
}

module.exports = { list, load, resolve, remove, importFile, isMotion, MAX };
