// Confirm the Vulkan-vs-CPU whisper gap is real and reproducible, and that
// transcription quality is unchanged (the Vulkan path must not silently
// degrade, e.g. by silently skipping the GPU init and falling back).
const { spawn } = require('child_process');
const path = require('path');

const MODEL = 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--ggerganov--whisper.cpp\\snapshots\\5359861c739e955e79d9a303bcbc70fb988958b1\\ggml-large-v3.bin';
const WAV = 'C:\\Users\\admin\\Helix\\bench-fixtures\\micpath_16k_mono.wav';
const CPU_EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\whispercpp\\cpu\\whisper-cli.exe';
const VK_EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\whispercpp\\vulkan\\whisper-cli.exe';

const EXPECT = 'I found three results about that topic, and the first one looks like the most reliable source. Want me to read it in full?';

function run(exe, threads) {
  return new Promise((resolve) => {
    const args = ['-m', MODEL, '-f', WAV, '-nt', '-l', 'en', '-t', String(threads), '-pc', '-np', '-sow'];
    const t = Date.now();
    const c = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true });
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d.toString(); });
    c.stderr.on('data', (d) => { err += d.toString(); });
    c.on('error', (e) => resolve({ ok: false, sec: (Date.now() - t) / 1000, err: e.message }));
    c.on('close', (code) => {
      const txt = out.replace(/\u001B\[[0-9;]*[A-Za-z]/g, '').replace(/\[[^\]]*\]/g, ' ')
        .split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
      resolve({ ok: code === 0, sec: (Date.now() - t) / 1000, code, text: txt, err: err.slice(-400) });
    });
  });
}

(async () => {
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const r = await run(VK_EXE, 8);
    runs.push(r.sec);
    const exact = r.text.trim() === EXPECT;
    console.log(`  vulkan -t 8  run ${i + 1}: ${r.sec.toFixed(2)}s  ok=${r.ok}  textMatchesExpected=${exact}`);
    if (i === 0) {
      console.log(`     transcript: "${r.text.slice(0, 120)}"`);
      // confirm the Vulkan backend really initialised rather than falling back
      const vk = /vulkan|ggml_vulkan|Using (Vulkan|GPU)|device/i.test(r.err);
      console.log(`     stderr mentions Vulkan/GPU: ${vk}`);
      if (r.err.trim()) console.log(`     stderr tail: ${r.err.replace(/\n/g, ' | ').slice(0, 260)}`);
    }
    await new Promise((x) => setTimeout(x, 3000));
  }
  const avg = runs.reduce((a, b) => a + b, 0) / runs.length;
  console.log(`\n  vulkan -t 8: avg=${avg.toFixed(2)}s  min=${Math.min(...runs).toFixed(2)}s  max=${Math.max(...runs).toFixed(2)}s`);
  console.log(`  vs CPU -t 6 avg 34.75s  =>  ${(34.75 / avg).toFixed(2)}x speedup`);

  console.log('\n  short-clip check (1.0 s audio), vulkan vs cpu:');
  for (const [name, exe] of [['cpu ', CPU_EXE], ['vulk', VK_EXE]]) {
    const r = await run(exe, 8);
    console.log(`  ${name}: ${r.sec.toFixed(2)}s  "${(r.text || '').slice(0, 50)}"`);
  }
})();
