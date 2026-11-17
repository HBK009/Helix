// Helix - time the REAL local LLM fallback path, mirroring agent.js:631.
// The earlier probe called localChat directly and so skipped autoStart, which is
// not how the app behaves. This measures what a user actually waits for.
const localllm = require('../backend/localllm');

function ms(t) {
  return `${((Date.now() - t) / 1000).toFixed(1)}s`;
}

(async () => {
  console.log('=== local LLM fallback, real path ===');

  let t = Date.now();
  const rt = await localllm.detectRuntime({ autoStart: true });
  console.log(`autoStart + ready: ${ms(t)}  kind=${rt.kind}`);
  console.log('detail:', JSON.stringify(rt));
  console.log('');

  const ask = async (label, msg) => {
    const t0 = Date.now();
    try {
      const r = await localllm.localChat([{ role: 'user', content: msg }], { tools: null, maxTokens: 200 });
      const dt = Date.now() - t0;
      if (r && r.error) {
        console.log(`${label}: ${(dt / 1000).toFixed(1)}s  ERROR ${String(r.error).slice(0, 80)}`);
      } else {
        const txt = String((r && (r.text || r.content)) || '').replace(/\s+/g, ' ').trim();
        console.log(`${label}: ${(dt / 1000).toFixed(1)}s  "${txt.slice(0, 90)}"`);
      }
      return r;
    } catch (e) {
      console.log(`${label}: ${(Date.now() - t0) / 1000}s  THREW ${e.message}`);
      return null;
    }
  };

  await ask('cold completion ', 'Say hello in one short sentence.');
  await ask('warm completion ', 'Now say goodbye in one short sentence.');
  await ask('reasoning check ', 'What is 17 times 4? Answer with only the number.');

  await localllm.stopLlamaServer();
  process.exit(0);
})();