// Decides one question the README currently gets wrong:
// it quotes BOTH "4.9 s" (production path) and "2.7-2.9 s" (table) for the
// same nominal configuration. This measures both, on the same audio, so the
// gap can be attributed instead of guessed.
//
// Production backend/whisperstt.js:186 spawns:  -m MODEL -f WAV -nt -l en -t 6 -pc -np -sow
// _model_compare.js:94 spawns:                  -m MODEL -f WAV -nt
// The only difference is -t 6 vs default threads, plus WAV write + spawn overhead.
//
// Also records machine load, because a loaded box makes every number here a
// range and not a single value.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const kokoro = require('../backend/kokoro');
const whisper = require('../backend/whisperstt');

const SNAP = path.join(
  os.homedir(), '.cache', 'huggingface', 'hub',
  'models--ggerganov--whisper.cpp', 'snapshots', '5359861c739e955e79d9a303bcbc70fb988958b1'
);
const MODEL = path.join(SNAP, 'ggml-base.en.bin');
const VK = path.join(os.homedir(), '.cache', 'lemonade', 'bin', 'whispercpp', 'vulkan');
const CPU = path.join(os.homedir(), '.cache', 'lemonade', 'bin', 'whispercpp', 'cpu');

const PHRASES = [
  'Hello, I am Helix. Your assistant is ready.',
  'Please remind me to drink water in twenty minutes.',
  'What is the weather like in Mumbai today?',
];

function loadAvg() {
  try { return os.cpus().map((c) => c.load).map((n) => n.toFixed(2)).join(' '); } catch { return 'n/a'; }
}
function freeRamGB() {
  return (os.freemem() / 1073747485824).toFixed(2);
}

function rawRun(exe, args, cwd, timeout = 180000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    execFile(exe, args, { cwd, timeout, maxBuffer: 1 << 24 }, (err, stdout, stderr) => {
      resolve({ ms: Date.now() - t0, out: String(stdout || ''), err: String(stderr || ''), code: err ? (err.code ?? 'ERR') : 0 });
    });
  });
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(Boolean);
}
function score(expected, got) {
  const want = norm(expected);
  const have = new Set(norm(got));
  let hit = 0;
  for (const w of want) if (have.has(w)) hit += 1;
  return { hit, total: want.length };
}

function rng(a) {
  const s = [...a].sort((x, y) => x - y);
  return `${s[0].toFixed(2)}-${s[s.length - 1].toFixed(2)}`;
}
function med(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)].toFixed(2);
}

(async () => {
  console.log('=== context ===');
  console.log('node', process.version, '| logical cpus', os.cpus().length);
  console.log('cpu load samples', loadAvg(), '| free RAM GB', freeRamGB());
  console.log('production runtime', JSON.stringify(whisper.describeRuntime()));
  console.log('model exists', fs.existsSync(MODEL), '| vulkan exe', fs.existsSync(path.join(VK, 'whisper-cli.exe')));
  console.log('');

  const clips = [];
  for (const p of PHRASES) {
    const r = await kokoro.synthesize(p, 'af_heart');
    if (!r.success) { console.log('KOKORO FAILED:', r.error); process.exit(1); }
    clips.push({ phrase: p, file: r.filePath });
  }
  console.log(`generated ${clips.length} clips via production kokoro.synthesize\n`);

  const report = { context: {}, rows: [] };

  // ---- A. THE PRODUCTION PATH (what a user actually waits for) ----
  {
    const times = [];
    const scores = [];
    console.log('=== A. production path: whisper.transcribeWav()  [vulkan, -t 6, PCM->WAV] ===');
    for (const c of clips) {
      const r = await whisper.transcribeWav(c.file);
      const s = score(c.phrase, r.text);
      times.push(r.ms / 1000);
      scores.push(`${s.hit}/${s.total}`);
      console.log(`  ${(r.ms / 1000).toFixed(2)}s  ${s.hit}/${s.total}  "${String(r.text).trim().slice(0, 58)}"`);
    }
    report.rows.push({ name: 'PRODUCTION transcribeWav (vulkan -t 6)', range: rng(times), median: med(times), scores: scores.join(', '), n: times.length });
    console.log(`  --> range ${rng(times)}s  median ${med(times)}s\n`);
  }

  // ---- B. raw vulkan, DEFAULT threads (what _model_compare.js measured) ----
  // ---- C. raw vulkan, -t 6 (isolates the thread flag from the overhead) ----
  for (const cfg of [
    { name: 'B. raw vulkan, NO -t (default threads)  <- _model_compare.js method', threads: null },
    { name: 'C. raw vulkan, -t 6  (same flags as production)', threads: 6 },
    { name: 'D. raw CPU,   -t 6  (fallback path)', threads: 6, dir: CPU },
  ]) {
    const dir = cfg.dir || VK;
    const exe = path.join(dir, 'whisper-cli.exe');
    const times = [];
    const scores = [];
    console.log(`=== ${cfg.name} ===`);
    for (const c of clips) {
      const args = ['-m', MODEL, '-f', c.file, '-nt', '-l', 'en', '-pc', '-np', '-sow'];
      if (cfg.threads) args.push('-t', String(cfg.threads));
      const r = await rawRun(exe, args, dir);
      const text = whisper.parseWhisperOutput(r.out);
      const s = score(c.phrase, text);
      times.push(r.ms / 1000);
      scores.push(`${s.hit}/${s.total}`);
      console.log(`  ${(r.ms / 1000).toFixed(2)}s  ${s.hit}/${s.total}  "${String(text).trim().slice(0, 58)}"`);
    }
    report.rows.push({ name: cfg.name, range: rng(times), median: med(times), scores: scores.join(', '), n: times.length });
    console.log(`  --> range ${rng(times)}s  median ${med(times)}s\n`);
  }

  console.log('=== end state ===');
  console.log('cpu load samples', loadAvg(), '| free RAM GB', freeRamGB());
  console.log('');
  console.log('=== summary ===');
  for (const r of report.rows) console.log(`| ${r.name} | ${r.range} s | median ${r.median} s | ${r.scores} | ${r.n} |`);

  process.exit(0);
})();