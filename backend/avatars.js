// Helix - Avatar library
// One owner for the bodies Helix can wear. Two folders are on offer: the characters
// that ship with Helix (assets/avatars) and the ones the user adds (data/avatars).
// Files are read here and handed to the window as bytes or a data URL, because the
// desktop page runs from file:// and cannot fetch its own assets.
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const KIND_3D = new Set(['.vrm', '.glb', '.gltf']);
const KIND_2D = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
const MAX_3D = 96 * 1024 * 1024;
const MAX_2D = 12 * 1024 * 1024;
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };
const ID_RE = /^(builtin|user):([A-Za-z0-9][A-Za-z0-9 ._-]{0,80})$/;

const kindOf = (ext) => (KIND_3D.has(ext) ? '3d' : KIND_2D.has(ext) ? '2d' : null);
const pretty = (file) => path.basename(file, path.extname(file)).replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim()
  .replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 40) || 'Avatar';

function userDir() {
  const dir = paths.userAvatarsDir;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Every file in one folder, already validated by extension and size.
function scan(dir, prefix, builtin) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    const ext = path.extname(name).toLowerCase();
    const kind = kindOf(ext);
    if (!kind) continue;
    try {
      const stat = fs.statSync(path.join(dir, name));
      if (!stat.isFile() || stat.size > (kind === '3d' ? MAX_3D : MAX_2D)) continue;
      out.push({ id: `${prefix}:${name}`, name: pretty(name), kind, ext, size: stat.size, builtin, addedAt: stat.mtimeMs });
    } catch { /* vanished while we looked */ }
  }
  return out;
}

/** Every avatar Helix can become, shipped ones first. */
function list() {
  const all = [...scan(paths.avatarsDir, 'builtin', true), ...scan(userDir(), 'user', false)];
  return { success: true, avatars: all.sort((a, b) => (Number(b.builtin) - Number(a.builtin)) || a.name.localeCompare(b.name)) };
}

/** The file behind an id, or null. Never trusts an id to be a path. */
function resolve(id) {
  const m = ID_RE.exec(String(id || ''));
  if (!m) return null;
  const dir = m[1] === 'builtin' ? paths.avatarsDir : paths.userAvatarsDir;
  const ext = path.extname(m[2]).toLowerCase();
  const kind = kindOf(ext);
  if (!kind) return null;
  const file = path.join(dir, m[2]);
  if (path.dirname(file) !== path.resolve(dir)) return null;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > (kind === '3d' ? MAX_3D : MAX_2D)) return null;
    return { id: `${m[1]}:${m[2]}`, file, kind, ext, builtin: m[1] === 'builtin', size: stat.size };
  } catch { return null; }
}

function describe(res) {
  return { id: res.id, name: pretty(res.file), kind: res.kind, ext: res.ext, size: res.size, builtin: res.builtin };
}

/**
 * The bytes of one avatar for the window. 3D models arrive as raw bytes (three.js
 * parses them directly), 2D art as a data URL (an <img> can show it without the page
 * ever touching the disk).
 */
function load(id) {
  const res = resolve(id);
  if (!res) return { success: false, error: 'That avatar is no longer in the library.' };
  try {
    if (res.kind === '3d') {
      const bytes = fs.readFileSync(res.file);
      return { success: true, avatar: describe(res), bytes: new Uint8Array(bytes) };
    }
    const base64 = fs.readFileSync(res.file).toString('base64');
    return { success: true, avatar: describe(res), dataUrl: `data:${MIME[res.ext] || 'application/octet-stream'};base64,${base64}` };
  } catch (err) {
    return { success: false, error: `Could not read that avatar: ${err.message}` };
  }
}

// A name that is safe to keep, and different from every name already there.
function uniqueName(dir, original) {
  const base = path.basename(original, path.extname(original)).replace(/[^A-Za-z0-9 _-]+/g, ' ').trim().slice(0, 60) || 'avatar';
  const ext = path.extname(original).toLowerCase();
  let name = `${base}${ext}`;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${base}-${i}${ext}`;
  return name;
}

/** Copy a file the user picked into the library. */
function importFile(source) {
  const src = String(source || '');
  const ext = path.extname(src).toLowerCase();
  const kind = kindOf(ext);
  if (!kind) return { success: false, error: 'Choose a .vrm, .glb or .gltf model, or a .png, .jpg, .webp, .gif or .svg image.' };
  try {
    const stat = fs.statSync(src);
    if (!stat.isFile()) return { success: false, error: 'That is not a file.' };
    const limit = kind === '3d' ? MAX_3D : MAX_2D;
    if (stat.size > limit) return { success: false, error: `That file is larger than ${Math.round(limit / 1048576)} MB.` };
    const dir = userDir();
    const name = uniqueName(dir, src);
    fs.copyFileSync(src, path.join(dir, name));
    return { success: true, avatar: { id: `user:${name}`, name: pretty(name), kind, ext, size: stat.size, builtin: false, addedAt: Date.now() } };
  } catch (err) {
    return { success: false, error: `Could not copy that file: ${err.message}` };
  }
}

/** Remove one of the user's own avatars. Shipped characters stay. */
function remove(id) {
  const res = resolve(id);
  if (!res) return { success: false, error: 'That avatar is already gone.' };
  if (res.builtin) return { success: false, error: 'That avatar ships with Helix and cannot be removed.' };
  try { fs.unlinkSync(res.file); return { success: true }; } catch (err) { return { success: false, error: err.message }; }
}

module.exports = { list, load, resolve, remove, importFile, kindOf, MAX_3D, MAX_2D };
