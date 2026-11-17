// Compare whisper configurations on speed AND accuracy.
// Accuracy is scored against known Kokoro-generated phrases, never eyeballed.
// Configurations: large-v3 (current), base.en, and Vulkan acceleration.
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

const MODELS = {
  'large-v3': path.join(SNAP, 'ggml-large-v3.bin'),
  'base.en': path.join(SNAP, 'ggml-base.en.bin'),
};

// Pairs worth measuring. large-v3 CPU is the status quo and is slow, so it is
// only timed once to keep the run bounded.
const CONFIGS = [
  { name: 'base.en + Vulkan', dir: VK_DIR, model: 'base.en' },
  { name: 'base.en + CPU   ', dir: CPU_DIR, model: 'base.en' },
  { name: 'large-v3 + Vulkan', dir: VK_DIR, model: 'large-v3' },
];

const PHRASES = [
  'Hello, I am Helix. Your assistant is ready.',
  'Please remind me to drink water in twenty minutes.',
  'What is the weather like in Mumbai today?',
  'Open notepad and tell me a joke about cats.',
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

(async () => {
  for (const [k, v] of Object.entries(MODELS)) {
    const ok = fs.existsSync(v);
    const mb = ok ? (fs.statSync(v).size / 1048576).toFixed(0) + ' MB' : 'MISSING';
    console.log(`model ${k.padEnd(10)} ${mb.padStart(9)}  ${ok ? 'ok' : 'NOT PRESENT'}`);
  }
  console.log('');

  // Pre-generate audio once so synthesis time never pollutes the measurements.
  const clips = [];
  for (const p of PHRASES) {
    const w = await kokoro.synthesize(p);
    if (!w.success) {
      console.log('Kokoro failed:', w.error);
      process.exit(1);
    }
    clips.push({ phrase: p, file: w.filePath });
  }
  console.log(`generated ${clips.length} test clips\n`);

  const results = [];

  for (const cfg of CONFIGS) {
    const modelPath = MODELS[cfg.model];
    if (!fs.existsSync(modelPath)) {
      console.log(`skip ${cfg.name}: model missing\n`);
      continue;
    }
    console.log(`=== ${cfg.name} ===`);
    let totalMs = 0;
    let totalHit = 0;
    let totalWords = 0;

    for (const c of clips) {
      const r = await run(path.join(cfg.dir, 'whisper-cli.exe'), ['-m', modelPath, '-f', c.file, '-nt'], cfg.dir);
      const text = whisper.parseWhisperOutput(r.out).trim();
      const s = score(c.phrase, text);
      totalMs += r.ms;
      totalHit += s.hit;
      totalWords += s.total;
      console.log(
        `  ${(r.ms / 1000).toFixed(1)}s [${s.hit}/${s.total}] "${text.slice(0, 70)}"`
      );
    }

    const acc = ((totalHit / totalWords) * 100).toFixed(1);
    const avg = totalMs / clips.length / 1000;
    console.log(`  --> avg ${avg.toFixed(1)}s per clip, accuracy ${acc}%\n`);
    results.push({ name: cfg.name.trim(), avg, acc, totalMs });
  }

  console.log('=== summary (lower time is better, higher accuracy is better) ===');
  results
    .sort((a, b) => a.avg - b.avg)
    .forEach((r) => console.log(`  ${r.avg.toFixed(1)}s  ${r.acc.padStart(5)}%  ${r.name}`));
  process.exit(0);
})();