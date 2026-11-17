// CPU vs Vulkan whisper.cpp on the SAME model and SAME audio.
// Vulkan acceleration is preferred over a smaller model if it wins, because it
// keeps large-v3 accuracy. Accuracy is checked, not assumed.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const kokoro = require('../backend/kokoro');
const whisper = require('../backend/whisperstt');

const CPU_DIR = path.join(os.homedir(), '.cache', 'lemonade', 'bin', 'whispercpp', 'cpu');
const VK_DIR = path.join(os.homedir(), '.cache', 'lemonade', 'bin', 'whispercpp', 'vulkan');
const MODEL = whisper.modelPath();

const PHRASES = [
  'Hello, I am Helix. Your assistant is ready.',
  'Please remind me to drink water in twenty minutes.',
  'What is the weather like in Mumbai today?',
];

function run(exe, args, cwd) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    execFile(exe, args, { cwd, timeout: 180000, maxBuffer: 1 << 24 }, (err, stdout) => {
      resolve({ ms: Date.now() - t0, out: String(stdout || ''), err: err && err.message });
    });
  });
}

function clean(s) {
  return whisper.parseWhisperOutput(s).trim();
}

// Word-level accuracy against the known phrase.
function score(expected, got) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(Boolean);
  const want = norm(expected);
  const have = new Set(norm(got));
  const hit = want.filter((w) => have.has(w)).length;
  return `${hit}/${want.length} words`;
}

(async () => {
  console.log('=== CPU vs Vulkan whisper.cpp, identical model, identical audio ===');
  console.log('model:', MODEL);
  console.log('model size:', (fs.statSync(MODEL).size / 1048576).toFixed(0), 'MB\n');

  let cpuTotal = 0;
  let vkTotal = 0;

  for (const phrase of PHRASES) {
    const wav = await kokoro.synthesize(phrase);
    if (!wav.success) {
      console.log('Kokoro failed:', wav.error);
      process.exit(1);
    }

    const cpu = await run(path.join(CPU_DIR, 'whisper-cli.exe'), ['-m', MODEL, '-f', wav.filePath, '-nt'], CPU_DIR);
    const vk = await run(path.join(VK_DIR, 'whisper-cli.exe'), ['-m', MODEL, '-f', wav.filePath, '-nt'], VK_DIR);

    cpuTotal += cpu.ms;
    vkTotal += vk.ms;

    console.log(`phrase: "${phrase}"`);
    console.log(`  CPU    ${(cpu.ms / 1000).toFixed(1)}s  [${score(phrase, clean(cpu.out))}]  "${clean(cpu.out)}"`);
    console.log(`  Vulkan ${(vk.ms / 1000).toFixed(1)}s  [${score(phrase, clean(vk.out))}]  "${clean(vk.out)}"`);
    console.log(`  speedup ${(cpu.ms / vk.ms).toFixed(2)}x\n`);
  }

  console.log('--- totals ---');
  console.log(`CPU    total ${(cpuTotal / 1000).toFixed(1)}s`);
  console.log(`Vulkan total ${(vkTotal / 1000).toFixed(1)}s`);
  console.log(`overall speedup ${(cpuTotal / vkTotal).toFixed(2)}x`);
  process.exit(0);
})();