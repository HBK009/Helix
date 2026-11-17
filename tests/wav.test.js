// The one WAV parser: the Whisper silence gate and the Kokoro trim both read and
// write 16-bit mono through here, so it is worth pinning down.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const wav = require('../backend/wav');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helix-wav-'));
const tone = (seconds, rate = 16000, amp = 0.4) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => Math.sin((i / rate) * 2 * Math.PI * 220) * amp);
const silence = (seconds, rate = 16000) => new Float32Array(Math.round(seconds * rate));
const join = (...parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

test('a written clip reads back exactly as it went in', () => {
  const file = path.join(dir, 'roundtrip.wav');
  const samples = tone(0.25);
  wav.write(file, samples, 16000);

  const read = wav.readSamples(file);
  assert.equal(read.sampleRate, 16000);
  assert.equal(read.samples.length, samples.length);
  assert.ok(Math.abs(read.duration - 0.25) < 0.001);
  for (let i = 0; i < samples.length; i += 97) assert.ok(Math.abs(read.samples[i] - samples[i]) < 0.001, `sample ${i}`);
});

test('the header is described, and a file that is not a wav is refused', () => {
  const file = path.join(dir, 'info.wav');
  wav.write(file, tone(0.1), 16000);
  const info = wav.info(file);
  assert.equal(info.channels, 1);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.dataStart, 44);

  assert.equal(wav.info(path.join(dir, 'missing.wav')), null);
  const junk = path.join(dir, 'junk.wav');
  fs.writeFileSync(junk, 'not audio at all, just text');
  assert.equal(wav.info(junk), null);
  assert.equal(wav.readSamples(junk), null);
});

test('rms separates silence from speech', () => {
  assert.equal(wav.rms(silence(0.1)), 0);
  assert.ok(wav.rms(tone(0.1)) > 0.2);
  assert.ok(wav.rms(join(silence(0.1), tone(0.1))) < wav.rms(tone(0.2)), 'half silence is quieter');
  assert.equal(wav.rms(new Float32Array(0)), 0);
});

test('the silent lead-in and tail are cut, the words are untouched', () => {
  const file = path.join(dir, 'padded.wav');
  const body = tone(0.5);
  wav.write(file, join(silence(1.2), body, silence(1.5)), 16000);
  const before = wav.readSamples(file);

  const result = wav.trimSilence(file, { threshold: 0.01, keepMs: 100 });
  const after = wav.readSamples(file);

  assert.equal(result.trimmed, true);
  assert.ok(result.removedMs > 2000, `removed the dead air (${result.removedMs} ms)`);
  assert.ok(after.samples.length < before.samples.length / 2);
  assert.ok(after.samples.length > body.length, 'the words themselves survive');
  assert.ok(after.samples.length < body.length + 16000 * 0.3, 'and only a short pad is kept');
  assert.ok(wav.rms(after.samples) > 0.2, 'what is left is still the audio');
});

test('a clip that is already tight is not rewritten', () => {
  const file = path.join(dir, 'tight.wav');
  wav.write(file, tone(0.4), 16000);
  const before = fs.statSync(file).size;
  const result = wav.trimSilence(file, { threshold: 0.01, keepMs: 100 });
  assert.equal(result.trimmed, false);
  assert.equal(result.removedMs, 0);
  assert.equal(fs.statSync(file).size, before);
});

test('the mouth curve is loud where the words are and quiet where they are not', () => {
  const file = path.join(dir, 'curve.wav');
  wav.write(file, join(silence(0.5), tone(0.5, 16000, 0.5), silence(0.5)), 16000);
  const curve = wav.envelope(file, 50);
  assert.equal(curve.rate, 50);
  assert.ok(Math.abs(curve.duration - 1.5) < 0.02);
  assert.equal(curve.values.length, 75, '50 steps a second, for the whole clip');
  const at = (seconds) => curve.values[Math.floor(seconds * 50)];
  assert.ok(at(0.2) < 0.01, 'the lead-in keeps the mouth closed');
  assert.ok(at(0.75) > 0.6, 'the words open it');
  assert.ok(at(1.3) < 0.01, 'and the tail closes it again');
  assert.equal(Math.max(...curve.values), 1, 'normalised to this clip\'s own loudest moment');

  assert.equal(wav.envelope(path.join(dir, 'missing.wav')), null);
  const junk = path.join(dir, 'junk-curve.wav');
  fs.writeFileSync(junk, 'not audio');
  assert.equal(wav.envelope(junk), null);
});

// The shape Kokoro really writes: 32-bit float, stereo, WAVE_FORMAT_EXTENSIBLE.
// The mouth curve has to read it, even though the trim elsewhere only takes 16-bit.
function floatWav(samples, rate = 24000, channels = 2) {
  const dataSize = samples.length * channels * 4;
  const buf = Buffer.alloc(68 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(40, 16);
  buf.writeUInt16LE(0xFFFE, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * channels * 4, 28);
  buf.writeUInt16LE(channels * 4, 32);
  buf.writeUInt16LE(32, 34);
  buf.writeUInt16LE(22, 36);
  buf.writeUInt16LE(32, 38);
  buf.writeUInt32LE(3, 40);
  buf.writeUInt16LE(3, 44); // the sub-format: IEEE float
  buf.write('data', 60, 'ascii');
  buf.writeUInt32LE(dataSize, 64);
  let at = 68;
  for (let i = 0; i < samples.length; i++) {
    for (let c = 0; c < channels; c++) { buf.writeFloatLE(samples[i], at); at += 4; }
  }
  return buf;
}

test('the mouth curve also reads 32-bit float stereo, which is what the voice engine writes', () => {
  const file = path.join(dir, 'float.wav');
  fs.writeFileSync(file, floatWav(join(silence(0.4, 24000), tone(0.3, 24000, 0.5), silence(0.3, 24000))));
  assert.equal(wav.info(file).audioFormat, 3, 'the extensible header resolves to float');
  assert.equal(wav.info(file).channels, 2);

  const curve = wav.envelope(file, 50);
  assert.ok(curve, 'a float stereo clip can be measured');
  const at = (seconds) => curve.values[Math.floor(seconds * 50)];
  assert.ok(at(0.1) < 0.01, 'quiet at the start');
  assert.ok(at(0.55) > 0.6, 'open on the words');
  assert.ok(at(0.9) < 0.01, 'closed again');
});

test('a completely silent clip is left alone rather than emptied', () => {
  const file = path.join(dir, 'silent.wav');
  wav.write(file, silence(0.5), 16000);
  const result = wav.trimSilence(file);
  assert.deepEqual([result.trimmed, result.reason], [false, 'all silent']);
  assert.equal(wav.readSamples(file).samples.length, 8000);
});
