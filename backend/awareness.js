// Helix - Ambient awareness
// PERCEPTION ONLY. This module watches which window is in front on Windows and
// keeps a short, in-memory timeline of what the user has been doing. It decides
// nothing and says nothing: proactive.js decides whether to speak first, agent.js
// decides what a reply looks like, and the guard decides what may run. If a change
// in here needs to know what should happen next, it belongs in one of those.
//
// One long-lived PowerShell process reads the foreground window through user32
// (GetForegroundWindow / GetWindowText / GetWindowThreadProcessId) and the user's
// idle time (GetLastInputInfo), then prints one line per tick. Measured on this PC:
// ~730 ms once for the Add-Type compile, then a line every 2 s at effectively no
// cost. Spawning per poll costs ~700-800 ms each time, which is why the process
// is long-lived rather than restarted.
//
// What the user is looking at is the most personal thing Helix can know, so:
//   - window titles are redacted here, before they leave this module;
//   - they live in a ring buffer in memory and are dropped when Helix quits;
//   - nothing is written to disk unless the caller passes a persistPath;
//   - the learner never sees them (it is only ever given the user's own words).
const fs = require('fs');
const path = require('path');

// ── Sensor script ─────────────────────────────────────────
// One compilation, then a loop. `~` separates the fields because a window title
// can contain anything else.
const SENSOR_SCRIPT = `
Add-Type -Namespace HelixWin -Name U -MemberDefinition @"
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder t, int c);
[DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(System.IntPtr h, out int pid);
[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
"@
$sb = New-Object System.Text.StringBuilder 512
$lii = New-Object HelixWin.U+LASTINPUTINFO
$lii.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($lii)
while ($true) {
  $h = [HelixWin.U]::GetForegroundWindow()
  [void]$sb.Clear()
  [void][HelixWin.U]::GetWindowText($h, $sb, 512)
  $hpid = 0
  [void][HelixWin.U]::GetWindowThreadProcessId($h, [ref]$hpid)
  $p = Get-Process -Id $hpid -ErrorAction SilentlyContinue
  [void][HelixWin.U]::GetLastInputInfo([ref]$lii)
  $idle = [Environment]::TickCount - $lii.dwTime
  "$($sb.ToString())~$($p.ProcessName)~$([math]::Round($idle/1000,1))"
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds __INTERVAL__
}
`;

// ── Redaction ─────────────────────────────────────────────
// Credential-looking URL parameters, and titles that name something secret, never
// leave this module. The rule mirrors backend/desktop.js: a name that looks like a
// secret is hidden rather than shown.
const CREDENTIAL_PARAM = /([?&;](?:access_token|id_token|token|api_?key|key|code|auth|session|password|secret|signature|sig)=)[^&\s]*/gi;
const SECRET_HINT = /(\.env\b|config\.json|id_rsa|credential|passwd|password|login data|cookies?|secrets?\b|api[ _-]?key|bearer\s|private key)/i;
const PRIVATE_APPS = /(keepass|1password|bitwarden|lastpass|dashlane|keychain|proton ?pass|enpass|roboform|authenticator|bank|wallet|metamask)/i;
// Windows shows one of these when nobody is at the machine.
const AWAY_APPS = /^(lockapp|logonui|screensaver|winlogon)$/i;
const MAX_TITLE = 120;
const MAX_APP = 60;

/** Strip a window title and app name down to something safe to show a model. */
function redact(title, app) {
  const rawApp = String(app || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_APP);
  if (PRIVATE_APPS.test(rawApp)) return { app: 'a private app', title: '' };
  let t = String(title || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (PRIVATE_APPS.test(t)) return { app: rawApp || 'a private app', title: '' };
  t = t.replace(CREDENTIAL_PARAM, '$1…');
  // A title naming a key file, a config, or a token tells us nothing useful and
  // could be sensitive, so the app is kept and the title dropped.
  if (SECRET_HINT.test(t)) t = '';
  return { app: rawApp, title: t.slice(0, MAX_TITLE) };
}

/** One sensor line -> a sample, or null when the line is not one. */
function parseLine(line) {
  const s = String(line || '').replace(/\r$/, '').trim();
  if (!s || s.indexOf('~') < 0) return null;
  const parts = s.split('~');
  if (parts.length < 3) return null;
  const idle = Number(parts[parts.length - 1]);
  const app = parts[parts.length - 2].trim();
  const title = parts.slice(0, parts.length - 2).join('~').trim();
  if (!Number.isFinite(idle)) return null;
  return { title, app, idleSec: Math.max(0, idle) };
}

// ── Time helpers ──────────────────────────────────────────
const AWAY_AFTER_SEC = 300;   // idle this long and the user is elsewhere
const MIN_PERSIST_SEC = 5;    // do not record flashes of a window

function human(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

const label = (e) => (e.title ? `${e.app} — ${e.title}` : e.app);

/**
 * The awareness tracker.
 *
 * @param {object}   o
 * @param {Function} o.spawn        child_process.spawn (injected so tests need no PowerShell)
 * @param {Function} [o.now]        clock, for deterministic tests
 * @param {number}   [o.timelineMinutes] how far back the timeline keeps episodes
 * @param {string}   [o.persistPath] write episodes here as JSON lines (absent = memory only)
 * @param {number}   [o.intervalMs] sensor tick, default 2000
 * @param {number}   [o.restartBaseMs] first restart delay for a dead sensor
 * @param {Function} [o.log]        (line) => void, for diagnostics
 */
function createAwareness({
  spawn,
  now = Date.now,
  timelineMinutes = 60,
  persistPath = null,
  intervalMs = 2000,
  restartBaseMs = 2000,
  log = (msg) => console.warn(`[Helix awareness] ${msg}`)
} = {}) {
  const MAX_EPISODES = 400;
  const MAX_BACKOFF_MS = 60000;

  let child = null;
  let stopping = false;
  let running = false;
  let restartTimer = null;
  let backoffMs = restartBaseMs;
  let startedAt = null;
  let ticks = 0;
  let misses = 0;
  let lastError = null;
  let buffer = '';
  let episodes = [];
  let last = null;          // most recent accepted sample: { app, title, idleSec, at }

  const clearRestart = () => { if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; } };

  function prune(at) {
    if (!timelineMinutes || timelineMinutes <= 0) return;
    const cutoff = at - timelineMinutes * 60000;
    // The episode in progress is always kept, even when the user walked away in it.
    while (episodes.length > 2 && episodes[0].until < cutoff) episodes.shift();
    if (episodes.length > MAX_EPISODES) episodes.splice(0, episodes.length - MAX_EPISODES);
  }

  function persist(episode) {
    if (!persistPath || !episode || episode.seconds < MIN_PERSIST_SEC) return;
    try {
      fs.mkdirSync(path.dirname(persistPath), { recursive: true });
      fs.appendFileSync(persistPath, JSON.stringify({
        ts: new Date(episode.since).toISOString(),
        until: new Date(episode.until).toISOString(),
        app: episode.app,
        title: episode.title,
        seconds: Math.round(episode.seconds)
      }) + '\n', 'utf8');
    } catch (err) { lastError = `could not record: ${err.message}`; }
  }

  /**
   * Accept one sample. This is the whole of the perception logic, reached both by
   * the sensor's output and directly by tests.
   */
  function observe(sample, at = now()) {
    if (!sample || typeof sample !== 'object') { misses++; return false; }
    const { app, title } = redact(sample.title, sample.app);
    const idleSec = Number.isFinite(sample.idleSec) ? sample.idleSec : 0;
    if (!app) { misses++; last = { app: '', title: '', idleSec, at }; return false; }
    ticks++;
    last = { app, title, idleSec, at };
    const current = episodes[episodes.length - 1];
    if (current && current.app === app && current.title === title) {
      current.until = at;
      current.seconds = (at - current.since) / 1000;
    } else {
      // The previous window was in front until this moment, so its visit ends
      // here. Without this a window you switched away from would still read as
      // zero seconds long, and a one-off visit would never be recorded.
      if (current) {
        current.until = at;
        current.seconds = (at - current.since) / 1000;
        persist(current);
      }
      episodes.push({ app, title, since: at, until: at, seconds: 0 });
    }
    prune(at);
    return true;
  }

  function handleLine(line) {
    const sample = parseLine(line);
    if (!sample) { misses++; return; }
    observe(sample);
  }

  function onData(chunk) {
    buffer += chunk.toString();
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      handleLine(line);
    }
    // A sensor that never emits a newline cannot be allowed to grow the buffer.
    if (buffer.length > 8192) buffer = buffer.slice(-2048);
  }

  function scheduleRestart() {
    if (stopping || !running || restartTimer) return;
    const wait = Math.min(backoffMs, MAX_BACKOFF_MS);
    restartTimer = setTimeout(() => { restartTimer = null; launch(); }, wait);
    if (restartTimer.unref) restartTimer.unref();
    backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
  }

  function launch() {
    if (!spawn) { lastError = 'no sensor available'; return; }
    try {
      child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', SENSOR_SCRIPT.replace('__INTERVAL__', String(intervalMs))],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      lastError = err.message;
      child = null;
      scheduleRestart();
      return;
    }
    lastError = null;
    backoffMs = restartBaseMs;
    if (child.stdout) child.stdout.on('data', onData);
    if (child.stderr) child.stderr.on('data', (d) => { lastError = String(d).trim().slice(0, 200) || lastError; });
    child.on('error', (err) => { lastError = err.message; child = null; scheduleRestart(); });
    child.on('exit', (code) => {
      child = null;
      if (stopping) return;
      if (code !== 0 && code !== null) lastError = `sensor stopped (exit ${code})`;
      scheduleRestart();
    });
  }

  function start() {
    if (running) return { running: true };
    running = true;
    stopping = false;
    startedAt = now();
    launch();
    return { running: true };
  }

  function stop() {
    stopping = true;
    running = false;
    clearRestart();
    buffer = '';
    if (child) {
      try { child.removeAllListeners?.('exit'); child.kill(); } catch { /* already gone */ }
      child = null;
    }
    startedAt = null;
    return { running: false };
  }

  function clear() {
    episodes = [];
    last = null;
    ticks = 0;
    misses = 0;
    return true;
  }

  /** How far back the timeline keeps episodes. Applied live from Settings. */
  function setTimelineMinutes(minutes) {
    const n = Number(minutes);
    if (Number.isFinite(n) && n > 0) timelineMinutes = n;
    return timelineMinutes;
  }

  /** Where settled visits are written, or null for memory only. Applied live. */
  function setPersistPath(p) {
    persistPath = p ? String(p) : null;
    return persistPath;
  }

  /** What the user is doing right now, or null when nothing has been seen yet. */
  function situation() {
    if (!running || !last || !last.app) return null;
    const at = now();
    const current = episodes[episodes.length - 1];
    const focusSeconds = current ? (at - current.since) / 1000 : 0;
    // How long this app has been in front, across consecutive episodes of it.
    let appSeconds = 0;
    for (let i = episodes.length - 1; i >= 0; i--) {
      if (episodes[i].app !== last.app) break;
      appSeconds += i === episodes.length - 1 ? focusSeconds : episodes[i].seconds;
    }
    return {
      app: last.app,
      title: last.title,
      idleSec: last.idleSec,
      away: last.idleSec >= AWAY_AFTER_SEC || AWAY_APPS.test(last.app),
      focusSeconds,
      appSeconds,
      since: current ? current.since : last.at,
      seenAt: last.at
    };
  }

  /** The last `minutes` of focus, oldest first, merged into readable visits. */
  function timeline(minutes = 30) {
    if (!running) return [];
    const at = now();
    const cutoff = at - Math.max(0, minutes) * 60000;
    const recent = episodes.filter((e) => e.until >= cutoff);
    const merged = [];
    for (const e of recent) {
      const previous = merged[merged.length - 1];
      if (previous && previous.app === e.app && previous.title === e.title) {
        previous.until = e.until;
        previous.seconds = (previous.until - previous.since) / 1000;
        continue;
      }
      merged.push({ app: e.app, title: e.title, since: e.since, until: e.until, seconds: e.seconds });
    }
    return merged;
  }

  /**
   * A compact block for the system prompt. Returns '' when there is nothing to
   * say, so a turn with awareness off or nothing seen is unchanged.
   */
  function promptBlock() {
    const s = situation();
    if (!s) return '';
    const lines = [`In front right now: ${label(s)} (for ${human(s.focusSeconds)})`];
    if (s.appSeconds > s.focusSeconds + 30) lines.push(`That app has been in front for ${human(s.appSeconds)}.`);
    if (s.away) lines.push(`Nobody has touched the keyboard or mouse for ${human(s.idleSec)}, so the user is probably away.`);
    const before = timeline(45).filter((e) => !(e.app === s.app && e.title === s.title)).slice(-5);
    if (before.length) {
      lines.push('Shortly before that, in order:');
      for (const e of before) lines.push(`  - ${label(e)} for ${human(e.seconds)}`);
    }
    return lines.join('\n');
  }

  function status() {
    return {
      running,
      pid: child && child.pid ? child.pid : null,
      startedAt,
      ticks,
      misses,
      lastError,
      episodes: episodes.length,
      situation: situation()
    };
  }

  return {
    start, stop, clear, observe, situation, timeline, promptBlock, status,
    setTimelineMinutes, setPersistPath,
    get running() { return running; },
    get intervalMs() { return intervalMs; }
  };
}

module.exports = {
  createAwareness, parseLine, redact, human, SENSOR_SCRIPT,
  AWAY_AFTER_SEC, AWAY_APPS, PRIVATE_APPS, SECRET_HINT, CREDENTIAL_PARAM
};
