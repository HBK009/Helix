// Helix - Voice activity detection
// Who decides when the user started and stopped talking. The microphone can stay
// open because this cuts the audio into utterances on its own, which is what makes
// a spoken conversation flow without pressing anything.
//
// Two estimators sit behind one segmenter: the Silero VAD model (a small ONNX
// network, the same family browsers and phones use) and, when that model is not
// installed, an adaptive-energy detector. Either way the speech/silence policy
// below is identical, so callers never branch on which one is running.
const fs = require('fs');
const paths = require('./paths');

const SAMPLE_RATE = 16000;
const FRAME = 512;            // 32 ms per model call at 16 kHz
const CONTEXT = 64;           // samples of the previous frame the model also reads
const DEFAULT_THRESHOLD = 0.5;
const NEGATIVE_MARGIN = 0.15; // speech ends below threshold - margin (hysteresis)

let session = null;
let sessionError = '';
let estimatorMode = '';

// ── the model ─────────────────────────────────────────────
// The VAD model is optional: without it Helix still listens, using the energy
// detector, and the System page says which one is live.
function modelPath() {
  return paths.vadModel();
}

function available() {
  return Boolean(modelPath()) && canLoadRuntime();
}

function canLoadRuntime() {
  try { require.resolve('onnxruntime-node'); return true; } catch { return false; }
}

function status() {
  const model = modelPath();
  if (estimatorMode) return { mode: estimatorMode, model: model ? model.split(/[\\/]/).pop() : '', detail: estimatorMode === 'silero' ? 'Silero VAD model' : sessionError || 'energy fallback' };
  return {
    mode: model && canLoadRuntime() ? 'silero (not loaded yet)' : 'energy',
    model: model ? model.split(/[\\/]/).pop() : '',
    detail: model ? (canLoadRuntime() ? 'model ready to load' : 'onnxruntime-node is not installed') : 'no VAD model installed'
  };
}

async function loadModel() {
  if (session) return session;
  const model = modelPath();
  if (!model || !fs.existsSync(model)) throw new Error(`No VAD model at ${model || 'any known location'}`);
  const ort = require('onnxruntime-node');
  session = await ort.InferenceSession.create(model, { intraOpNumThreads: 1 });
  return session;
}

// One 32 ms frame in, one speech probability out. Silero wants the frame plus the
// last 64 samples of the previous one, and carries its own recurrent state.
class SileroEstimator {
  constructor() {
    this.ort = null;
    this.state = null;
    this.context = new Float32Array(CONTEXT);
    this.ready = false;
  }

  async init() {
    this.ort = require('onnxruntime-node');
    await loadModel();
    this.state = new this.ort.Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128]);
    this.ready = true;
    estimatorMode = 'silero';
    return this;
  }

  // Each turn starts from a clean state. Carrying the recurrent state across an
  // utterance makes the model keep scoring the silence after speech as speech,
  // which shows up as a phantom second turn.
  reset() {
    if (!this.ready) return;
    this.state = new this.ort.Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128]);
    this.context = new Float32Array(CONTEXT);
  }

  async probability(frame) {
    if (!this.ready) return 0;
    const input = new Float32Array(frame.length + CONTEXT);
    input.set(this.context, 0);
    input.set(frame, CONTEXT);
    const feeds = {
      input: new this.ort.Tensor('float32', input, [1, input.length]),
      state: this.state,
      sr: new this.ort.Tensor('int64', BigInt64Array.from([BigInt(SAMPLE_RATE)]), [])
    };
    const out = await session.run(feeds);
    this.state = out.stateN;
    this.context = input.slice(input.length - CONTEXT);
    const prob = out.output.data?.[0];
    return Number.isFinite(prob) ? prob : 0;
  }
}

// Adaptive energy: the noise floor follows the quietest recent audio, so a fan or
// a noisy room does not keep the detector permanently "on".
class EnergyEstimator {
  constructor() {
    this.floor = 0.004;
    estimatorMode = estimatorMode || 'energy';
  }

  async probability(frame) {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) { const s = frame[i] || 0; sum += s * s; }
    const rms = Math.sqrt(sum / frame.length);
    // The floor only follows audio while it is quiet, and slowly.
    if (rms < this.floor * 2.5) this.floor = this.floor * 0.98 + rms * 0.02;
    const level = Math.max(this.floor * 3, 0.006);
    const ratio = rms / level;
    if (rms <= level) return Math.max(0, ratio * 0.5);
    return Math.min(1, 0.5 + (ratio - 1) * 0.5);
  }
}

// ── the segmenter ─────────────────────────────────────────
/**
 * Feed it PCM, get utterances back.
 *
 * options: threshold, minSpeechMs, minSilenceMs, padMs, maxSpeechMs,
 *          onSpeechStart({ at }), onSpeechEnd({ samples, ms, startedAt, endedAt })
 */
class Detector {
  constructor(estimator, options = {}) {
    this.estimator = estimator;
    this.threshold = options.threshold ?? DEFAULT_THRESHOLD;
    this.negThreshold = Math.max(0.05, this.threshold - NEGATIVE_MARGIN);
    this.minSpeechFrames = Math.max(1, Math.round((options.minSpeechMs ?? 250) / 32));
    this.minSilenceFrames = Math.max(1, Math.round((options.minSilenceMs ?? 600) / 32));
    this.padFrames = Math.max(0, Math.round((options.padMs ?? 120) / 32));
    this.maxFrames = Math.max(1, Math.round((options.maxSpeechMs ?? 30000) / 32));
    this.onSpeechStart = options.onSpeechStart || (() => {});
    this.onSpeechEnd = options.onSpeechEnd || (() => {});

    this.pending = new Float32Array(0);
    this.frames = [];          // rolling buffer, only kept around an utterance
    this.frameIndex = 0;       // index of the next frame in the stream
    this.bufferStart = 0;      // stream index of frames[0]
    this.triggered = false;
    this.highRun = 0;
    this.silenceRun = 0;
    this.speechFrames = 0;
    this.startFrame = 0;
    this.speaking = false;
  }

  get frameMs() { return (FRAME / SAMPLE_RATE) * 1000; }

  // Keep the rolling buffer bounded. While an utterance is open every frame
  // belongs to it (that is the audio Whisper will read); while idle only the
  // pre-roll before a possible onset is worth holding on to.
  trimBuffer() {
    if (this.speaking) return;
    const keep = this.padFrames + 1;
    if (this.frames.length <= keep) return;
    const drop = this.frames.length - keep;
    this.frames.splice(0, drop);
    this.bufferStart += drop;
  }

  async step(frame) {
    const prob = await this.estimator.probability(frame);
    this.frames.push(frame);
    const index = this.frameIndex++;
    let started = false;
    let ended = null;

    if (!this.triggered) {
      this.highRun = prob >= this.threshold ? this.highRun + 1 : 0;
      if (this.highRun >= this.minSpeechFrames) {
        this.triggered = true;
        this.speaking = true;
        this.speechFrames = this.highRun;
        this.silenceRun = 0;
        // Reach back over the pre-roll so the utterance does not lose its onset.
        this.startFrame = Math.max(this.bufferStart, index - this.highRun + 1 - this.padFrames);
        started = true;
        this.onSpeechStart({ at: index * this.frameMs, probability: prob });
      }
    } else {
      this.speechFrames++;
      this.silenceRun = prob < this.negThreshold ? this.silenceRun + 1 : 0;
      const longEnough = this.speechFrames >= this.minSpeechFrames;
      const quietEnough = this.silenceRun >= this.minSilenceFrames;
      const tooLong = this.speechFrames >= this.maxFrames;
      if ((longEnough && quietEnough) || tooLong) {
        const from = Math.max(0, this.startFrame - this.bufferStart);
        const to = index - this.silenceRun + 1 - this.bufferStart;
        const segment = concatFrames(this.frames.slice(from, Math.max(from, to)));
        ended = {
          samples: segment,
          ms: Math.round((segment.length / SAMPLE_RATE) * 1000),
          startedAt: this.startFrame * this.frameMs,
          endedAt: index * this.frameMs,
          reason: tooLong ? 'too long' : 'silence'
        };
        this.triggered = false;
        this.speaking = false;
        this.highRun = 0;
        this.silenceRun = 0;
        this.speechFrames = 0;
        if (this.estimator.reset) this.estimator.reset();
        this.onSpeechEnd(ended);
      }
    }

    this.trimBuffer();
    return { probability: prob, started, ended };
  }

  // Any chunk size is fine; frames are cut as they fill.
  async push(samples) {
    const incoming = samples instanceof Float32Array ? samples : Float32Array.from(samples || []);
    const merged = new Float32Array(this.pending.length + incoming.length);
    merged.set(this.pending, 0);
    merged.set(incoming, this.pending.length);
    this.pending = merged;

    const events = [];
    while (this.pending.length >= FRAME) {
      const frame = this.pending.slice(0, FRAME);
      this.pending = this.pending.slice(FRAME);
      events.push(await this.step(frame));
    }
    return events;
  }

  // Deliver whatever is left when the microphone stops.
  async flush() {
    if (!this.triggered) { this.reset(); return null; }
    if (this.estimator.reset) this.estimator.reset();
    const from = Math.max(0, this.startFrame - this.bufferStart);
    const segment = concatFrames(this.frames.slice(from));
    const ended = { samples: segment, ms: Math.round((segment.length / SAMPLE_RATE) * 1000), endedAt: this.frameIndex * this.frameMs, reason: 'stream ended' };
    this.triggered = false;
    this.speaking = false;
    this.onSpeechEnd(ended);
    this.reset();
    return ended;
  }

  reset() {
    this.pending = new Float32Array(0);
    this.frames = [];
    this.bufferStart = this.frameIndex;
    this.triggered = false;
    this.speechFrames = 0;
    this.highRun = 0;
    this.silenceRun = 0;
    this.speaking = false;
  }
}

function concatFrames(frames) {
  const total = frames.reduce((n, f) => n + f.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const f of frames) { out.set(f, at); at += f.length; }
  return out;
}

// The detector Helix uses: the model when it is installed, the adaptive energy
// detector otherwise. `mode` says which, for the log and the System page.
async function createDetector(options = {}) {
  let estimator;
  if (modelPath() && canLoadRuntime()) {
    try {
      estimator = await new SileroEstimator().init();
    } catch (err) {
      sessionError = err.message;
      estimator = new EnergyEstimator();
    }
  } else {
    sessionError = modelPath() ? 'onnxruntime-node is not installed' : 'no VAD model installed';
    estimator = new EnergyEstimator();
  }
  const detector = new Detector(estimator, options);
  detector.mode = estimator instanceof SileroEstimator ? 'silero' : 'energy';
  return detector;
}

module.exports = { SAMPLE_RATE, FRAME, CONTEXT, available, status, createDetector, Detector, SileroEstimator, EnergyEstimator, modelPath };
