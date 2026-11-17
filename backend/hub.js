// Helix - Conversation hub
// One shared conversation for every window. The chat window, the desktop and the
// pet all talk to the same hub in the main process, so a message typed in one
// shows up in the others, a reply streams into all of them, and Stop works from
// any of them. Windows never keep their own copy of the chat as the source of truth;
// they render what the hub says.
const { EventEmitter } = require('events');

const MAX_MESSAGES = 200;
const MAX_STEPS = 60;
const MAX_STREAM = 4000;
const MAX_TEXT = 8000;
// What a step is allowed to keep of its own output. Enough to see what a command
// printed or which file was written, small enough that a 60-step turn stays cheap
// to copy into every window on every event.
const MAX_OUTPUT = 800;

const clip = (value, n) => String(value ?? '').trim().slice(0, n);

// A short, safe line about what a tool is doing, for the live step list.
function describeArgs(tool, args) {
  if (!args || typeof args !== 'object') return '';
  let pick;
  switch (tool) {
    case 'execute_shell': pick = args.command; break;
    case 'manage_file': pick = `${args.operation || ''} ${args.target_path || ''}`; break;
    case 'web_search': pick = args.query; break;
    case 'launch_application': pick = args.app_name; break;
    case 'open_url': case 'read_webpage': pick = args.url; break;
    case 'run_python': pick = String(args.code || '').split('\n')[0]; break;
    case 'create_tool': pick = args.name; break;
    case 'set_reminder': pick = `${args.task || ''} ${args.when || ''}`; break;
    default: pick = Object.values(args).find((v) => typeof v === 'string');
  }
  return clip(pick, 90);
}

// The readable part of a tool result, for the step the user can open. Tools answer in
// different shapes (stdout for a shell, text for a page, error for a failure), so this
// prefers the field a person would look for and falls back to the JSON.
function summarizeResult(result) {
  if (!result || typeof result !== 'object') return '';
  // A cut-off output says so, rather than ending mid-line as if that were all of it.
  const keep = (value) => (value.length > MAX_OUTPUT ? clip(value, MAX_OUTPUT - 1) + '…' : value);
  for (const key of ['stdout', 'stderr', 'text', 'output', 'message', 'error', 'note']) {
    const value = result[key];
    if (typeof value === 'string' && value.trim()) return keep(value);
  }
  try {
    const json = JSON.stringify(result);
    return json && json !== '{}' ? keep(json) : '';
  } catch (err) {
    return '';
  }
}

class ConversationHub extends EventEmitter {
  constructor() {
    super();
    this.messages = [];
    this.running = null;
    this.steps = [];
    this.streaming = '';
    this.seq = 0;
  }

  _id() { return `m${Date.now().toString(36)}${(this.seq++).toString(36)}`; }

  snapshot() {
    return {
      messages: this.messages.map((m) => ({ ...m })),
      running: this.running ? { ...this.running } : null,
      streaming: this.streaming,
      steps: this.steps.map((s) => ({ ...s }))
    };
  }

  isRunning() { return !!this.running; }

  /** A user turn starts. Returns null when the hub is already busy. */
  begin(origin, text) {
    if (this.running) return null;
    const message = { id: this._id(), role: 'user', text: clip(text, MAX_TEXT), ts: Date.now(), origin: String(origin || 'unknown') };
    this._push(message);
    this.running = { origin: message.origin, startedAt: message.ts, prompt: message.text, firstDeltaAt: 0 };
    this.steps = [];
    this.streaming = '';
    this.emit('change', { type: 'user', message });
    this.emit('change', { type: 'running', running: true, origin: message.origin });
    return message;
  }

  /** Feed the agent's progress events in; steps and streamed text are tracked here. */
  progress(p) {
    if (!p || typeof p !== 'object') return;
    const origin = this.running ? this.running.origin : null;
    let step = null;
    if (p.type === 'tool_start') {
      step = { id: this._id(), tool: String(p.name || ''), detail: describeArgs(p.name, p.args), status: 'running', ts: Date.now() };
      this.steps.push(step);
      if (this.steps.length > MAX_STEPS) this.steps.shift();
    } else if (p.type === 'approval_wait' || p.type === 'approval_result' || p.type === 'tool_end') {
      const name = p.name || p.tool;
      for (let i = this.steps.length - 1; i >= 0; i--) {
        if (this.steps[i].tool !== name) continue;
        const s = this.steps[i];
        if (p.type === 'approval_wait') s.status = 'waiting';
        else if (p.type === 'approval_result') s.status = p.approved ? 'running' : 'denied';
        else s.status = p.result && p.result.denied ? 'denied' : p.result && (p.result.success === false || p.result.error) ? 'failed' : 'ok';
        // A finished step keeps what it produced and how long it took, so the user can
        // open it later instead of trusting a one-line label.
        if (p.type === 'tool_end') {
          const output = summarizeResult(p.result);
          if (output) s.output = output;
          s.ms = Math.max(0, Date.now() - (s.ts || Date.now()));
        }
        step = s;
        break;
      }
    } else if (p.type === 'delta') {
      if (this.running && !this.running.firstDeltaAt) this.running.firstDeltaAt = Date.now();
      this.streaming = (this.streaming + String(p.text || '')).slice(-MAX_STREAM);
    } else if (p.type === 'delta_reset' || p.type === 'speech_end') {
      this.streaming = '';
    }
    // The updated step rides along, so every window shows the same output and timing
    // without re-deriving it from the raw tool result.
    this.emit('progress', { ...p, origin, step: step ? { ...step } : undefined });
  }

  /** The turn ends with the assistant's reply (or an error). */
  finish({ text, error = false, stopped = false } = {}) {
    const steps = this.steps.map((s) => ({ ...s }));
    const started = this.running ? this.running.startedAt : Date.now();
    const firstAt = this.running && this.running.firstDeltaAt;
    const message = {
      id: this._id(), role: 'assistant', text: clip(text, MAX_TEXT) || (error ? 'Something went wrong.' : 'All done!'), ts: Date.now(),
      origin: this.running ? this.running.origin : 'unknown', error: !!error, stopped: !!stopped, steps: steps.length ? steps : undefined,
      // What the turn cost, in numbers a person can read: total time, when the first
      // words appeared, and how many tools ran. The window prints it under the reply.
      meta: {
        ms: Math.max(0, Date.now() - started),
        firstMs: firstAt ? Math.max(0, firstAt - started) : null,
        tools: steps.length
      }
    };
    this._push(message);
    const origin = message.origin;
    this.running = null;
    this.streaming = '';
    this.steps = [];
    this.emit('change', { type: 'assistant', message });
    this.emit('change', { type: 'running', running: false, origin });
    return message;
  }

  /** A message nobody asked for, like a reminder going off. Shown in every window. */
  announce(text, origin = 'system') {
    const message = { id: this._id(), role: 'assistant', text: clip(text, MAX_TEXT), ts: Date.now(), origin, error: false, stopped: false, announcement: true };
    if (!message.text) return null;
    this._push(message);
    this.emit('change', { type: 'assistant', message });
    return message;
  }

  /**
   * A line Helix chose to say first, rather than one the user asked for. It is
   * marked so a window can show it differently and so the desktop knows it may be
   * read out loud. It never interrupts a turn that is already running.
   */
  initiate(text, meta = {}) {
    if (this.running) return null;
    const message = {
      id: this._id(), role: 'assistant', text: clip(text, MAX_TEXT), ts: Date.now(),
      origin: 'proactive', error: false, stopped: false, announcement: true, proactive: true,
      reason: clip(meta.reason || meta.via || 'initiative', 40)
    };
    if (!message.text) return null;
    this._push(message);
    this.emit('change', { type: 'assistant', message });
    return message;
  }

  /** Record a quick exchange that never needed the model (e.g. "wiggle"). */
  note(origin, userText, replyText) {
    if (this.running || !clip(userText, 1) || !clip(replyText, 1)) return false;
    if (!this.begin(origin, userText)) return false;
    this.finish({ text: replyText });
    return true;
  }

  /**
   * Ask to say something again: drop that message and everything after it, so the
   * user can rewrite it. The caller then sends the new text as a fresh turn.
   */
  truncate(id) {
    if (this.running) return { success: false, error: 'Wait for the current reply to finish first.' };
    const at = this.messages.findIndex((m) => m.id === id);
    if (at < 0) return { success: false, error: 'That message is no longer in the conversation.' };
    const removed = this.messages.slice(at);
    this.messages = this.messages.slice(0, at);
    this.emit('change', { type: 'edited', removed: removed.length });
    return { success: true, text: removed[0].text, removed: removed.length };
  }

  /** What the agent should remember of this conversation (never errors). */
  history(limit = 8) {
    return this.messages.filter((m) => !m.error).slice(-limit).map((m) => ({ role: m.role, content: m.text }));
  }

  reset() {
    if (this.running) return false;
    this.messages = [];
    this.steps = [];
    this.streaming = '';
    this.emit('change', { type: 'reset' });
    return true;
  }

  /** Replace the conversation with a saved one. */
  load(messages) {
    if (this.running) return false;
    const clean = (Array.isArray(messages) ? messages : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof (m.content ?? m.text) === 'string')
      .slice(-MAX_MESSAGES)
      .map((m) => ({ id: this._id(), role: m.role, text: clip(m.content ?? m.text, MAX_TEXT), ts: Date.now(), origin: 'history' }));
    this.messages = clean;
    this.steps = [];
    this.streaming = '';
    this.emit('change', { type: 'loaded', messages: clean.map((m) => ({ ...m })) });
    return true;
  }

  _push(message) {
    this.messages.push(message);
    if (this.messages.length > MAX_MESSAGES) this.messages.splice(0, this.messages.length - MAX_MESSAGES);
  }
}

module.exports = { ConversationHub, describeArgs };
