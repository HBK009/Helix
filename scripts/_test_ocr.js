// Helix - OCR test from a known PNG fixture, so the text-read path is exercised
// even when no desktop is attached (Node-only, no Electron, no cloud).
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const ocr = require('../backend/ocr');

const fixturePath = path.join(__dirname, 'bench-fixtures', 'helix-ocr-fixture.png');

if (!fs.existsSync(fixturePath)) {
  console.log('SKIP: ' + fixturePath + ' not present');
  process.exit(0);
}

// Directly invoke the script the way execFile would, to see the raw output.
console.log('--- direct invocation (execFileSync) ---');
const script = path.join(__dirname, 'backend', 'ocr.ps1');
try {
  const directOut = cp.execFileSync(
    'powershell.exe',
    [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', script,
      '-Path', fixturePath
    ],
    {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      timeout: 20000,
      windowsHide: true
    }
  );
  console.log('direct stdout length:', directOut.length);
  console.log('direct stdout:', directOut.slice(0, 300));
  const directParsed = JSON.parse(directOut.trim());
  console.log('direct parsed ok:', directParsed.ok, 'lines:', directParsed.lines && directParsed.lines.length);
} catch (e) {
  console.log('direct invocation failed:', e.message);
  if (e.stdout) console.log('  stdout:', e.stdout.slice(0, 300));
  if (e.stderr) console.log('  stderr:', e.stderr.slice(0, 300));
}

// Now run through the actual module.
console.log('--- through ocr module ---');
const res = ocr.recognize(fixturePath);
console.log('module res:', JSON.stringify(res));

if (!res || typeof res !== 'object' || res.ok !== true) {
  console.log('FAIL: OCR did not return a successful result');
  console.log('  raw error:', res && res.error ? res.error : '');
  process.exit(1);
}

const lines = Array.isArray(res.lines) ? res.lines : [];
const text = lines.join('');
const ok = lines.length >= 1 && text.includes('HELIX OCR CHECK 7391');
if (!ok) {
  console.log('FAIL: expected text not recognized:');
  console.log('  lines:', lines.slice(0, 10).join('\n'));
  process.exit(1);
}

console.log('PASS: recognized fixture text with engine ' + (res.engine || 'unknown'));
process.exit(0);
