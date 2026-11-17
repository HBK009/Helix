// Helix - Kokoro TTS Engine Bridge
// Uses the local koko.exe to speak. Paths come from paths.js, silence is cut
// from each clip so replies do not trail into dead air, and old clips are swept
// up because streaming speaks one clip per sentence.
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const wav = require('./wav');

const MAX_CHARS = 400;          // one spoken piece; callers stream sentence by sentence
const TIMEOUT_MS = 20000;
const CACHE_TTL_MS = 30 * 60 * 1000;
const KEEP_CLIPS = 40;

const KOKO = paths.kokoroPaths();

class KokoroTTS {
  constructor() {
    this.exe = KOKO.exe;
    this.model = KOKO.model;
    this.data = KOKO.data;
    this.isAvailable = KOKO.available;
    this.defaultVoice = 'af_heart'; // Cute, expressive feminine voice
    this.audioCacheDir = paths.audioDir;
    this.lastSweep = 0;

    if (!fs.existsSync(this.audioCacheDir)) {
      try { fs.mkdirSync(this.audioCacheDir, { recursive: true }); } catch { /* read-only temp dir */ }
    }
  }

  // Delete clips nobody is playing any more. Cheap, and only every few minutes.
  sweepCache() {
    const now = Date.now();
    if (now - this.lastSweep < 60000) return;
    this.lastSweep = now;
    try {
      const files = fs.readdirSync(this.audioCacheDir)
        .map((name) => ({ name, file: path.join(this.audioCacheDir, name) }))
        .map((f) => { try { return { ...f, mtime: fs.statSync(f.file).mtimeMs }; } catch { return null; } })
        .filter(Boolean)
        .sort((a, b) => b.mtime - a.mtime);
      for (const f of files) {
        if (files.indexOf(f) >= KEEP_CLIPS || now - f.mtime > CACHE_TTL_MS) fs.unlinkSync(f.file);
      }
    } catch { /* sweeping is never worth failing a reply over */ }
  }

  /**
   * Synthesize text to a WAV file using Kokoro.
   * @param {string} text
   * @param {string} voice
   * @param {{trim?: boolean}} [options] trim cuts the silent lead-in/lead-out
   * @returns {Promise<{success: boolean, filePath?: string, trimmedMs?: number, error?: string}>}
   */
  synthesize(text, voice = this.defaultVoice, options = {}) {
    return new Promise((resolve) => {
      if (!this.isAvailable) {
        return resolve({ success: false, error: 'Kokoro not installed' });
      }

      // Guard: callers may pass undefined or a non-string through IPC.
      if (typeof text !== 'string' || !text.trim()) {
        return resolve({ success: false, error: 'Kokoro requires non-empty text' });
      }
      if (typeof voice !== 'string' || !voice.trim()) voice = this.defaultVoice;

      // Clean text for speech
      const cleanText = text
        .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')
        .replace(/https?:\/\/\S+/g, 'link')
        .replace(/[`*#_]/g, '')
        .trim();

      if (!cleanText) return resolve({ success: false, error: 'Empty text' });

      this.sweepCache();
      const outFile = path.join(this.audioCacheDir, `helix_${Date.now()}.wav`);
      const sanitizedText = cleanText.substring(0, MAX_CHARS).replace(/"/g, '\\"');
      const cmd = `"${this.exe}" -m "${this.model}" -d "${this.data}" -s "${voice}" text "${sanitizedText}" -o "${outFile}"`;

      exec(cmd, { timeout: TIMEOUT_MS, windowsHide: true }, (err) => {
        if (err || !fs.existsSync(outFile)) {
          return resolve({ success: false, error: err ? err.message : 'Audio file not generated' });
        }
        let trimmedMs = 0;
        if (options.trim !== false) {
          try { trimmedMs = wav.trimSilence(outFile, { threshold: 0.012, keepMs: 100 }).removedMs || 0; } catch { /* play it untrimmed */ }
        }
        resolve({ success: true, filePath: outFile, trimmedMs });
      });
    });
  }
}

module.exports = new KokoroTTS();
