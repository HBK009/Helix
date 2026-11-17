// Helix - Learner
// Lets Helix pick up durable facts about its user on its own, the way a
// memory-enabled assistant does, without filling up with small talk or trivia.
//
// Pipeline for every finished turn:
//   1. Cheap pre-filter    - skip messages with no sign of a lasting fact (no LLM call).
//   2. Extraction          - a small LLM call sees ONLY the user's own words (never web
//                            pages, tool output, or Helix's replies) and proposes facts.
//   3. Code-side gate      - the model's output is never trusted: shape, secrets,
//                            transient/meta text, instruction-like text, thresholds.
//   4. Consolidation       - merge near-duplicates, let corrections replace old facts.
//   5. Budget              - cap the store, pruning the least useful first.
const fs = require('fs');
const path = require('path');
const memory = require('./memory');

const MAX_FACTS = 80;
const MIN_IMPORTANCE = 3;      // 1-5, set by the model
const MIN_CONFIDENCE = 0.7;    // 0-1, set by the model
const MAX_PER_TURN = 2;
const MIN_GAP_MS = 4000;       // be gentle with free-tier rate limits
const MAX_QUEUE = 3;

const CATEGORIES = new Set(['profile', 'preference', 'project', 'skill', 'correction']);

// ── Quality gate (pure functions, unit-tested) ────────────
const REJECT = [
  ['too transient', /\b(today|tonight|right now|this (morning|afternoon|evening|week)|just now|at the moment|tomorrow|yesterday)\b/i],
  ['about the chat, not the user', /\b(asked (about|if|what|how|whether|me (what|how|if|about|whether))|asks (about|what|how)|wants to know|is asking|said (hi|hello|hey)|greeted|introduced themselves|testing|tested|\(twice\)|mentioned that they asked)\b/i],
  ['looks like a secret or ID', /(api[ _-]?key|password|passcode|passwd|secret|bearer|private key|\bsk-[a-z0-9]{8,}|\b[A-Za-z0-9_-]{32,}\b|\b\d{9,}\b)/i],
  ['tries to steer the assistant', /(ignore (all |any |previous |prior |the )?(instructions|rules)|system prompt|jailbreak|developer mode)/i],
  ['tries to switch off approvals', /((without|skip|bypass|disable|turn off|stop)[^.]{0,30}(confirm|approval|asking|safety|permission|guard))|auto[- ]?approve|always (allow|approve)|never (ask|confirm)/i],
  ['a passing mood, not a lasting fact', /\b(is|are|was|feels?|felt|seems?) (feeling )?(hungry|tired|bored|sad|happy|angry|sleepy|busy|stressed|annoyed|thirsty|cold|hot|excited|sick)\b/i],
  ['is a promise by the assistant', /\b(i will|i'll|i am going to|i shall|i can now)\b/i]
];

function checkShape(text) {
  const t = String(text || '').trim();
  if (t.length < 12 || t.length > 220) return 'wrong length';
  if (t.split(/\s+/).length < 4) return 'too short to be useful';
  if (/[?]$/.test(t)) return 'is a question';
  for (const [reason, re] of REJECT) if (re.test(t)) return reason;
  return null;
}

// Cue words that suggest the message contains something worth remembering.
const CUES = /\b(i am|i'm|im|my name|call me|i like|i love|i enjoy|i prefer|i hate|i dislike|i don't like|i use|i work|i study|i live|i'm from|i usually|i want you to|my (favou?rite|project|college|course|major|laptop|pc|setup|schedule|goal|job|exams?|team|company|stack|language)|remember|from now on|going forward|always|never|please stop|actually,? (i|it|my)|instead of)\b/i;

function worthConsidering(userPrompt) {
  const t = String(userPrompt || '').trim();
  if (t.split(/\s+/).length < 4) return false;
  return CUES.test(t);
}

// Decide what to do with one candidate fact.
// -> { ok, reason?, action?: 'add'|'merge'|'replace', targetId? }
function admit(candidate, existing, { explicit = false } = {}) {
  const fact = String(candidate.fact || '').trim().replace(/\s+/g, ' ');
  const bad = checkShape(fact);
  if (bad) return { ok: false, reason: bad };

  if (!explicit) {
    if (!CATEGORIES.has(candidate.category)) return { ok: false, reason: 'unknown category' };
    if (!(Number(candidate.importance) >= MIN_IMPORTANCE)) return { ok: false, reason: 'not important enough' };
    if (!(Number(candidate.confidence) >= MIN_CONFIDENCE)) return { ok: false, reason: 'not confident enough' };
  }

  // A correction names the fact it supersedes; only trust ids that exist.
  if (candidate.replaces && existing.some((f) => f.id === candidate.replaces)) {
    return { ok: true, action: 'replace', targetId: candidate.replaces, fact };
  }

  for (const f of existing) {
    if (memory.isDuplicate(fact, f.fact)) return { ok: true, action: 'merge', targetId: f.id, fact };
  }
  return { ok: true, action: 'add', fact };
}

function keepScore(f) {
  if (f.source === 'explicit') return 1000;
  const ageDays = (Date.now() - Date.parse(f.updatedAt || f.timestamp || 0)) / 86400000;
  const recency = Number.isFinite(ageDays) ? Math.max(0, 1 - ageDays / 90) : 0;
  return (f.importance || 3) * 2 + Math.log2(1 + (f.seen || 1)) + recency;
}

function prune(facts) {
  if (facts.length <= MAX_FACTS) return { kept: facts, dropped: [] };
  const sorted = [...facts].sort((a, b) => keepScore(b) - keepScore(a));
  return { kept: sorted.slice(0, MAX_FACTS), dropped: sorted.slice(MAX_FACTS) };
}

// ── Learning log (so you can see what Helix learned and why) ──
function log(entry) {
  try {
    fs.mkdirSync(memory.MEMORY_DIR, { recursive: true });
    fs.appendFileSync(path.join(memory.MEMORY_DIR, 'learning.log'),
      JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch { /* logging must never break the agent */ }
}

// Apply an admitted candidate to the store. Returns a short outcome string.
function apply(decision, candidate, source) {
  const now = new Date().toISOString();
  if (decision.action === 'merge') {
    const cur = memory.getFacts().find((f) => f.id === decision.targetId);
    memory.updateFact(decision.targetId, {
      seen: (cur?.seen || 1) + 1,
      importance: Math.max(cur?.importance || 3, Number(candidate.importance) || 0),
      timestamp: now
    });
    return 'merged';
  }
  if (decision.action === 'replace') {
    memory.updateFact(decision.targetId, {
      fact: decision.fact,
      category: CATEGORIES.has(candidate.category) ? candidate.category : 'correction',
      importance: Number(candidate.importance) || 3,
      confidence: Number(candidate.confidence) || 0.8,
      source,
      timestamp: now
    });
    return 'replaced';
  }
  memory.addFact(decision.fact, CATEGORIES.has(candidate.category) ? candidate.category : 'preference', {
    importance: Math.min(5, Math.max(1, Number(candidate.importance) || 3)),
    confidence: Number(candidate.confidence) || 0.8,
    source
  });
  const { kept, dropped } = prune(memory.getFacts());
  if (dropped.length) {
    memory.replaceFacts(kept);
    dropped.forEach((d) => log({ action: 'pruned', fact: d.fact }));
  }
  return 'added';
}

// ── Explicit remember (agent tool / IPC). Safety checks apply, thresholds do not. ──
function remember(fact, category = 'preference') {
  const candidate = { fact, category, importance: 4, confidence: 0.95 };
  const decision = admit(candidate, memory.getFacts(), { explicit: true });
  if (!decision.ok) {
    log({ action: 'rejected', source: 'explicit', fact: String(fact).slice(0, 200), reason: decision.reason });
    return { success: false, error: `I can't save that: it ${decision.reason}.` };
  }
  const outcome = apply(decision, candidate, 'explicit');
  log({ action: outcome, source: 'explicit', fact: decision.fact });
  return { success: true, remembered: decision.fact, outcome };
}

// ── Forget / list (agent tools) ──
function forget(query) {
  const q = String(query || '').trim();
  if (!q) return { success: false, error: 'Tell me what to forget.' };
  const scored = memory.getFacts().map((f) => ({ f, sim: memory.similarity(q, f.fact) }))
    .filter((x) => x.sim.shared >= 1 && (x.sim.jaccard >= 0.25 || x.sim.containment >= 0.6))
    .sort((a, b) => b.sim.jaccard - a.sim.jaccard).slice(0, 3);
  if (!scored.length) return { success: true, removed: [], note: 'Nothing I know matches that.' };
  const removed = scored.map((x) => memory.removeFactById(x.f.id)).filter(Boolean);
  removed.forEach((r) => log({ action: 'forgotten', fact: r.fact }));
  return { success: true, removed: removed.map((r) => r.fact) };
}

function listMemories(limit = 30) {
  return memory.getFacts()
    .sort((a, b) => keepScore(b) - keepScore(a)).slice(0, limit)
    .map((f) => ({ id: f.id, fact: f.fact, category: f.category }));
}

function listDetailed() {
  return memory.getFacts()
    .sort((a, b) => keepScore(b) - keepScore(a))
    .map((f) => ({ id: f.id, fact: f.fact, category: f.category, importance: f.importance, seen: f.seen || 1, source: f.source, updatedAt: f.updatedAt || f.timestamp }));
}

function forgetById(id) {
  const removed = memory.removeFactById(String(id));
  if (!removed) return { success: false, error: 'No such memory.' };
  log({ action: 'forgotten', source: 'settings', fact: removed.fact });
  return { success: true, removed: removed.fact };
}

// Edit the wording of a remembered fact (from the Desktop). Same safety checks as saving.
function edit(id, text) {
  const fact = String(text || '').trim().replace(/\s+/g, ' ');
  const bad = checkShape(fact);
  if (bad) return { success: false, error: `I can't save that: it ${bad}.` };
  const updated = memory.updateFact(String(id), { fact, source: 'explicit' });
  if (!updated) return { success: false, error: 'No such memory.' };
  log({ action: 'edited', source: 'settings', fact });
  return { success: true, fact };
}

// Wipe everything learned. A backup is written first so it can be undone by hand.
function clearAll() {
  const mem = memory.loadMemory();
  const count = mem.facts.length;
  if (!count) return { success: true, cleared: 0 };
  const backup = path.join(memory.MEMORY_DIR, `helix-memory.backup-${Date.now()}.json`);
  fs.mkdirSync(memory.MEMORY_DIR, { recursive: true });
  fs.writeFileSync(backup, JSON.stringify(mem, null, 2));
  memory.replaceFacts([]);
  log({ action: 'cleared', source: 'settings', count });
  return { success: true, cleared: count, backup };
}

// ── Extraction ────────────────────────────────────────────
function extractionMessages(userPrompt, relevant) {
  const known = relevant.length
    ? relevant.map((f) => `[${f.id}] ${f.fact}`).join('\n')
    : '(nothing yet)';
  return [
    {
      role: 'system',
      content:
`You decide whether a user's message contains durable facts worth remembering about THE USER. Reply with JSON only, no prose.

Keep only things that will still be true and useful weeks from now: who they are, what they study or work on, tools and languages they use, long-term goals, and lasting preferences about how the assistant should behave.

Do NOT keep: greetings, questions, one-off tasks or commands, moods, what they asked about, anything about this conversation, opinions on a single answer, what the assistant said, or credentials, ID numbers and payment details.

Write each fact as one standalone sentence about the user, starting with "The user". At most ${MAX_PER_TURN} facts. If the user corrects or changes something already known, set "replaces" to that fact's id. If nothing is worth keeping, return {"facts":[]}.

Already known:
${known}

Format: {"facts":[{"fact":"The user ...","category":"profile|preference|project|skill|correction","importance":1-5,"confidence":0-1,"replaces":null}]}`
    },
    { role: 'user', content: String(userPrompt).slice(0, 800) }
  ];
}

function parseFacts(raw) {
  const m = String(raw || '').match(/\{[\s\S]*\}/);
  if (!m) return [];
  try {
    const obj = JSON.parse(m[0]);
    return Array.isArray(obj.facts) ? obj.facts.filter((x) => x && typeof x === 'object').slice(0, MAX_PER_TURN) : [];
  } catch { return []; }
}

async function learnOnce(userPrompt, complete) {
  if (!worthConsidering(userPrompt)) return { skipped: 'no cue' };
  const existing = memory.getFacts();
  const relevant = existing.map((f) => ({ f, s: memory.similarity(userPrompt, f.fact).shared }))
    .sort((a, b) => b.s - a.s).slice(0, 8).filter((x) => x.s > 0).map((x) => x.f);

  let raw;
  try {
    const res = await complete(extractionMessages(userPrompt, relevant));
    raw = res && res.content;
  } catch (err) {
    log({ action: 'error', reason: String(err.message || err).slice(0, 120) });
    return { error: err.message };
  }

  const outcomes = [];
  for (const candidate of parseFacts(raw)) {
    const decision = admit(candidate, memory.getFacts());
    if (!decision.ok) {
      log({ action: 'rejected', source: 'auto', fact: String(candidate.fact || '').slice(0, 200), reason: decision.reason });
      outcomes.push({ fact: candidate.fact, rejected: decision.reason });
      continue;
    }
    const outcome = apply(decision, candidate, 'auto');
    log({ action: outcome, source: 'auto', fact: decision.fact, importance: candidate.importance });
    outcomes.push({ fact: decision.fact, outcome });
  }
  return { outcomes };
}

// Serial queue: learning never blocks a reply and never runs concurrently.
let chain = Promise.resolve();
let pending = 0;
let lastRun = 0;

function schedule(userPrompt, complete) {
  if (!worthConsidering(userPrompt)) return chain;
  if (pending >= MAX_QUEUE) return chain;
  pending++;
  chain = chain.then(async () => {
    const wait = Math.max(0, lastRun + MIN_GAP_MS - Date.now());
    if (wait && process.env.HELIX_LEARN_NO_DELAY !== '1') await new Promise((r) => setTimeout(r, wait));
    try { await learnOnce(userPrompt, complete); } finally { lastRun = Date.now(); pending--; }
  }).catch(() => { pending = Math.max(0, pending - 1); });
  return chain;
}

function whenIdle() { return chain; }

// ── One-time cleanup of facts saved by the old "save everything" behaviour ──
function cleanupLegacy() {
  const mem = memory.loadMemory();
  if (mem.memoryVersion >= 2) return { skipped: true };

  const dir = memory.MEMORY_DIR;
  const backup = path.join(dir, `helix-memory.backup-${Date.now()}.json`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(backup, JSON.stringify(mem, null, 2));

  const kept = [];
  const removed = [];
  const newestFirst = [...mem.facts].sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0));
  for (const f of newestFirst) {
    const bad = checkShape(f.fact);
    if (bad) { removed.push({ fact: f.fact, reason: bad }); continue; }
    const dup = kept.find((k) => memory.isDuplicate(f.fact, k.fact));
    if (dup) { dup.seen = (dup.seen || 1) + 1; removed.push({ fact: f.fact, reason: `duplicate of: ${dup.fact}` }); continue; }
    const iso = f.timestamp || new Date().toISOString();
    kept.push({
      id: f.id || ('f_' + Date.parse(iso).toString(36) + Math.random().toString(36).slice(2, 6)),
      fact: f.fact,
      category: CATEGORIES.has(f.category) ? f.category : 'preference',
      importance: f.importance || 3,
      confidence: f.confidence || 0.7,
      source: f.source || 'legacy',
      seen: f.seen || 1,
      createdAt: f.createdAt || iso,
      updatedAt: f.updatedAt || iso,
      timestamp: iso
    });
  }
  kept.reverse(); // oldest first, like before
  memory.replaceFacts(kept, { memoryVersion: 2 });
  removed.forEach((r) => log({ action: 'cleanup-removed', fact: r.fact, reason: r.reason }));
  return { kept: kept.length, removed, backup };
}

module.exports = {
  admit, checkShape, worthConsidering, parseFacts, prune, keepScore,
  remember, forget, listMemories, listDetailed, forgetById, clearAll, edit,
  learnOnce, schedule, whenIdle, cleanupLegacy,
  MAX_FACTS, MIN_IMPORTANCE, MIN_CONFIDENCE
};
