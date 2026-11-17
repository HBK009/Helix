// Helix - Voice kit for the chat window.
// Two small tools, shared by the one-shot mic and the live chat:
//  - streamMicrophone: keeps the mic open and forwards 16 kHz frames. Turn-taking
//    is decided in the main process (voice-activity model + local Whisper), so this
//    only captures and resamples.
//  - createSpeaker: speaks a reply sentence by sentence, in order, and can be cut
//    off instantly when the user talks over it.
(function (root) {
  const FRAME_MS = 128;
  const MAX_CLIP = 400;
  const fileUrl = (p) => 'file:///' + String(p).replace(/\\/g, '/');

  function downsampleTo16k(input, inputRate) {
    if (!inputRate || inputRate === 16000) return input;
    const ratio = inputRate / 16000;
    const length = Math.round(input.length / ratio);
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const w = pos - idx;
      out[i] = (input[idx] || 0) * (1 - w) + (input[idx + 1] || 0) * w;
    }
    return out;
  }

  async function streamMicrophone(opts) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const perFrame = Math.round((FRAME_MS / 1000) * ctx.sampleRate);
    let pending = new Float32Array(0);
    let muted = false;
    let closed = false;

    processor.onaudioprocess = (e) => {
      if (closed) return;
      const data = new Float32Array(e.inputBuffer.getChannelData(0));
      if (opts.onLevel) {
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        opts.onLevel(Math.min(1, Math.sqrt(sum / data.length) * 8));
      }
      if (muted) return;
      const merged = new Float32Array(pending.length + data.length);
      merged.set(pending, 0);
      merged.set(data, pending.length);
      pending = merged;
      while (pending.length >= perFrame) {
        const chunk = pending.slice(0, perFrame);
        pending = pending.slice(perFrame);
        try { opts.onFrame(downsampleTo16k(chunk, ctx.sampleRate)); } catch (err) { /* the session ended */ }
      }
    };
    processor.connect(ctx.destination);
    source.connect(processor);

    const close = () => {
      if (closed) return;
      closed = true;
      try { processor.disconnect(); } catch (err) { /* already disconnected */ }
      try { source.disconnect(); } catch (err) { /* already disconnected */ }
      stream.getTracks().forEach((t) => t.stop());
      try { ctx.close(); } catch (err) { /* already closed */ }
      if (opts.onLevel) opts.onLevel(0);
    };
    if (opts.signal) opts.signal.addEventListener('abort', close, { once: true });
    return { stop: close, setMuted: (v) => { muted = !!v; }, get muted() { return muted; } };
  }

  /**
   * @param {object} o
   * @param {() => string} o.voice        current Kokoro voice
   * @param {(busy:boolean) => void} o.onSpeaking
   * @param {object} [o.env]              injected for tests: { synthesize, Audio, speech }
   */
  function createSpeaker(o) {
    const env = o.env || {};
    const synthesize = env.synthesize || ((text, voice) => root.helix.synthesizeKokoro(text, voice));
    const AudioCtor = env.Audio || root.Audio;
    const speech = env.speech !== undefined ? env.speech : root.speechSynthesis;
    const Utterance = env.Utterance || root.SpeechSynthesisUtterance;
    // Online, the page passes a check here so the system voice answers at once instead
    // of waiting for a local synthesise. Off by default, which keeps the local voice.
    const preferBrowser = typeof o.preferBrowser === 'function' ? o.preferBrowser : () => false;
    // A cloud voice, when one is configured: it returns playable audio, so the reply
    // sounds like a real voice and the avatar's mouth follows it, with no local model.
    const cloudSpeech = typeof o.cloudSpeech === 'function' ? o.cloudSpeech : null;
    // A browser with no installed voice would speak nothing at all, so the local voice
    // answers instead rather than the reply going silent.
    const browserHasVoice = () => {
      try { return typeof speech.getVoices !== 'function' || speech.getVoices().length > 0; } catch (err) { return false; }
    };

    let queue = [];
    let playing = false;
    let audio = null;
    let token = 0;
    let waiters = [];
    // The talking indicator is the sound, not the request for it: it goes on when the
    // first clip actually plays, so the avatar's mouth is still while synthesising.
    let started = false;
    const begin = () => { if (started) return; started = true; o.onSpeaking(true); };

    const settle = () => { const w = waiters; waiters = []; w.forEach((done) => done()); };

    const browserVoice = (text) => new Promise((resolve) => {
      try {
        if (!speech || !Utterance) return resolve();
        const u = new Utterance(text.slice(0, 300));
        u.onstart = begin;
        u.onend = () => resolve();
        u.onerror = () => resolve();
        speech.speak(u);
        // Not every engine fires onstart; the call itself is already the sound.
        begin();
      } catch (err) { resolve(); }
    });

    async function playOne(text, mine) {
      const piece = text.slice(0, MAX_CLIP);
      // A configured cloud voice comes first: it is the voice the user chose, and it
      // still arrives as audio, so the mouth keeps matching the sound.
      if (cloudSpeech) {
        try {
          const clip = await cloudSpeech(piece);
          if (mine !== token) return;
          if (clip && clip.url) {
            const el = new AudioCtor(clip.url);
            audio = el;
            await new Promise((resolve) => {
              el.onended = () => resolve();
              el.onerror = () => resolve();
              Promise.resolve(el.play()).then(begin, () => resolve());
            });
            audio = null;
            return;
          }
        } catch (err) { /* no cloud voice: fall through to the next one */ }
        if (mine !== token) return;
      }
      // Online the system voice speaks at once: no model load, no clip to synthesise.
      if (preferBrowser() && speech && Utterance && browserHasVoice()) { await browserVoice(piece); return; }
      try {
        const tts = await synthesize(piece, o.voice());
        if (mine !== token) return;
        if (tts && tts.success && tts.filePath) {
          const clip = new AudioCtor(fileUrl(tts.filePath));
          audio = clip;
          await new Promise((resolve) => {
            clip.onended = () => resolve();
            clip.onerror = () => resolve();
            // play() resolving is the moment the sound is actually audible.
            Promise.resolve(clip.play()).then(begin, () => resolve());
          });
          audio = null;
          return;
        }
      } catch (err) { /* no local voice: use the browser one */ }
      if (mine !== token) return;
      await browserVoice(piece);
    }

    async function pump() {
      if (playing) return;
      playing = true;
      started = false;
      const mine = token;
      while (queue.length && mine === token) await playOne(queue.shift(), mine);
      playing = false;
      if (mine === token) { started = false; o.onSpeaking(false); settle(); }
    }

    return {
      say(text) {
        const clean = String(text || '').trim();
        if (!clean) return;
        queue.push(clean);
        pump();
      },
      stop() {
        token++;
        queue = [];
        playing = false;
        started = false;
        try { if (audio) audio.pause(); } catch (err) { /* nothing playing */ }
        audio = null;
        try { if (speech && speech.cancel) speech.cancel(); } catch (err) { /* no browser voice */ }
        o.onSpeaking(false);
        settle();
      },
      whenIdle() { return playing || queue.length ? new Promise((r) => waiters.push(r)) : Promise.resolve(); },
      get busy() { return playing || queue.length > 0; }
    };
  }

  const api = { FRAME_MS, downsampleTo16k, streamMicrophone, createSpeaker };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VoiceKit = api;
})(typeof window !== 'undefined' ? window : globalThis);
