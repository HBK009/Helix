// Helix - Skill runner. Runs ONE skill in its own process so a skill never shares
// memory, settings or API keys with the main app. Input arrives as JSON on stdin,
// the result leaves as one JSON line on stdout.
const path = require('path');

let raw = '';
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', async () => {
  let reply;
  try {
    const { input } = JSON.parse(raw || '{}');
    const mod = require(path.resolve(process.argv[2]));
    if (!mod || typeof mod.run !== 'function') throw new Error('this skill does not export a run() function');
    const out = await mod.run(input);
    reply = { ok: true, output: String(out ?? '') };
  } catch (err) {
    reply = { ok: false, error: String((err && err.message) || err) };
  }
  process.stdout.write('\n' + JSON.stringify(reply) + '\n');
});
