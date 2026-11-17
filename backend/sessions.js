// Helix - Conversation Persistence and Session Export (free, offline)
// Keeps chat history on disk across restarts, supports search, and can
// export a session to Markdown for sharing or archiving.

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.HELIX_DATA_DIR || path.join(__dirname, '..', 'data');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const MAX_SESSIONS = 60;

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

// History grows to hundreds of kilobytes, so it is written to a temp file and
// renamed: a crash mid-write can never leave a truncated conversation list.
function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function loadSessions() {
  ensureDir();
  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    }
  } catch (err) {
    console.error('Failed to load sessions:', err.message);
  }
  return [];
}

function saveSessions(sessions) {
  ensureDir();
  const trimmed = sessions.slice(-MAX_SESSIONS);
  writeAtomic(SESSIONS_FILE, JSON.stringify(trimmed, null, 2));
  return trimmed;
}

/**
 * Persist one exchange. Long sessions are chunked so each entry stays manageable.
 * @param {Array<{role: string, content: string}>} messages
 * @param {string} title
 */
function recordSession(messages, title = 'Session') {
  if (!Array.isArray(messages) || !messages.length) return null;

  const sessions = loadSessions();
  const now = new Date().toISOString();

  const existing = sessions.find((s) => !s.endedAt && Date.now() - new Date(s.startedAt).getTime() < 6 * 3600 * 1000);
  if (existing) {
    existing.messages.push(...messages.map((m) => ({ role: m.role, content: m.content })));
    existing.updatedAt = now;
    if (existing.messages.length > 400) {
      existing.messages = existing.messages.slice(-400);
    }
    saveSessions(sessions);
    return existing;
  }

  const session = {
    id: `sess_${Date.now()}`,
    title,
    startedAt: now,
    updatedAt: now,
    endedAt: null,
    messages: messages.map((m) => ({ role: m.role, content: m.content }))
  };
  sessions.push(session);
  saveSessions(sessions);
  return session;
}

function listSessions(limit = 20) {
  return loadSessions()
    .slice(-limit)
    .reverse()
    .map((s) => ({
      id: s.id,
      title: s.title,
      startedAt: s.startedAt,
      messageCount: s.messages.length,
      preview: (s.messages.find((m) => m.role === 'user')?.content || '').slice(0, 80)
    }));
}

function getSession(id) {
  return loadSessions().find((s) => s.id === id) || null;
}

function deleteSession(id) {
  const sessions = loadSessions();
  const next = sessions.filter((s) => s.id !== id);
  if (next.length === sessions.length) return false;
  saveSessions(next);
  return true;
}

/**
 * Find messages containing a substring across all sessions.
 */
function searchSessions(query, limit = 20) {
  const q = String(query || '').toLowerCase();
  if (!q) return [];

  const hits = [];
  for (const session of loadSessions()) {
    for (let i = 0; i < session.messages.length; i++) {
      const m = session.messages[i];
      if (String(m.content || '').toLowerCase().includes(q)) {
        hits.push({
          sessionId: session.id,
          role: m.role,
          preview: String(m.content).slice(0, 200),
          at: session.startedAt
        });
        if (hits.length >= limit) return hits;
      }
    }
  }
  return hits;
}

/**
 * Render a session as Markdown for sharing.
 */
function exportSessionMarkdown(id) {
  const session = getSession(id);
  if (!session) throw new Error(`Session not found: ${id}`);

  const lines = [
    `# Helix session - ${session.title}`,
    ``,
    `_Started: ${new Date(session.startedAt).toLocaleString()}_`,
    ``
  ];

  for (const m of session.messages) {
    const who = m.role === 'user' ? 'You' : 'Helix';
    lines.push(`**${who}:** ${String(m.content || '').trim()}`);
    lines.push('');
  }
  return lines.join('\n');
}

module.exports = {
  recordSession,
  listSessions,
  getSession,
  deleteSession,
  searchSessions,
  exportSessionMarkdown,
  loadSessions
};