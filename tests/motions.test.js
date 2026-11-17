const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-motions-'));
process.env.HELIX_DATA_DIR = path.join(tmp, 'data');

const M = require('../backend/motions');

test('motions: an empty library is a list, not an error', () => {
  const r = M.list();
  assert.equal(r.success, true);
  assert.ok(Array.isArray(r.motions));
});

test('motions: an id is never a path', () => {
  for (const id of ['', null, undefined, 'builtin:../secrets.txt', 'user:../../config.json', 'user:', 'nope:dance.fbx', 'builtin:dance.txt', 'user:.fbx']) {
    assert.equal(M.resolve(id), null, String(id));
  }
  assert.equal(M.load('user:../config.json').success, false);
});

test('motions: the user can add clips, read their bytes, and remove only their own', () => {
  const fbx = path.join(tmp, 'Wave Hello.fbx');
  fs.writeFileSync(fbx, Buffer.from('Kaydara FBX Binary'));
  const glb = path.join(tmp, 'Bow!.glb');
  fs.writeFileSync(glb, Buffer.from('glTF'));

  const a = M.importFile(fbx);
  const b = M.importFile(glb);
  assert.equal(a.success, true);
  assert.equal(b.success, true);
  assert.equal(a.motion.id, 'user:Wave Hello.fbx', 'the name is kept, the path is not');

  const ids = M.list().motions.map((m) => m.id);
  assert.ok(ids.includes(a.motion.id) && ids.includes(b.motion.id));

  const loaded = M.load(a.motion.id);
  assert.equal(loaded.success, true);
  assert.equal(loaded.motion.ext, '.fbx');
  assert.ok(loaded.bytes instanceof Uint8Array);
  assert.equal(Buffer.from(loaded.bytes.slice(0, 7)).toString('utf8'), 'Kaydara');

  // Importing the same name twice must not overwrite the first clip.
  const again = M.importFile(fbx);
  assert.equal(again.success, true);
  assert.notEqual(again.motion.id, a.motion.id);

  assert.equal(M.remove(a.motion.id).success, true);
  assert.ok(!M.list().motions.some((m) => m.id === a.motion.id));

  assert.equal(M.importFile(path.join(tmp, 'notes.txt')).success, false, 'only animation files are accepted');
  assert.equal(M.importFile(path.join(tmp, 'missing.fbx')).success, false);
});

test('motions: the window can only ask for these four things', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const main = read('main.js');
  for (const channel of ['motions-list', 'motions-read', 'motions-import', 'motions-remove']) {
    assert.match(main, new RegExp(`safeHandle\\('${channel}'`), `${channel} is handled in the main process`);
  }
  const preload = read('preload.js');
  for (const name of ['motionsList', 'motionsRead', 'motionsImport', 'motionsRemove']) {
    assert.match(preload, new RegExp(`${name}:`), `${name} is on the bridge`);
  }
  // The file picker is the only way in: the page cannot name a path to import.
  assert.match(main, /motions-import'[\s\S]{0,600}dialog\.showOpenDialog/);
});
