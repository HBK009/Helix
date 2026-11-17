// Helix - local text recognition
// The one owner of "what text is in this image", answered by the OCR engine
// Windows already has installed. No API key, no network, no rate limit, so
// screenshot analysis keeps working when every cloud provider is throttled.
//
// The engine itself lives in ocr.ps1 because WinRT is only reachable from
// PowerShell 5.1; this module owns spawning it, the timeout and the result shape.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const SCRIPT = path.join(__dirname, 'ocr.ps1');
const TIMEOUT_MS = 20000;
const MAX_TEXT = 6000;              // keep a wall of text out of a prompt
const POWERSHELL = 'powershell.exe'; // WinRT projections are 5.1 only, not pwsh 7

// Recognising an image is the only way to know the engine really exists, so the
// answer is remembered after the first real call instead of probed up front.
let lastEngine = null;
let lastError = null;

const supported = () => process.platform === 'win32' && fs.existsSync(SCRIPT);

// One array whether PowerShell serialised a single line as a string or a list.
const asArray = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);

/**
 * Read the text out of an image, locally.
 *
 * Never rejects: a failed read is `{ ok: false, error }`, because every caller
 * treats OCR as a fallback and a thrown error would defeat the point of having it.
 *
 * @param {string} imagePath  PNG (or any format BitmapDecoder accepts)
 * @param {{language?: string, timeoutMs?: number}} [options]
 * @returns {Promise<{ok: boolean, text: string, lines: string[], engine?: string, ms: number, error?: string}>}
 */
function recognize(imagePath, options = {}) {
  const started = Date.now();
  const fail = (error) => {
    lastError = error;
    return { ok: false, text: '', lines: [], ms: Date.now() - started, error };
  };

  if (!supported()) return Promise.resolve(fail('local OCR is only available on Windows'));
  if (!imagePath || typeof imagePath !== 'string') return Promise.resolve(fail('an image path is required'));
  if (!fs.existsSync(imagePath)) return Promise.resolve(fail('image not found'));

  // Invoke via -File so the OCR script runs in its own process with the file
  // path passed as an absolute argument. (The earlier -Command approach ran into
  // a deadlock in the WinRT async helper on this box, so -File is the chosen
  // invocation path.)
  const args = [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
    '-Path', imagePath
  ];
  if (options.language) args = args.concat(['-Language', String(options.language)]);

  return new Promise((resolve) => {
    execFile(POWERSHELL, args, {
      timeout: options.timeoutMs || TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
      shell: false
    }, (err, stdout, stderr) => {
      // Prefer stdout; Windows PowerShell sometimes writes the JSON to stderr too.
      const raw = String(stdout || '').trim();
      const rawStderr = String(stderr || '').trim();
      const combined = raw || rawStderr;

      if (!combined) {
        // No output at all: transient invocation failure or a non-zero exit.
        if (err) {
          // A timeout or other exec error is surfaced as err, not as a valid empty stdout.
          return resolve(fail(err.message));
        }
        return resolve(fail('the OCR engine returned nothing'));
      }

      let parsed;
      try {
        parsed = JSON.parse(combined);
      } catch {
        // If the child printed a non-JSON error (e.g., a PowerShell exception that
        // was not caught by Await), treat the raw message as the failure reason.
        return resolve(fail('the OCR engine returned unreadable output: ' + combined.slice(0, 300)));
      }

      if (parsed === null || parsed === undefined || typeof parsed !== 'object') {
        return resolve(fail('the OCR engine returned an unexpected result'));
      }

      if (!parsed.ok) {
        // Normalize legacy responses that returned ok: false with an error string.
        const reason =
          typeof parsed.error === 'string' && parsed.error
            ? parsed.error
            : parsed.error instanceof Error
              ? parsed.error.message
              : '';
        return resolve(fail(reason || 'the OCR engine could not read the image'));
      }

      lastEngine = parsed.engine || 'windows OCR';
      lastError = null;
      const lines = asArray(parsed.lines).map((l) => String(l).trim()).filter(Boolean);
      const text = String(parsed.text != null ? parsed.text : lines.join('\n')).trim().slice(0, MAX_TEXT);
      resolve({ ok: true, text, lines, engine: lastEngine, ms: Date.now() - started });
    });
  });
}

// What the System page and the probe report. `available` stays optimistic until a
// real call has failed, because the engine cannot be confirmed without an image.
function status() {
  return {
    available: supported() && lastError === null,
    supported: supported(),
    engine: lastEngine,
    error: lastError
  };
}

module.exports = { recognize, status, supported, MAX_TEXT, POWERSHELL };
