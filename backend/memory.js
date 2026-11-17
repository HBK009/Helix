// Helix - Memory System
// JSON-file based memory for conversations, preferences, and facts
const fs = require('fs');
const path = require('path');

const MEMORY_DIR = process.env.HELIX_DATA_DIR || path.join(__dirname, '..', 'data');
const MEMORY_FILE = path.join(MEMORY_DIR, 'helix-memory.json');

function ensureDir() {
  if (!fs.existsSync(MEMORY_DIR)) {
    fs.mkdirSync(MEMORY_DIR, { recursive: true });
  }
}

function loadMemory() {
  ensureDir();
  try {
    if (fs.existsSync(MEMORY_FILE)) {
      return JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf8'));
    }
  } catch (err) {
    console.error('Failed to load memory:', err.message);
  }
  return {
    conversations: [],
    preferences: {},
    facts: [],
    skills: [],
    routines: [],
    created: new Date().toISOString()
  };
}

function saveMemory(memory) {
  ensureDir();
  // Write to a temp file then rename, so a crash mid-write can't corrupt memory.
  const tmp = MEMORY_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(memory, null, 2));
  fs.renameSync(tmp, MEMORY_FILE);
}

// ── Text similarity (used for de-duplication and relevance) ──
const STOP = new Set(('the a an to of and or is are was be been me my i you your that this with for on in it as at by from ' +
  'when then than so if but not no do does did has have had will would can could should user users master admin helix ' +
  'wants want always never really very also just about like likes more most some any all them they their there here use uses using used prefer prefers preferred').split(/\s+/));

function stem(w) {
  if (w.length <= 3) return w;
  w = w.replace(/ies$/, 'y').replace(/(ing|ed|es|s)$/, '');
  return w.replace(/(.)\1$/, '$1');
}

function tokens(text) {
  return new Set(
    String(text || '').toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').split(/\s+/)
      .map((w) => w.replace(/\.+$/, ''))
      // numbers matter even when short ("2 exams" vs "3 exams")
      .filter((w) => (w.length > 2 || /\d/.test(w)) && !STOP.has(w))
      .map(stem)
  );
}

function similarity(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return { jaccard: 0, containment: 0, shared: 0 };
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  return {
    jaccard: shared / (A.size + B.size - shared),
    containment: shared / Math.min(A.size, B.size),
    shared,
    minSize: Math.min(A.size, B.size)
  };
}

function newId() {
  return 'f_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/**
 * Add a conversation entry
 */
function addConversation(role, content, metadata = {}) {
  const memory = loadMemory();
  memory.conversations.push({
    role,
    content,
    timestamp: new Date().toISOString(),
    ...metadata
  });

  // Keep last 200 conversations
  if (memory.conversations.length > 200) {
    memory.conversations = memory.conversations.slice(-200);
  }

  saveMemory(memory);
  return memory;
}

/**
 * Get recent conversation history
 */
function getHistory(limit = 20) {
  const memory = loadMemory();
  return memory.conversations.slice(-limit);
}

/**
 * Set a user preference
 */
function setPreference(key, value) {
  const memory = loadMemory();
  memory.preferences[key] = {
    value,
    setAt: new Date().toISOString()
  };
  saveMemory(memory);
  return memory;
}

/**
 * Get a user preference
 */
function getPreference(key) {
  const memory = loadMemory();
  return memory.preferences[key]?.value;
}

/**
 * Add a fact (low level, no quality checks: callers should go through
 * learner.admit() so junk, secrets and instruction-like text are filtered out).
 */
function addFact(fact, category = 'general', extra = {}) {
  const memory = loadMemory();
  const now = new Date().toISOString();
  const entry = {
    id: newId(),
    fact,
    category,
    importance: 3,
    confidence: 0.8,
    source: 'explicit',
    seen: 1,
    createdAt: now,
    updatedAt: now,
    timestamp: now,
    ...extra
  };
  memory.facts.push(entry);
  saveMemory(memory);
  return entry;
}

function getFacts() {
  return loadMemory().facts;
}

function updateFact(id, patch) {
  const memory = loadMemory();
  const f = memory.facts.find((x) => x.id === id);
  if (!f) return null;
  Object.assign(f, patch, { updatedAt: new Date().toISOString() });
  saveMemory(memory);
  return f;
}

function removeFactById(id) {
  const memory = loadMemory();
  const i = memory.facts.findIndex((x) => x.id === id);
  if (i < 0) return null;
  const [removed] = memory.facts.splice(i, 1);
  saveMemory(memory);
  return removed;
}

function replaceFacts(facts, meta = {}) {
  const memory = loadMemory();
  memory.facts = facts;
  Object.assign(memory, meta);
  saveMemory(memory);
  return memory;
}

/**
 * Add a skill (reusable task pattern)
 */
function addSkill(name, description, steps, trigger) {
  const memory = loadMemory();
  memory.skills.push({
    id: `skill_${Date.now()}`,
    name,
    description,
    steps,
    trigger,
    createdAt: new Date().toISOString(),
    usageCount: 0
  });
  saveMemory(memory);
  return memory;
}

/**
 * Get all skills
 */
function getSkills() {
  const memory = loadMemory();
  return memory.skills;
}

/**
 * Add a routine (scheduled task)
 */
function addRoutine(name, description, schedule, task) {
  const memory = loadMemory();
  memory.routines.push({
    id: `routine_${Date.now()}`,
    name,
    description,
    schedule,
    task,
    enabled: true,
    createdAt: new Date().toISOString(),
    lastRun: null,
    runCount: 0
  });
  saveMemory(memory);
  return memory;
}

/**
 * Get all routines
 */
function getRoutines() {
  const memory = loadMemory();
  return memory.routines;
}

/**
 * Build context for LLM prompts from memory.
 * Facts are ranked by importance, relevance to the current message and recency,
 * and capped, so the prompt stays small as memory grows.
 */
const CONTEXT_FACTS = 12;
function buildContext(query = '') {
  const memory = loadMemory();
  const parts = [];

  if (Object.keys(memory.preferences).length > 0) {
    parts.push('User preferences:');
    for (const [key, pref] of Object.entries(memory.preferences)) {
      parts.push(`  ${key}: ${pref.value}`);
    }
  }

  if (memory.facts.length > 0) {
    const qTokens = tokens(query);
    const now = Date.now();
    const ranked = memory.facts.map((f) => {
      const fTokens = tokens(f.fact);
      let overlap = 0;
      for (const t of fTokens) if (qTokens.has(t)) overlap++;
      const rel = fTokens.size ? overlap / fTokens.size : 0;
      const ageDays = (now - Date.parse(f.updatedAt || f.timestamp || 0)) / 86400000;
      const recency = Number.isFinite(ageDays) ? Math.max(0, 1 - ageDays / 60) : 0;
      return { f, score: (f.importance || 3) + rel * 4 + recency };
    }).sort((a, b) => b.score - a.score).slice(0, CONTEXT_FACTS);
    parts.push('Known facts about the user:');
    ranked.forEach(({ f }) => parts.push(`  - ${f.fact}`));
  }

  if (memory.skills.length > 0) {
    parts.push('Available skills:');
    memory.skills.forEach(s => parts.push(`  - ${s.name}: ${s.description}`));
  }

  return parts.join('\n');
}

// Two facts are duplicates only if they overlap a lot AND agree on every number.
function isDuplicate(a, b) {
  const sim = similarity(a, b);
  const strong = sim.jaccard >= 0.7 || (sim.containment >= 0.85 && sim.minSize >= 4);
  if (!strong) return false;
  const nums = (t) => [...tokens(t)].filter((w) => /\d/.test(w)).sort().join(',');
  return nums(a) === nums(b);
}

module.exports = {
  isDuplicate,
  addConversation,
  getHistory,
  setPreference,
  getPreference,
  addFact,
  getFacts,
  updateFact,
  removeFactById,
  replaceFacts,
  tokens,
  similarity,
  MEMORY_DIR,
  addSkill,
  getSkills,
  addRoutine,
  getRoutines,
  buildContext,
  loadMemory,
  saveMemory
};
