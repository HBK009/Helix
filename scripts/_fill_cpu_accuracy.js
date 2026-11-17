// Fills a gap in the README benchmark: the base.en + CPU accuracy row was
// written without a captured score. This measures base.en on BOTH backends
// across all four known phrases so both rows come from one real run.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const kokoro = require('../backend/kokoro');
const whisper = require('../backend/whisperstt');

const CPU_DIR = path.join(os.homedir(), '.cache', 'lemonade', 'bin', 'whispercpp', 'cpu');
const VK_DIR = path.join(os.homedir(), '.cache', 'lemonade', 'bin', 'whispercpp', 'vulkan');
const SNAP = path.join(
  os.homedir(), '.cache', 'huggingface', 'hub',
  'models--ggerganov--whisper.cpp', 'snapshots', '5359861c739e955e79d9a303bcbc70fb988958b1'
);
const MODEL = path.join(SNAP, 'ggml-base.en.bin');

const PHRASES = [
  'Hello, I am Helix. Your assistant is ready.',
  'Please remind me to drink water in twenty minutes.',
  'What is the weather like in Mumbai today?',
  'Open notepad and tell me a joke about cats.',
];

const CONFIGS = [
  { name: 'base.en + Vulkan', dir: VK_DIR },
  { name: 'base.en + CPU   ', dir: CPU_DIR },
];

function run(exe, args, cwd, timeout = 180000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    execFile(exe, args, { cwd, timeout, maxBuffer: 1 << 24 }, (err, stdout) => {
      resolve({ ms: Date.now() - t0, out: String(stdout || '') });
    });
  });
}

function norm(s) {
  return s.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(Boolean);
}

function score(expected, got) {
  const want = norm(expected);
  const have = new Set(norm(got));
  let hit = 0;
  for (const w of want) if (have.has(w)) hit++;
  return { hit, total: want.length };
}

// Reads a 16-bit PCM WAV and reports peak amplitude. Used to prove the
// synthesized speech is actually audible rather than a silent file.
function peakAmplitude(wav) {
  const buf = fs.readFileSync(wav);
  // Locate the 'data' chunk rather than assuming a 44-byte header.
  let off = 12;
  let dataOff = -1;
  let dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'data') { dataOff = off + 8; dataLen = size; break; }
    off += 8 + size + (size % 2);
  }
  if (dataOff < 0) return { peak: 0, ms: 0, bytes: 0 };
  let peak = 0;
  for (let i = dataOff; i + 1 < dataOff + dataLen; i += 2) {
    const v = Math.abs(buf.readInt16LE(i));
    if (v > peak) peak = v;
  }
  const bytesPerSec = 32000; // kokoro-cli emits 16 kHz mono 16-bit
  return { peak, ms: Math.round((dataLen / bytesPerSec) * 1000), bytes: dataLen };
}

(async () => {
  const clips = [];
  console.log('=== TTS audibility: is the generated speech actually non-silent? ===');
  for (let i = 0; i < PHRASES.length; i++) {
    const r = await kokoro.synthesize(PHRASES[i], 'af_heart');
    if (!r.success) { console.log(`FAIL clip ${i}: ${r.error}`); return; }
    const a = peakAmplitude(r.filePath);
    console.log(`  clip${i}: peak=${a.peak}/32767 (${(100 * a.peak / 32767).toFixed(1)}%)  duration=${a.ms}ms  bytes=${a.bytes}`);
    clips.push(r.filePath);
  }
  console.log(`generated ${clips.length} clips\n`);

  const table = [];
  for (const cfg of CONFIGS) {
    const exe = path.join(cfg.dir, process.platform === 'win32' ? 'whisper-cli.exe' : 'main');
    if (!fs.existsSync(exe)) { console.log(`missing ${exe}`); continue; }
    const times = [];
    const scores = [];
    for (let i = 0; i < clips.length; i++) {
      const r = await run(exe, ['-m', MODEL, '-f', clips[i], '-nt', '-otxt', '-of', path.join(os.tmpdir(), `gap_out_${i}`)], cfg.dir);
      const txtFile = path.join(os.tmpdir(), `gap_out_${i}.txt`);
      const got = fs.existsSync(txtFile) ? fs.readFileSync(txtFile, 'utf8') : r.out;
      const s = score(PHRASES[i], got);
      times.push((r.ms / 1000).toFixed(1));
      scores.push(`${s.hit}/${s.total}`);
      console.log(`  ${cfg.name} clip${i}: ${(r.ms / 1000).toFixed(1)}s  ${s.hit}/${s.total}`);
      try { fs.unlinkSync(txtFile); } catch {}
    }
    table.push({ cfg: cfg.name, times, scores });
  }

  console.log('\n=== README rows, both from this one run ===');
  for (const r of table) {
    console.log(`| ${r.cfg} | ${Math.min(...r.times.map(Number))}-${Math.max(...r.times.map(Number))} s | ${r.scores.join(', ')} | ${r.scores.length} |`);
  }
})();