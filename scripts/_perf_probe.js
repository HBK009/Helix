// Helix - real-world performance probe on this machine.
// Times each user-facing operation against the actual local binaries.
// Notable: Kokoro TTS output is fed straight into Whisper STT, which closes the
// speak -> hear loop end to end and is the first test that does so.

const path = require('path');
const fs = require('fs');

const kokoro = require('../backend/kokoro');
const whisper = require('../backend/whisperstt');
const websearch = require('../backend/websearch');
const localllm = require('../backend/localllm');

const results = [];

function record(name, ms, detail) {
  results.push({ name, ms, detail });
  console.log(`${String(ms).padStart(7)} ms  ${name.padEnd(34)} ${detail}`);
}

async function time(name, fn, describe) {
  const t0 = Date.now();
  try {
    const out = await fn();
    const ms = Date.now() - t0;
    record(name, ms, typeof describe === 'function' ? describe(out) : String(describe || ''));
    return out;
  } catch (e) {
    record(name, Date.now() - t0, 'ERROR: ' + e.message);
    return null;
  }
}

(async () => {
  console.log('=== Helix performance probe ===');
  console.log('node', process.version, '| platform', process.platform, process.arch);
  console.log('cpus', require('os').cpus().length, '| totalmem',
    (require('os').totalmem() / 1073741824).toFixed(1) + ' GB');
  console.log('');

  // 1. Web search round trip (network bound).
  await time('web_search (duckduckgo)', async () => {
    return websearch.webSearch('nodejs release notes');
  }, (r) => `${(r && r.results ? r.results.length : 0)} results`);

  // 2. Page fetch + readability extraction.
  await time('fetchPage (readability)', async () => {
    return websearch.fetchPage('https://nodejs.org/en');
  }, (r) => `${r && r.text ? r.text.length : 0} chars`);

  // 3. Kokoro TTS cold (first call pays model load).
  const wav = await time('kokoro TTS (cold)', async () => {
    return kokoro.synthesize('Hello, I am Helix. Your assistant is ready.');
  }, (r) => (r && r.success ? 'ok -> ' + path.basename(r.filePath) : 'fail: ' + (r && r.error)));

  // 4. Kokoro TTS warm (model already resident in page cache).
  await time('kokoro TTS (warm)', async () => {
    return kokoro.synthesize('The second reply should be much faster.');
  }, (r) => (r && r.success ? 'ok' : 'fail: ' + (r && r.error)));

  // 5. Whisper on pure silence (should short-circuit, never load the model).
  const silenceWav = path.join(require('os').tmpdir(), 'helix_perf_silence.wav');
  if (whisper.isAvailable()) {
    await time('whisper STT (silence gate)', async () => {
      return whisper.transcribeWav(silenceWav);
    }, (r) => `skipped early in ${r && r.ms !== undefined ? r.ms : '?'}ms`);

    // 6. Whisper on real speech produced by Kokoro. This is the closed loop.
    if (wav && wav.success && fs.existsSync(wav.filePath)) {
      await time('whisper STT (real speech)', async () => {
        return whisper.transcribeWav(wav.filePath);
      }, (r) => {
        const txt = r && r.text ? r.text.trim() : '(none)';
        return `"${txt.slice(0, 60)}"`;
      });
    }
  }

  // 7. Local LLM runtime detection + a real completion.
  const runtime = await time('localllm detectRuntime', async () => {
    return localllm.detectRuntime();
  }, (r) => `kind=${r && r.kind}`);
  console.log('   runtime detail:', JSON.stringify(runtime));

  await time('localllm localChat (cold)', async () => {
    return localllm.localChat([{ role: 'user', content: 'Say hello in one short sentence.' }]);
  }, (r) => {
    if (!r) return 'unavailable';
    if (r.error) return 'error: ' + String(r.error).slice(0, 70);
    return `"${String(r.text || r.content || '').slice(0, 60)}"`;
  });

  await time('localllm localChat (warm)', async () => {
    return localllm.localChat([{ role: 'user', content: 'Now say goodbye in one short sentence.' }]);
  }, (r) => {
    if (!r) return 'unavailable';
    if (r.error) return 'error: ' + String(r.error).slice(0, 70);
    return `"${String(r.text || r.content || '').slice(0, 60)}"`;
  });

  console.log('');
  console.log('--- ranked by latency ---');
  results
    .filter((r) => r.ms > 0)
    .sort((a, b) => b.ms - a.ms)
    .forEach((r) => console.log(`${String(r.ms).padStart(7)} ms  ${r.name}`));

  process.exit(0);
})();