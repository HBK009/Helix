// Helix - End-to-end smoke test for the free local feature set.
// Run with:  node _test_free_features.js

const path = require('path');

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`);
}

(async () => {
  // 1. Module load
  const websearch = require('../backend/websearch');
  const localllm = require('../backend/localllm');
  const routines = require('../backend/routines');
  const sessions = require('../backend/sessions');
  const whisperstt = require('../backend/whisperstt');
  const agent = require('../backend/agent');
  record('all new modules load', true, 'websearch, localllm, routines, sessions, whisperstt, agent');

  // 2. Tool registry
  const toolNames = agent.TOOLS.map((t) => t.function.name);
  const required = ['web_search', 'read_webpage', 'set_reminder', 'list_reminders', 'search_history'];
  const missing = required.filter((n) => !toolNames.includes(n));
  record('new agent tools registered', missing.length === 0,
    missing.length ? 'missing: ' + missing.join(',') : `${toolNames.length} tools total`);

  // 3. Web search
  try {
    const r = await websearch.webSearch('free open source llm', 3);
    record('free web search', r.results.length > 0 || Boolean(r.answer),
      `${r.results.length} results, answer ${r.answer ? 'yes' : 'no'}`);
  } catch (e) {
    record('free web search', false, e.message);
  }

  // 4. Page fetch
  try {
    const p = await websearch.fetchPage('https://nodejs.org/en', 400);
    record('page reader', p.text.length > 50, `title="${p.title.slice(0, 40)}" ${p.text.length} chars`);
  } catch (e) {
    record('page reader', false, e.message);
  }

  // 5. Local runtime: verify the binary and model are present, since the
  // agent auto-starts the server on demand rather than expecting it running.
  const llmExe = localllm.findLlamaServer();
  const llmModel = localllm.findLocalModel();
  record('local LLM binary and model present', Boolean(llmExe && llmModel),
    llmExe ? `${path.basename(llmExe)} + ${path.basename(llmModel)}` : 'missing binary or model');

  // 6. Time parsing
  const parsed = routines.parseWhen('in 10 minutes');
  record('reminder time parsing', Boolean(parsed) && parsed.getTime() > Date.now(),
    parsed ? parsed.toLocaleString() : 'null');

  // 7. Reminder lifecycle
  const rt2 = routines.addRoutine({ task: 'helix smoke test', when: 'in 1 hour' });
  const listed = routines.listRoutines();
  const removed = routines.removeRoutine(rt2.id);
  record('reminder create/list/delete', listed.length >= 1 && removed,
    `id=${rt2.id}, list=${listed.length}`);

  // 8. Session persistence and search
  sessions.recordSession(
    [{ role: 'user', content: 'helix remembers the poutine recipe' },
     { role: 'assistant', content: 'Noted, I stored that.' }],
    'poutine'
  );
  const hits = sessions.searchSessions('poutine');
  record('conversation history search', hits.length > 0, `${hits.length} hits for "poutine"`);

  // 9. Markdown export
  try {
    const latest = sessions.listSessions(1)[0];
    const md = sessions.exportSessionMarkdown(latest.id);
    record('session markdown export', md.startsWith('# Helix session'),
      `${md.split('\n').length} lines`);
  } catch (e) {
    record('session markdown export', false, e.message);
  }

  // 10. Whisper availability
  record('local whisper available', whisperstt.isAvailable(),
    `${whisperstt.whisperExePath()} + ${path.basename(whisperstt.modelPath())}`);

  // 11. Whisper silence gate (fast, no model load)
  const quiet = await whisperstt.transcribePcm(new Float32Array(16000), { sampleRate: 16000 });
  record('whisper silence gate skips model load', quiet.silent === true && quiet.ms === 0,
    `silent=${quiet.silent}, ms=${quiet.ms}`);

  console.log('\n--- SUMMARY ---');
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed}/${results.length} checks passed`);
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  FAILED: ${r.name} :: ${r.detail}`);
  }
  process.exit(passed === results.length ? 0 : 1);
})();