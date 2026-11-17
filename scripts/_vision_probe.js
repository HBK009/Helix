// Helix - vision probe
// Captures the real screen and runs it through the same vision path the agent
// uses, so "vision is broken" can be replaced by the actual provider and error.
// Usage: node _vision_probe.js [question]
require('../backend/secrets').loadEnv();

const fs = require('fs');
const os = require('os');
const path = require('path');
const screenshot = require('screenshot-desktop');

const question = process.argv[2] || 'In one short sentence, what is on this screen?';

(async () => {
  const file = path.join(os.tmpdir(), `helix-vision-probe-${Date.now()}.png`);
  await screenshot({ filename: file, format: 'png' });
  const bytes = fs.statSync(file).size;
  console.log(`captured real screen -> ${file} (${bytes} bytes)`);

  const providers = require('../backend/providers');
  console.log('vision plan:', JSON.stringify(providers.describePlan({}, { vision: true }), null, 2));

  const base64 = fs.readFileSync(file).toString('base64');
  const started = Date.now();
  try {
    const res = await providers.visionCompletion(base64, question, { maxTokens: 160, config: {} });
    console.log(`\nOK in ${Date.now() - started} ms via ${res.provider} (${res.model})`);
    console.log('reply:', res.content || '(empty)');
  } catch (err) {
    console.log(`\nFAILED in ${Date.now() - started} ms`);
    console.log(err.message);
  } finally {
    try { fs.unlinkSync(file); } catch { /* temp file already gone */ }
  }
})();
