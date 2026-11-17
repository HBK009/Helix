// Voice activity detection: when a turn starts and ends. The segmenting policy is
// tested against a scripted estimator so it is exact, and the real Silero model is
// tested against a clip recorded on this PC when both are installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const vad = require('../backend/vad');
const wav = require('../backend/wav');

const SR = vad.SAMPLE_RATE;
const frame = (n) => new Float32Array(n);
const quiet = () => new Float32Array(SR * 0.1);                 // 100 ms of silence
const speechy = () => Float32Array.from({ length: SR * 0.1 }, (_, i) => Math.sin(i * 0.2) * 0.3);

// An estimator with a fixed probability per frame, so the policy is what is tested.
function scripted(probabilities) {
  let i = 0;
  return { probability: async () => probabilities[i++] ?? 0 };
}

const run = async (detector, chunks) => {
  const events = [];
  for (const chunk of chunks) events.push(...await detector.push(chunk));
  return events;
};

test('speech is only accepted after enough consecutive frames, and ends after a quiet stretch', async () => {
  // 4 quiet frames, 20 loud, 30 quiet, 4 loud, 10 quiet.
  const probs = [...Array(4).fill(0.1), ...Array(20).fill(0.9), ...Array(30).fill(0.1), ...Array(4).fill(0.9), ...Array(10).fill(0.1)];
  const detector = new vad.Detector(scripted(probs), { minSpeechMs: 250, minSilenceMs: 500, padMs: 0 });
  const events = await run(detector, [frame(vad.FRAME * probs.length)]);

  const starts = events.filter((e) => e.started).length;
  const ends = events.filter((e) => e.ended);
  assert.equal(starts, 1, 'a 4-frame blip is not speech');
  assert.equal(ends.length, 1, 'the long quiet stretch closes the turn');
  assert.equal(ends[0].ended.reason, 'silence');
  assert.ok(ends[0].ended.ms >= 250, 'the whole utterance is kept');
  assert.equal(ends[0].ended.samples.length, Math.round((ends[0].ended.ms / 1000) * SR), 'the samples come back with the event');
  assert.equal(events.filter((e) => e.started && e.probability > 0.5).length, 1);
});

test('the pre-roll is kept so the first word is not clipped', async () => {
  const probs = [...Array(10).fill(0.1), ...Array(20).fill(0.9), ...Array(30).fill(0.05)];
  const detector = new vad.Detector(scripted(probs), { minSpeechMs: 250, minSilenceMs: 500, padMs: 128 });
  const events = await run(detector, [frame(vad.FRAME * probs.length)]);
  const ended = events.find((e) => e.ended).ended;
  // 250 ms of speech + 128 ms of padding on both ends.
  assert.ok(ended.ms > 250, `padding is included (${ended.ms} ms)`);
});

test('a monologue is cut at the maximum length instead of running forever', async () => {
  const probs = Array(200).fill(0.9);
  const detector = new vad.Detector(scripted(probs), { minSpeechMs: 100, minSilenceMs: 5000, maxSpeechMs: 320 });
  const events = await run(detector, [frame(vad.FRAME * probs.length)]);
  const ends = events.filter((e) => e.ended);
  assert.ok(ends.length >= 1);
  assert.equal(ends[0].ended.reason, 'too long');
  assert.ok(ends[0].ended.ms <= 400, 'bounded so memory and Whisper stay sane');
});

test('flushing delivers whatever is still open when the microphone stops', async () => {
  const probs = [...Array(4).fill(0.05), ...Array(20).fill(0.9)];
  const detector = new vad.Detector(scripted(probs), { minSpeechMs: 250, minSilenceMs: 5000 });
  const events = await run(detector, [frame(vad.FRAME * probs.length)]);
  assert.equal(events.filter((e) => e.ended).length, 0, 'nothing closed it yet');
  const ended = await detector.flush();
  assert.ok(ended && ended.samples.length > 0);
  assert.equal(ended.reason, 'stream ended');
  assert.equal(await detector.flush(), null, 'flushing twice is not an error');
});

test('the detector reports which estimator it is using', () => {
  const status = vad.status();
  assert.ok(['silero', 'energy'].some((m) => String(status.mode).startsWith(m)), status.mode);
  assert.equal(typeof status.detail, 'string');
});

// ── the real thing ────────────────────────────────────────
const model = vad.modelPath();
const fixture = path.join(__dirname, '..', 'bench-fixtures', 'clip_2s.wav');
const maybe = !model ? 'no VAD model is installed' : !fs.existsSync(fixture) ? 'no recorded clip in bench-fixtures' : false;

test('the real model finds speech in a recorded clip and silence in silence', { skip: maybe }, async () => {
  const read = wav.readSamples(fixture);
  assert.ok(read, 'the fixture is a readable wav');
  assert.equal(read.sampleRate, SR);

  // The clip is speech; a second of digital silence after it (plus an equal
  // stretch before it) is what a real microphone does between turns.
  const gap = new Float32Array(SR);
  const joined = new Float32Array(gap.length + read.samples.length + gap.length);
  joined.set(gap, 0);
  joined.set(read.samples, gap.length);

  const detector = await vad.createDetector({ minSpeechMs: 250, minSilenceMs: 600 });
  assert.equal(detector.mode, 'silero', 'the model is being used, not the fallback');

  const events = await detector.push(joined);
  const quietProbabilities = events.slice(0, 10).map((e) => e.probability);
  assert.ok(quietProbabilities.every((p) => p < 0.2), `silence scores low (${quietProbabilities.map((p) => p.toFixed(2)).join(',')})`);
  assert.ok(events.some((e) => e.probability > 0.8), 'the recorded speech scores high');

  const starts = events.filter((e) => e.started);
  assert.equal(starts.length, 1, 'one turn is detected');
  // The trailing silence closes the turn by itself; if the clip ended while the
  // user was still talking, the flush would deliver the audio instead.
  const ended = events.find((e) => e.ended)?.ended || await detector.flush();
  assert.ok(ended, 'the utterance comes back one way or the other');
  assert.ok(ended.samples.length > SR * 0.5, `the utterance carries most of the clip (${ended.ms} ms)`);
  assert.equal(starts.length, 1, 'the silence after a turn does not open a phantom second one');
});
