// Proves the pet Settings panel actually persists.
//
// A previous claim was that settings "persist", but nothing exercised that
// path. This test does the full round trip against the real config.json:
//   1. write known values to disk
//   2. load the real public/pet.html in Electron
//   3. confirm loadPrefs() restored those values into the real checkboxes
//   4. toggle a checkbox exactly as a click would
//   5. confirm config.json on disk changed
//   6. reload the window and confirm the new value comes back
// The original config.json is restored at the end either way.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow } = require('electron');

app.disableHardwareAcceleration();

const ROOT = path.join(__dirname, "..");
const CONFIG = path.join(ROOT, 'config.json');
const PET_HTML = path.join(ROOT, 'public', 'pet.html');

// Preload that gives the page the two bridge calls loadPrefs/persistPrefs use,
// backed by the real config.json rather than an in-memory stub.
const PRELOAD = path.join(os.tmpdir(), 'helix_settings_probe_preload.js');
fs.writeFileSync(PRELOAD, `
const fs = require('fs');
const path = require('path');
const CONFIG = ${JSON.stringify(CONFIG)};
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('helix', {
  getConfig: async () => JSON.parse(fs.readFileSync(CONFIG, 'utf8')),
  saveConfig: async (cfg) => { fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2)); return true; },
  onSetPetMood: () => () => {},
  onPetCommand: () => () => {}
});
`);

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}${detail ? ` :: ${detail}` : ''}`); }
}

const ORIGINAL = fs.readFileSync(CONFIG, 'utf8');

function openPet() {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: false,
      width: 340,
      height: 300,
      webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false }
    });
    win.loadFile(PET_HTML);
    win.webContents.once('did-finish-load', () => setTimeout(() => resolve(win), 700));
  });
}

const readBox = (win, id) =>
  win.webContents.executeJavaScript(`document.getElementById('${id}').checked`);

const clickBox = (win, id) =>
  win.webContents.executeJavaScript(
    `document.getElementById('${id}').click(); true`
  );

app.whenReady().then(async () => {
  try {
    // 1. Seed distinctive, non-default values.
    const seed = JSON.parse(ORIGINAL);
    seed.pet = { speakReplies: false, wanderIdle: false, showMoodLabel: true };
    fs.writeFileSync(CONFIG, JSON.stringify(seed, null, 2));

    // 2/3. Load the real page and confirm the READ path restores them.
    let win = await openPet();
    check('read path: speakReplies restored false', (await readBox(win, 'setSpeak')) === false);
    check('read path: wanderIdle restored false', (await readBox(win, 'setWander')) === false);
    check('read path: showMoodLabel restored true', (await readBox(win, 'setMoodLabel')) === true);

    // 4/5. Toggle through the real click handler and check the disk.
    await clickBox(win, 'setSpeak');
    await new Promise((r) => setTimeout(r, 600));
    let onDisk = JSON.parse(fs.readFileSync(CONFIG, 'utf8')).pet;
    check('write path: toggle persisted to config.json', onDisk.speakReplies === true,
      `speakReplies=${onDisk.speakReplies}`);
    check('write path: untouched keys preserved',
      onDisk.wanderIdle === false && onDisk.showMoodLabel === true,
      `wanderIdle=${onDisk.wanderIdle} showMoodLabel=${onDisk.showMoodLabel}`);

    win.destroy();

    // 6. Fresh window, no shared memory: value must come back from disk.
    win = await openPet();
    check('reload: speakReplies came back true', (await readBox(win, 'setSpeak')) === true);
    check('reload: wanderIdle came back false', (await readBox(win, 'setWander')) === false);
    win.destroy();

    console.log(`\n--- SUMMARY ---\n${pass}/${pass + fail} checks passed`);
  } catch (err) {
    console.error('HARNESS ERROR:', err);
    fail++;
  } finally {
    fs.writeFileSync(CONFIG, ORIGINAL);
    console.log('config.json restored to its original contents');
    app.exit(fail ? 1 : 0);
  }
});