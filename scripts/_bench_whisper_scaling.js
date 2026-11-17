// Separate whisper's FIXED per-invocation cost (process spawn + 3.1 GB model
// load, paid on every turn because Helix spawns whisper-cli one-shot)
// from its per-audio-second cost, by timing clips of increasing length.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\whispercpp\\cpu\\whisper-cli.exe';
const MODEL = 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--ggerganov--whisper.cpp\\snapshots\\5359861c739e955e79d9a303bcbc70fb988958b1\\ggml-large-v3.bin';
const OUT = 'C:\\Users\\admin\\Helix\\bench-fixtures';

const src = path.join(OUT, 'micpath_16k_mono.wav');
const raw = fs.readFileSync(src);
const totalSamples = raw.readUInt32LE(40) / 2;

function clip(seconds, dest) {
  const n = Math.floor(seconds * 16000);
  const dataSize = n * 2;
  const b = Buffer.alloc(44 + dataSize);
  raw.copy(b, 0, 0, 44);
  b.writeUInt32LE(36 + dataSize, 4);
  b.writeUInt32LE(dataSize, 40);
  raw.copy(b, 44, 44, 44 + dataSize);
  fs.writeFileSync(dest, b);
  return n / 16000;
}

function run(wav, threads) {
  return new Promise((resolve) => {
    const args = ['-m', MODEL, '-f', wav, '-nt', '-l', 'en', '-t', String(threads), '-pc', '-np', '-sow'];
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
  console.log(`full fixture: ${(totalSamples / 16000).toFixed(2)}s of 16 kHz audio\n`);
  const lens = [0.5, 1, 2, 4, 7.55];
  const rows = [];
  for (const s of lens) {
    const dest = path.join(OUT, `clip_${String(s).replace('.', 'p')}s.wav`);
    const real = clip(Math.min(s, totalSamples / 16000), dest);
    const r = await run(dest, 6);
    rows.push({ s: real, sec: r.sec, ok: r.ok });
    console.log(`  audio=${real.toFixed(2)}s  wall=${r.sec.toFixed(2)}s  ok=${r.ok}  "${(r.text || r.err || '').slice(0, 60)}"`);
  }

  // linear fit: wall = fixed + k * audio
  const n = rows.length;
  const sx = rows.reduce((a, r) => a + r.s, 0), sy = rows.reduce((a, r) => a + r.sec, 0);
  const sxx = rows.reduce((a, r) => a + r.s * r.s, 0), sxy = rows.reduce((a, r) => a + r.s * r.sec, 0);
  const k = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const fixed = (sy - k * sx) / n;
  console.log(`\n  fit: wall ~= ${fixed.toFixed(2)}s fixed + ${k.toFixed(2)}s per second of audio`);
  console.log(`  => a 3 s voice turn costs about ${(fixed + k * 3).toFixed(1)}s before the LLM even starts`);
  console.log(`  => a 10 s voice turn costs about ${(fixed + k * 10).toFixed(1)}s`);
})();
