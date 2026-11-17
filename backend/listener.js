// Helix - Live listening session
// One open microphone, owned in one place: raw 16 kHz frames go in, and finished
// utterances come out as text. It glues the voice-activity detector to the local
// Whisper model, so the renderer only has to capture audio and show state.
//
// Why the microphone stays open: the detector decides where each turn begins and
// ends, so the user never presses anything. Helix closing its own turn is also
// how it hears an interruption - `speech_start` while it is speaking means the
// user is talking over it, and the window stops the reply.
const { EventEmitter } = require('events');
const vad = require('./vad');

const MAX_TRANSCRIPT_CHARS = 400;

function normalize(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

class Listener extends EventEmitter {
  /**
   * @param {object} options
   * @param {string[]} [options.wakeWords]   phrases that must appear when requireWake
   * @param {boolean}  [options.requireWake] ignore speech that does not name Helix
   */
  constructor(options = {}) {
    super();
    this.options = options;
    this.wakeWords = (options.wakeWords || []).map(normalize).filter(Boolean);
    this.requireWake = !!options.requireWake;
    this.state = 'idle';            // idle | listening | transcribing
    this.helixSpeaking = false;
    this.detector = null;
    this.stats = { frames: 0, utterances: 0, transcriptions: 0, ignored: 0, errors: 0, msTotal: 0 };
    this.startedAt = 0;
  }

  status() {
    return {
      state: this.state,
      mode: this.detector ? this.detector.mode : vad.status().mode,
      speaking: this.helixSpeaking,
      ...this.stats,
      wakeWords: this.wakeWords.length,
      requireWake: this.requireWake
    };
  }

  // The window tells us when it is playing a reply, which is what turns "the user
  // spoke" into "the user interrupted".
  setSpeaking(flag) {
    this.helixSpeaking = !!flag;
  }

  async start() {
    if (this.detector) return this.status();
    this.detector = await vad.createDetector({
      minSpeechMs: this.options.minSpeechMs ?? 250,
      minSilenceMs: this.options.minSilenceMs ?? 600,
      padMs: this.options.padMs ?? 140,
      maxSpeechMs: this.options.maxSpeechMs ?? 30000,
      onSpeechStart: () => this.emit('progress', { type: 'speech_start', bargeIn: this.helixSpeaking, at: Date.now() })
    });
    this.state = 'listening';
    this.startedAt = Date.now();
    this.emit('progress', { type: 'ready', mode: this.detector.mode, sampleRate: vad.SAMPLE_RATE });
    return this.status();
  }

  // Frames may arrive in any size; the detector cuts them into 32 ms windows.
  async push(samples) {
    if (!this.detector || this.state === 'idle') return null;
    const events = await this.detector.push(samples);
    this.stats.frames += events.length;
    const ended = events.find((e) => e.ended);
    if (!ended) return null;
    return this.complete(ended.ended);
  }

  async flush() {
    if (!this.detector) return null;
    const segment = await this.detector.flush();
    return segment ? this.complete(segment) : null;
  }

  // One finished utterance: transcribe it and hand back the text.
  async complete(segment) {
    this.stats.utterances++;
    if (!segment || !segment.samples?.length) return null;
    // Too short to be words: a door, a click, a breath.
    if (segment.ms < (this.options.minSpeechMs ?? 250)) { this.stats.ignored++; return null; }

    this.state = 'transcribing';
    this.emit('progress', { type: 'transcribing', ms: segment.ms });
    const started = Date.now();
    try {
      const whisperstt = require('./whisperstt');
      const result = await whisperstt.transcribePcm(segment.samples, { sampleRate: vad.SAMPLE_RATE, language: this.options.language });
      const ms = Date.now() - started;
      this.stats.msTotal += ms;
      const text = String(result?.text || '').trim().slice(0, MAX_TRANSCRIPT_CHARS);
      if (!text) {
        this.stats.ignored++;
        this.emit('progress', { type: 'silence', ms });
        return null;
      }
      this.stats.transcriptions++;
      if (!this.accepts(text)) {
        this.stats.ignored++;
        this.emit('progress', { type: 'ignored', text, reason: 'no wake phrase' });
        return null;
      }
      this.emit('progress', { type: 'transcript', text, ms, audioMs: segment.ms });
      return text;
    } catch (err) {
      this.stats.errors++;
      this.emit('progress', { type: 'error', error: err.message });
      return null;
    } finally {
      if (this.state !== 'idle') this.state = 'listening';
    }
  }

  // Wake-word gate, only used when the session asks for one.
  accepts(text) {
    if (!this.requireWake) return true;
    const said = normalize(text);
    return this.wakeWords.some((w) => said.includes(w));
  }

  stop() {
    this.state = 'idle';
    this.detector = null;
    this.stats.msTotal = 0;
    return { stopped: true, ...this.stats };
  }

  // Average time from "you stopped talking" to "here is the text".
  averageTranscribeMs() {
    return this.stats.transcriptions ? Math.round(this.stats.msTotal / this.stats.transcriptions) : 0;
  }
}

module.exports = { Listener, normalize };
