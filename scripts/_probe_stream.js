// TEMPORARY probe - delete before finishing.
// Runs the same real request a few times and dumps individual deltas, to catch the
// reasoning marker when the model emits it and see its exact shape.
const secrets = require('../backend/secrets');
const providers = require('../backend/providers');
const config = require('../config.json');
secrets.loadEnv();

const PROMPTS = [
  'Give me a one-line tip for staying focused.',
  'In one short sentence, what can you do?',
  'Give me one tip for a better morning.',
  'In one sentence, what is a good way to organise my files?'
];

(async () => {
  for (let i = 0; i < PROMPTS.length; i++) {
    const deltas = [];
    try {
      const res = await providers.chat({
        messages: [
          { role: 'system', content: 'You are Helix, a personal assistant. Answer in one line.' },
          { role: 'user', content: PROMPTS[i] }
        ],
        config,
        stream: true,
        onDelta: (t) => deltas.push(t),
        maxTokens: 400,
        temperature: 0.7
      });
      const joined = deltas.join('');
      const marky = /<\/?think/i.test(joined) || /<\/?think/i.test(res.message.content || '');
      console.log(`\n--- #${i + 1} ${marky ? 'REASONING MARKERS' : 'clean'} (${res.provider}/${res.model}, ${deltas.length} deltas)`);
      console.log('    prompt:', PROMPTS[i]);
      if (marky) {
        console.log('    first 6 deltas:');
        for (const d of deltas.slice(0, 6)) console.log('      ' + JSON.stringify(d));
        console.log('    joined:', JSON.stringify(joined).slice(0, 800));
      } else {
        console.log('    text:', JSON.stringify(joined).slice(0, 200));
      }
    } catch (err) {
      console.log(`\n--- #${i + 1} FAILED: ${err.message}`);
    }
  }
})();
