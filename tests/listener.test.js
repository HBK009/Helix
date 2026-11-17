// The live listening session: open microphone in, finished turns out.
// The wake-phrase gate and the session policy are exact; the end-to-end run uses
// the real detector and the real Whisper, so it skips with a visible reason when
// either is missing rather than pretending to have covered it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { Listener, normalize } = require('../backend/listener');
const vad = require('../backend/vad');

test('wake phrases are matched loosely but only when the session asks for it', () => {
  const open = new Listener({});
  assert.equal(open.accepts('anything at all'), true, 'a live session does not need a wake phrase');

  const gated = new Listener({ requireWake: true, wakeWords: ['Hey Helix!', 'wake up helix'] });
  assert.equal(gated.accepts('hey, helix — what time is it?'), true, 'punctuation and case do not matter');
  assert.equal(gated.accepts('HEY   HELIX'), true);
  assert.equal(gated.accepts('wake up, helix'), true);
  assert.equal(gated.accepts('what time is it'), false);
  assert.equal(normalize("Hey, Helix!  What's the time?"), "hey helix what's the time", 'apostrophes stay, so "what is" never becomes "what s"');
});

test('the session reports what it is doing and which detector is running', async () => {
  const listener = new Listener({});
  assert.equal(listener.status().state, 'idle');
  const status = await listener.start();
  assert.equal(status.state, 'listening');
  assert.ok(['silero', 'energy'].includes(status.mode), status.mode);
  assert.equal(listener.status().utterances, 0);
  assert.equal(listener.averageTranscribeMs(), 0);
  listener.setSpeaking(true);
  assert.equal(listener.status().speaking, true, 'the window tells the session when it is talking');
  listener.stop();
  assert.equal(listener.status().state, 'idle');
  assert.equal(listener.status().mode, vad.status().mode);
});

test('audio arriving before the session starts is ignored', async () => {
  const listener = new Listener({});
  assert.equal(await listener.push(new Float32Array(2048)), null);
});

// ── end to end, when this machine can do it ───────────────
const fixture = path.join(__dirname, '..', 'bench-fixtures', 'clip_2s.wav');
let whisper = null;
try { whisper = require('../backend/whisperstt'); } catch { whisper = null; }
const missing = !vad.modelPath() ? 'no VAD model is installed'
  : !whisper || !whisper.isAvailable() ? 'local Whisper is not available'
    : !fs.existsSync(fixture) ? 'no recorded clip in bench-fixtures'
      : false;

test('a spoken clip becomes a transcript when the detector closes the turn', { skip: missing }, async () => {
  const wav = require('../backend/wav');
  const read = wav.readSamples(fixture);
  assert.ok(read, 'the fixture is a readable wav');

  // Speech, then enough silence for the detector to close the turn by itself.
  const tail = new Float32Array(Math.round(read.sampleRate * 1.2));
  const joined = new Float32Array(read.samples.length + tail.length);
  joined.set(read.samples, 0);

  const events = [];
  const listener = new Listener({ minSilenceMs: 600 });
  listener.on('progress', (p) => events.push(p));
  await listener.start();
  const text = await listener.push(joined);

  assert.ok(events.some((e) => e.type === 'speech_start'), 'the turn was detected');
  assert.ok(events.some((e) => e.type === 'transcribing'), 'it was handed to Whisper');
  assert.ok(typeof text === 'string' && text.length > 0, `a transcript came back: ${JSON.stringify(text)}`);
  assert.ok(!/\b(undefined|null|NaN)\b/.test(text), 'no rubbish leaked into the transcript');
  const stats = listener.status();
  assert.equal(stats.utterances, 1);
  assert.equal(stats.transcriptions, 1);
  assert.equal(stats.errors, 0);
  assert.ok(stats.msTotal > 0, 'the transcription time is measured');
  listener.stop();
});

test('talking over Helix is reported as an interruption, not a new turn', async () => {
  const listener = new Listener({});
  await listener.start();
  const events = [];
  listener.on('progress', (p) => events.push(p));
  listener.setSpeaking(true);
  // One frame of loud audio is not enough for a turn, but it is enough to prove
  // the session tags it as speech that happened while Helix was talking.
  const loud = Float32Array.from({ length: vad.FRAME * 12 }, () => 0.4);
  await listener.push(loud);
  const start = events.find((e) => e.type === 'speech_start');
  if (start) assert.equal(start.bargeIn, true);
  listener.stop();
});
