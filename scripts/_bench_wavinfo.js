// Correct audio-duration + RTF for the Kokoro WAVs already on disk.
// koko writes WAVE_FORMAT_EXTENSIBLE, float32, stereo, 24 kHz.
const fs = require('fs');
const path = require('path');
const OUT = 'C:\\Users\\admin\\Helix\\bench-fixtures';

function parse(p) {
  const b = fs.readFileSync(p);
  let i = 12, fmt = null, dataBytes = null;
  while (i + 8 <= b.length) {
    const id = b.toString('ascii', i, i + 4);
    const sz = b.readUInt32LE(i + 4);
    if (id === 'fmt ') {
      fmt = {
        format: b.readUInt16LE(i + 8),
        channels: b.readUInt16LE(i + 10),
        sampleRate: b.readUInt32LE(i + 12),
        bits: b.readUInt16LE(i + 22),
      };
    } else if (id === 'data') {
      dataBytes = sz;
      break;
    }
    i += 8 + sz + (sz % 2);
  }
  if (!fmt || dataBytes == null) return null;
  const bytesPerSec = fmt.sampleRate * fmt.channels * (fmt.bits / 8);
  return { ...fmt, dataBytes, audioSec: dataBytes / bytesPerSec };
}

const files = fs.readdirSync(OUT).filter((f) => f.endsWith('.wav')).sort();
for (const f of files) {
  const info = parse(path.join(OUT, f));
  if (!info) { console.log(`${f}: could not parse`); continue; }
  console.log(
    `${f.padEnd(42)} audio=${info.audioSec.toFixed(2)}s  ` +
    `${info.sampleRate}Hz x${info.channels}ch ${info.bits}bit  ${(info.dataBytes / 1024).toFixed(0)}KB`
  );
}
