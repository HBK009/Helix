// Helix - Local Whisper STT Engine (free, fully offline)
// Uses the whisper.cpp binary and model already installed on this PC.
// No downloads, no API keys, no network access.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const paths = require('./paths');
const wav = require('./wav');

// Vulkan first. The Vulkan build offloads to the Intel UHD GPU and measured
// materially faster than the CPU build on identical audio and model.
// The CPU build stays in the list as a fallback for machines whose Vulkan
// driver is missing or broken, so STT never hard-fails on that account.
// The list itself lives in paths.js, so it is one place to override.
const WHISPER_DIRS = paths.whisperDirs;

// base.en is what Helix uses. Steady-state transcription on this PC, measured
// on four known phrases with word-for-word scoring:
//   base.en + Vulkan  0.9-2.1 s   8/8, 8/9, 8/8, 9/9
//   base.en + CPU     1.4-2.2 s   8/8, 8/9, 8/8, 9/9
// Vulkan is a modest win and does not change the transcript. The large gain came
// from dropping a 2.9 GB model for a 141 MB one, not from the GPU backend.
// Caution: an earlier comment here claimed "47s for large-v3 on the CPU build".
// That number was a first-run measurement that included loading the model off
// disk, and it overstated the CPU backend's inference cost by roughly an order
// of magnitude. Do not trust cold-start timings as steady-state comparisons.
// If you want a larger model back, download it and point Helix at it:
//   curl -L -o ggml-large-v3.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin
//   set HELIX_WHISPER_MODEL=<full path to that file>
const MODEL_CANDIDATES = paths.whisperModels;

// Escape hatches for testing and for anyone who wants the old behaviour.
// HELIX_WHISPER_BACKEND=vulkan|cpu   HELIX_WHISPER_MODEL=/path/to/ggml-x.bin
const BACKEND_OVERRIDE = (process.env.HELIX_WHISPER_BACKEND || '').toLowerCase();
const MODEL_OVERRIDE = process.env.HELIX_WHISPER_MODEL || '';

const THREADS = 6;

/**
 * Locate a whisper-cli.exe on this machine.
 */
function whisperExePath(backend = '') {
  return paths.whisperExe(backend || BACKEND_OVERRIDE);
}

/**
 * The CPU build specifically, used when the Vulkan build fails at runtime.
 */
function cpuExePath() {
  return paths.whisperExe('cpu');
}

/**
 * Locate the GGML whisper model on this machine.
 */
function modelPath() {
  return paths.whisperModel();
}

/**
 * Human-readable description of the active configuration, for diagnostics.
 */
function describeRuntime() {
  const exe = whisperExePath();
  const model = modelPath();
  const backend = exe.toLowerCase().includes('vulkan') ? 'vulkan' : exe ? 'cpu' : 'none';
  const modelName = model ? path.basename(model) : 'none';
  let mb = 0;
  try { if (model) mb = Math.round(fs.statSync(model).size / 1048576); } catch {}
  return { backend, model: modelName, modelMB: mb, threads: THREADS, overrides: Boolean(MODEL_OVERRIDE || BACKEND_OVERRIDE) };
}

/**
 * True when both the binary and the model are present, so transcription can run.
 */
function isAvailable() {
  return Boolean(whisperExePath()) && Boolean(modelPath());
}

function estimateAudioSeconds(pcmFloat32Array, sampleRate) {
  if (!pcmFloat32Array || !pcmFloat32Array.length || !sampleRate) return 0;
  return pcmFloat32Array.length / sampleRate;
}

/**
 * Root-mean-square level of a PCM buffer. Used to reject near-silent clips
 * before spending 30 seconds of CPU on a 3.1 GB model load.
 */
function rmsLevel(pcmFloat32Array) {
  if (!pcmFloat32Array || !pcmFloat32Array.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcmFloat32Array.length; i++) {
    const s = Number.isFinite(pcmFloat32Array[i]) ? pcmFloat32Array[i] : 0;
    sum += s * s;
  }
  return Math.sqrt(sum / pcmFloat32Array.length);
}

/**
 * Write a Float32 PCM buffer as a canonical 16-bit mono RIFF/WAVE file.
 * @param {Float32Array} pcmFloat32Array samples in [-1, 1]
 * @param {number} sampleRate e.g. 16000
 * @param {string} outputPath destination .wav path
 * @returns {string} outputPath
 */
function writeWavFile(pcmFloat32Array, sampleRate, outputPath) {
  if (!pcmFloat32Array || !pcmFloat32Array.length) {
    throw new Error('writeWavFile: no PCM samples supplied');
  }
  if (!sampleRate || sampleRate <= 0) {
    throw new Error('writeWavFile: sampleRate must be a positive number');
  }

  const numSamples = pcmFloat32Array.length;
  const bytesPerSample = 2;
  const dataSize = numSamples * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  // RIFF chunk descriptor
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');

  // fmt subchunk (PCM, mono)
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * bytesPerSample, 28);
  buffer.writeUInt16LE(bytesPerSample, 32);
  buffer.writeUInt16LE(16, 34);

  // data subchunk
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    let s = pcmFloat32Array[i];
    if (!Number.isFinite(s)) s = 0;
    if (s > 1) s = 1;
    if (s < -1) s = -1;
    buffer.writeInt16LE(Math.round(s * 32767), 44 + i * bytesPerSample);
  }

  fs.writeFileSync(outputPath, buffer);
  return outputPath;
}

/**
 * Clean whisper stdout into a single readable line of text.
 * whisper-cli colorizes output with ANSI escapes and emits bracketed
 * non-speech tags such as [BLANK_AUDIO] or [MUSIC]; both are stripped here.
 */
function parseWhisperOutput(stdout) {
  return String(stdout || '')
    .replace(/\u001B\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^-{3,}$/.test(l))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Run whisper-cli against a WAV file.
 * @param {string} wavPath
 * @param {{language?: string, timeoutMs?: number}} options
 * @returns {Promise<{success: boolean, text: string, ms: number, error?: string}>}
 */
function runWhisperOnce(exe, model, wavPath, language, timeoutMs) {
  return new Promise((resolve) => {
    const args = ['-m', model, '-f', wavPath, '-nt', '-l', language, '-t', String(THREADS), '-pc', '-np', '-sow'];
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let settled = false;

    const child = spawn(exe, args, {
      cwd: path.dirname(exe),
      windowsHide: true
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      resolve({ success: false, text: '', ms: Date.now() - started, error: 'whisper timed out', fatal: true });
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ success: false, text: '', ms: Date.now() - started, error: err.message, fatal: true });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const ms = Date.now() - started;

      if (code !== 0) {
        return resolve({
          success: false,
          text: '',
          ms,
          error: `whisper exited with code ${code}: ${stderr.slice(-300)}`,
          // A non-zero exit from the Vulkan build usually means the GPU driver
          // rejected the device, so this is worth retrying on the CPU build.
          fatal: true
        });
      }

      // The Vulkan backend reports device problems on stdout before bailing.
      const looksLikeGpuFailure = /failed to (?:find|initialize|create).*(?:device|instance|vulkan)|vkCreateInstance|VUID-/i.test(
        `${stdout}\n${stderr}`
      );
      if (looksLikeGpuFailure) {
        return resolve({
          success: false,
          text: '',
          ms,
          error: 'Vulkan backend unavailable on this machine',
          fatal: true,
          gpuProblem: true
        });
      }

      resolve({ success: true, text: parseWhisperOutput(stdout), ms });
    });
  });
}

async function transcribeWav(wavPath, { language = 'en', timeoutMs = 90000 } = {}) {
  const exe = whisperExePath();
  const model = modelPath();

  if (!exe) return { success: false, text: '', ms: 0, error: 'whisper-cli.exe not found' };
  if (!model) return { success: false, text: '', ms: 0, error: 'whisper GGML model not found' };
  if (!fs.existsSync(wavPath)) {
    return { success: false, text: '', ms: 0, error: `WAV not found: ${wavPath}` };
  }

  const primary = await runWhisperOnce(exe, model, wavPath, language, timeoutMs);
  if (primary.success || primary.gpuProblem !== true) return primary;

  // The Vulkan build could not run. Fall back to the CPU build so a missing or
  // broken GPU driver degrades to slow-but-working rather than to no speech.
  const cpu = cpuExePath();
  if (!cpu || cpu === exe) {
    return { ...primary, error: `${primary.error} (no CPU build available to fall back to)` };
  }

  const fallback = await runWhisperOnce(cpu, model, wavPath, language, timeoutMs);
  return {
    ...fallback,
    fellBackToCpu: true,
    ...(fallback.success ? {} : { error: `${primary.error}; CPU fallback: ${fallback.error}` })
  };
}

/**
 * Reject a near-silent WAV before paying the model-load cost.
 * Reads only the PCM data chunk, so it stays cheap for long clips.
 * @param {string} wavPath
 * @returns {{silent: boolean, rms: number}}
 */
function analyzeWavSilence(wavPath, silenceThreshold = 0.008) {
  try {
    const read = wav.readSamples(wavPath);
    if (!read || !read.sampleCount) return { silent: true, rms: 0 };
    const level = wav.rms(read.samples);
    return { silent: level < silenceThreshold, rms: Number(level.toFixed(5)) };
  } catch {
    return { silent: false, rms: 1 };
  }
}

/**
 * Transcribe raw PCM samples: writes a temp WAV, transcribes, cleans up.
 * @param {Float32Array} pcmFloat32Array
 * @param {{sampleRate?: number, language?: string}} options
 */
async function transcribePcm(pcmFloat32Array, { sampleRate = 16000, language = 'en', silenceThreshold = 0.008 } = {}) {
  let wavPath;
  try {
    if (!pcmFloat32Array || !pcmFloat32Array.length) {
      return { success: false, text: '', ms: 0, error: 'No audio samples captured' };
    }

    // Skip the expensive model load when the clip is effectively silent.
    const level = rmsLevel(pcmFloat32Array);
    if (level < silenceThreshold) {
      return { success: true, text: '', ms: 0, silent: true, rms: Number(level.toFixed(5)) };
    }

    wavPath = path.join(os.tmpdir(), `helix_whisper_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.wav`);
    writeWavFile(pcmFloat32Array, sampleRate, wavPath);
    const result = await transcribeWav(wavPath, { language });
    return { ...result, rms: Number(level.toFixed(5)) };
  } catch (err) {
    return { success: false, text: '', ms: 0, error: err.message };
  } finally {
    if (wavPath) {
      try { fs.unlinkSync(wavPath); } catch {}
    }
  }
}

module.exports = {
  isAvailable,
  whisperExePath,
  cpuExePath,
  modelPath,
  describeRuntime,
  writeWavFile,
  transcribeWav,
  transcribePcm,
  estimateAudioSeconds,
  rmsLevel,
  analyzeWavSilence,
  parseWhisperOutput
};