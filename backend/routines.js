// Helix - Scheduled Routines / Reminders Engine (free, offline)
// Parses natural-language times, fires due routines, and can speak or
// notify through the existing tray/window channels.

const fs = require('fs');
const path = require('path');

// Same rule as memory and sessions: HELIX_DATA_DIR wins, so tests and portable
// installs never write reminders into the repository.
const DATA_DIR = process.env.HELIX_DATA_DIR || path.join(__dirname, '..', 'data');
const routinesFile = () => path.join(DATA_DIR, 'routines.json');

let timer = null;
let onFire = () => {};

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadRoutines() {
  ensureDir();
  try {
    const file = routinesFile();
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (err) {
    console.error('Failed to load routines:', err.message);
  }
  return [];
}

function saveRoutines(routines) {
  ensureDir();
  const file = routinesFile();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(routines, null, 2));
  fs.renameSync(tmp, file);
}

/**
 * Parse a natural-language time expression into a timestamp.
 * Supports: "in 5 minutes", "in 2 hours", "in 30 seconds", "at 15:30",
 * "at 9am", "tomorrow at 8am", plus weekday names ("monday at 9").
 * Returns null when nothing could be parsed.
 */
function parseWhen(text) {
  if (!text) return null;
  const s = String(text).toLowerCase().trim();
  const now = new Date();

  let m = s.match(/in\s+(\d+(?:\.\d+)?)\s*(second|sec|minute|min|hour|hr|day)s?/);
  if (m) {
    const amount = parseFloat(m[1]);
    const unit = m[2];
    const ms = {
      second: 1000,
      sec: 1000,
      minute: 60000,
      min: 60000,
      hour: 3600000,
      hr: 3600000,
      day: 86400000
    }[unit];
    return new Date(now.getTime() + amount * ms);
  }

  const timeRe = /(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/;
  const hasClock = /\b(at\s+)?\d{1,2}(:\d{2})?\s*(am|pm)?\b/.test(s) && /\d/.test(s);

  if (hasClock) {
    m = s.match(timeRe);
    if (m) {
      let hour = parseInt(m[1], 10);
      const minute = m[2] ? parseInt(m[2], 10) : 0;
      const meridiem = m[3];
      if (meridiem === 'pm' && hour < 12) hour += 12;
      if (meridiem === 'am' && hour === 12) hour = 0;
      if (hour > 23 || minute > 59) return null;

      const target = new Date(now);
      target.setHours(hour, minute, 0, 0);

      if (/tomorrow/.test(s)) {
        target.setDate(target.getDate() + 1);
      } else {
        const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
        const dayIdx = days.findIndex((d) => s.includes(d));
        if (dayIdx >= 0) {
          let delta = dayIdx - target.getDay();
          if (delta <= 0) delta += 7;
          target.setDate(target.getDate() + delta);
        } else if (target.getTime() <= now.getTime()) {
          target.setDate(target.getDate() + 1);
        }
      }
      return target;
    }
  }

  if (/\btomorrow\b/.test(s)) {
    const target = new Date(now);
    target.setDate(target.getDate() + 1);
    target.setHours(9, 0, 0, 0);
    return target;
  }

  return null;
}

function addRoutine({ task, when, label = null }) {
  const routines = loadRoutines();
  const fireAt = parseWhen(when);
  if (!fireAt) {
    throw new Error(`Could not understand the time "${when}". Try "in 10 minutes", "at 15:30", or "tomorrow at 9am".`);
  }

  const routine = {
    id: `rt_${Date.now()}`,
    task,
    label: label || task,
    when,
    fireAt: fireAt.toISOString(),
    fired: false,
    createdAt: new Date().toISOString()
  };
  routines.push(routine);
  saveRoutines(routines);
  return routine;
}

function listRoutines() {
  return loadRoutines().map((r) => ({ ...r, fireAtLabel: new Date(r.fireAt).toLocaleString() }));
}

function removeRoutine(id) {
  const routines = loadRoutines();
  const next = routines.filter((r) => r.id !== id);
  if (next.length === routines.length) return false;
  saveRoutines(next);
  return true;
}

function dueRoutines() {
  const now = Date.now();
  return loadRoutines().filter((r) => !r.fired && new Date(r.fireAt).getTime() <= now);
}

function markFired(id) {
  const routines = loadRoutines();
  const r = routines.find((x) => x.id === id);
  if (!r) return;
  r.fired = true;
  r.firedAt = new Date().toISOString();
  saveRoutines(routines);
}

/**
 * Start the one-minute polling loop. onFire(routine) is called for each due routine.
 */
function startScheduler(callback = () => {}) {
  onFire = callback;
  stopScheduler();
  timer = setInterval(() => {
    for (const r of dueRoutines()) {
      markFired(r.id);
      try {
        onFire(r);
      } catch (err) {
        console.error('Routine handler failed:', err.message);
      }
    }
  }, 15000);
  if (timer.unref) timer.unref();
  return true;
}

function stopScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = {
  parseWhen,
  addRoutine,
  listRoutines,
  removeRoutine,
  dueRoutines,
  markFired,
  startScheduler,
  stopScheduler,
  loadRoutines
};