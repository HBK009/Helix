// Whisper large-v3 transcription timing on THIS hardware.
// Two fixtures are tested because Kokoro emits 24 kHz stereo float32 while
// whisper.cpp wants 16 kHz mono 16-bit PCM, and ffmpeg is not installed here:
//   A) the raw Kokoro WAV exactly as-is
//   B) a 16 kHz mono 16-bit WAV, matching the real mic capture path that
//      backend/whisperstt.js writeWavFile() produces
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\whispercpp\\cpu\\whisper-cli.exe';
const MODEL = 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--ggerganov--whisper.cpp\\snapshots\\5359861c739e955e79d9a303bcbc70fb988958b1\\ggml-large-v3.bin';
const OUT = 'C:\\Users\\admin\\Helix\\bench-fixtures';

function parseFloat32Stereo(p) {
  const b = fs.readFileSync(p);
  let i = 12, sampleRate = null, channels = null, bits = null, dataOff = null, dataLen = null;
  while (i + 8 <= b.length) {
    const id = b.toString('ascii', i, i + 4);
    const sz = b.readUInt32LE(i + 4);
    if (id === 'fmt ') {
      channels = b.readUInt16LE(i + 10);
      sampleRate = b.readUInt32LE(i + 12);
      bits = b.readUInt16LE(i + 22);
    } else if (id === 'data') {
      dataOff = i + 8;
      dataLen = sz;
      break;
    }
    i += 8 + sz + (sz % 2);
  }
  // downmix to mono float32, then linear-resample to 16 kHz
  const frames = Math.floor(dataLen / (channels * (bits / 8)));
  const mono = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += b.readFloatLE(dataOff + (f * channels + c) * 4);
    mono[f] = s / channels;
  }
  const ratio = sampleRate / 16000;
  const outN = Math.floor(frames / ratio);
  const out = new Int16Array(outN);
  for (let n = 0; n < outN; n++) {
    const src = n * ratio;
    const i0 = Math.floor(src);
    const frac = src - i0;
    const v = mono[i0] * (1 - frac) + (mono[i0 + 1] || 0) * frac;
    out[n] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  }
  return { out, srcRate: sampleRate, channels, bits, srcSec: frames / sampleRate, outSec: outN / 16000 };
}

function writePcm16Mono16k(samples, dest) {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(16000 * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
  fs.writeFileSync(dest, buf);
}

function transcribe(wav) {
  return new Promise((resolve) => {
    const args = ['-m', MODEL, '-f', wav, '-nt', '-l', 'en', '-t', '6', '-pc', '-np', '-sow'];
    const t = Date.now();
    let stdout = '', stderr = '';
    const child = spawn(EXE, args, { cwd: path.dirname(EXE), windowsHide: true });
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (e) => resolve({ ok: false, sec: (Date.now() - t) / 1000, err: e.message }));
    child.on('close', (code) => {
      const sec = (Date.now() - t) / 1000;
      const clean = String(stdout)
        .replace(/\u001B\[[0-9;]*[A-Za-z]/g, '')
        .replace(/\[[^\]]*\]/g, ' ')
        .split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^-{3,}$/.test(l)).join(' ').replace(/\s+/g, ' ').trim();
      // whisper prints its own timings; capture them for tok/s context
      const enc = stderr.match(/encode time\s*=\s*([\d.]+)\s*ms\s*\/\s*([\d.]+)\s*ms/);
      const dec = stderr.match(/decode time\s*=\s*([\d.]+)\s*ms\s*\/\s*([\d.]+)\s*ms/);
      const load = stderr.match(/model loaded time\s*=\s*([\d.]+)\s*ms/);
      const mel = stderr.match(/mel time\s*=\s*([\d.]+)\s*ms/);
      const proc = stderr.match(/total time\s*=\s*([\d.]+)\s*ms/);
      resolve({ ok: code === 0, sec, code, text: clean, stdoutTail: stdout.slice(-600), stderrTail: stderr.slice(-600), load: load && load[1], mel: mel && mel[1], enc: enc && enc[1], dec: dec && dec[1], proc: proc && proc[1] });
    });
  });
}

(async () => {
  console.log('exe  :', EXE);
  console.log('model:', MODEL, `(${(fs.statSync(MODEL).size / 1e9).toFixed(2)} GB)`);
  console.log('');

  const src = path.join(OUT, 'kokoro_typical_reply_words_.wav');
  const conv = parseFloat32Stereo(src);
  const micWav = path.join(OUT, 'micpath_16k_mono.wav');
  writePcm16Mono16k(conv.out, micWav);
  console.log(`converted ${path.basename(src)}: ${conv.srcRate}Hz x${conv.channels}ch ${conv.bits}bit ${conv.srcSec.toFixed(2)}s`);
  console.log(`  -> ${path.basename(micWav)}: 16000Hz x1ch 16bit ${conv.outSec.toFixed(2)}s\n`);

  for (const [label, wav] of [
    ['A raw Kokoro WAV (24k stereo float32)', src],
    ['B mic-path WAV (16k mono pcm16)', micWav],
  ]) {
    console.log(`--- ${label}`);
    for (let run = 1; run <= 2; run++) {
      const r = await transcribe(wav);
      console.log(`  run ${run}: ${r.sec.toFixed(2)}s  ok=${r.ok} code=${r.code}`);
      if (r.ok) {
        console.log(`     text: "${(r.text || '').slice(0, 130)}"`);
        console.log(`     model load=${r.load}ms mel=${r.mel}ms encode=${r.enc}ms decode=${r.dec}ms total_proc=${r.proc}ms`);
        console.log(`     RTF=${(r.sec / conv.outSec).toFixed(2)}x  -> ${(conv.outSec / r.sec).toFixed(2)}s audio per 1s wall`);
      } else {
        console.log(`     stderr: ${(r.stderrTail || '').slice(0, 300).replace(/\n/g, ' | ')}`);
      }
    }
    console.log('');
  }
})();
