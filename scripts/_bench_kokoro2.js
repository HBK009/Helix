// Kokoro TTS measured properly: RTF (real-time factor) + true audio duration.
// Also isolates whether the failure at ~45 words is the 15s exec timeout
// hard-coded in backend/kokoro.js:60.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\kokoro\\cpu\\koko.exe';
const MODEL = 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--mikkoph--kokoro-onnx\\snapshots\\abf6e2a176872a599e992bd9cf38b370d0eea9e3\\kokoro-v1.0.onnx';
const DATA = 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--mikkoph--kokoro-onnx\\snapshots\\abf6e2a176872a599e992bd9cf38b370d0eea9e3\\voices-v1.0.bin';
const OUT = 'C:\\Users\\admin\\Helix\\bench-fixtures';
const VOICE = 'af_heart';

// koko writes WAVE_FORMAT_EXTENSIBLE float32 stereo @ 24 kHz.
function wavInfo(p) {
  const b = fs.readFileSync(p);
  let i = 12;
  while (i < 512) {
    const id = b.toString('ascii', i, i + 4);
    const sz = b.readUInt32LE(i + 4);
    if (id === 'fmt ') {
      const channels = b.readUInt16LE(i + 10);
      const sampleRate = b.readUInt32LE(i + 12);
      const bits = b.readUInt16LE(i + 22);
      return { channels, sampleRate, bits };
    }
    if (id === 'data') return { dataBytes: sz };
    i += 8 + sz + (sz % 2);
  }
  return {};
}

function run(text, timeoutMs) {
  return new Promise((resolve) => {
    const out = path.join(os.tmpdir(), `kokbench_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`);
    const t = Date.now();
    execFile(EXE, ['-m', MODEL, '-d', DATA, '-s', VOICE, 'text', text, '-o', out], { timeout: timeoutMs }, (err) => {
      const wall = (Date.now() - t) / 1000;
      if (err || !fs.existsSync(out)) {
        return resolve({ ok: false, wall, err: err ? String(err.message).slice(0, 160) : 'no output file' });
      }
      const info = wavInfo(out);
      const bytesPerSec = info.sampleRate * info.channels * (info.bits / 8);
      const audioSec = info.dataBytes / bytesPerSec;
      const size = fs.statSync(out).size;
      try { fs.copyFileSync(out, path.join(OUT, `kok_direct_${Math.round(audioSec * 100)}.wav`)); } catch {}
      fs.unlinkSync(out);
      resolve({ ok: true, wall, audioSec, rtf: wall / audioSec, size, ...info });
    });
  });
}

(async () => {
  const phrases = [
    { label: 'short   (~7 words)', text: 'Hello, I am Helix. Your assistant is ready.' },
    { label: 'typical (~24 words)', text: 'I found three results about that topic, and the first one looks like the most reliable source. Want me to read it in full?' },
    { label: 'longer  (~50 words)', text: 'Based on what I found, the model runs entirely on your local machine, which means your audio never leaves this computer. The main cost is loading the three gigabyte speech model the first time you speak, after that it stays warm in memory and responds much faster.' },
  ];

  for (const p of phrases) {
    const r = await run(p.text, 180000);
    if (!r.ok) {
      console.log(`${p.label}  FAILED after ${r.wall.toFixed(2)}s  ${r.err}`);
      continue;
    }
    console.log(
      `${p.label}  wall=${r.wall.toFixed(2)}s  audio=${r.audioSec.toFixed(2)}s  ` +
      `RTF=${r.rtf.toFixed(2)}x  ${(r.size / 1024).toFixed(0)}KB  ${r.sampleRate}Hz x${r.channels}ch ${r.bits}bit`
    );
  }
})();
