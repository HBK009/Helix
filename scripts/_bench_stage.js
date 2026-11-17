// Serial benchmark harness for the Helix local AI stack.
// Stages are run one at a time on purpose: this box has 8C/12T and every
// stage below is CPU/network bound, so concurrent agents would corrupt the
// wall-clock numbers we are trying to measure.
const path = require('path');
const fs = require('fs');

const HELIX = 'C:\\Users\\admin\\Helix';
const kokoro = require(path.join(HELIX, 'backend', 'kokoro'));
const whisper = require(path.join(HELIX, 'backend', 'whisperstt'));
const websearch = require(path.join(HELIX, 'backend', 'websearch'));

const OUT = path.join(HELIX, 'bench-fixtures');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const results = {};
const ms = (t) => `${((Date.now() - t) / 1000).toFixed(2)}s`;

const STAGE = process.argv[2];

async function stageKokoro() {
  const phrases = [
    { label: 'short (1 sentence, ~5 words)', text: 'Hello, I am Helix. Your assistant is ready.' },
    { label: 'typical reply (~20 words)', text: 'I found three results about that topic, and the first one looks like the most reliable source. Want me to read it in full?' },
    { label: 'longer (~45 words)', text: 'Based on what I found, the model runs entirely on your local machine, which means your audio never leaves this computer. The main cost is loading the three gigabyte speech model the first time you speak, after that it stays warm in memory and responds much faster.' },
  ];

  console.log('kokoro available:', kokoro.isAvailable, '| voice:', kokoro.defaultVoice);

  for (const p of phrases) {
    const t = Date.now();
    const r = await kokoro.synthesize(p.text);
    const dur = ms(t);
    if (!r.success) {
      console.log(`  ${p.label.padEnd(30)} FAILED: ${r.error} (${dur})`);
      results[p.label] = { error: r.error };
      continue;
    }
    const bytes = fs.statSync(r.filePath).size;
    const dest = path.join(OUT, `kokoro_${p.label.replace(/[^a-z]+/gi, '_')}.wav`);
    fs.copyFileSync(r.filePath, dest);
    const buf = fs.readFileSync(dest);
    // RIFF header: sampleRate at byte 24, byteRate at 28
    const sampleRate = buf.readUInt32LE(24);
    const dataLen = buf.readUInt32LE(40);
    const audioSec = dataLen / (sampleRate * 2);
    console.log(`  ${p.label.padEnd(30)} ${dur.padStart(7)}  ${(bytes / 1024).toFixed(0)} KB  ${audioSec.toFixed(2)}s audio  -> ${dest}`);
    results[p.label] = { seconds: (Date.now() - t) / 1000, bytes, audioSec, sampleRate, file: dest };
  }
  // keep the 1-sentence clip as the whisper fixture
  return results;
}

async function stageWhisper() {
  const model = whisper.modelPath();
  const exe = whisper.whisperExePath();
  console.log('whisper-cli:', exe);
  console.log('model      :', model);
  console.log('available  :', whisper.isAvailable());

  const fixtures = fs.readdirSync(OUT).filter((f) => f.startsWith('kokoro_') && f.endsWith('.wav'));
  for (const f of fixtures) {
    const full = path.join(OUT, f);
    const buf = fs.readFileSync(full);
    const sampleRate = buf.readUInt32LE(24);
    const audioSec = buf.readUInt32LE(40) / (sampleRate * 2);
    const level = whisper.analyzeWavSilence(full);
    console.log(`\n  fixture ${f}  ${audioSec.toFixed(2)}s audio  rms=${level.rms} silent=${level.silent}`);

    // run 1 is effectively cold: OS page cache may still be warm from install,
    // but process start + 3.1 GB model map always happens.
    const t = Date.now();
    const r = await whisper.transcribeWav(full);
    console.log(`    run 1 (spawn + load + decode): ${ms(t).padStart(8)}  success=${r.success} error=${r.error || '-'}`);
    console.log(`      text: "${(r.text || '').slice(0, 110)}"`);
    if (r.success) results[`whisper ${f}`] = { seconds: (Date.now() - t) / 1000, audioSec, text: r.text };
  }
  return results;
}

async function stageWebSearch() {
  const queries = ['llama.cpp', 'what is the capital of Nepal', 'best hiking boots 2026'];
  for (const q of queries) {
    const t = Date.now();
    try {
      const r = await websearch.webSearch(q, 5);
      const d = (Date.now() - t) / 1000;
      console.log(`  "${q}" -> ${d.toFixed(2)}s  results=${r.results.length} answerLen=${(r.answer || '').length}`);
      results[`websearch ${q}`] = { seconds: d, results: r.results.length };
    } catch (e) {
      const d = (Date.now() - t) / 1000;
      console.log(`  "${q}" -> ${d.toFixed(2)}s  FAILED: ${e.message}`);
      results[`websearch ${q}`] = { seconds: d, error: e.message };
    }
  }
  return results;
}

(async () => {
  const map = { kokoro: stageKokoro, whisper: stageWhisper, websearch: stageWebSearch };
  const fn = map[STAGE];
  if (!fn) {
    console.error('usage: node _bench.js <kokoro|whisper|websearch>');
    process.exit(2);
  }
  try {
    const r = await fn();
    fs.writeFileSync(path.join(OUT, `results_${STAGE}.json`), JSON.stringify(r, null, 2));
    console.log('\nwrote', path.join(OUT, `results_${STAGE}.json`));
  } catch (e) {
    console.error('BENCH CRASH:', e.stack);
    process.exit(1);
  }
  process.exit(0);
})();
