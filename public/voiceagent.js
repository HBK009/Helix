// Helix - the fast online voice.
//
// The browser's own speech synthesis runs on the operating system: no model to load,
// no IPC, no network round trip. The first sound arrives in a few milliseconds, which
// is what makes a spoken reply feel like an answer instead of a wait. Kokoro is the
// better voice but it is a local model and has to synthesise a whole clip before
// anything is heard, so it is the offline voice (and the fallback when this machine
// has no system voice installed).
//
// Every sentence is its own utterance, queued back to back, so a long reply starts
// talking after the first sentence instead of waiting for the last one.
(function (root) {
  const MAX_PIECE = 200;
  const RATE = 1.08;   // quick, but still reads as speech rather than a chipmunk
  const MAX_TEXT = 2000;

  function supportsFastVoice() {
    try {
      return !!root.speechSynthesis &&
        typeof root.speechSynthesis.speak === 'function' &&
        typeof root.SpeechSynthesisUtterance === 'function';
    } catch (err) { return false; }
  }

  // ── Which system voice ────────────────────────────────────
  // Best is a natural/neural local voice; the packaged Chromium usually exposes the
  // Windows ones. The choice is cached, and re-made when the list arrives late (some
  // platforms fill it asynchronously).
  let chosen = null;
  function rank(v) {
    const name = String((v && v.name) || '').toLowerCase();
    let score = 0;
    if (v && v.localService) score += 2;                       // no network needed
    if (/natural|neural|online/.test(name)) score += 4;
    if (/aria|jenny|ava|samantha|sonia|libby|google/.test(name)) score += 3;
    if (/david|mark|guy|male/.test(name)) score -= 1;
    return score;
  }
  function pickVoice() {
    try {
      const list = root.speechSynthesis.getVoices ? root.speechSynthesis.getVoices() : [];
      if (!list || !list.length) return null;
      const english = list.filter((v) => /^en([-_]|$)/i.test(String((v && v.lang) || '')));
      const pool = english.length ? english : list;
      return pool.slice().sort((a, b) => rank(b) - rank(a))[0] || null;
    } catch (err) { return null; }
  }
  function chooseVoice() {
    if (chosen) return chosen;
    chosen = pickVoice();
    return chosen;
  }
  try {
    if (root.speechSynthesis && root.speechSynthesis.addEventListener) {
      root.speechSynthesis.addEventListener('voiceschanged', () => { chosen = pickVoice(); });
    }
  } catch (err) { /* the list never changes here */ }

  // ── Text to pieces ────────────────────────────────────────
  // One utterance per sentence, and a very long sentence is cut at a comma or a word
  // boundary so no single utterance holds the whole reply.
  function splitSentences(text) {
    const out = [];
    const parts = String(text || '').match(/[^.!?;:]+[.!?;:]+["')\]]*\s*|[^.!?;:]+$/g) || [];
    for (const raw of parts) {
      let rest = raw.trim();
      if (!rest) continue;
      while (rest.length > MAX_PIECE) {
        const comma = rest.lastIndexOf(', ', MAX_PIECE);
        const space = rest.lastIndexOf(' ', MAX_PIECE);
        const cut = Math.max(comma, space);
        const at = cut > 40 ? cut + 1 : MAX_PIECE;
        out.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      if (rest) out.push(rest);
    }
    return out;
  }

  /**
   * @param {object} [opts]
   * @param {Function} [opts.onStart] called when the voice actually starts sounding
   * @param {Function} [opts.onEnd]   called when it has finished (or stopped)
   * @param {Function} [opts.onPiece] (text) => void, for captions
   * @param {number}   [opts.rate]
   * @param {object}   [opts.env]     injected for tests: { speech, Utterance, voices }
   */
  function createAgent(opts = {}) {
    const speech = opts.env && 'speech' in opts.env ? opts.env.speech : root.speechSynthesis;
    const Utterance = opts.env && 'Utterance' in opts.env ? opts.env.Utterance : root.SpeechSynthesisUtterance;
    const rate = Number.isFinite(opts.rate) ? opts.rate : RATE;
    const onStart = typeof opts.onStart === 'function' ? opts.onStart : () => {};
    const onEnd = typeof opts.onEnd === 'function' ? opts.onEnd : () => {};
    const onPiece = typeof opts.onPiece === 'function' ? opts.onPiece : () => {};

    let token = 0;
    let running = false;
    let talking = false;

    // The avatar only moves its mouth while the voice is really sounding: onStart is
    // the sound beginning, not the request to speak it.
    const setTalking = (next) => {
      if (talking === next) return;
      talking = next;
      try { (next ? onStart : onEnd)(); } catch (err) { /* a broken callback must not stop the voice */ }
    };

    function utter(piece, mine) {
      return new Promise((resolve) => {
        let settled = false;
        // One sentence ending is not the reply ending: the speaking state spans the
        // whole queue, and only speak()/stop() turn it off.
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        try {
          if (!speech || !Utterance) return done();
          const u = new Utterance(piece);
          u.rate = rate;
          const voice = opts.voice || chooseVoice();
          if (voice) u.voice = voice;
          u.onstart = () => { if (mine === token) setTalking(true); };
          u.onend = done;
          u.onerror = done;
          speech.speak(u);
        } catch (err) { done(); }
      });
    }

    return {
      /** Speak the text sentence by sentence. Resolves false when no system voice exists. */
      async speak(text) {
        const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
        // The engine this agent was handed, not the global one: a page can inject its
        // own, and a machine may have speechSynthesis without an utterance type.
        if (!clean || !speech || !Utterance) return false;
        // No installed voice listed means the system would stay silent: stand down so
        // the caller can fall back to Kokoro instead of losing the reply.
        if (typeof speech.getVoices === 'function') {
          const voices = speech.getVoices();
          if (!voices || !voices.length) return false;
        }
        if (typeof speech.cancel === 'function') { try { speech.cancel(); } catch (err) { /* nothing queued */ } }
        const mine = ++token;
        running = true;
        for (const piece of splitSentences(clean)) {
          if (mine !== token) break;
          try { onPiece(piece); } catch (err) { /* captions are optional */ }
          await utter(piece, mine);
        }
        if (mine === token) { running = false; setTalking(false); }
        return true;
      },
      /** Cut the voice off now, mid-word if need be. */
      stop() {
        token++;
        running = false;
        try { if (speech && speech.cancel) speech.cancel(); } catch (err) { /* nothing speaking */ }
        setTalking(false);
      },
      get busy() { return running; },
      get talking() { return talking; }
    };
  }

  const api = { supportsFastVoice, splitSentences, createAgent, MAX_PIECE, RATE, chooseVoice };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VoiceAgent = api;
})(typeof window !== 'undefined' ? window : globalThis);
