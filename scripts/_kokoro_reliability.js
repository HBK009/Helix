// Characterization only: is Kokoro failing deterministically or just under load?
// backend/kokoro.js:60 hard-codes exec(cmd, { timeout: 15000 }).
// If koko.exe needs >15s, synthesize() resolves { success:false } and the
// caller speaks nothing. This times the raw binary against the same limit.
const { exec } = require('child_process');
const path = require('path');
const os = require('os');

const EXE = path.join(os.homedir(), '.cache', 'lemonade', 'bin', 'kokoro', 'cpu', 'koko.exe');
const SNAP = path.join(os.homedir(), '.cache', 'huggingface', 'hub', 'models--mikkoph--kokoro-onnx',
  'snapshots', 'abf6e2a176872a599e992bd9cf38b370d0eea9e3');
const MODEL = path.join(SNAP, 'kokoro-v1.0.onnx');
const DATA = path.join(SNAP, 'voices-v1.0.bin');

const CASES = [
  { label: '8 words  (README/test greeting)', text: 'Hello, I am Helix. Your assistant is ready.' },
  { label: '7 words  (perf-report short)     ', text: 'Opening Notepad right now.' },
  { label: '24 words (perf-report reply)     ', text: 'I found three results about that topic and the first one looks like the most reliable source.' },
];

function timeCmd(text, timeoutMs) {
  return new Promise((resolve) => {
    const out = path.join(os.tmpdir(), `kok_probe_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`);
    const cmd = `"${EXE}" -m "${MODEL}" -d "${DATA}" -s "af_heart" text "${text}" -o "${out}"`;
    const t0 = Date.now();
    exec(cmd, { timeout: timeoutMs, maxBuffer: 1 << 24 }, (err) => {
      const ms = Date.now() - t0;
      const killed = err && /ETIMEDOUT|timed out|Command failed/i.test(err.message) && ms >= timeoutMs - 250;
      resolve({ ms, killed, msg: err ? err.message.slice(0, 120) : 'ok' });
    });
  });
}

(async () => {
  const LIMIT = 15000; // the value hard-coded in backend/kokoro.js:60
  console.log(`kokoro.js hard-coded timeout: ${LIMIT} ms\n`);
  for (const c of CASES) {
    const raw = await timeCmd(c.text, 180000);
    const verdict = raw.ms > LIMIT ? 'WOULD TIME OUT at 15s' : 'fits inside 15s';
    console.log(`${c.label} words=${String(c.text.split(/\s+/).length).padStart(2)}  raw=${(raw.ms / 1000).toFixed(2)}s  -> ${verdict}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  console.log('\nNote: run while other work is in flight; absolute times include that contention.');
  process.exit(0);
})();