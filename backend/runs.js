// Helix - Long-horizon task store
// A task that needs more work than one turn allows is written down here, with
// the conversation so far, so it can be paused and picked up again later
// (tomorrow, after a restart) instead of being lost when the step budget runs
// out. The agent owns the loop; this module owns what survives it.
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.HELIX_DATA_DIR || path.join(__dirname, '..', 'data');
const RUNS_FILE = () => path.join(DATA_DIR, 'runs.json');

const MAX_RUNS = 40;          // older finished tasks fall off the list
const MAX_MESSAGES = 60;      // enough to resume, small enough to keep on disk
const MAX_MESSAGE_CHARS = 6000;
const TERMINAL = new Set(['done', 'stopped', 'error', 'cancelled']);

const uid = () => `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const now = () => new Date().toISOString();

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Same tmp+rename dance the memory store uses: a crash mid-write can never
// leave a half-written task list behind.
function save(runs) {
  ensureDir();
  const file = RUNS_FILE();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(runs, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(RUNS_FILE(), 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function trimMessages(messages) {
  return (Array.isArray(messages) ? messages : []).slice(-MAX_MESSAGES).map((m) => ({
    ...m,
    content: typeof m.content === 'string' && m.content.length > MAX_MESSAGE_CHARS ? m.content.slice(0, MAX_MESSAGE_CHARS) : m.content
  }));
}

/** The summary the Tasks page shows, without the message chain behind it. */
function summarize(run) {
  if (!run) return null;
  const plan = run.plan && Array.isArray(run.plan.steps) ? run.plan : null;
  const done = plan ? plan.steps.filter((s) => s.status === 'done').length : 0;
  return {
    id: run.id,
    prompt: run.prompt,
    status: run.status,
    note: run.note || '',
    text: run.text || '',
    error: run.error || '',
    turns: run.turns || 0,
    steps: (run.steps || []).length,
    tools: [...new Set((run.steps || []).map((s) => s.tool).filter(Boolean))],
    plan: plan ? { goal: plan.goal, note: plan.note || '', total: plan.steps.length, done, steps: plan.steps } : null,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt || null,
    resumable: !TERMINAL.has(run.status),
    resumeCount: run.resumeCount || 0
  };
}

function listRuns(limit = 20) {
  return load().slice(0, limit).map(summarize);
}

function getRun(id) {
  return load().find((r) => r.id === id) || null;
}

function readRun(id) {
  const run = getRun(id);
  if (!run) return null;
  return { ...run, plan: run.plan || null, steps: run.steps || [], messages: Array.isArray(run.messages) ? run.messages : [] };
}

function createRun({ prompt, maxSteps = 8, config = {} } = {}) {
  const run = {
    id: uid(),
    prompt: String(prompt || '').slice(0, 600),
    status: 'running',
    plan: null,
    steps: [],
    messages: [],
    turns: 0,
    maxSteps,
    private: !!(config.privacy && config.privacy.privateSession),
    startedAt: now(),
    updatedAt: now(),
    endedAt: null,
    text: '',
    error: '',
    note: '',
    resumeCount: 0
  };
  const runs = load();
  runs.unshift(run);
  save(runs.slice(0, MAX_RUNS));
  return run;
}

// `patch` is merged, never replaced, so a caller can update one field safely.
function updateRun(id, patch = {}) {
  const runs = load();
  const at = runs.findIndex((r) => r.id === id);
  if (at < 0) return null;
  const next = { ...runs[at], ...patch, updatedAt: now() };
  if (patch.messages) next.messages = trimMessages(patch.messages);
  runs[at] = next;
  save(runs);
  return next;
}

// A private session keeps its task in memory only: the agent passes a null id.
function addStep(id, step) {
  if (!id) return null;
  const runs = load();
  const at = runs.findIndex((r) => r.id === id);
  if (at < 0) return null;
  const steps = runs[at].steps || [];
  steps.push({ ...step, at: now() });
  runs[at] = { ...runs[at], steps: steps.slice(-120), updatedAt: now() };
  save(runs);
  return runs[at];
}

function setPlan(id, plan) {
  if (!id) return null;
  return updateRun(id, { plan });
}

function finishRun(id, { status = 'done', text = '', error = '', note = '' } = {}) {
  if (!id) return null;
  // Keep the plan and the step list: the user reads them after the fact. The
  // message chain is only needed while a task can still be continued.
  return updateRun(id, { status, text, error, note, endedAt: now(), messages: [] });
}

function pauseRun(id, { note = '', messages = [], turns = 0 } = {}) {
  if (!id) return null;
  return updateRun(id, { status: 'paused', note, messages, turns });
}

// Continuing keeps the conversation so far: that is what lets the agent pick up
// mid-task instead of starting over. It is only dropped once the task ends.
function resumeRun(id) {
  const run = getRun(id);
  if (!run) return null;
  if (TERMINAL.has(run.status)) return null;
  updateRun(id, {
    status: 'running',
    note: '',
    error: '',
    endedAt: null,
    resumeCount: (run.resumeCount || 0) + 1,
    maxSteps: run.maxSteps || 8
  });
  return readRun(id);
}

function cancelRun(id) {
  return finishRun(id, { status: 'cancelled', note: 'Stopped by you.' });
}

function deleteRun(id) {
  const runs = load();
  const next = runs.filter((r) => r.id !== id);
  if (next.length === runs.length) return false;
  save(next);
  return true;
}

function clearFinished() {
  const runs = load();
  const next = runs.filter((r) => !TERMINAL.has(r.status));
  save(next);
  return runs.length - next.length;
}

module.exports = {
  DATA_DIR, MAX_RUNS,
  createRun, updateRun, addStep, setPlan, finishRun, pauseRun, resumeRun, cancelRun,
  listRuns, getRun, readRun, deleteRun, clearFinished, summarize
};
