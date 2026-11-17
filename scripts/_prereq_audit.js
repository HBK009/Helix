// Helix - prerequisite audit for THIS machine.
// The launch-critical files live in this repo, so they are listed here. Every
// external binary and model is owned by backend/paths.js, so this script asks it
// rather than repeating its paths - if a location moves, it moves in one file.
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, "..");
const home = os.homedir();

const paths = require('../backend/paths');

function sizeOf(p) {
  try {
    const s = fs.statSync(p);
    if (s.isFile()) return (s.size / 1048576).toFixed(1) + ' MB';
    return 'dir';
  } catch {
    return null;
  }
}

// Required to launch at all. These are inside the repo on purpose.
const launchCritical = [
  { name: 'Electron binary', path: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe') },
  { name: 'package.json', path: path.join(ROOT, 'package.json') },
  { name: 'main.js', path: path.join(ROOT, 'main.js') },
  { name: 'public/index.html', path: path.join(ROOT, 'public', 'index.html') },
];

console.log('=== Helix prerequisite audit ===');
console.log('project:', ROOT);
console.log('home:   ', home);
console.log('');
console.log('--- required to launch ---');

let missingRequired = 0;
for (const c of launchCritical) {
  const size = sizeOf(c.path);
  const ok = !!size;
  if (!ok) missingRequired++;
  console.log(`${ok ? 'REQUIRED ok ' : 'REQUIRED MISS'}  ${c.name.padEnd(20)} ${size ? size.padStart(9) : '       --'}  ${c.path}`);
}

// Every external tool and model, resolved by backend/paths.js. A row that is
// optional degrades one feature; a row that is not, disables voice.
const audit = paths.report();
console.log('');
console.log('--- external tools and models (backend/paths.js) ---');
for (const row of audit.rows) {
  const size = row.found ? sizeOf(row.found) : null;
  const tag = row.found ? (row.optional ? 'optional ok ' : 'needed   ok ') : (row.optional ? 'optional MISS' : 'NEEDED  MISS');
  console.log(`${tag}  ${row.key.padEnd(20)} ${String(size || '--').padStart(9)}  ${row.found || row.candidates.join(' | ')}`);
  if (!row.found) console.log(`${''.padEnd(12)}  (${row.detail})`);
}

console.log('');
console.log('--- module self-report ---');

const whisper = require('../backend/whisperstt');
const kokoro = require('../backend/kokoro');
const localllm = require('../backend/localllm');
const vad = require('../backend/vad');

async function report() {
  console.log('whisper.isAvailable():', whisper.isAvailable());
  console.log('  exe :', whisper.whisperExePath());
  console.log('  model:', whisper.modelPath());
  console.log('kokoro.isAvailable :', kokoro.isAvailable);
  console.log('vad mode           :', vad.status());
  console.log('llama runtime      :', JSON.stringify(await localllm.detectRuntime()));
  console.log('');

  if (missingRequired) {
    console.log(`RESULT: ${missingRequired} required prerequisite(s) MISSING - app will not start.`);
    process.exit(1);
  }
  if (audit.missing.length) {
    console.log(`RESULT: app starts, but voice is incomplete - missing ${audit.missing.join(', ')}.`);
    console.log('Everything else still works: each missing local model disables only its feature.');
    process.exit(0);
  }
  console.log('RESULT: all required prerequisites present. App will start.');
  console.log('Optional local models are independent: each missing one disables only that feature.');
  process.exit(0);
}

report();
