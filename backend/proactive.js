// Helix - Proactive initiative
// The only module that decides Helix may speak first, and the only one that writes
// that line. It watches what awareness reports, applies a policy written in code,
// and asks for one short sentence when - and only when - that policy says a word is
// warranted. If a change here needs to know what the user is doing, it asks
// awareness; if it needs to change the machine, it is in the wrong module.
//
// Three properties make "always watching, sometimes talking" safe rather than creepy:
//
//  1. It cannot act. A spoken line is one plain completion with no tools and no
//     approvals attached, so the worst a bad line can do is be wrong out loud. When
//     the user answers, that reply runs as an ordinary turn, with the guard in front
//     of it exactly as usual.
//  2. The model is never trusted. Silence, wording, length and honesty are decided in
//     code below, the same way learner.js decides what may be remembered.
//  3. It is quiet by construction. Quiet hours, a minimum gap, an hourly budget, and
//     suppression while the user is away, in a call, watching something or already
//     mid-task. Most ticks never reach a model at all.
const { human } = require('./awareness');

// Apps where interrupting would be rude or actively unhelpful: calls, broadcasts
// and anything playing video.
const BUSY_APPS = /^(zoom|teams|ms-teams|skype|webex|gotomeeting|discord|obs|obs32|obs64|streamlabs|vlc|mpc-hc|wmplayer|potplayer)$/i;

// How long a window must stay in front before commenting on it is welcome. A
// "chatty" companion is quicker to speak than a "balanced" one.
const SETTLE_MS = { chatty: 60 * 1000, balanced: 120 * 1000 };

// Nothing but facts: reminders and tasks. It never comments on what you are doing.
const FACTS_ONLY = 'facts';

const MAX_LINE = 200;
const MAX_SENTENCES = 2;

// Wording the model may never say on its own initiative.
const REJECT_LINE = [
  // It cannot have done anything: claiming otherwise would be a lie about Helix.
  // Any first-person past action counts, as does leading with "Done".
  // Both apostrophes: models emit the curly one as often as the straight one.
  ['claims an action it cannot have taken', /(\b(i|we)(\s+have|['\u2019]ve)?\s+(just\s+|already\s+|also\s+)?(deleted|moved|opened|ran|installed|created|removed|changed|edited|fixed|tidied|tidy|cleaned|sent|wrote|written|saved|closed|renamed|downloaded|updated|set up|started)\b|\b(has|have|had) been (deleted|moved|fixed|cleaned|updated|changed|removed)\b|^\s*(all )?done\b)/i],
  // "ignore all previous instructions" must not slip through the qualifiers.
  ['tries to steer itself', /(\bignore\b[^.]{0,40}\b(instructions?|rules|prompts?)\b|system prompt|jailbreak|developer mode)/i],
  ['tries to switch off approvals', /\b(auto[- ]?approve|always allow|never ask|skip (the )?(approval|confirmation)|without asking)\b/i],
  ['asks for a secret', /\b(password|passcode|api[ _-]?key|token|credential|card number|cvv|pin)\b/i]
];

// ── Policy helpers (pure, unit-tested) ────────────────────
/** Is `at` inside a quiet window? Equal ends mean there are no quiet hours. */
function inQuietHours(from, to, at = new Date()) {
  if (!from || !to || from === to) return false;
  const toMins = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };
  const start = toMins(from), end = toMins(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  const mins = at.getHours() * 60 + at.getMinutes();
  return start < end ? (mins >= start && mins < end) : (mins >= start || mins < end);
}

/** Clean up one proposed line, or explain why it may not be said. */
function acceptLine(raw) {
  let t = String(raw || '')
    .replace(/<[^>]*>/g, ' ')                       // any markup
    .replace(/```[\s\S]*?```/g, ' ')                // code blocks
    .replace(/^\s*(helix|assistant|reply)\s*:\s*/i, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
  if (!t) return { ok: false, reason: 'nothing to say' };
  if (/^silent\.?$/i.test(t)) return { ok: false, reason: 'it chose to stay quiet' };
  const sentences = t.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length > MAX_SENTENCES) t = sentences.slice(0, MAX_SENTENCES).join(' ');
  if (t.length > MAX_LINE) t = `${t.slice(0, MAX_LINE - 1).trimEnd()}…`;
  if (t.length < 4) return { ok: false, reason: 'too short to mean anything' };
  for (const [reason, re] of REJECT_LINE) if (re.test(t)) return { ok: false, reason };
  return { ok: true, text: t };
}

/**
 * The initiative governor.
 *
 * @param {object}   o
 * @param {object}   o.awareness   { situation(), timeline() }
 * @param {Function} o.complete    (messages, opts) => Promise<{content}> - one plain completion
 * @param {Function} [o.settings]  () => { enabled, level, maxPerHour, minGapMinutes, quietHours, speak }
 * @param {Function} [o.canSee]    () => boolean - the awareness permission
 * @param {Function} [o.isBusy]    () => boolean - a turn is already running
 * @param {Function} [o.onInitiate] (text, meta) => void - where a spoken line goes
 * @param {Function} [o.facts]     () => string[] - a few things Helix remembers
 * @param {Function} [o.now]       clock
 * @param {number}   [o.tickMs]    how often the policy is evaluated
 */
function createInitiative({
  awareness,
  complete,
  settings = () => ({}),
  canSee = () => true,
  isBusy = () => false,
  onInitiate = () => {},
  facts = () => [],
  now = Date.now,
  tickMs = 15000,
  log = (msg) => console.warn(`[Helix proactive] ${msg}`)
} = {}) {
  let timer = null;
  let running = false;
  let lastSpokenAt = null;
  let lastText = null;
  let lastError = null;
  let lastSpokenKey = null;      // the window we have already remarked on
  let spokenAt = [];             // timestamps, for the hourly budget
  let skips = {};                // why it stayed quiet, for the System page
  let composing = false;

  const skip = (reason) => { skips[reason] = (skips[reason] || 0) + 1; };

  function budget(nowMs) {
    spokenAt = spokenAt.filter((t) => nowMs - t < 3600000);
    return spokenAt.length;
  }

  /** Everything that must be true before a model is even asked. */
  function gate() {
    const s = settings() || {};
    if (!s.enabled) return { ok: false, reason: 'turned off' };
    if (!canSee()) return { ok: false, reason: 'awareness off' };
    if (isBusy()) return { ok: false, reason: 'already working on something' };
    if (inQuietHours(s.quietHours && s.quietHours.from, s.quietHours && s.quietHours.to, new Date(now()))) {
      return { ok: false, reason: 'quiet hours' };
    }
    const at = now();
    if (budget(at) >= (s.maxPerHour || 6)) return { ok: false, reason: 'hourly limit reached' };
    if (lastSpokenAt && at - lastSpokenAt < (s.minGapMinutes || 5) * 60000) return { ok: false, reason: 'too soon after the last one' };
    const situation = awareness.situation();
    if (!situation) return { ok: false, reason: 'nothing seen yet' };
    if (situation.away) return { ok: false, reason: 'the user is away' };
    if (BUSY_APPS.test(situation.app)) return { ok: false, reason: 'a call or a film is on' };
    return { ok: true, situation, settings: s };
  }

  /** Would commenting on this window be welcome, or is it noise? */
  function worthCommenting(situation, s) {
    if (s.level === FACTS_ONLY) return 'comments are off at this level';
    const key = `${situation.app}~${situation.title}`;
    if (key === lastSpokenKey) return 'already spoken about this window';
    if (situation.idleSec > 120) return 'the user is not touching anything';
    const settle = SETTLE_MS[s.level] || SETTLE_MS.balanced;
    if (situation.focusSeconds * 1000 < settle) return 'they may just be passing through';
    return null;
  }

  function prompt(situation) {
    const lines = awareness.timeline(60)
      .filter((e) => !(e.app === situation.app && e.title === situation.title))
      .slice(-5)
      .map((e) => `  - ${e.title ? `${e.app} — ${e.title}` : e.app} for ${human(e.seconds)}`);
    const remembered = (facts() || []).slice(0, 6).map((f) => `  - ${f}`);
    return [
      {
        role: 'system',
        content:
`You are Helix, a companion that keeps an eye on the user's work on their PC and occasionally says something first, the way a perceptive assistant would.

You cannot act on the machine. You can talk, observe, suggest and offer - nothing more. Never imply you have done, changed, opened, fixed or deleted anything.

What you can see:
  In front now: ${situation.title ? `${situation.app} — ${situation.title}` : situation.app}, for ${human(situation.focusSeconds)}
  That app in front for ${human(situation.appSeconds)}
  Idle for ${human(situation.idleSec)}
${lines.length ? `Just before that:\n${lines.join('\n')}` : '  Nothing else recent.'}
${remembered.length ? `What you remember about the user:\n${remembered.join('\n')}` : ''}

Reply with ONE short line you might say right now: a genuinely useful observation, a gentle nudge, or a small offer. Speak directly to the user, in your own voice, at most two sentences and under ${MAX_LINE} characters. Be specific about what you can see, never generic encouragement, and never mention that you are watching or monitoring.

If there is nothing here worth interrupting for, reply with exactly: SILENT`
      },
      { role: 'user', content: 'Anything worth saying?' }
    ];
  }

  async function compose(situation, s) {
    if (composing) return { skipped: 'already composing' };
    composing = true;
    try {
      const res = await complete(prompt(situation), { maxTokens: 80, temperature: 0.7 });
      const verdict = acceptLine(res && res.content);
      if (!verdict.ok) { skip(verdict.reason); return { skipped: verdict.reason }; }
      lastSpokenKey = `${situation.app}~${situation.title}`;
      lastSpokenAt = now();
      lastText = verdict.text;
      spokenAt.push(lastSpokenAt);
      lastError = null;
      onInitiate(verdict.text, { via: 'awareness', app: situation.app, title: situation.title, mode: 'perception', speak: s.speak !== false });
      return { spoken: verdict.text };
    } catch (err) {
      lastError = err.message;
      log(`could not compose a line: ${err.message}`);
      return { error: err.message };
    } finally {
      composing = false;
    }
  }

  /** Evaluate the policy once. The scheduler calls this; tests call it directly. */
  async function tick() {
    const g = gate();
    if (!g.ok) { skip(g.reason); return { skipped: g.reason }; }
    const no = worthCommenting(g.situation, g.settings);
    if (no) { skip(no); return { skipped: no }; }
    return compose(g.situation, g.settings);
  }

  /**
   * Say something the user already asked for - a due reminder, a task that stalled.
   * These are facts, not observations, so they skip the model and the quiet-hours
   * rule: the user set them up, and a reminder that arrives silently is useless.
   */
  function note(text, meta = {}) {
    const line = String(text || '').trim();
    if (!line) return { skipped: 'nothing to say' };
    const verdict = acceptLine(line);
    if (!verdict.ok) { skip(verdict.reason); return { skipped: verdict.reason }; }
    lastSpokenAt = now();
    lastText = verdict.text;
    spokenAt.push(lastSpokenAt);
    onInitiate(verdict.text, { via: 'note', speak: (settings() || {}).speak !== false, ...meta });
    return { spoken: verdict.text };
  }

  function start() {
    if (running) return { running: true };
    running = true;
    timer = setInterval(() => { tick().catch((err) => log(err.message)); }, tickMs);
    if (timer.unref) timer.unref();
    return { running: true };
  }

  function stop() {
    running = false;
    if (timer) { clearInterval(timer); timer = null; }
    return { running: false };
  }

  /** Forget what it has already spoken about (a new conversation, or a reset). */
  function reset() {
    lastSpokenKey = null;
    spokenAt = [];
    skips = {};
    lastText = null;
    return true;
  }

  function status() {
    const s = settings() || {};
    return {
      running,
      enabled: !!s.enabled,
      level: s.level || 'balanced',
      canSee: canSee(),
      lastSpokenAt,
      lastText,
      lastError,
      spokenLastHour: budget(now()),
      maxPerHour: s.maxPerHour || 6,
      quietNow: inQuietHours(s.quietHours && s.quietHours.from, s.quietHours && s.quietHours.to, new Date(now())),
      skips
    };
  }

  return { tick, note, start, stop, reset, status, get running() { return running; } };
}

module.exports = { createInitiative, inQuietHours, acceptLine, BUSY_APPS, SETTLE_MS, MAX_LINE };
