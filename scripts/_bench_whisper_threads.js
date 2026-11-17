// Is whisper large-v3's ~30 s per-request cost reducible with more threads?
// The i5-13420H is 4 P-cores (HT -> 8 threads) + 4 E-cores = 8C/12T, so the
// hard-coded THREADS = 6 in backend/whisperstt.js may simply be wrong.
const { spawn } = require('child_process');
const path = require('path');

const EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\whispercpp\\cpu\\whisper-cli.exe';
const MODEL = 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--ggerganov--whisper.cpp\\snapshots\\5359861c739e955e79d9a303bcbc70fb988958b1\\ggml-large-v3.bin';
const WAV = 'C:\\Users\\admin\\Helix\\bench-fixtures\\micpath_16k_mono.wav';

function run(wav, threads, extra = []) {
  return new Promise((resolve) => {
    const args = ['-m', MODEL, '-f', wav, '-nt', '-l', 'en', '-t', String(threads), '-pc', '-np', '-sow', ...extra];
    const t = Date.now();
    const c = spawn(EXE, args, { cwd: path.dirname(EXE), windowsHide: true });
    let out = '';
    c.stdout.on('data', (d) => { out += d.toString(); });
    c.on('error', (e) => resolve({ ok: false, sec: (Date.now() - t) / 1000, err: e.message }));
    c.on('close', (code) => {
      const txt = out.replace(/\u001B\[[0-9;]*[A-Za-z]/g, '').replace(/\[[^\]]*\]/g, ' ')
        .split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
      resolve({ ok: code === 0, sec: (Date.now() - t) / 1000, code, text: txt });
    });
  });
}

(async () => {
  const cfgs = [
    { t: 4, extra: [] },
    { t: 6, extra: [] },
    { t: 8, extra: [] },
    { t: 12, extra: [] },
  ];
  console.log('thread scaling for whisper large-v3 (7.55s clip, 16 kHz mono)\n');
  for (const c of cfgs) {
    const r = await run(WAV, c.t, c.extra);
    console.log(`  -t ${String(c.t).padStart(2)}  wall=${r.sec.toFixed(2)}s  ok=${r.ok}  ${r.ok ? '"' + r.text.slice(0, 40) + '..."' : r.err || ''}`);
  }
})();
