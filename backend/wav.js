// Helix - WAV audio
// One owner of the 16-bit mono RIFF format Helix reads and writes: the Whisper
// silence gate, the Kokoro trim and the benchmark scripts all share this parser
// instead of each walking the chunk list themselves.
const fs = require('fs');

// Walk the chunk list and describe the file. Returns null when it is not a WAV
// Helix can use, which callers treat as "no audio to reason about".
function info(filePath) {
  try {
    const buffer = fs.readFileSync(filePath);
    if (buffer.length <= 44 || buffer.toString('ascii', 0, 4) !== 'RIFF') return null;

    let offset = 12;
    let dataStart = -1;
    let dataLength = 0;
    let sampleRate = 0;
    let channels = 1;
    let bitsPerSample = 16;
    let audioFormat = 1;
    while (offset + 8 <= buffer.length) {
      const id = buffer.toString('ascii', offset, offset + 4);
      const size = buffer.readUInt32LE(offset + 4);
      if (id === 'fmt ') {
        audioFormat = buffer.readUInt16LE(offset + 8);
        // WAVE_FORMAT_EXTENSIBLE (0xFFFE) hides the real format in its sub-format
        // GUID, which is how Kokoro marks its 32-bit float output.
        if (audioFormat === 0xFFFE && offset + 34 <= buffer.length) audioFormat = buffer.readUInt16LE(offset + 32);
        channels = buffer.readUInt16LE(offset + 10);
        sampleRate = buffer.readUInt32LE(offset + 12);
        bitsPerSample = buffer.readUInt16LE(offset + 22);
      } else if (id === 'data') {
        dataStart = offset + 8;
        dataLength = size;
        break;
      }
      offset += 8 + size + (size % 2);
    }
    if (dataStart < 0) return null;

    const end = Math.min(buffer.length, dataStart + dataLength);
    const bytes = Math.max(0, end - dataStart);
    const sampleCount = Math.floor(bytes / (bitsPerSample / 8) / Math.max(1, channels));
    return { buffer, dataStart, dataLength: bytes, sampleRate, channels, bitsPerSample, audioFormat, sampleCount, duration: sampleRate ? sampleCount / sampleRate : 0 };
  } catch {
    return null;
  }
}

// Mono Float32 samples in [-1, 1]. Only 16-bit PCM is supported, which is what
// both local engines produce.
function readSamples(filePath) {
  const w = info(filePath);
  if (!w || w.bitsPerSample !== 16) return null;
  const out = new Float32Array(w.sampleCount);
  for (let i = 0; i < w.sampleCount; i++) {
    out[i] = w.buffer.readInt16LE(w.dataStart + i * 2 * w.channels) / 32768;
  }
  return { samples: out, sampleRate: w.sampleRate, duration: w.duration };
}

function encode(samples, sampleRate) {
  const dataSize = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    let s = samples[i];
    if (!Number.isFinite(s)) s = 0;
    if (s > 1) s = 1;
    if (s < -1) s = -1;
    buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buffer;
}

function write(filePath, samples, sampleRate) {
  fs.writeFileSync(filePath, encode(samples, sampleRate));
  return filePath;
}

// The loudness curve has to read what the voice engine actually writes: Kokoro emits
// 32-bit float stereo at 24 kHz, while the clips Helix trims elsewhere are 16-bit
// mono. This reads either, mixed down to mono, and changes nothing about trimming.
function levelsOf(filePath) {
  const w = info(filePath);
  if (!w) return null;
  const width = w.bitsPerSample / 8;
  const float = w.audioFormat === 3 && width === 4;
  const integer = w.audioFormat === 1 && (width === 2 || width === 4);
  if (!float && !integer) return null;
  const channels = Math.max(1, w.channels);
  const count = Math.floor(w.dataLength / width / channels);
  if (!count) return null;
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const at = w.dataStart + (i * channels + c) * width;
      if (at + width > w.buffer.length) break;
      sum += float ? w.buffer.readFloatLE(at) : width === 2 ? w.buffer.readInt16LE(at) / 32768 : w.buffer.readInt32LE(at) / 2147483648;
    }
    samples[i] = sum / channels;
  }
  return { samples, sampleRate: w.sampleRate, duration: w.duration };
}

/**
 * A small loudness curve for the avatar's mouth: `rate` values a second, each 0-1,
 * scaled to the clip's own loudest moment. The mouth reads it against the clip's
 * playback position, so it opens on the syllables rather than on a guessed rhythm.
 */
function envelope(filePath, rate = 50) {
  const read = levelsOf(filePath);
  if (!read || !read.samples.length) return null;
  const { samples, sampleRate } = read;
  const steps = Math.max(1, Math.ceil((samples.length / Math.max(1, sampleRate)) * rate));
  const values = new Float32Array(steps);
  const per = samples.length / steps;
  let peak = 0;
  for (let i = 0; i < steps; i++) {
    const from = Math.floor(i * per);
    const to = Math.min(samples.length, Math.floor((i + 1) * per));
    let sum = 0;
    for (let j = from; j < to; j++) sum += samples[j] * samples[j];
    const level = to > from ? Math.sqrt(sum / (to - from)) : 0;
    values[i] = level;
    if (level > peak) peak = level;
  }
  // Scale to this clip's own loudest moment, so a quiet voice still moves the mouth.
  if (peak > 0.001) for (let i = 0; i < steps; i++) values[i] = Math.min(1, values[i] / peak);
  return { rate, values, duration: read.duration };
}

function rms(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) { const s = Number.isFinite(samples[i]) ? samples[i] : 0; sum += s * s; }
  return Math.sqrt(sum / samples.length);
}

// Silence sits at both ends of a synthesised clip (Kokoro pads its output), and
// playing it out is dead air the user has to sit through. Cut it back to a short
// natural lead-in/lead-out and report how much went, so the caller can log it.
// The file is only rewritten when the saving is worth a write.
function trimSilence(filePath, { threshold = 0.01, keepMs = 120 } = {}) {
  const read = readSamples(filePath);
  if (!read || !read.samples.length) return { trimmed: false, removedMs: 0, reason: 'unreadable' };
  const { samples, sampleRate } = read;
  const keep = Math.round((keepMs / 1000) * sampleRate);

  let first = -1;
  let last = -1;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) >= threshold) { first = i; break; }
  }
  if (first < 0) return { trimmed: false, removedMs: 0, reason: 'all silent' };
  for (let i = samples.length - 1; i >= 0; i--) {
    if (Math.abs(samples[i]) >= threshold) { last = i; break; }
  }

  const from = Math.max(0, first - keep);
  const to = Math.min(samples.length, last + keep + 1);
  const removedMs = Math.round(((samples.length - (to - from)) / sampleRate) * 1000);
  if (from === 0 && to === samples.length) return { trimmed: false, removedMs: 0 };
  if (removedMs < 50) return { trimmed: false, removedMs };

  write(filePath, samples.slice(from, to), sampleRate);
  return { trimmed: true, removedMs, keptMs: Math.round(((to - from) / sampleRate) * 1000) };
}

module.exports = { info, readSamples, write, encode, rms, envelope, trimSilence };
