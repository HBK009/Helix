// Helix - Speech chunking
// What gets said out loud, and where the breaks go, lives here so the agent, the
// desktop and the quick chat all speak the same way. Speaking sentence by
// sentence as the model writes is what makes voice mode feel live: the first
// words are in the air while the rest of the answer is still being generated.

const MIN_CHUNK = 24;                                  // a 3-word fragment is not worth its own synthesis call
const BOUNDARY = /[.!?…]+["')\]]*\s/;                  // sentence end, followed by whitespace
const MAX_CHUNK = 320;                                 // hard ceiling per spoken piece

// Strip everything that should never be read aloud.
function speakable(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '. code block. ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Whole-string split, used for text that is already complete.
function splitSentences(text, minChars = MIN_CHUNK) {
  const out = [];
  let rest = speakable(text);
  while (rest) {
    const re = new RegExp(BOUNDARY.source, 'g');
    let cut = -1;
    let m;
    while ((m = re.exec(rest))) {
      const end = m.index + m[0].length;
      if (end >= minChars || end >= MAX_CHUNK) { cut = end; break; }
    }
    if (cut < 0) break;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut);
  }
  if (rest.trim()) out.push(rest.trim());
  return out.filter(Boolean);
}

// Feed it streamed fragments, get back the pieces that are ready to speak.
// A short sentence waits for the next one instead of being synthesised alone.
class SentenceStream {
  constructor({ minChars = MIN_CHUNK, onSentence = null } = {}) {
    this.buf = '';
    this.minChars = minChars;
    this.onSentence = typeof onSentence === 'function' ? onSentence : null;
  }

  push(fragment) {
    this.buf += String(fragment || '');
    const out = [];
    for (;;) {
      const re = new RegExp(BOUNDARY.source, 'g');
      let m;
      let cut = -1;
      while ((m = re.exec(this.buf))) {
        const end = m.index + m[0].length;
        if (end >= this.minChars || end >= MAX_CHUNK) { cut = end; break; }
      }
      if (cut < 0) break;
      out.push(this.buf.slice(0, cut).trim());
      this.buf = this.buf.slice(cut);
      if (out.length >= 3) break;     // never flood the speech queue in one go
    }
    const spoken = out.filter(Boolean);
    for (const s of spoken) if (this.onSentence) this.onSentence(s);
    return spoken;
  }

  // Whatever is left, cleaned up, when the model stops writing.
  flush() {
    const rest = speakable(this.buf);
    this.buf = '';
    if (!rest) return '';
    if (this.onSentence) this.onSentence(rest);
    return rest;
  }
}

module.exports = { speakable, splitSentences, SentenceStream, MIN_CHUNK, MAX_CHUNK };
