// Establish the honest, repeatable whisper large-v3 number.
// Earlier single runs swung 29-68 s, so measure repeats and also try the
// Vulkan build (Intel UHD Xe-LP does expose Vulkan compute, just weakly).
const { spawn } = require('child_process');
const path = require('path');

const MODEL = 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--ggerganov--whisper.cpp\\snapshots\\5359861c739e955e79d9a303bcbc70fb988958b1\\ggml-large-v3.bin';
const WAV = 'C:\\Users\\admin\\Helix\\bench-fixtures\\micpath_16k_mono.wav';
const CPU_EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\whispercpp\\cpu\\whisper-cli.exe';
const VK_EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\whispercpp\\vulkan\\whisper-cli.exe';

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
      resolve({ ok: code === 0, sec: (Date.now() - t) / 1000, code, text: txt, errTail: err.slice(-200) });
    });
  });
}

(async () => {
  const cpu = [];
  for (let i = 0; i < 4; i++) {
    const r = await run(CPU_EXE, 6);
    cpu.push(r.sec);
    console.log(`  cpu  -t 6  run ${i + 1}: ${r.sec.toFixed(2)}s  ok=${r.ok}`);
    await new Promise((r2) => setTimeout(r2, 3000)); // let it cool
  }
  const avg = cpu.reduce((a, b) => a + b, 0) / cpu.length;
  const min = Math.min(...cpu), max = Math.max(...cpu);
  console.log(`\n  CPU build: avg=${avg.toFixed(2)}s  min=${min.toFixed(2)}s  max=${max.toFixed(2)}s  spread=${(max - min).toFixed(2)}s\n`);

  console.log('  vulkan build:');
  for (let i = 0; i < 2; i++) {
    const r = await run(VK_EXE, 6);
    console.log(`  vulkan -t 6  run ${i + 1}: ${r.sec.toFixed(2)}s  ok=${r.ok}${r.ok ? '' : '  ' + (r.errTail || '').slice(0, 150).replace(/\n/g, ' ')}`);
    await new Promise((r2) => setTimeout(r2, 3000));
  }
})();
