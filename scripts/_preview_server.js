// Throwaway preview server for visual review only.
// Serves the built desktop bundle and the chat window over http, and injects a
// stub window.helix bridge (the real one comes from Electron's preload, which
// does not exist in a plain browser). Delete this file when the review is done.
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const mounts = {
  '/desktop': path.join(root, 'desktop', 'dist'),
  '/chat': path.join(root, 'public'),
};
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

const STUB = `(function () {
  var now = Date.now();
  var iso = new Date(now - 3600000).toISOString();
  var settings = {
    botName: 'Helix', avatar: 'classic', model: 'mistral-large-latest', visionModel: 'pixtral-large-latest',
    wakeWords: ['helix'], useLocalLlm: false, userName: 'Alex',
    persona: { preset: 'friendly', humor: 0.6, formality: 0.4, empathy: 0.6, proactiveness: 0.4, creativity: 0.5, custom: '' },
    permissions: { microphone: true, screen: true, files: true, computer: false, camera: false, awareness: false },
    awareness: { timelineMinutes: 30, persist: false },
    proactive: { enabled: false, level: 'balanced', maxPerHour: 3, minGapMinutes: 20, quietHours: { from: '22:00', to: '08:00' }, speak: true },
    privacy: { privateSession: false },
    retention: { logDays: 14 },
    desktop: { companion: 'avatar' },
    pet: { speakReplies: true, wanderIdle: true, showMoodLabel: true },
    voice: { kokoroVoice: 'af_heart', streamReplies: true, trimSilence: true },
    providers: { order: ['mistral', 'openrouter', 'custom'], customBaseUrl: '', customModel: '', customVision: false },
    agent: { maxSteps: 12, persistRuns: true },
    learning: { enabled: true },
    safety: { strict: true, inPageApprovals: true },
    ui: { alwaysOnTop: false, desktopZoom: 100, reduceMotion: false, theme: 'dark', onboarded: true },
    startup: { launchAtLogin: false, openDesktop: true }
  };
  var options = {
    avatars: ['classic', 'bolt', 'nova'],
    avatarLabels: { classic: 'Classic', bolt: 'Bolt', nova: 'Nova' },
    voices: ['af_heart', 'af_bella', 'am_adam', 'bf_emma'],
    personas: {
      friendly: { label: 'Friendly', blurb: 'Warm and upbeat.', traits: { humor: 0.6, formality: 0.4, empathy: 0.6, proactiveness: 0.4, creativity: 0.5 }, style: 'casual' },
      professional: { label: 'Professional', blurb: 'Direct and precise.', traits: { humor: 0.2, formality: 0.8, empathy: 0.4, proactiveness: 0.3, creativity: 0.4 }, style: 'formal' },
      playful: { label: 'Playful', blurb: 'Jokes included.', traits: { humor: 0.9, formality: 0.2, empathy: 0.6, proactiveness: 0.5, creativity: 0.8 }, style: 'casual' },
      concise: { label: 'Concise', blurb: 'Short answers only.', traits: { humor: 0.3, formality: 0.6, empathy: 0.4, proactiveness: 0.2, creativity: 0.3 }, style: 'terse' }
    },
    providers: ['mistral', 'openrouter', 'custom'],
    providerLabels: { mistral: 'Mistral', openrouter: 'OpenRouter', custom: 'Custom' }
  };
  var keys = { mistral: true, openrouter: false, custom: false };
  var about = { version: '1.4.0', platform: 'win32', dataDir: 'C:\\\\Users\\\\admin\\\\.helix', envPath: '.env' };
  var system = {
    snapshot: { cpu: 23, cpuCount: 8, cpuModel: 'Intel Core i7-10700', memory: { total: 17179869184, used: 7516192768 }, appMemory: 314572800, disk: { total: 512110190592, free: 214748364800, used: 297361825792 }, network: true, uptime: 86400, host: 'DESKTOP-A1', platform: 'win32' },
    runtime: { lastProvider: 'mistral', lastMs: 840, lastError: null, requests: 12 },
    services: {
      model: { model: 'mistral-large-latest', provider: 'mistral', useLocal: false, providers: [ { id: 'mistral', label: 'Mistral', configured: true, usable: true }, { id: 'openrouter', label: 'OpenRouter', configured: false, usable: false }, { id: 'custom', label: 'Custom', configured: false, usable: false } ], order: ['mistral', 'openrouter', 'custom'], ready: ['mistral'], customModel: '' },
      local: { running: false, detail: null },
      voice: { kokoro: true, vad: { mode: 'silero', model: 'v5', detail: 'ready' }, live: null },
      speech: { whisper: true },
      vision: { key: true, allowed: true },
      computer: { shell: 'powershell', allowed: false },
      memory: { facts: 4 },
      reminders: { count: 2 },
      sessions: { count: 3 }
    }
  };
  var api = {
    settingsGet: function () { return Promise.resolve({ settings: settings, options: options, keys: keys, about: about }); },
    settingsSet: function () { return Promise.resolve({ success: true, errors: {}, settings: settings }); },
    getConfig: function () { return Promise.resolve({ botName: 'Helix', avatar: 'classic', theme: 'dark', userName: 'Alex' }); },
    getSystemInfo: function () { return Promise.resolve(system); },
    desktopSystem: function () { return Promise.resolve(system); },
    chatState: function () { return Promise.resolve({ messages: [ { id: 'm1', role: 'user', text: 'Hey Helix, how does the new desktop look?', content: 'Hey Helix, how does the new desktop look?', ts: now - 600000 }, { id: 'm2', role: 'assistant', text: 'Calmer, cleaner and easier to read. Want the guided tour?', content: 'Calmer, cleaner and easier to read. Want the guided tour?', ts: now - 540000 } ], running: null, streaming: '', steps: [] }); },
    chatNew: function () { return Promise.resolve({ success: true }); },
    chatLoad: function () { return Promise.resolve({ success: true }); },
    chatAgent: function () { return Promise.resolve({ success: true, result: { text: 'Preview reply from the stub bridge.', toolsUsed: [] } }); },
    sessionList: function () { return Promise.resolve({ success: true, sessions: [ { id: 's1', title: 'Project planning', startedAt: iso, messageCount: 12, preview: 'Hey Helix...' }, { id: 's2', title: 'Weekend ideas', startedAt: iso, messageCount: 5, preview: 'Any plans?' } ] }); },
    sessionGet: function () { return Promise.resolve({ success: true, session: { id: 's1', title: 'Project planning', messages: [] } }); },
    tasksList: function () { return Promise.resolve({ success: true, tasks: [] }); },
    routineList: function () { return Promise.resolve({ success: true, routines: [] }); },
    memoryList: function () { return Promise.resolve([ { id: 'f1', fact: 'Alex prefers dark themes and terse answers.', category: 'preference', importance: 7, seen: 3, source: 'chat', updatedAt: iso } ]); },
    toolsList: function () { return Promise.resolve([]); },
    auditRecent: function () { return Promise.resolve([]); },
    awarenessStatus: function () { return Promise.resolve({ success: true, enabled: false, running: false, ticks: 0, lastError: null, persist: false, timelineMinutes: 30, situation: null, recent: [] }); },
    proactiveStatus: function () { return Promise.resolve({ success: true, running: false, enabled: false, level: 'balanced', canSee: false, lastSpokenAt: null, lastText: null, lastError: null, spokenLastHour: 0, maxPerHour: 3, quietNow: false, skips: {} }); },
    providersStatus: function () { return Promise.resolve({ success: true, summary: { order: ['mistral', 'openrouter', 'custom'], customBaseUrl: '', customModel: '', customVision: false, providers: [ { id: 'mistral', label: 'Mistral', model: 'mistral-large-latest', visionCapable: true, docsUrl: 'https://docs.mistral.ai', configured: true, usable: true }, { id: 'openrouter', label: 'OpenRouter', model: '', visionCapable: false, docsUrl: 'https://openrouter.ai', configured: false, usable: false }, { id: 'custom', label: 'Custom', model: '', visionCapable: false, docsUrl: '', configured: false, usable: false } ] }, keys: keys, envPath: '.env' }); },
    localLlmStatus: function () { return Promise.resolve({ success: true, running: false, detail: null }); },
    filesRoots: function () { return Promise.resolve({ success: true, roots: [ { id: 'home', label: 'Home', path: 'C:\\\\Users\\\\admin' } ] }); },
    filesList: function () { return Promise.resolve({ success: true, path: 'C:\\\\Users\\\\admin', parent: null, entries: [], truncated: false }); },
    desktopStorage: function () { return Promise.resolve({ success: true, sizes: { memory: 412, sessions: 1204, runs: 0, logs: 88 } }); },
    desktopScreenCapture: function () { return Promise.resolve({ success: false, error: 'Screen capture needs the real Electron app.' }); },
    desktopScreenAnalyze: function () { return Promise.resolve({ success: false, error: 'Screen analysis needs the real Electron app.' }); },
    desktopImageAnalyze: function () { return Promise.resolve({ success: false, error: 'Image analysis needs the real Electron app.' }); },
    whisperStatus: function () { return Promise.resolve({ success: true, ready: true }); },
    voiceLiveStatus: function () { return Promise.resolve({ success: true, state: 'idle', mode: 'push' }); }
  };
  window.helix = new Proxy(api, {
    get: function (target, key) {
      if (key in target) return target[key];
      return function () { return Promise.resolve({ success: true }); };
    }
  });
})();`;

http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { res.writeHead(400); res.end(); return; }
  if (url === '/_stub.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(STUB);
    return;
  }
  let file = null;
  for (const [mount, dir] of Object.entries(mounts)) {
    if (url === mount || url === mount + '/') { file = path.join(dir, 'index.html'); break; }
    if (url.startsWith(mount + '/')) { file = path.join(dir, url.slice(mount.length + 1)); break; }
  }
  const resolved = file ? path.resolve(file) : null;
  if (!resolved || !resolved.startsWith(root) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return;
  }
  if (path.extname(resolved).toLowerCase() === '.html') {
    let html = fs.readFileSync(resolved, 'utf8');
    html = html.replace('</head>', '<script src="/_stub.js"></script>\n</head>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
    return;
  }
  res.writeHead(200, { 'Content-Type': types[path.extname(resolved).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(resolved).pipe(res);
}).listen(8137, '127.0.0.1', () => console.log('preview server up on 8137'));
