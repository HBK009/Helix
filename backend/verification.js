// Evidence gate for agent completion. A language model can write a confident
// sentence without taking an action, so task state is derived from tool output,
// not from phrasing in its final reply.
const ACTION_RE = /\b(?:build|create|write|save|install|download|open|launch|start|stop|change|update|delete|move|copy|send|upload|connect|configure|run|execute|fix|repair|deploy|schedule|remind)\b/i;
// Reporting-only tools: they show something but change nothing, so they can never be
// the evidence that a requested action happened. A gesture is expression, not work.
const READ_ONLY = new Set(['web_search', 'read_webpage', 'analyze_screen', 'get_context', 'read_settings', 'list_memories', 'list_reminders', 'search_history', 'update_plan', 'hover_and_move', 'express_gesture']);

function requiresEvidence(prompt) {
  return ACTION_RE.test(String(prompt || ''));
}

function successful(result) {
  return !!result && !result.denied && result.success !== false && !result.error;
}

// A tool name alone is not enough evidence. manage_file can either mutate the
// disk or only inspect it, and publishing a plan is progress reporting rather
// than completing the user's requested work.
function completedAction(entry) {
  if (!entry || !successful(entry.result) || READ_ONLY.has(entry.name)) return false;
  if (entry.name === 'manage_file') {
    const operation = String(entry.args?.operation || '');
    return operation === 'write' || operation === 'delete';
  }
  return true;
}

function summarize(prompt, tools) {
  const entries = Array.isArray(tools) ? tools : [];
  const mutations = entries.filter(completedAction);
  const failures = entries.filter((entry) => entry.result && (entry.result.denied || entry.result.success === false || entry.result.error));
  return {
    required: requiresEvidence(prompt),
    verified: !requiresEvidence(prompt) || mutations.length > 0,
    evidence: mutations.map((entry) => entry.name),
    failures: failures.map((entry) => entry.name)
  };
}

function unverifiedMessage(status) {
  const failed = status.failures.length ? ` The attempted tools that did not complete were: ${status.failures.join(', ')}.` : '';
  return `I have not marked this task complete because I do not have verified evidence that an action finished.${failed} I need to perform and verify the requested action before I can claim it is done.`;
}

module.exports = { requiresEvidence, successful, completedAction, summarize, unverifiedMessage };
